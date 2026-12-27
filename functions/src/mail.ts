/**
 * Whossy Cloud Functions — sending email through Resend.
 *
 * Every email the functions send (member notifications, contact form
 * messages, new member alerts) goes through Resend's HTTPS API from the
 * verified sending domain updates.whossy.com. The API key is the
 * RESEND_API_KEY secret (a "sending access" key limited to that domain):
 *   firebase functions:secrets:set RESEND_API_KEY
 *
 * Replies still go to support@whossy.com (the cPanel mailbox), via Reply-To.
 *
 * Failures come back as a MailError whose `kind` says what to do next:
 *   auth       the key is wrong, revoked or not allowed for this domain:
 *              stop sending until someone fixes it
 *   quota      the plan's daily or monthly allowance is used up: wait
 *   rate       too many requests per second (already retried briefly here)
 *   permanent  Resend refused this particular email: do not retry it
 *   temporary  network trouble or a Resend server error: retry later
 */

import { defineSecret } from "firebase-functions/params";

export const RESEND_API_KEY = defineSecret("RESEND_API_KEY");

/** The domain verified in Resend. Every From address must be on it. */
export const SENDING_DOMAIN = "updates.whossy.com";

/**
 * Emails a day, per sender. Resend's free plan allows 100 a day in total
 * (3,000 a month), so these add up to just under that. On a paid plan
 * (no daily limit) raise them together.
 */
export const DAILY_BUDGET = {
  /** Member notifications, all types together. */
  members: 70,
  /** The weekly likes digest only sends while the day's member total is
   *  below this, so it always leaves room for the time-sensitive emails. */
  membersDigest: 40,
  /** New member alerts to support. */
  signups: 15,
  /** Contact form messages to support. The form is open to anyone. */
  contact: 10,
} as const;

export type MailErrorKind = "auth" | "quota" | "rate" | "permanent" | "temporary";

export class MailError extends Error {
  constructor(
    message: string,
    readonly kind: MailErrorKind,
    readonly status?: number
  ) {
    super(message);
    this.name = "MailError";
  }
}

export type MailMessage = {
  /** Display name and address, e.g. `Whossy <notifications@updates.whossy.com>`. */
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
  /** Files sent with the email. One with a contentId can be shown in the
   *  HTML as <img src="cid:<contentId>">. */
  attachments?: MailAttachment[];
  /**
   * Names this email for 24 hours: a retry with the same key is never
   * delivered twice. Use one key per email, e.g. `member-email/<outbox id>`.
   */
  idempotencyKey?: string;
};

export type MailAttachment = {
  filename: string;
  /** The file, Base64 encoded. */
  content: string;
  contentType?: string;
  contentId?: string;
};

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const API_URL = "https://api.resend.com/emails";
const REQUEST_TIMEOUT_MS = 20_000;
/** Extra tries, about a second apart, when Resend says "too many requests". */
const RATE_LIMIT_RETRIES = 2;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function classify(status: number, name: string): MailErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return /quota/i.test(name) ? "quota" : "rate";
  if (status === 409) return name === "concurrent_idempotent_requests" ? "temporary" : "permanent";
  if (status === 400 || status === 404 || status === 405 || status === 422) return "permanent";
  return "temporary";
}

/**
 * Sends one email. Resolves once Resend has accepted it; otherwise throws a
 * MailError. `fetchImpl` and `pause` are for tests.
 */
export async function sendWithResend(
  apiKey: string,
  message: MailMessage,
  fetchImpl: FetchLike = fetch,
  pause: (ms: number) => Promise<unknown> = sleep
): Promise<void> {
  const body = JSON.stringify({
    from: message.from,
    to: [message.to],
    ...(message.replyTo ? { reply_to: message.replyTo } : {}),
    subject: message.subject,
    text: message.text,
    html: message.html,
    ...(message.headers ? { headers: message.headers } : {}),
    ...(message.attachments?.length
      ? {
          attachments: message.attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            ...(a.contentType ? { content_type: a.contentType } : {}),
            ...(a.contentId ? { content_id: a.contentId } : {}),
          })),
        }
      : {}),
  });
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey.slice(0, 256) } : {}),
  };

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(API_URL, { method: "POST", headers, body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw new MailError(`Could not reach Resend: ${err instanceof Error ? err.message : String(err)}`, "temporary");
    }
    if (res.ok) return;

    const details = (await res.json().catch(() => ({}))) as { name?: unknown; message?: unknown };
    const name = typeof details.name === "string" ? details.name : "";
    const text = typeof details.message === "string" ? details.message : res.statusText;

    // A 409 "invalid_idempotent_request" means this key was already used with
    // a different payload (a reminder's wording can change between tries). It
    // most likely went out the first time, but that is not certain, so it is
    // reported as permanent: the email is marked failed, never sent twice.
    const kind = classify(res.status, name);
    if (kind === "rate" && attempt < RATE_LIMIT_RETRIES) {
      await pause(1100 * (attempt + 1));
      continue;
    }
    throw new MailError(`Resend ${res.status}${name ? ` ${name}` : ""}: ${text}`, kind, res.status);
  }
}
