/**
 * Whossy Cloud Functions — when each member email is due.
 *
 * Event emails are queued where the event happens (index.ts: "they replied"
 * and the 48-hour refund; notifications.ts: a new match). The ones that
 * depend on time passing are found here by a sweep every 10 minutes:
 *
 *  - chat_invite         a chat was started and the recipient has not
 *                        replied after INVITE_DELAY_MINUTES
 *  - chat_expiring       still no reply at hour 36 (12 hours left)
 *  - chat_window_ending  8 hours left in a connected 48-hour chat
 *
 * The sweep then sends whatever is waiting in the queue (see email.ts).
 * Likes are counted per member per week as they happen, and a digest goes out
 * on Monday mornings, Lagos time.
 *
 * Members who finished their profile but never verified their photo get two
 * reminders, a day and three days after signing up, found by an hourly
 * sweep. Like the digest, they are sent only from the day's spare room.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import * as admin from "firebase-admin";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { participantsOf } from "./chatId";
import { RESEND_API_KEY } from "./mail";
import { drainOutbox, liveDeps, needsVerification, queueEmail, queueEmailSafely } from "./email";

const HOUR_MS = 60 * 60 * 1000;
const HOLD_WINDOW_MS = 48 * HOUR_MS;

/** Someone who replies within this long is never emailed the invitation. */
export const INVITE_DELAY_MINUTES = 15;
/** The 12-hours-left warning. */
export const EXPIRING_AFTER_HOURS = 36;
/** The chat-closing reminder, this long before the window ends. */
export const WINDOW_ENDING_HOURS = 8;
/** The two verification reminders, this many hours after signing up. */
export const VERIFY_REMINDER_HOURS = [24, 72] as const;
/** How far past each mark a member is still picked up, so a missed or late
 *  sweep loses nobody. Wider than the hourly sweep on purpose. */
const VERIFY_REMINDER_WINDOW_HOURS = 6;
/** Queue entries older than this are deleted. */
export const OUTBOX_KEEP_DAYS = 30;

const db = () => admin.firestore();
const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);

/** Finds chats that are due an invitation, a warning or a closing reminder,
 *  and queues those emails. Returns how many were newly queued. */
export async function queueChatEmails(now = new Date()): Promise<number> {
  const nowMs = now.getTime();
  let queued = 0;

  // Chats with a hold placed in the last 48 hours. Connected chats keep their
  // old hold time, so the state is checked here rather than in the query.
  const pending = await db()
    .collection("chats")
    .where("hold_placed_at", ">", Timestamp.fromMillis(nowMs - HOLD_WINDOW_MS))
    .get();

  for (const doc of pending.docs) {
    const chat = doc.data();
    const hold = millis(chat.hold_placed_at);
    const initiator = chat.initiator_id as string | undefined;
    const pair = participantsOf(doc.id);
    if (chat.credit_status !== "pending" || hold === null || !initiator || !pair || !pair.includes(initiator)) continue;
    const recipient = pair[0] === initiator ? pair[1] : pair[0];
    const age = nowMs - hold;

    const base = {
      uid: recipient,
      other_uid: initiator,
      chat_id: doc.id,
      cycle: hold,
      credit_held: chat.credit_held === true,
    };
    // Only one of the two: someone first seen at hour 36 gets the warning,
    // not an invitation and a warning together.
    if (age >= EXPIRING_AFTER_HOURS * HOUR_MS) {
      if (await queueEmail(`chat_expiring_${doc.id}_${hold}`, { ...base, type: "chat_expiring" }, now)) queued++;
    } else if (age >= INVITE_DELAY_MINUTES * 60 * 1000) {
      if (await queueEmail(`chat_invite_${doc.id}_${hold}`, { ...base, type: "chat_invite" }, now)) queued++;
    }
  }

  // Connected chats with between 1 and 8 hours left.
  const ending = await db()
    .collection("chats")
    .where("expiration_time", ">", Timestamp.fromMillis(nowMs + HOUR_MS))
    .where("expiration_time", "<=", Timestamp.fromMillis(nowMs + WINDOW_ENDING_HOURS * HOUR_MS))
    .get();

  for (const doc of ending.docs) {
    const chat = doc.data();
    const expires = millis(chat.expiration_time);
    const pair = participantsOf(doc.id);
    if (chat.credit_status !== "connected" || expires === null || !pair) continue;
    for (const [uid, other] of [pair, [pair[1], pair[0]]]) {
      const id = `chat_window_ending_${doc.id}_${expires}_${uid}`;
      if (await queueEmail(id, { uid, other_uid: other, chat_id: doc.id, cycle: expires, type: "chat_window_ending" }, now)) {
        queued++;
      }
    }
  }

  return queued;
}

/**
 * After a hold expires unanswered: the initiator hears their credit is back
 * (only when a credit was actually held) and the recipient hears what they
 * missed.
 */
export async function queueHoldExpiredEmails(
  chatId: string,
  initiatorId: string,
  creditHeld: boolean,
  holdMs: number,
  now = new Date()
): Promise<void> {
  const pair = participantsOf(chatId);
  if (!pair || !pair.includes(initiatorId)) return;
  const recipient = pair[0] === initiatorId ? pair[1] : pair[0];
  if (creditHeld) {
    await queueEmailSafely(
      `credit_refunded_${chatId}_${holdMs}`,
      { uid: initiatorId, other_uid: recipient, chat_id: chatId, cycle: holdMs, type: "credit_refunded" },
      now
    );
  }
  await queueEmailSafely(
    `missed_connection_${chatId}_${holdMs}`,
    { uid: recipient, other_uid: initiatorId, chat_id: chatId, cycle: holdMs, type: "missed_connection" },
    now
  );
}

