// Tests for functions/src/mail.ts: the request sent to Resend's API and how
// its answers are read. A fake fetch stands in for Resend, so nothing leaves
// the machine and no emulator is needed. Also checks the From, Reply-To,
// unsubscribe headers and idempotency keys the three senders use.
//
// Not covered here: Resend itself. After deploying, run the live test in the
// vault note "Email Notifications".
//
// Run via `npm run test:mail` (builds functions/ first).

const test = require("node:test");
const assert = require("node:assert/strict");

const mail = require("../functions/lib/mail.js");
const contact = require("../functions/lib/contact.js");
const email = require("../functions/lib/email.js");

const KEY = "re_test_key";

/** A fake Resend: answers each request with the next reply in the list. */
function fakeResend(...replies) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  };
  return { calls, fetch };
}
const ok = { status: 200, body: { id: "email_123" } };
const noPause = async () => undefined;

const message = {
  from: "Whossy <notifications@updates.whossy.com>",
  to: "ada@example.com",
  replyTo: "support@whossy.com",
  subject: "Hi",
  text: "Hello",
  html: "<p>Hello</p>",
  headers: { "List-Unsubscribe": "<https://example.com/u>" },
  idempotencyKey: "member-email/abc",
};

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail("expected the send to fail");
}

test("an accepted email is posted to Resend with the key, the idempotency key and every field", async () => {
  const resend = fakeResend(ok);
  await mail.sendWithResend(KEY, message, resend.fetch, noPause);
  assert.equal(resend.calls.length, 1);
  const [{ url, init, body }] = resend.calls;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.headers["Idempotency-Key"], "member-email/abc");
  assert.deepEqual(body, {
    from: message.from,
    to: ["ada@example.com"],
    reply_to: "support@whossy.com",
    subject: "Hi",
    text: "Hello",
    html: "<p>Hello</p>",
    headers: { "List-Unsubscribe": "<https://example.com/u>" },
  });
});

test("optional fields are left out rather than sent empty", async () => {
  const resend = fakeResend(ok);
  const bare = { from: message.from, to: message.to, subject: message.subject, text: message.text, html: message.html };
  await mail.sendWithResend(KEY, bare, resend.fetch, noPause);
  const [{ init, body }] = resend.calls;
  assert.equal("reply_to" in body, false);
  assert.equal("headers" in body, false);
  assert.equal("attachments" in body, false);
  assert.equal("Idempotency-Key" in init.headers, false);
});

test("attachments are sent in Resend's field names, with the inline Content-ID", async () => {
  const resend = fakeResend(ok);
  await mail.sendWithResend(
    KEY,
    {
      ...message,
      attachments: [
        { filename: "logo.png", content: "aGk=", contentType: "image/png", contentId: "whossy-logo" },
        { filename: "notes.txt", content: "aGk=" },
      ],
    },
    resend.fetch,
    noPause
  );
  assert.deepEqual(resend.calls[0].body.attachments, [
    { filename: "logo.png", content: "aGk=", content_type: "image/png", content_id: "whossy-logo" },
    { filename: "notes.txt", content: "aGk=" },
  ]);
});

for (const [label, status, name, kind] of [
  ["a bad API key", 401, "validation_error", "auth"],
  ["an unverified domain", 403, "validation_error", "auth"],
  ["an invalid address", 422, "validation_error", "permanent"],
  ["a bad request", 400, "validation_error", "permanent"],
  ["a key reused with a different email", 409, "invalid_idempotent_request", "permanent"],
  ["the same key still in progress", 409, "concurrent_idempotent_requests", "temporary"],
  ["the daily allowance used up", 429, "daily_quota_exceeded", "quota"],
  ["the monthly allowance used up", 429, "monthly_quota_exceeded", "quota"],
  ["a Resend server error", 500, "internal_server_error", "temporary"],
]) {
  test(`${label} (${status}) is reported as ${kind}`, async () => {
    const resend = fakeResend({ status, body: { name, message: `${name} happened` } });
    const err = await rejection(mail.sendWithResend(KEY, message, resend.fetch, noPause));
    assert.ok(err instanceof mail.MailError);
    assert.equal(err.kind, kind);
    assert.equal(err.status, status);
    assert.match(err.message, new RegExp(`${status}.*${name}`));
    assert.equal(resend.calls.length, 1, "not retried here");
  });
}

