// Tests for functions/src/email.ts and emailSchedule.ts, run against the
// Firestore emulator with the real compiled code, a fake mailer and a fake
// address lookup. They cover when each member email is queued, that it is
// queued once, the checks just before sending (still relevant, opted in, not
// blocked), the daily cap, retries, what each kind of Resend error does, the
// weekly likes count, the wording, and the unsubscribe link.
//
// Not covered here: the real Resend API (mail.test.js covers the request it
// is sent and how its answers are read) and the live
// triggers and schedules. After deploying, run the live test in the vault
// note "Email Notifications".
//
// Run via `npm run test:email` (builds functions/ first, needs Java).

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "whossy-app";
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.APP_FRONTEND_URL = "https://whossy.com";

const fns = require("../functions/lib/index.js");
const email = require("../functions/lib/email.js");
const { MailError } = require("../functions/lib/mail.js");
const schedule = require("../functions/lib/emailSchedule.js");
const admin = require("../functions/node_modules/firebase-admin");
const { Timestamp } = require(require.resolve("firebase-admin/firestore", { paths: [`${__dirname}/../functions`] }));
const db = admin.firestore();

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-12-16T12:00:00Z");
const ago = (ms) => Timestamp.fromMillis(NOW.getTime() - ms);
const ahead = (ms) => Timestamp.fromMillis(NOW.getTime() + ms);

// Sorted the way both apps build chat ids.
const A = "aaaUserAda";
const B = "bbbUserBen";
const CHAT = `${A}_${B}`;

const COLLECTIONS = ["users", "chats", "matches", "emailOutbox", "emailStats", "emailPrefs", "emailControl", "likesDigest"];

async function clear() {
  for (const name of COLLECTIONS) {
    const snap = await db.collection(name).get();
    await Promise.all(snap.docs.map((d) => d.ref.delete()));
  }
}

const user = (first, extra = {}) => ({
  first_name: first,
  photos: [`https://firebasestorage.googleapis.com/${first}.jpg`],
  user_settings: { public_search: true, read_receipts: true },
  ...extra,
});

async function seedUsers(a = {}, b = {}) {
  await db.collection("users").doc(A).set(user("Ada", a));
  await db.collection("users").doc(B).set(user("Ben", b));
}

function fakeMailer({ fail } = {}) {
  const sent = [];
  const send = async (message) => {
    if (fail) throw fail;
    sent.push(message);
  };
  return { sent, send };
}

const addresses = { [A]: "ada@example.com", [B]: "ben@example.com" };
const deps = (mailer, now = NOW, lookup) => ({
  send: mailer.send,
  now,
  lookupEmail: lookup ?? (async (uid) => addresses[uid] ?? null),
});

const outboxDoc = (id) => db.collection("emailOutbox").doc(id);
const allOutbox = async () => (await db.collection("emailOutbox").get()).docs.map((d) => ({ id: d.id, ...d.data() }));

// A chat Ada started (held a credit) that Ben has not answered.
async function pendingChat(age, extra = {}) {
  await db.collection("chats").doc(CHAT).set({
    credit_status: "pending",
    initiator_id: A,
    hold_placed_at: ago(age),
    credit_held: true,
    ...extra,
  });
  return NOW.getTime() - age;
}

test.beforeEach(clear);
test.after(async () => {
  await clear();
  await admin.app().delete();
});

test("the email functions are exported for deploy", () => {
  for (const name of ["sendQueuedEmail", "emailPreferences", "runEmailSchedule", "queueWeeklyLikesDigest", "queueVerificationReminderEmails"]) {
    assert.ok(fns[name], `${name} missing from functions/lib/index.js`);
  }
});

test("an email is queued once, however many times it is asked for", async () => {
  const request = { uid: B, type: "new_match", other_uid: A, match_id: "m1" };
  assert.equal(await email.queueEmail("new_match_m1_B", request, NOW), true);
  assert.equal(await email.queueEmail("new_match_m1_B", request, NOW), false);
  const items = await allOutbox();
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "queued");
  assert.equal(items[0].priority, "urgent");
});