// ---- verification reminders ----------------------------------------------------

/**
 * Queues a reminder for each member who signed up about a day (first
 * reminder) or three days (second) ago, finished their profile, and has not
 * sent a selfie that was approved or is waiting for review. Each reminder
 * goes to a member once at most. Returns how many were newly queued.
 */
export async function queueVerificationReminders(now = new Date()): Promise<number> {
  const nowMs = now.getTime();
  let queued = 0;
  for (const [index, hours] of VERIFY_REMINDER_HOURS.entries()) {
    const step = index + 1;
    const signedUp = await db()
      .collection("users")
      .where("created_at", "<=", Timestamp.fromMillis(nowMs - hours * HOUR_MS))
      .where("created_at", ">", Timestamp.fromMillis(nowMs - (hours + VERIFY_REMINDER_WINDOW_HOURS) * HOUR_MS))
      .get();
    for (const doc of signedUp.docs) {
      const user = doc.data();
      if (user.has_completed_onboarding !== true || user.is_banned === true || !needsVerification(user)) continue;
      const request = { uid: doc.id, type: "verify_reminder" as const, priority: "digest" as const, step };
      if (await queueEmail(`verify_reminder_${step}_${doc.id}`, request, now)) queued++;
    }
  }
  return queued;
}

// ---- weekly likes digest ----------------------------------------------------------

/** The Monday (Lagos time, UTC+1, no daylight saving) that starts `d`'s week. */
export function weekKey(d: Date): string {
  const lagos = new Date(d.getTime() + HOUR_MS);
  const sinceMonday = (lagos.getUTCDay() + 6) % 7;
  const monday = new Date(lagos.getTime() - sinceMonday * 24 * HOUR_MS);
  return monday.toISOString().slice(0, 10);
}

/** Adds one like to the member's count for this week. */
export async function countLikeForDigest(likedId: string, now = new Date()): Promise<void> {
  const week = weekKey(now);
  await db()
    .collection("likesDigest")
    .doc(`${week}_${likedId}`)
    .set({ uid: likedId, week, count: FieldValue.increment(1) }, { merge: true });
}

/** Queues last week's digest for everyone who was liked. */
export async function queueLikesDigest(now = new Date()): Promise<number> {
  const lastWeek = weekKey(new Date(now.getTime() - 7 * 24 * HOUR_MS));
  const counts = await db().collection("likesDigest").where("week", "==", lastWeek).get();
  let queued = 0;
  for (const doc of counts.docs) {
    const uid = doc.get("uid") as string | undefined;
    const count = (doc.get("count") as number | undefined) ?? 0;
    if (!uid || count < 1) continue;
    const request = { uid, type: "likes_digest" as const, priority: "digest" as const, like_count: count };
    if (await queueEmail(`likes_digest_${lastWeek}_${uid}`, request, now)) queued++;
  }
  return queued;
}

/** Deletes old queue entries and old weekly counts. */
export async function pruneEmailRecords(now = new Date()): Promise<number> {
  const cutoff = Timestamp.fromMillis(now.getTime() - OUTBOX_KEEP_DAYS * 24 * HOUR_MS);
  const old = await db().collection("emailOutbox").where("created_at", "<", cutoff).limit(400).get();
  const oldWeeks = await db()
    .collection("likesDigest")
    .where("week", "<", weekKey(new Date(now.getTime() - 21 * 24 * HOUR_MS)))
    .limit(400)
    .get();
  const docs = [...old.docs, ...oldWeeks.docs].filter((d) => !(d.ref.parent.id === "emailOutbox" && d.get("status") === "queued"));
  const batch = db().batch();
  docs.forEach((d) => batch.delete(d.ref));
  if (docs.length) await batch.commit();
  return docs.length;
}

export const runEmailSchedule = onSchedule(
  { schedule: "every 10 minutes", secrets: [RESEND_API_KEY], timeoutSeconds: 300 },
  async () => {
    const queued = await queueChatEmails();
    const deps = liveDeps();
    const sent = deps ? await drainOutbox(deps) : 0;
    if (queued || sent) logger.info(`runEmailSchedule: queued ${queued}, sent ${sent}`);
  }
);

/** Finds members due a verification reminder. Sending is left to
 *  runEmailSchedule, which sends reminders from the day's spare room. */
export const queueVerificationReminderEmails = onSchedule({ schedule: "every 1 hours", timeoutSeconds: 120 }, async () => {
  const queued = await queueVerificationReminders();
  if (queued) logger.info(`queueVerificationReminderEmails: queued ${queued}`);
});

export const queueWeeklyLikesDigest = onSchedule(
  { schedule: "every monday 10:00", timeZone: "Africa/Lagos", secrets: [RESEND_API_KEY], timeoutSeconds: 300 },
  async () => {
    const queued = await queueLikesDigest();
    const pruned = await pruneEmailRecords();
    const deps = liveDeps();
    const sent = deps ? await drainOutbox(deps) : 0;
    logger.info(`queueWeeklyLikesDigest: queued ${queued}, sent ${sent} now (the rest over the next days), pruned ${pruned}`);
  }
);