test("too many requests is retried twice, a little apart, with the same idempotency key", async () => {
  const busy = { status: 429, body: { name: "rate_limit_exceeded", message: "Too many requests" } };
  const resend = fakeResend(busy, busy, ok);
  const waits = [];
  await mail.sendWithResend(KEY, message, resend.fetch, async (ms) => waits.push(ms));
  assert.equal(resend.calls.length, 3);
  assert.deepEqual(waits, [1100, 2200]);
  assert.ok(resend.calls.every((c) => c.init.headers["Idempotency-Key"] === "member-email/abc"));
});

test("still too many requests after the retries is reported as rate", async () => {
  const busy = { status: 429, body: { name: "rate_limit_exceeded", message: "Too many requests" } };
  const resend = fakeResend(busy);
  const err = await rejection(mail.sendWithResend(KEY, message, resend.fetch, noPause));
  assert.equal(err.kind, "rate");
  assert.equal(resend.calls.length, 3);
});

test("a network failure is reported as temporary", async () => {
  const resend = fakeResend(new TypeError("fetch failed"));
  const err = await rejection(mail.sendWithResend(KEY, message, resend.fetch, noPause));
  assert.equal(err.kind, "temporary");
  assert.match(err.message, /Could not reach Resend: fetch failed/);
});

test("an error reply that is not JSON still gives a readable error", async () => {
  const fetch = async () => new Response("<html>Bad gateway</html>", { status: 502, statusText: "Bad Gateway" });
  const err = await rejection(mail.sendWithResend(KEY, message, fetch, noPause));
  assert.equal(err.kind, "temporary");
  assert.match(err.message, /502/);
});

test("the daily budgets stay under Resend's free plan of 100 a day", () => {
  const { members, membersDigest, signups, contact: contactCap } = mail.DAILY_BUDGET;
  assert.ok(members + signups + contactCap < 100);
  assert.ok(membersDigest < members, "the digest leaves room for urgent emails");
});

// The three senders, through the real global fetch replaced by the fake.
async function withFakeFetch(resend, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = resend.fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test("member emails come from notifications@updates.whossy.com with one-click unsubscribe", async () => {
  const resend = fakeResend(ok);
  await withFakeFetch(resend, () =>
    email.notificationsMailer(KEY)({
      id: "new_match_m1_B",
      to: "ben@example.com",
      subject: "It's a match",
      text: "t",
      html: "<p>h</p>",
      unsubscribeUrl: "https://example.com/emailPreferences?u=B&t=x",
    })
  );
  const [{ init, body }] = resend.calls;
  assert.equal(body.from, "Whossy <notifications@updates.whossy.com>");
  assert.deepEqual(body.to, ["ben@example.com"]);
  assert.equal(body.reply_to, "support@whossy.com");
  assert.deepEqual(body.headers, {
    "List-Unsubscribe": "<https://example.com/emailPreferences?u=B&t=x>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
  assert.equal(init.headers["Idempotency-Key"], "member-email/new_match_m1_B");
  // The logo travels inside the email as an inline PNG.
  assert.equal(body.attachments.length, 1);
  const [logo] = body.attachments;
  assert.equal(logo.filename, "whossy-logo.png");
  assert.equal(logo.content_type, "image/png");
  assert.equal(logo.content_id, "whossy-logo");
  assert.equal(Buffer.from(logo.content, "base64").subarray(1, 4).toString(), "PNG");
});

test("the email header shows the logo by Content-ID, with the name as fallback text", () => {
  const { html } = email.renderEmail(
    { subject: "s", heading: "h", paragraphs: ["p"], button: { label: "Open", url: "https://whossy.com" } },
    "https://example.com/u"
  );
  assert.match(html, /<img src="cid:whossy-logo" alt="Whossy" width="176" height="48"/);
});

test("contact and sign-up alerts go to support from alerts@updates.whossy.com", async () => {
  const resend = fakeResend(ok);
  await withFakeFetch(resend, async () => {
    await contact.supportMailer(KEY)({
      subject: "Contact form: Ada",
      text: "t",
      html: "<p>h</p>",
      replyTo: { name: "Ada", address: "ada@example.com" },
      idempotencyKey: "contact-form/m1",
    });
    await contact.supportMailer(KEY, "Whossy sign-ups")({ subject: "New Whossy member: Ada", text: "t", html: "<p>h</p>" });
  });
  const [form, signup] = resend.calls;
  assert.equal(form.body.from, "Whossy contact form <alerts@updates.whossy.com>");
  assert.deepEqual(form.body.to, ["support@whossy.com"]);
  assert.equal(form.body.reply_to, "ada@example.com");
  assert.equal(form.init.headers["Idempotency-Key"], "contact-form/m1");
  assert.equal(signup.body.from, "Whossy sign-ups <alerts@updates.whossy.com>");
  assert.equal("reply_to" in signup.body, false);
});