test("no invitation while the recipient may still reply on their own", async () => {
  await seedUsers();
  await pendingChat(5 * 60 * 1000);
  assert.equal(await schedule.queueChatEmails(NOW), 0);
});

test("after 15 minutes without a reply the recipient is invited, once", async () => {
  await seedUsers();
  const hold = await pendingChat(20 * 60 * 1000);
  assert.equal(await schedule.queueChatEmails(NOW), 1);
  assert.equal(await schedule.queueChatEmails(NOW), 0, "a second sweep queues nothing new");
  const [item] = await allOutbox();
  assert.equal(item.id, `chat_invite_${CHAT}_${hold}`);
  assert.equal(item.uid, B, "to the recipient");
  assert.equal(item.other_uid, A);
  assert.equal(item.credit_held, true);
});

test("at hour 36 the recipient gets the warning, not the invitation too", async () => {
  await seedUsers();
  const hold = await pendingChat(37 * HOUR);
  assert.equal(await schedule.queueChatEmails(NOW), 1);
  const [item] = await allOutbox();
  assert.equal(item.id, `chat_expiring_${CHAT}_${hold}`);
});

test("a connected chat with 8 hours or less left reminds both people, once", async () => {
  await seedUsers();
  const expires = ahead(7 * HOUR);
  await db.collection("chats").doc(CHAT).set({ credit_status: "connected", expiration_time: expires, connected_at: ago(41 * HOUR) });
  assert.equal(await schedule.queueChatEmails(NOW), 2);
  assert.equal(await schedule.queueChatEmails(NOW), 0);
  const uids = (await allOutbox()).map((i) => i.uid).sort();
  assert.deepEqual(uids, [A, B]);
});

test("a chat with more than 8 hours, or under an hour, left is not reminded", async () => {
  await seedUsers();
  await db.collection("chats").doc(CHAT).set({ credit_status: "connected", expiration_time: ahead(9 * HOUR) });
  assert.equal(await schedule.queueChatEmails(NOW), 0);
  await db.collection("chats").doc(CHAT).set({ credit_status: "connected", expiration_time: ahead(30 * 60 * 1000) });
  assert.equal(await schedule.queueChatEmails(NOW), 0);
});

test("the invitation is sent to the recipient with the sender's name, escaped", async () => {
  await seedUsers({ first_name: "<b>Ada</b>" });
  const hold = await pendingChat(20 * 60 * 1000);
  await schedule.queueChatEmails(NOW);
  const mailer = fakeMailer();
  const result = await email.deliverEmail(outboxDoc(`chat_invite_${CHAT}_${hold}`), deps(mailer));
  assert.equal(result, "sent");
  assert.equal(mailer.sent.length, 1);
  const [message] = mailer.sent;
  assert.equal(message.to, "ben@example.com");
  assert.match(message.subject, /started a chat with you/);
  assert.match(message.text, /used a credit to start a chat with you/);
  assert.match(message.text, /free for the next 48 hours/);
  assert.match(message.text, /will cost you 1 credit/);
  assert.ok(!message.html.includes("<b>Ada</b>"), "the name is escaped in the HTML");
  assert.ok(message.html.includes("&lt;b&gt;Ada&lt;/b&gt;"));
  assert.match(message.html, /https:\/\/whossy\.com\/dashboard\/chat/);
  assert.equal(message.id, `chat_invite_${CHAT}_${hold}`, "the outbox id names the email for Resend");
  assert.match(message.unsubscribeUrl, /emailPreferences\?u=bbbUserBen&t=[0-9a-f]{48}$/);
  assert.ok(message.html.includes("unsubscribe here"));
  assert.equal((await outboxDoc(`chat_invite_${CHAT}_${hold}`).get()).get("status"), "sent");
  assert.equal((await db.collection("emailStats").doc("2026-12-16").get()).get("sent"), 1);
});

