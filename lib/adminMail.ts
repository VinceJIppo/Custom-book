/**
 * Emails for the admins (ADMIN_EMAILS) that must not be lost or sent twice: the "accounts are
 * waiting" email, the spend alerts and the stopped-worker warning. Each one follows the same
 * steps. A short claim lets only one process send at a time, so the website and the worker (or
 * many sign-ups at once) can't each send their own copy, and one of them always gets it. Then
 * the email goes to every admin, and it is recorded as sent only once at least one address
 * accepted it, so a failed send is tried again on the next timer tick instead of being lost.
 */
import type { EmailMessage } from "./providers/email/types";
import { db } from "./db";
import { getEmailProvider } from "./providers/registry";
import { adminEmails } from "./admin";
import { errorMessage, log } from "./log";
import { IdempotencyKeyReusedError } from "./providers/types";
import { claim, recent, type RateKind } from "./rateLimit";
import { brandedHtml } from "./email/layout";

/** How long one sender holds its claim: shorter than the 5-minute timers, so the next tick can try again. */
export const SEND_CLAIM_MS = 4 * 60_000;

/**
 * Claims the right to send one admin email for a few minutes. Of callers that race for it,
 * exactly one gets it, so nobody (a burst of sign-ups included) can keep every sender out.
 */
export function claimAdminSend(kind: RateKind, key: string): Promise<boolean> {
  return claim(kind, `sending:${key}`, SEND_CLAIM_MS);
}

/**
 * Sends one email to each admin. An address that fails is logged and skipped. Returns how many
 * addresses accepted it: 0 when ADMIN_EMAILS is empty or every send failed.
 *
 * Each caller reuses an idempotency key only for another try of the same email to the same
 * address, though the numbers in it may have moved on since (a spend alert's total). So when the
 * email service answers that the key was already used for different content, an earlier try got
 * through even though it looked failed to us: that address counts as done, and the alert is not
 * tried again all day.
 */
export async function emailAdmins(build: (to: string) => Omit<EmailMessage, "to">, what: string, meta: Record<string, unknown> = {}): Promise<number> {
  let delivered = 0;
  for (const to of adminEmails()) {
    try {
      await getEmailProvider().send({ ...build(to), to });
      delivered++;
    } catch (err) {
      if (err instanceof IdempotencyKeyReusedError) {
        log.info(`${what} email already went out on an earlier try`, meta);
        delivered++;
        continue;
      }
      log.warn(`${what} email failed`, { ...meta, err: errorMessage(err) });
    }
  }
  return delivered;
}

/**
 * Sends one admin email at most once per `windowMs` for each `key`. It is recorded (a RateEvent
 * of `kind` with that key) only after at least one admin address accepted it, so until then each
 * call tries again. Returns whether it went out. With ADMIN_EMAILS empty it is only logged, once
 * per window, and not recorded, so it still goes out if ADMIN_EMAILS is set later.
 */
export async function emailAdminsOnce(opts: {
  kind: RateKind;
  key: string;
  windowMs: number;
  /** For the server log: what this is ("Admin alert"), a one-line summary and any details. */
  what: string;
  summary: string;
  meta?: Record<string, unknown>;
  build: (to: string) => Omit<EmailMessage, "to">;
}): Promise<boolean> {
  const { kind, key, windowMs, what, summary, meta = {}, build } = opts;
  if (await recent(kind, key, windowMs)) return false;
  if (!adminEmails().length) {
    if (await claim(kind, `logged:${key}`, windowMs)) log.warn(`${what} (ADMIN_EMAILS is empty, so no email): ${summary}`, meta);
    return false;
  }
  if (!(await claimAdminSend(kind, key))) return false;
  // Another process may have sent it just before this one claimed the send.
  if (await recent(kind, key, windowMs)) return false;
  if (!(await emailAdmins(build, what, meta))) {
    log.warn(`${what} not sent, trying again on the next check: ${summary}`, meta);
    return false;
  }
  await db.rateEvent.create({ data: { kind, key } });
  log.warn(`${what}: ${summary}`, meta);
  return true;
}

/**
 * Tells the admins (at most once a day) that the site's own settings stop orders or payments:
 * the printer or Stripe refused the keys, or live keys are set while ALLOW_LIVE_ORDERS is off.
 */
export async function alertSetupProblem(detail: string) {
  const day = new Date().toISOString().slice(0, 10);
  await emailAdminsOnce({
    kind: "admin.alert",
    key: `${day}:order-settings`,
    windowMs: 24 * 3600_000,
    what: "Admin alert",
    summary: "Orders are stopped by the site's settings",
    meta: { detail },
    build: (to) => ({
      subject: "[StoryStar] Orders are failing: check the printer and payment settings",
      text: `Customers can't see shipping prices, order books or buy credits until this is fixed.\n\n${detail}\n\nFix it in your hosting settings (Render, Environment), then try again.`,
      html: brandedHtml({
        eyebrow: "Admin alert",
        heading: "Orders are failing",
        lines: ["Customers can't see shipping prices, order books or buy credits until this is fixed.", { text: detail, strong: true }, "Fix it in your hosting settings (Render, Environment), then try again."],
      }),
      idempotencyKey: `alert-${day}-order-settings-${to}`,
    }),
  });
}
