/**
 * Whossy Cloud Functions — notification emails to members.
 *
 * Push alerts get buried, and the reply-gated credit system only earns when a
 * recipient replies inside 48 hours, so the time-sensitive moments of a chat
 * also go out by email: the invitation, the 12-hours-left warning, "they
 * replied", the chat window closing, the refund, the missed chat. Matches and
 * a weekly likes digest go out too, and so does photo verification: two
 * reminders for members who never verified, the reviewer's decision, and the
 * re-verification deadline being set and passing.
 *
 * Mail goes out through Resend (see mail.ts and its RESEND_API_KEY secret)
 * from notifications@updates.whossy.com, with replies going to support.
 *
 * Every email is a document in emailOutbox/{id}. The id names the event
 * (type + chat + cycle), so the same email can only ever be queued once, no
 * matter how many times a trigger or the sweep runs. Urgent emails are sent
 * as soon as they are queued; the weekly digest is sent by the sweep a little
 * at a time. Both respect a daily cap that keeps the total under the Resend
 * plan's allowance: an email over the cap stays queued for the next day. Just before sending, each email is checked again (still relevant,
 * recipient still wants emails, nobody blocked anybody), so a late email is
 * dropped rather than sent wrong.
 *
 * Members turn emails off in Settings (users/{uid}.user_settings
 * .email_notifications = false) or with the link at the bottom of every
 * email, which works without signing in.
 *
 * None of these collections match a rule in firestore.rules, so no client can
 * read or write them.
 */

import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { onRequest } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import * as admin from "firebase-admin";
import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { SUPPORT_EMAIL, escapeHtml, headerSafe } from "./contact";
import { DAILY_BUDGET, MailError, RESEND_API_KEY, SENDING_DOMAIN, sendWithResend } from "./mail";
import { LOGO_CONTENT_ID, LOGO_HEIGHT, LOGO_PNG_BASE64, LOGO_WIDTH } from "./emailLogo";

export const NOTIFICATIONS_EMAIL = `notifications@${SENDING_DOMAIN}`;

/** Most member emails sent in one UTC day, all types together. */
export const DAILY_EMAIL_CAP = DAILY_BUDGET.members;
/** The digest only sends while the day's total is below this, so it
 *  always leaves room for the urgent emails. */
export const DIGEST_DAILY_CAP = DAILY_BUDGET.membersDigest;
/** A failed send is retried by the sweep this many times in all. */
export const MAX_ATTEMPTS = 3;
/** After Resend refuses the API key, all sending stops this long; the
 *  emails wait in the queue without using up their tries. */
export const AUTH_FAILURE_PAUSE_MS = 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

const db = () => admin.firestore();
const outbox = () => db().collection("emailOutbox");

export type EmailType =
  | "chat_invite"
  | "chat_expiring"
  | "chat_connected"
  | "chat_window_ending"
  | "credit_refunded"
  | "missed_connection"
  | "new_match"
  | "likes_digest"
  | "verify_reminder"
  | "verification_approved"
  | "verification_rejected"
  | "reverify_required"
  | "reverify_expired";

/** After this long in the queue an email is out of date and is dropped. */
const MAX_AGE_MS: Record<EmailType, number> = {
  chat_invite: 24 * HOUR_MS,
  chat_expiring: 10 * HOUR_MS,
  chat_connected: 24 * HOUR_MS,
  chat_window_ending: 7 * HOUR_MS,
  credit_refunded: 72 * HOUR_MS,
  missed_connection: 72 * HOUR_MS,
  new_match: 72 * HOUR_MS,
  likes_digest: 72 * HOUR_MS,
  verify_reminder: 48 * HOUR_MS,
  verification_approved: 72 * HOUR_MS,
  verification_rejected: 72 * HOUR_MS,
  reverify_required: 72 * HOUR_MS,
  reverify_expired: 72 * HOUR_MS,
};

export type Priority = "urgent" | "digest";