test("delivering the same email twice sends it once", async () => {
  await seedUsers();
  const hold = await pendingChat(20 * 60 * 1000);
  await schedule.queueChatEmails(NOW);
  const mailer = fakeMailer();
  const ref = outboxDoc(`chat_invite_${CHAT}_${hold}`);
  const results = await Promise.all([email.deliverEmail(ref, deps(mailer)), email.deliverEmail(ref, deps(mailer))]);
  assert.equal(mailer.sent.length, 1);
  assert.ok(results.includes("sent"));
});

test("a premium sender is not said to have used a credit; a premium recipient is not told it costs one", async () => {
  await seedUsers({}, { is_premium: true });
  const hold = await pendingChat(20 * 60 * 1000, { credit_held: false });
  await schedule.queueChatEmails(NOW);
  const mailer = fakeMailer();
  await email.deliverEmail(outboxDoc(`chat_invite_${CHAT}_${hold}`), deps(mailer));
  assert.doesNotMatch(mailer.sent[0].text, /credit/);
});

test("an invitation answered before it went out is dropped", async () => {
  await seedUsers();
  const hold = await pendingChat(20 * 60 * 1000);
  await schedule.queueChatEmails(NOW);
  await db.collection("chats").doc(CHAT).set({ credit_status: "connected" }, { merge: true });
  const mailer = fakeMailer();
  const ref = outboxDoc(`chat_invite_${CHAT}_${hold}`);
  assert.equal(await email.deliverEmail(ref, deps(mailer)), "skipped");
  assert.equal(mailer.sent.length, 0);
  assert.equal((await ref.get()).get("reason"), "already_answered");
});

for (const [label, a, b, reason, lookup] of [
  ["the recipient turned emails off", {}, { user_settings: { email_notifications: false } }, "opted_out"],
  ["the recipient blocked the sender", {}, { blockedIds: [A] }, "blocked"],
  ["the sender blocked the recipient", { blockedIds: [B] }, {}, "blocked"],
  ["the sender is banned", { is_banned: true }, {}, "other_banned"],
  ["the recipient has no email address", {}, {}, "no_email", async () => null],
  ["the address is not a plain one", {}, {}, "no_email", async () => "x@y"],
]) {
  test(`nothing is sent when ${label}`, async () => {
    await seedUsers(a, b);
    const hold = await pendingChat(20 * 60 * 1000);
    await schedule.queueChatEmails(NOW);
    const mailer = fakeMailer();
    const ref = outboxDoc(`chat_invite_${CHAT}_${hold}`);
    assert.equal(await email.deliverEmail(ref, deps(mailer, NOW, lookup)), "skipped");
    assert.equal(mailer.sent.length, 0);
    assert.equal((await ref.get()).get("reason"), reason);
  });
}

test("an email left in the queue too long is dropped", async () => {
  await seedUsers();
  const hold = await pendingChat(20 * 60 * 1000);
  await schedule.queueChatEmails(NOW);
  const mailer = fakeMailer();
  const later = new Date(NOW.getTime() + 25 * HOUR);
  const ref = outboxDoc(`chat_invite_${CHAT}_${hold}`);
  assert.equal(await email.deliverEmail(ref, deps(mailer, later)), "skipped");
  assert.equal((await ref.get()).get("reason"), "stale");
});

test("over the daily cap an email waits in the queue for the next day", async () => {
  await seedUsers();
  await db.collection("emailStats").doc("2026-12-16").set({ sent: email.DAILY_EMAIL_CAP });
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  const mailer = fakeMailer();
  const ref = outboxDoc("new_match_m1_B");
  assert.equal(await email.deliverEmail(ref, deps(mailer)), "deferred");
  assert.equal((await ref.get()).get("status"), "queued");
  // An hour later the day is still full; the next day has room.
  assert.equal(await email.deliverEmail(ref, deps(mailer, new Date(NOW.getTime() + HOUR))), "deferred");
  assert.equal(await email.deliverEmail(ref, deps(mailer, new Date(NOW.getTime() + 13 * HOUR))), "sent");
});

