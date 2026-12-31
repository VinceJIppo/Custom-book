/**
 * Guards for paid AI calls made outside the job queue (word checks and photo checks run while
 * the parent waits). Each is a small cost, but nothing else limited them: a script could call
 * them in a loop, for free. Now each one needs:
 * - room in the account's hourly limit (counted before the call, so parallel requests can't all slip through),
 * - room under the account's daily cap,
 * - for photo checks, room in the free allowance of an account that hasn't bought anything (and in the site's free budget),
 * - for word checks, room in that allowance, or else one of a few more checks a day, so a parent
 *   who used it up can still fix a name or a note (word checks never wait for the site's free budget:
 *   editing what you've made is never paused),
 * - and only one such call per account at a time.
 * Admins and the sample books are never limited.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { isHouseAccount } from "../samples/account";
import { freeAllowanceLeft, spendProblem } from "../spending";
import { hit, DAY, HOUR } from "../rateLimit";
import { dailyUsage } from "./usage";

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

/** True while this account has a paid inline call running in this process (oneAtATime would return null). Reads only. */
export function isRunning(userId: string): boolean {
  return running.has(userId);
}

export type InlineRefusal = { reason: "hourly" | "daily" | "allowance" | "unfunded"; message: string };

/** Exactly what inlineCallProblem decides, with why: hourly limit, daily cap, free allowance (photo checks) or the unfunded word-check allowance. */
export async function inlineCallRefusal(userId: string, kind: "moderation.check" | "photo.check", estimateUsd: number): Promise<InlineRefusal | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  if (!user || isHouseAccount(user.email)) return null;
  const cfg = getConfig();
  const words = kind === "moderation.check";
  if (!(await hit(kind, userId, words ? cfg.MODERATION_CHECKS_PER_HOUR : cfg.PHOTO_CHECKS_PER_HOUR, HOUR))) {
    return {
      reason: "hourly",
      message: words ? "You've made a lot of changes in the last hour. Please wait a little, then try again." : "You've checked a lot of photos in the last hour. Please wait a little, then try again.",
    };
  }
  if ((await dailyUsage(userId)).costUsd + estimateUsd > cfg.DAILY_COST_CAP_USD) {
    return {
      reason: "daily",
      message: words ? "You've made a lot of changes today. Please try again tomorrow." : `That's more than we can make for one family in a day. Please try again tomorrow.`,
    };
  }
  if (!words) {
    const problem = await spendProblem(userId, estimateUsd);
    return problem ? { reason: "allowance", message: problem } : null;
  }
  // Word checks: once the free allowance is used up, a small daily number.
  const left = await freeAllowanceLeft(user);
  if (left !== null && left < estimateUsd && !(await hit("moderation.unfunded", userId, cfg.UNFUNDED_WORD_CHECKS_PER_DAY, DAY))) {
    return { reason: "unfunded", message: "You've made a lot of changes today. Please try again tomorrow." };
  }
  return null;
}

/**
 * Null when this account may make one more paid check of this kind now, else a friendly
 * message. `estimateUsd` is the check's high-side cost.
 */
export async function inlineCallProblem(userId: string, kind: "moderation.check" | "photo.check", estimateUsd: number): Promise<string | null> {
  return (await inlineCallRefusal(userId, kind, estimateUsd))?.message ?? null;
}