export type EmailRequest = {
  uid: string;
  type: EmailType;
  priority?: Priority;
  /** The other member the email is about. */
  other_uid?: string;
  chat_id?: string;
  match_id?: string;
  /** Millis that identify the chat cycle or window the email is about; for
   *  verification emails, the decision's time or the deadline. */
  cycle?: number;
  /** Which verification reminder this is: 1 or 2. */
  step?: number;
  /** Whether a credit was held for the chat cycle. */
  credit_held?: boolean;
  like_count?: number;
};

export type OutgoingEmail = {
  /** The outbox id: names the email, so a retry is never delivered twice. */
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  unsubscribeUrl: string;
};
export type Mailer = (email: OutgoingEmail) => Promise<void>;

export type DeliverDeps = {
  send: Mailer;
  /** The address to email a member at, or null. Tests pass a fake. */
  lookupEmail?: (uid: string, userData: Record<string, unknown>) => Promise<string | null>;
  now?: Date;
};

export type DeliverResult = "sent" | "skipped" | "deferred" | "retry" | "failed" | "not_queued";

/**
 * Queues an email once. Returns false when an email with this id was
 * already queued (or sent), which is how repeats are prevented.
 */
export async function queueEmail(id: string, request: EmailRequest, now = new Date()): Promise<boolean> {
  const fields = Object.fromEntries(Object.entries(request).filter(([, v]) => v !== undefined));
  try {
    await outbox()
      .doc(id)
      .create({
        priority: "urgent",
        ...fields,
        status: "queued",
        attempts: 0,
        created_at: Timestamp.fromDate(now),
      });
    return true;
  } catch (err) {
    if ((err as { code?: number }).code === 6) return false; // ALREADY_EXISTS
    throw err;
  }
}

/** Never lets an email problem break the action that asked for it. */
export async function queueEmailSafely(id: string, request: EmailRequest, now = new Date()): Promise<void> {
  try {
    await queueEmail(id, request, now);
  } catch (err) {
    logger.error("email: could not queue", { id, error: err instanceof Error ? err.message : String(err) });
  }
}

// ---- who to send to ---------------------------------------------------------

type Data = Record<string, unknown>;

/** The sign-in email first (it is verified for Google and Apple, and is what
 *  the member logs in with); the profile's email for phone sign-ins. */
async function defaultLookupEmail(uid: string, userData: Data): Promise<string | null> {
  try {
    const user = await admin.auth().getUser(uid);
    if (user.email) return user.email;
  } catch {
    // No login record: fall through to the profile.
  }
  const email = typeof userData.email === "string" ? userData.email.trim() : "";
  return email || null;
}

const PLAIN_ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

export function wantsEmails(userData: Data): boolean {
  const settings = userData.user_settings as Data | undefined;
  return settings?.email_notifications !== false;
}

const blocks = (a: Data, otherUid: string) => ((a.blockedIds as string[] | undefined) ?? []).includes(otherUid);

function firstName(userData: Data | undefined): string {
  const name = typeof userData?.first_name === "string" ? userData.first_name : "";
  return headerSafe(name, 40) || "Someone";
}

function photoOf(userData: Data | undefined): string | null {
  const photo = ((userData?.photos as unknown[] | undefined) ?? [])[0];
  return typeof photo === "string" && photo.startsWith("https://") ? photo : null;
}

const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);

export type VerificationState = "never_submitted" | "pending" | "approved" | "rejected" | "revoked";

/** Where a member's photo verification stands, read the way both apps read
 *  it (see deriveVerificationStatus in the web app). */
export function verificationState(userData: Data): VerificationState {
  const fv = userData.face_verification as Data | null | undefined;
  switch (fv?.status) {
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "revoked":
      return "revoked";
    case "pending_review":
      return "pending";
  }
  if (!fv?.photo) return "never_submitted";
  return fv.retake_photo ? "rejected" : "approved";
}

/** True when the member still has to send a selfie before they can like and
 *  message people. */
export const needsVerification = (userData: Data) =>
  ["never_submitted", "rejected", "revoked"].includes(verificationState(userData));

/** A date the way the emails say it, Lagos time: "14 January". */
const dayAndMonth = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Africa/Lagos" });

const hoursLeft = (untilMs: number, nowMs: number) => Math.max(1, Math.round((untilMs - nowMs) / HOUR_MS));

// ---- links ------------------------------------------------------------------