test("the digest leaves room for urgent emails, and urgent ones go first", async () => {
  await seedUsers();
  await db.collection("emailStats").doc("2026-12-16").set({ sent: email.DIGEST_DAILY_CAP });
  await email.queueEmail("likes_digest_w_B", { uid: B, type: "likes_digest", priority: "digest", like_count: 3 }, NOW);
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  const mailer = fakeMailer();
  assert.equal(await email.drainOutbox(deps(mailer)), 1);
  assert.match(mailer.sent[0].subject, /It's a match/);
  assert.equal((await outboxDoc("likes_digest_w_B").get()).get("status"), "queued");
});

test("a failed send is retried, then given up after three tries", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  const ref = outboxDoc("new_match_m1_B");
  const mailer = fakeMailer({ fail: new Error("Connection timeout") });
  assert.equal(await email.deliverEmail(ref, deps(mailer)), "retry");
  assert.equal(await email.deliverEmail(ref, deps(mailer)), "retry");
  assert.equal(await email.deliverEmail(ref, deps(mailer)), "failed");
  const doc = (await ref.get()).data();
  assert.equal(doc.status, "failed");
  assert.equal(doc.attempts, 3);
  assert.equal(doc.error, "Connection timeout");
});

test("a refused API key pauses all email for an hour without using up a try", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_A", { uid: A, type: "new_match", other_uid: B, match_id: "m1" }, NOW);
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  const refused = new MailError("Resend 401 validation_error: API key is invalid", "auth", 401);
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_A"), deps(fakeMailer({ fail: refused }))), "deferred");
  const waiting = (await outboxDoc("new_match_m1_A").get()).data();
  assert.equal(waiting.status, "queued");
  assert.equal(waiting.attempts, 0, "the key's fault, not the email's");
  assert.equal((await db.collection("emailStats").doc("2026-12-16").get()).get("sent"), 0, "its budget place is given back");
  const ok = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_B"), deps(ok)), "deferred", "paused");
  assert.equal(ok.sent.length, 0);
  const later = new Date(NOW.getTime() + HOUR + 60 * 1000);
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_B"), deps(ok, later)), "sent");
});

test("a match email shows the other person and is dropped if they unmatched", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  await email.queueEmail("new_match_m1_A", { uid: A, type: "new_match", other_uid: B, match_id: "m1" }, NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_B"), deps(mailer)), "sent");
  assert.match(mailer.sent[0].subject, /You and Ada like each other/);
  assert.match(mailer.sent[0].html, /Ada\.jpg/);
  assert.match(mailer.sent[0].html, /Say hi/);
  await db.collection("matches").doc("m1").delete();
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_A"), deps(mailer)), "skipped");
});

