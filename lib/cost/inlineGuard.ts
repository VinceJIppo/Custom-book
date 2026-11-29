/**
 * Guards for paid AI calls made outside the job queue (word checks and photo checks run while
 * the parent waits). Each is a small cost, but nothing else limited them: a script could call
 * them in a loop, even at a zero balance. Now each one needs:
 * - room in the account's hourly limit (counted before the call, so parallel requests can't all slip through),
 * - room under the account's daily cap and the site's budget for free accounts,
 * - for photo checks, credits to cover it,
 * - and only one such call per account at a time.
 * Admins are never limited.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { creditProblem } from "../credits";
import { hit, HOUR } from "../rateLimit";
import { dailyUsage } from "./usage";
import { freeBudgetProblem } from "./siteBudget";

const BUSY = "We're still checking your last change. Please wait a moment, then try again.";

/** Accounts with a paid inline call running in this server process right now. */
const running = new Set<string>();

/** Runs `fn` unless this account already has a paid inline call running; then returns null. */
export async function oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T | null> {
  if (running.has(userId)) return null;
  running.add(userId);
  try {
    return await fn();
  } finally {
    running.delete(userId);
  }
}

export const BUSY_MESSAGE = BUSY;

/**
 * Null when this account may make one more paid check of this kind now, else a friendly
 * message. `estimateUsd` is the check's high-side cost.
 */
export async function inlineCallProblem(userId: string, kind: "moderation.check" | "photo.check", estimateUsd: number): Promise<string | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  if (!user || isAdminEmail(user.email)) return null;
  const cfg = getConfig();
  const perHour = kind === "photo.check" ? cfg.PHOTO_CHECKS_PER_HOUR : cfg.MODERATION_CHECKS_PER_HOUR;
  if (!(await hit(kind, userId, perHour, HOUR))) {
    return kind === "photo.check" ? "You've checked a lot of photos in the last hour. Please wait a little, then try again." : "You've made a lot of changes in the last hour. Please wait a little, then try again.";
  }
  if ((await dailyUsage(userId)).costUsd + estimateUsd > cfg.DAILY_COST_CAP_USD) {
    return `You've reached today's generation budget of $${cfg.DAILY_COST_CAP_USD.toFixed(2)}. Please try again tomorrow.`;
  }
  // Photo checks need credits (the drawing that follows does too). Word checks don't, so a
  // parent at a zero balance can still edit names and notes; the limits above bound them.
  return kind === "photo.check" ? creditProblem(userId, estimateUsd) : freeBudgetProblem(user, estimateUsd);
}