function appUrl(path: string): string {
  const base = (process.env.APP_FRONTEND_URL || "https://whossy.com").replace(/\/+$/, "");
  return `${base}${path}`;
}

export function unsubscribeUrl(uid: string, token: string): string {
  const project = process.env.GCLOUD_PROJECT || "whossy-app";
  const base = process.env.EMAIL_PREFERENCES_URL || `https://us-central1-${project}.cloudfunctions.net/emailPreferences`;
  return `${base}?u=${encodeURIComponent(uid)}&t=${encodeURIComponent(token)}`;
}

/** The secret in each member's unsubscribe link, made the first time they
 *  are emailed. */
async function unsubscribeToken(uid: string): Promise<string> {
  const ref = db().collection("emailPrefs").doc(uid);
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.get("token");
    if (typeof existing === "string" && existing) return existing;
    const token = randomBytes(24).toString("hex");
    tx.set(ref, { token, created_at: FieldValue.serverTimestamp() }, { merge: true });
    return token;
  });
}

// ---- what each email says ------------------------------------------------------

export type EmailContent = {
  subject: string;
  heading: string;
  /** Paragraphs, plain text (escaped when put in the HTML). */
  paragraphs: string[];
  photo?: string | null;
  photoAlt?: string;
  button: { label: string; url: string };
};

type Context = {
  request: EmailRequest;
  me: Data;
  other?: Data;
  chat?: Data;
  nowMs: number;
};

const CREDIT_REPLY_COST = (name: string, me: Data) =>
  me.is_premium === true ? "" : ` After that, the window closes and messaging ${name} will cost you 1 credit.`;