test("an unanswered hold refunds the sender's credit by email and tells the recipient", async () => {
  await seedUsers();
  const hold = NOW.getTime() - 49 * HOUR;
  await schedule.queueHoldExpiredEmails(CHAT, A, true, hold, NOW);
  const items = await allOutbox();
  assert.deepEqual(items.map((i) => i.id).sort(), [`credit_refunded_${CHAT}_${hold}`, `missed_connection_${CHAT}_${hold}`]);
  await db.collection("chats").doc(CHAT).set({ credit_status: "idle" });
  const mailer = fakeMailer();
  await email.deliverEmail(outboxDoc(`credit_refunded_${CHAT}_${hold}`), deps(mailer));
  await email.deliverEmail(outboxDoc(`missed_connection_${CHAT}_${hold}`), deps(mailer));
  const [refund, missed] = mailer.sent;
  assert.equal(refund.to, "ada@example.com");
  assert.match(refund.text, /Ben didn't reply within 48 hours/);
  assert.equal(missed.to, "ben@example.com");
  assert.match(missed.subject, /You missed Ada's message/);
  assert.match(missed.text, /for 1 credit/);
});

test("a premium sender's expired chat sends no refund email", async () => {
  await seedUsers();
  await schedule.queueHoldExpiredEmails(CHAT, A, false, NOW.getTime() - 49 * HOUR, NOW);
  const items = await allOutbox();
  assert.equal(items.length, 1);
  assert.equal(items[0].type, "missed_connection");
});

test("the missed-chat email is dropped once the recipient has started a chat themselves", async () => {
  await seedUsers();
  const hold = NOW.getTime() - 49 * HOUR;
  await schedule.queueHoldExpiredEmails(CHAT, A, true, hold, NOW);
  await db.collection("chats").doc(CHAT).set({ credit_status: "pending", initiator_id: B, hold_placed_at: ago(HOUR) });
  const ref = outboxDoc(`missed_connection_${CHAT}_${hold}`);
  assert.equal(await email.deliverEmail(ref, deps(fakeMailer())), "skipped");
  assert.equal((await ref.get()).get("reason"), "chat_moved_on");
});

test("the sender hears the chat is live, with the hours left", async () => {
  await seedUsers();
  const connected = NOW.getTime();
  await db.collection("chats").doc(CHAT).set({
    credit_status: "connected",
    connected_at: Timestamp.fromMillis(connected),
    expiration_time: ahead(48 * HOUR),
  });
  await email.queueEmail(`chat_connected_${CHAT}_${connected}`, {
    uid: A, type: "chat_connected", other_uid: B, chat_id: CHAT, cycle: connected, credit_held: true,
  }, NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`chat_connected_${CHAT}_${connected}`), deps(mailer)), "sent");
  assert.match(mailer.sent[0].subject, /Ben replied! Your chat is live/);
  assert.match(mailer.sent[0].text, /your credit has been used/);
  assert.match(mailer.sent[0].text, /next 48 hours/);
});

test("weeks start on Monday, Lagos time", () => {
  assert.equal(schedule.weekKey(new Date("2026-12-14T00:00:00Z")), "2026-12-14", "Monday 01:00 in Lagos");
  assert.equal(schedule.weekKey(new Date("2026-12-13T22:59:00Z")), "2026-12-07", "Sunday 23:59 in Lagos");
  assert.equal(schedule.weekKey(new Date("2026-12-13T23:00:00Z")), "2026-12-14", "midnight in Lagos");
  assert.equal(schedule.weekKey(new Date("2026-12-20T12:00:00Z")), "2026-12-14");
});

test("likes are counted per week and sent as one digest the week after", async () => {
  await seedUsers();
  const likedAt = new Date("2026-12-09T10:00:00Z");
  for (let i = 0; i < 3; i++) await schedule.countLikeForDigest(B, likedAt);
  await schedule.countLikeForDigest(A, new Date("2026-12-15T10:00:00Z")); // this week, not last
  const monday = new Date("2026-12-14T09:00:00Z");
  assert.equal(await schedule.queueLikesDigest(monday), 1);
  assert.equal(await schedule.queueLikesDigest(monday), 0);
  const [item] = await allOutbox();
  assert.equal(item.uid, B);
  assert.equal(item.like_count, 3);
  assert.equal(item.priority, "digest");
  const mailer = fakeMailer();
  assert.equal(await email.drainOutbox(deps(mailer, monday)), 1);
  assert.equal(mailer.sent[0].subject, "3 people liked you this week");
  assert.doesNotMatch(mailer.sent[0].text, /Ada/, "the digest never names who liked them");
});