export function composeEmail({ request, me, other, chat, nowMs }: Context): EmailContent {
  const name = firstName(other);
  const photo = photoOf(other);
  const chatButton = (label: string) => ({ label, url: appUrl("/dashboard/chat") });
  // Verification emails are about the member's own photo, and the selfie
  // prompt lives on their profile.
  const myPhoto = { photo: photoOf(me), photoAlt: "Your photo" };
  const verifyButton = { label: "Verify my photo", url: appUrl("/dashboard/user-profile") };

  switch (request.type) {
    case "chat_invite": {
      const deadline = (request.cycle ?? nowMs) + 48 * HOUR_MS;
      const opener = request.credit_held
        ? `${name} used a credit to start a chat with you on Whossy.`
        : `${name} started a chat with you on Whossy.`;
      return {
        subject: `${name} started a chat with you`,
        heading: `${name} wants to chat`,
        paragraphs: [
          opener,
          `Replying is free for the next ${hoursLeft(deadline, nowMs)} hours.${CREDIT_REPLY_COST(name, me)}`,
        ],
        photo,
        photoAlt: name,
        button: chatButton("Reply now"),
      };
    }
    case "chat_expiring": {
      const deadline = (request.cycle ?? nowMs) + 48 * HOUR_MS;
      const left = hoursLeft(deadline, nowMs);
      return {
        subject: `${left} hours left to reply to ${name} for free`,
        heading: "Your free reply window is closing",
        paragraphs: [
          `${name} is still waiting to hear from you.`,
          `You have about ${left} hours left to reply for free.${CREDIT_REPLY_COST(name, me)}`,
        ],
        photo,
        photoAlt: name,
        button: chatButton("Reply now"),
      };
    }
    case "chat_connected": {
      const expiresMs = millis(chat?.expiration_time) ?? (request.cycle ?? nowMs) + 48 * HOUR_MS;
      return {
        subject: `${name} replied! Your chat is live`,
        heading: "You're connected",
        paragraphs: [
          request.credit_held
            ? `${name} replied to your message, so your credit has been used and your 48 hour chat has started.`
            : `${name} replied to your message, and your 48 hour chat has started.`,
          `You can both chat freely for the next ${hoursLeft(expiresMs, nowMs)} hours. Don't keep ${name} waiting.`,
        ],
        photo,
        photoAlt: name,
        button: chatButton("Open chat"),
      };
    }
    case "chat_window_ending": {
      const left = hoursLeft(request.cycle ?? nowMs, nowMs);
      return {
        subject: `About ${left} hours left in your chat with ${name}`,
        heading: "Your chat closes soon",
        paragraphs: [
          `Your 48 hour chat with ${name} closes in about ${left} hours, so make the most of it.`,
          me.is_premium === true
            ? `When it closes, you can start it again for free with Premium.`
            : `When it closes, starting it again costs 1 credit.`,
        ],
        photo,
        photoAlt: name,
        button: chatButton("Keep chatting"),
      };
    }
    case "credit_refunded":
      return {
        subject: "Your credit is back",
        heading: "We've returned your credit",
        paragraphs: [
          `${name} didn't reply within 48 hours, so the credit you used to start that chat is back in your balance. You weren't charged.`,
          "Why not use it to start a chat with someone new?",
        ],
        button: { label: "Find someone new", url: appUrl("/dashboard/explore") },
      };
    case "missed_connection":
      return {
        subject: `You missed ${name}'s message`,
        heading: `${name} reached out to you`,
        paragraphs: [
          `${name} started a chat with you, but the 48 hours to reply for free have ended.`,
          me.is_premium === true
            ? `With Premium you can still message ${name} for free.`
            : `You can still message ${name} for 1 credit.`,
        ],
        photo,
        photoAlt: name,
        button: chatButton(`Message ${name}`),
      };
    case "new_match":
      return {
        subject: `It's a match! You and ${name} like each other`,
        heading: "It's a match!",
        paragraphs: [`You and ${name} liked each other on Whossy.`, "Say hi before the moment passes."],
        photo,
        photoAlt: name,
        button: { label: "Say hi", url: appUrl("/dashboard/matches") },
      };
    case "likes_digest": {
      const n = Math.max(1, request.like_count ?? 1);
      return {
        subject: n === 1 ? "Someone liked you this week" : `${n} people liked you this week`,
        heading: n === 1 ? "You got a new like" : `You got ${n} new likes`,
        paragraphs: [
          n === 1
            ? "Someone liked your profile on Whossy this week."
            : `${n} people liked your profile on Whossy this week.`,
          "Open Whossy to see who's interested.",
        ],
        button: { label: "See your likes", url: appUrl("/dashboard/matches") },
      };
    }
    case "verify_reminder": {
      const declined = verificationState(me) === "rejected";
      const ownName = typeof me.first_name === "string" ? headerSafe(me.first_name, 40) : "";
      const welcome = ownName ? `Welcome to Whossy, ${ownName}!` : "Welcome to Whossy!";
      if (request.step === 2) {
        return {
          subject: "Your Whossy profile is waiting",
          heading: "Nobody can hear from you yet",
          paragraphs: [
            declined
              ? "Your last selfie wasn't approved, so you still can't like or message anyone on Whossy."
              : "Your photo isn't verified yet, so you can't like or message anyone on Whossy.",
            "Take a quick selfie to verify your photo and start connecting.",
          ],
          ...myPhoto,
          button: verifyButton,
        };
      }
      return {
        subject: "Verify your photo to start chatting",
        heading: "One quick step left",
        paragraphs: [
          declined
            ? "Your last selfie wasn't approved, so you can't like or message people yet."
            : `${welcome} Before you can like and message people, we need to check that your photos are really you.`,
          declined ? "Take a new selfie to try again." : "It only takes a quick selfie.",
        ],
        ...myPhoto,
        button: verifyButton,
      };
    }
    case "verification_approved":
      return {
        subject: "You're verified!",
        heading: "You're verified",
        paragraphs: ["Your selfie has been approved.", "You can now like and message people on Whossy."],
        ...myPhoto,
        button: { label: "Start exploring", url: appUrl("/dashboard/explore") },
      };
    case "verification_rejected": {
      const fv = me.face_verification as Data | undefined;
      const raw = typeof fv?.rejection_reason === "string" ? fv.rejection_reason.trim().slice(0, 300) : "";
      const reason = raw.replace(/[.!\s]+$/, "");
      return {
        subject: "Your selfie wasn't approved",
        heading: "Let's try that again",
        paragraphs: [
          reason ? `Your selfie wasn't approved. The reviewer said: "${reason}".` : "Your selfie wasn't approved.",
          "Take a new selfie to try again. Until then, you can't like or message people on Whossy.",
        ],
        ...myPhoto,
        button: { label: "Try again", url: appUrl("/dashboard/user-profile") },
      };
    }
    case "reverify_required": {
      const by = dayAndMonth(request.cycle ?? nowMs);
      return {
        subject: `Verify your photo by ${by}`,
        heading: "Please verify your photo",
        paragraphs: [
          `To keep liking and messaging on Whossy, take a quick selfie by ${by}.`,
          "We ask every member to verify, so everyone knows the people they meet are real.",
        ],
        ...myPhoto,
        button: verifyButton,
      };
    }
    case "reverify_expired":
      return {
        subject: "Verify your photo to keep chatting",
        heading: "Verification needed",
        paragraphs: [
          "The date to verify your photo has passed, so you can't like or message people for now.",
          "Take a quick selfie to get going again.",
        ],
        ...myPhoto,
        button: verifyButton,
      };
  }
}

/** Plain text and HTML for an email, with the unsubscribe footer. */
export function renderEmail(content: EmailContent, unsubscribe: string): { text: string; html: string } {
  const footer =
    "You're getting this because you have a Whossy account. You can turn these emails off in Settings, or with this link:";

  const text = [
    content.heading,
    "",
    ...content.paragraphs.flatMap((p) => [p, ""]),
    `${content.button.label}: ${content.button.url}`,
    "",
    "--",
    footer,
    unsubscribe,
  ].join("\n");

  const photo = content.photo
    ? `<tr><td align="center" style="padding:0 0 20px"><img src="${escapeHtml(content.photo)}" alt="${escapeHtml(
        content.photoAlt ?? ""
      )}" width="120" height="120" style="display:block;width:120px;height:120px;border-radius:60px;object-fit:cover;border:0"></td></tr>`
    : "";
  const paragraphs = content.paragraphs
    .map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:#3C3C43">${escapeHtml(p)}</p>`)
    .join("");

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(
    content.subject
  )}</title></head>
<body style="margin:0;padding:0;background:#F6F6F6">
<span style="display:none;max-height:0;overflow:hidden">${escapeHtml(content.paragraphs[0] ?? "")}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F6F6"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border-radius:16px;font-family:Arial,Helvetica,sans-serif">
<tr><td align="center" style="padding:28px 24px 8px;font-size:26px;font-weight:bold;color:#F0174B;letter-spacing:0.5px"><img src="cid:${LOGO_CONTENT_ID}" alt="Whossy" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" style="display:block;margin:0 auto;width:${LOGO_WIDTH}px;height:${LOGO_HEIGHT}px;border:0;outline:none;text-decoration:none;font-size:26px;font-weight:bold;color:#F0174B"></td></tr>
<tr><td style="padding:16px 28px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${photo}
<tr><td align="center" style="padding:0 0 16px;font-size:22px;font-weight:bold;color:#111111">${escapeHtml(content.heading)}</td></tr>
<tr><td align="center">${paragraphs}</td></tr>
<tr><td align="center" style="padding:10px 0 28px"><a href="${escapeHtml(
    content.button.url
  )}" style="display:inline-block;background:#F0174B;background-image:linear-gradient(to bottom,#FF5C00,#F0174B);color:#FFFFFF;text-decoration:none;font-size:16px;font-weight:bold;padding:14px 32px;border-radius:999px">${escapeHtml(
    content.button.label
  )}</a></td></tr>
</table></td></tr>
</table>
<p style="max-width:480px;margin:16px auto 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#8A8A8E;text-align:center">${escapeHtml(
    "You're getting this because you have a Whossy account. You can turn these emails off in Settings, or "
  )}<a href="${escapeHtml(unsubscribe)}" style="color:#8A8A8E">unsubscribe here</a>.</p>