test("the unsubscribe link turns emails off and keeps other settings", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  const mailer = fakeMailer();
  await email.deliverEmail(outboxDoc("new_match_m1_B"), deps(mailer));
  const url = new URL(mailer.sent[0].unsubscribeUrl);
  const token = url.searchParams.get("t");

  assert.equal(await email.unsubscribe(B, "0".repeat(token.length)), false, "wrong token");
  assert.equal(await email.unsubscribe(A, token), false, "someone else's token");
  assert.equal(await email.unsubscribe(B, ""), false);
  assert.equal((await db.collection("users").doc(B).get()).get("user_settings.email_notifications"), undefined);

  assert.equal(await email.unsubscribe(B, token), true);
  const settings = (await db.collection("users").doc(B).get()).get("user_settings");
  assert.deepEqual(settings, { public_search: true, read_receipts: true, email_notifications: false });
});

test("old queue entries are pruned", async () => {
  await email.queueEmail("old", { uid: B, type: "likes_digest", priority: "digest" }, new Date(NOW.getTime() - 31 * 24 * HOUR));
  await email.queueEmail("new", { uid: B, type: "likes_digest", priority: "digest" }, NOW);
  await outboxDoc("old").update({ status: "sent" });
  assert.equal(await schedule.pruneEmailRecords(NOW), 1);
  assert.deepEqual((await allOutbox()).map((i) => i.id), ["new"]);
});

test("an email Resend refuses outright is not retried", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  const ref = outboxDoc("new_match_m1_B");
  const refused = new MailError("Resend 422 validation_error: Invalid `to` field", "permanent", 422);
  assert.equal(await email.deliverEmail(ref, deps(fakeMailer({ fail: refused }))), "failed");
  const doc = (await ref.get()).data();
  assert.equal(doc.status, "failed");
  assert.equal(doc.attempts, 1);
  assert.match(doc.error, /422/);
});

test("when the plan's allowance is used up, email waits until the next UTC day", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_A", { uid: A, type: "new_match", other_uid: B, match_id: "m1" }, NOW);
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  const quota = new MailError("Resend 429 daily_quota_exceeded: You have reached your daily email sending quota.", "quota", 429);
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_A"), deps(fakeMailer({ fail: quota }))), "deferred");
  assert.equal((await outboxDoc("new_match_m1_A").get()).get("attempts"), 0);
  const ok = fakeMailer();
  const lateTonight = new Date("2026-12-16T23:59:00Z");
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_B"), deps(ok, lateTonight)), "deferred", "paused");
  const tomorrow = new Date("2026-12-17T00:01:00Z");
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_B"), deps(ok, tomorrow)), "sent");
  assert.equal(await email.deliverEmail(outboxDoc("new_match_m1_A"), deps(ok, tomorrow)), "sent");
});

test("a rate-limited email stays queued for the next sweep, and the sweep stops there", async () => {
  await seedUsers();
  await db.collection("matches").doc("m1").set({ user1_id: A, user2_id: B });
  await email.queueEmail("new_match_m1_A", { uid: A, type: "new_match", other_uid: B, match_id: "m1" }, NOW);
  await email.queueEmail("new_match_m1_B", { uid: B, type: "new_match", other_uid: A, match_id: "m1" }, NOW);
  const busy = fakeMailer({ fail: new MailError("Resend 429 rate_limit_exceeded: Too many requests", "rate", 429) });
  assert.equal(await email.drainOutbox(deps(busy)), 0);
  for (const id of ["new_match_m1_A", "new_match_m1_B"]) {
    const doc = (await outboxDoc(id).get()).data();
    assert.equal(doc.status, "queued");
    assert.equal(doc.attempts ?? 0, 0);
  }
  // Not a pause: the next sweep sends both.
  const ok = fakeMailer();
  assert.equal(await email.drainOutbox(deps(ok)), 2);
});

// ---- photo verification ------------------------------------------------------------

// Ada finished her profile `age` ago and has not sent a selfie.
async function newMember(age, extra = {}) {
  await db.collection("users").doc(A).set(user("Ada", { created_at: ago(age), has_completed_onboarding: true, ...extra }));
}