</td></tr></table>
</body></html>`;

  return { text, html };
}

// ---- deciding whether an email still makes sense ------------------------------------

type Prepared = { skip: string } | { content: EmailContent; to: string };

async function prepare(request: EmailRequest, createdMs: number, deps: DeliverDeps, nowMs: number): Promise<Prepared> {
  if (nowMs - createdMs > MAX_AGE_MS[request.type]) return { skip: "stale" };

  const meSnap = await db().collection("users").doc(request.uid).get();
  const me = meSnap.data();
  if (!me) return { skip: "no_account" };
  if (me.is_banned === true) return { skip: "banned" };
  if (!wantsEmails(me)) return { skip: "opted_out" };

  let other: Data | undefined;
  if (request.other_uid) {
    other = (await db().collection("users").doc(request.other_uid).get()).data();
    if (!other) return { skip: "other_gone" };
    if (other.is_banned === true) return { skip: "other_banned" };
    if (blocks(me, request.other_uid) || blocks(other, request.uid)) return { skip: "blocked" };
  }

  let chat: Data | undefined;
  if (request.chat_id) {
    chat = (await db().collection("chats").doc(request.chat_id).get()).data() ?? {};
    const status = chat.credit_status;
    switch (request.type) {
      case "chat_invite":
      case "chat_expiring":
        if (status !== "pending" || millis(chat.hold_placed_at) !== request.cycle || chat.initiator_id !== request.other_uid) {
          return { skip: "already_answered" };
        }
        break;
      case "chat_connected": {
        const expires = millis(chat.expiration_time);
        if (status !== "connected" || millis(chat.connected_at) !== request.cycle || expires === null || expires <= nowMs) {
          return { skip: "window_changed" };
        }
        break;
      }
      case "chat_window_ending":
        if (status !== "connected" || millis(chat.expiration_time) !== request.cycle || (request.cycle ?? 0) <= nowMs + HOUR_MS / 2) {
          return { skip: "window_changed" };
        }
        break;
      case "missed_connection":
        // They have since started a chat themselves, or replied: nothing missed.
        if (status === "pending" || status === "connected") return { skip: "chat_moved_on" };
        break;
      default:
        break;
    }
  }

  const verification = verificationState(me);
  switch (request.type) {
    case "verify_reminder":
      if (me.has_completed_onboarding !== true || !needsVerification(me)) return { skip: "verified_or_pending" };
      break;
    case "verification_approved":
      if (verification !== "approved") return { skip: "decision_changed" };
      break;
    case "verification_rejected":
      if (verification !== "rejected") return { skip: "decision_changed" };
      break;
    case "reverify_required":
      // The deadline was moved or lifted, or a selfie is already in.
      if (millis(me.reverify_by) !== request.cycle || (request.cycle ?? 0) <= nowMs || verification === "pending") {
        return { skip: "deadline_changed" };
      }
      break;
    case "reverify_expired":
      if (!needsVerification(me)) return { skip: "verified_or_pending" };
      break;
    default:
      break;
  }

  if (request.type === "new_match" && request.match_id) {
    const match = await db().collection("matches").doc(request.match_id).get();
    if (!match.exists) return { skip: "unmatched" };
  }

  const to = await (deps.lookupEmail ?? defaultLookupEmail)(request.uid, me);
  if (!to || !PLAIN_ADDRESS.test(to)) return { skip: "no_email" };

  return { content: composeEmail({ request, me, other, chat, nowMs }), to };
}

// ---- sending ----------------------------------------------------------------------

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const controlRef = () => db().collection("emailControl").doc("mail");

/** Midnight UTC after `ms`, when Resend's daily allowance starts again. */
const nextUtcDay = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

async function pauseSending(untilMs: number, reason: string, now: Date): Promise<void> {
  await controlRef().set(
    { paused_until: Timestamp.fromMillis(untilMs), reason, at: Timestamp.fromDate(now) },
    { merge: true }
  );
}

/**
 * Sends one queued email if it is still wanted and the day has room. Safe to
 * call twice for the same email: only one call gets to send it.
 */
export async function deliverEmail(ref: DocumentReference, deps: DeliverDeps): Promise<DeliverResult> {
  const now = deps.now ?? new Date();
  const nowMs = now.getTime();

  const snap = await ref.get();
  const item = snap.data();
  if (!item || item.status !== "queued") return "not_queued";

  const paused = millis((await controlRef().get()).get("paused_until"));
  if (paused !== null && paused > nowMs) return "deferred";

  const request = item as EmailRequest;
  const createdMs = millis(item.created_at) ?? nowMs;
  const prepared = await prepare(request, createdMs, deps, nowMs);

  if ("skip" in prepared) {
    await ref.update({ status: "skipped", reason: prepared.skip, finished_at: Timestamp.fromDate(now) });
    return "skipped";
  }

  const statsRef = db().collection("emailStats").doc(dayKey(now));
  const limit = (item.priority as Priority) === "digest" ? DIGEST_DAILY_CAP : DAILY_EMAIL_CAP;
  const claim = await db().runTransaction(async (tx) => {
    const [fresh, stats] = await Promise.all([tx.get(ref), tx.get(statsRef)]);
    if (fresh.get("status") !== "queued") return "not_queued" as const;
    if (((stats.get("sent") as number | undefined) ?? 0) >= limit) return "deferred" as const;
    tx.set(statsRef, { sent: FieldValue.increment(1) }, { merge: true });
    tx.update(ref, { status: "sending", attempts: FieldValue.increment(1) });
    return "send" as const;
  });
  if (claim !== "send") return claim;

  try {
    const token = await unsubscribeToken(request.uid);
    const unsubscribe = unsubscribeUrl(request.uid, token);
    const { text, html } = renderEmail(prepared.content, unsubscribe);
    await deps.send({ id: ref.id, to: prepared.to, subject: prepared.content.subject, text, html, unsubscribeUrl: unsubscribe });
    await ref.update({ status: "sent", finished_at: Timestamp.fromDate(now) });
    return "sent";
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const kind = err instanceof MailError ? err.kind : "temporary";

    if (kind === "auth" || kind === "quota" || kind === "rate") {
      // Not this email's fault: it goes back in the queue without using up
      // one of its tries, and gives back its place in the day's budget.
      await ref.update({ status: "queued", attempts: FieldValue.increment(-1), error });
      await statsRef.set({ sent: FieldValue.increment(-1) }, { merge: true });
      if (kind === "auth") {
        logger.error("email: Resend refused the API key, pausing all email for an hour", { error });
        await pauseSending(nowMs + AUTH_FAILURE_PAUSE_MS, error, now);
      } else if (kind === "quota") {
        logger.error("email: the Resend plan's allowance is used up, pausing email until tomorrow (UTC)", { error });
        await pauseSending(nextUtcDay(nowMs), error, now);
      }
      return "deferred";
    }

    const attempts = ((item.attempts as number | undefined) ?? 0) + 1;
    const final = kind === "permanent" || attempts >= MAX_ATTEMPTS;
    logger.error("email: send failed", { id: ref.id, type: request.type, attempts, kind, error });
    await ref.update({ status: final ? "failed" : "queued", error, ...(final ? { finished_at: Timestamp.fromDate(now) } : {}) });
    return final ? "failed" : "retry";
  }
}

/**
 * Sends what is waiting in the queue: urgent emails first, oldest first,
 * until the day's budget is used. Returns how many were sent.
 */
export async function drainOutbox(deps: DeliverDeps, limit = 300): Promise<number> {
  const queued = await outbox().where("status", "==", "queued").limit(limit).get();
  const docs = queued.docs.sort((a, b) => {
    const pa = a.get("priority") === "digest" ? 1 : 0;
    const pb = b.get("priority") === "digest" ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return (millis(a.get("created_at")) ?? 0) - (millis(b.get("created_at")) ?? 0);
  });

  let sent = 0;
  let digestFull = false;
  for (const doc of docs) {
    const isDigest = doc.get("priority") === "digest";
    if (isDigest && digestFull) continue;
    const result = await deliverEmail(doc.ref, deps);
    if (result === "sent") sent++;
    if (result === "deferred") {
      // Urgent deferred means the day (or Resend) is full for
      // everyone; digest deferred only closes the digest's share.
      if (!isDigest) break;
      digestFull = true;
    }
  }
  return sent;
}

export function notificationsMailer(apiKey: string): Mailer {
  return (email) =>
    sendWithResend(apiKey, {
      from: `Whossy <${NOTIFICATIONS_EMAIL}>`,
      to: email.to,
      replyTo: SUPPORT_EMAIL,
      subject: email.subject,
      text: email.text,
      html: email.html,
      headers: {
        "List-Unsubscribe": `<${email.unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      attachments: [
        { filename: "whossy-logo.png", content: LOGO_PNG_BASE64, contentType: "image/png", contentId: LOGO_CONTENT_ID },
      ],
      idempotencyKey: `member-email/${email.id}`,
    });
}