test("a member who never verified is reminded a day and three days after signing up, once each", async () => {
  await newMember(25 * HOUR);
  assert.equal(await schedule.queueVerificationReminders(NOW), 1);
  assert.equal(await schedule.queueVerificationReminders(NOW), 0, "a second sweep queues nothing new");
  const [first] = await allOutbox();
  assert.equal(first.id, `verify_reminder_1_${A}`);
  assert.equal(first.uid, A);
  assert.equal(first.step, 1);
  assert.equal(first.priority, "digest", "sent from the day's spare room, after urgent emails");

  const later = new Date(NOW.getTime() + 48 * HOUR);
  assert.equal(await schedule.queueVerificationReminders(later), 1);
  assert.ok(await outboxDoc(`verify_reminder_2_${A}`).get().then((d) => d.exists));

  const muchLater = new Date(NOW.getTime() + 10 * 24 * HOUR);
  assert.equal(await schedule.queueVerificationReminders(muchLater), 0, "then the reminders stop");
});

test("a member first seen at day three gets only the second reminder", async () => {
  await newMember(73 * HOUR);
  assert.equal(await schedule.queueVerificationReminders(NOW), 1);
  const [item] = await allOutbox();
  assert.equal(item.id, `verify_reminder_2_${A}`);
});

for (const [label, extra, age] of [
  ["they signed up less than a day ago", {}, 10 * HOUR],
  ["they have not finished their profile", { has_completed_onboarding: false }, 25 * HOUR],
  ["their selfie is waiting for review", { face_verification: { status: "pending_review", photo: "https://x/s.jpg" } }, 25 * HOUR],
  ["they are verified", { face_verification: { status: "approved", photo: "https://x/s.jpg" } }, 25 * HOUR],
  ["they are banned", { is_banned: true }, 25 * HOUR],
]) {
  test(`no verification reminder when ${label}`, async () => {
    await newMember(age, extra);
    assert.equal(await schedule.queueVerificationReminders(NOW), 0);
  });
}

test("the first reminder welcomes the member by name and links to their profile", async () => {
  await newMember(25 * HOUR);
  await schedule.queueVerificationReminders(NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`verify_reminder_1_${A}`), deps(mailer)), "sent");
  const [message] = mailer.sent;
  assert.equal(message.to, "ada@example.com");
  assert.equal(message.subject, "Verify your photo to start chatting");
  assert.match(message.text, /Welcome to Whossy, Ada!/);
  assert.match(message.html, /Verify my photo/);
  assert.match(message.html, /https:\/\/whossy\.com\/dashboard\/user-profile/);
  assert.match(message.html, /Ada\.jpg/, "shows the member's own photo");
});

test("a reminder to a member whose selfie was declined asks for a new one", async () => {
  await newMember(73 * HOUR, { face_verification: { status: "rejected", photo: "https://x/s.jpg" } });
  await schedule.queueVerificationReminders(NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`verify_reminder_2_${A}`), deps(mailer)), "sent");
  assert.equal(mailer.sent[0].subject, "Your Whossy profile is waiting");
  assert.match(mailer.sent[0].text, /last selfie wasn't approved/);
});

test("a reminder is dropped if the member sent a selfie before it went out", async () => {
  await newMember(25 * HOUR);
  await schedule.queueVerificationReminders(NOW);
  await db.collection("users").doc(A).update({ face_verification: { status: "pending_review", photo: "https://x/s.jpg" } });
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`verify_reminder_1_${A}`), deps(mailer)), "skipped");
  assert.equal(mailer.sent.length, 0);
  assert.equal((await outboxDoc(`verify_reminder_1_${A}`).get()).get("reason"), "verified_or_pending");
});

test("an approved selfie is confirmed by email", async () => {
  await newMember(5 * HOUR, { face_verification: { status: "approved", photo: "https://x/s.jpg" } });
  await email.queueEmail(`verification_approved_${A}_1`, { uid: A, type: "verification_approved", cycle: 1 }, NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`verification_approved_${A}_1`), deps(mailer)), "sent");
  assert.equal(mailer.sent[0].subject, "You're verified!");
  assert.match(mailer.sent[0].text, /can now like and message people/);
  assert.match(mailer.sent[0].html, /https:\/\/whossy\.com\/dashboard\/explore/);
});

test("a declined selfie is emailed with the reviewer's reason, escaped", async () => {
  await newMember(5 * HOUR, {
    face_verification: { status: "rejected", photo: "https://x/s.jpg", rejection_reason: "Face <b>not</b> visible." },
  });
  await email.queueEmail(`verification_rejected_${A}_1`, { uid: A, type: "verification_rejected", cycle: 1 }, NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`verification_rejected_${A}_1`), deps(mailer)), "sent");
  const [message] = mailer.sent;
  assert.equal(message.subject, "Your selfie wasn't approved");
  assert.match(message.text, /The reviewer said: "Face <b>not<\/b> visible"\./);
  assert.ok(!message.html.includes("<b>not</b>"), "the reason is escaped in the HTML");
  assert.match(message.html, /Try again/);
});

test("a decision email is dropped if the decision changed before it went out", async () => {
  await newMember(5 * HOUR, { face_verification: { status: "revoked", photo: "https://x/s.jpg" } });
  await email.queueEmail(`verification_approved_${A}_1`, { uid: A, type: "verification_approved", cycle: 1 }, NOW);
  assert.equal(await email.deliverEmail(outboxDoc(`verification_approved_${A}_1`), deps(fakeMailer())), "skipped");
});

test("a re-verification deadline is emailed with its date, unless it was moved", async () => {
  const deadline = Date.UTC(2027, 0, 14, 12);
  await newMember(30 * 24 * HOUR, { reverify_by: Timestamp.fromMillis(deadline) });
  await email.queueEmail(`reverify_required_${A}_${deadline}`, { uid: A, type: "reverify_required", cycle: deadline }, NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`reverify_required_${A}_${deadline}`), deps(mailer)), "sent");
  assert.equal(mailer.sent[0].subject, "Verify your photo by 14 January");
  assert.match(mailer.sent[0].text, /take a quick selfie by 14 January/);

  await db.collection("users").doc(A).update({ reverify_by: Timestamp.fromMillis(deadline + 24 * HOUR) });
  await email.queueEmail(`reverify_required_${A}_x`, { uid: A, type: "reverify_required", cycle: deadline }, NOW);
  assert.equal(await email.deliverEmail(outboxDoc(`reverify_required_${A}_x`), deps(fakeMailer())), "skipped");
});

test("a passed deadline is emailed, unless a selfie is already in", async () => {
  await newMember(30 * 24 * HOUR, { face_verification: { status: "revoked" } });
  await email.queueEmail(`reverify_expired_${A}_1`, { uid: A, type: "reverify_expired", cycle: 1 }, NOW);
  const mailer = fakeMailer();
  assert.equal(await email.deliverEmail(outboxDoc(`reverify_expired_${A}_1`), deps(mailer)), "sent");
  assert.equal(mailer.sent[0].subject, "Verify your photo to keep chatting");

  await db.collection("users").doc(A).update({ face_verification: { status: "pending_review", photo: "https://x/s.jpg" } });
  await email.queueEmail(`reverify_expired_${A}_2`, { uid: A, type: "reverify_expired", cycle: 2 }, NOW);
  assert.equal(await email.deliverEmail(outboxDoc(`reverify_expired_${A}_2`), deps(fakeMailer())), "skipped");
});

test("members who turned emails off get no verification emails", async () => {
  await newMember(25 * HOUR, { user_settings: { email_notifications: false } });
  await schedule.queueVerificationReminders(NOW);
  assert.equal(await email.deliverEmail(outboxDoc(`verify_reminder_1_${A}`), deps(fakeMailer())), "skipped");
});