/** The deployed mailer, or null while the secret is not set (the emulators),
 *  in which case emails simply wait in the queue. */
export function liveDeps(): DeliverDeps | null {
  const apiKey = RESEND_API_KEY.value();
  if (!apiKey) {
    logger.warn("email: RESEND_API_KEY is not set, emails stay queued");
    return null;
  }
  return { send: notificationsMailer(apiKey) };
}

/** Urgent emails go out the moment they are queued. */
export const sendQueuedEmail = onDocumentCreated(
  { document: "emailOutbox/{emailId}", secrets: [RESEND_API_KEY] },
  async (event) => {
    if (!event.data || event.data.get("priority") === "digest") return;
    const deps = liveDeps();
    if (!deps) return;
    await deliverEmail(event.data.ref, deps);
  }
);

// ---- unsubscribe link -----------------------------------------------------------

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Turns emails off for the member if the link's token is theirs. */
export async function unsubscribe(uid: string, token: string): Promise<boolean> {
  if (!uid || !token || uid.includes("/")) return false;
  const saved = (await db().collection("emailPrefs").doc(uid).get()).get("token");
  if (typeof saved !== "string" || !sameToken(saved, token)) return false;
  await db()
    .collection("users")
    .doc(uid)
    .update({ "user_settings.email_notifications": false })
    .catch(() => undefined); // account deleted since: nothing left to email
  await db().collection("emailPrefs").doc(uid).set({ unsubscribed_at: FieldValue.serverTimestamp() }, { merge: true });
  return true;
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(
    title
  )}</title></head><body style="margin:0;background:#F6F6F6;font-family:Arial,Helvetica,sans-serif"><div style="max-width:420px;margin:48px auto;background:#fff;border-radius:16px;padding:32px 24px;text-align:center"><div style="font-size:26px;font-weight:bold;color:#F0174B;margin-bottom:20px">Whossy</div><h1 style="font-size:20px;color:#111;margin:0 0 12px">${escapeHtml(
    title
  )}</h1>${body}</div></body></html>`;
}

const P = (s: string) => `<p style="font-size:15px;line-height:1.5;color:#3C3C43;margin:0 0 16px">${escapeHtml(s)}</p>`;

/**
 * The link at the bottom of every email. Opening it (GET) only asks; the
 * button (POST) turns emails off, so mail scanners that open links cannot
 * unsubscribe anyone. Mail apps' own one-click unsubscribe also POSTs here.
 */
export const emailPreferences = onRequest(async (req, res) => {
  const pick = (key: string) => {
    const fromQuery = req.query[key];
    if (typeof fromQuery === "string") return fromQuery;
    const fromBody = (req.body as Record<string, unknown> | undefined)?.[key];
    return typeof fromBody === "string" ? fromBody : "";
  };
  const uid = pick("u");
  const token = pick("t");
  res.set("Cache-Control", "no-store");

  if (req.method === "POST") {
    const ok = await unsubscribe(uid, token);
    res
      .status(ok ? 200 : 400)
      .send(
        ok
          ? page("You're unsubscribed", P("You won't get Whossy emails anymore. You can turn them back on any time in Settings in the app."))
          : page("This link doesn't work", P("Turn emails off in Settings in the Whossy app instead."))
      );
    return;
  }
  if (req.method !== "GET") {
    res.status(405).send("Method not allowed");
    return;
  }
  res.send(
    page(
      "Turn off Whossy emails?",
      P("You'll stop getting emails about chats, matches, likes and photo verification. Notifications in the app are not affected.") +
        `<form method="post" action="?u=${encodeURIComponent(uid)}&amp;t=${encodeURIComponent(
          token
        )}"><button type="submit" style="background:#F0174B;color:#fff;border:0;border-radius:999px;font-size:16px;font-weight:bold;padding:14px 32px;cursor:pointer">Turn off emails</button></form>`
    )
  );
});
