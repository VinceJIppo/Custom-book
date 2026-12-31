import crypto from "node:crypto";
import { getModeration } from "../providers/registry";
import { failedCallMessage, recordFailedInlineSpend, recordInlineSpend } from "../spending/spend";
import { BUSY_MESSAGE, inlineCallProblem, oneAtATime } from "../cost/inlineGuard";
import { ceilingFor, oneTryUsd, withCostCeiling } from "../cost/ceiling";
import { INPUT_TOKENS, MAX_TOKENS } from "../providers/anthropic/limits";
import { getConfig } from "../config";
import { errorMessage, log } from "../log";
import { whileVisitorWaits } from "../visitorWait";
import type { ModerationResult } from "../providers/moderation/types";
import { accountBlockOf, giveBackCheck, WORD_CHECKS_PAUSED } from "../ai/accountBlocked";

/** High-side cost of one paid word check. */
export const CHECK_USD = 0.02;

/** Recent results per account and text, so saving the same words again costs nothing. */
const recentResults = new Map<string, { at: number; result: ModerationResult }>();
const CACHE_MS = 24 * 3600_000;
const CACHE_MAX = 5000;

function cacheKey(userId: string, text: string) {
  return `${userId}:${crypto.createHash("sha256").update(text).digest("hex")}`;
}

function remember(key: string, result: ModerationResult) {
  if (recentResults.size >= CACHE_MAX) recentResults.delete(recentResults.keys().next().value!);
  recentResults.set(key, { at: Date.now(), result: { ok: result.ok, categories: result.categories, message: result.message } });
}

export const COULDNT_CHECK = "We couldn't check those words just now. Please try again in a minute.";

async function checkAndCharge(text: string, who: { userId: string; bookId?: string }): Promise<ModerationResult & { limited?: boolean }> {
  let res: ModerationResult;
  try {
    // At most COST_CEILING_FACTOR times a check's usual cost, and room for one full try more, before a new try (lib/cost/ceiling.ts).
    const oneTry = oneTryUsd(getConfig().VISION_MODEL, MAX_TOKENS.moderation, INPUT_TOKENS.moderation);
    // Every word check runs while someone waits on a save: the shorter time limits (lib/visitorWait.ts).
    res = await whileVisitorWaits(() => withCostCeiling("moderation.check", ceilingFor(CHECK_USD, oneTry), () => getModeration().check(text)));
  } catch (err) {
    if (accountBlockOf(err)) {
      // StoryStar's own AI account was refused (the key, credits, the spend limit): as with any failed
      // check, the words are refused for now (never let through unchecked) and not remembered, so the
      // next save checks them again. Calmly, with no "try again in a minute" (it won't help until it's
      // fixed, and the admins were told: lib/ai/accountBlocked.ts). Not charged (only an earlier try of
      // this check that got an answer was billed, and is), and the hour's limit gets the check back.
      await recordFailedInlineSpend(who.userId, "moderation.check", err, { bookId: who.bookId });
      await giveBackCheck("moderation.check", who.userId);
      log.warn("Word check paused: the AI service refused StoryStar's account; refusing the words for now", { reason: accountBlockOf(err)?.reason });
      return { ok: false, categories: [], message: WORD_CHECKS_PAUSED, limited: true };
    }
    // The failed check still cost money: charge it like any other.
    await recordFailedInlineSpend(who.userId, "moderation.check", err, { bookId: who.bookId });
    if ((err as { permanent?: boolean }).permanent) {
      // A final answer for these words (trying again gets the same): not allowed, remembered like any answer.
      log.info("Word check stopped for good; the words are refused", { err: errorMessage(err) });
      return { ok: false, categories: [], message: failedCallMessage(err, "Please rephrase so it suits a children's book.") };
    }
    // The service failed for a moment: the words are refused for now (never let through unchecked),
    // and this answer isn't remembered, so the next save checks them again.
    log.warn("Word check failed; refusing the words for now", { err: errorMessage(err) });
    return { ok: false, categories: [], message: COULDNT_CHECK, limited: true };
  }
  if (res.usage && res.usage.costUsd > 0) await recordInlineSpend(who.userId, "moderation.check", res.usage, { bookId: who.bookId });
  return res;
}

/**
 * Moderation, with the cost of any model call recorded and charged to the user when known.
 * A paid check (the model, not the free word list) for an account goes through the account's
 * limits first (lib/cost/inlineGuard.ts). `limited` marks a refusal from those limits, or a check
 * that failed for a moment (not a judgement on the words): it is never remembered.
 */
export async function moderate(text: string, who?: { userId: string; bookId?: string }): Promise<ModerationResult & { limited?: boolean }> {
  const provider = getModeration();
  if (!who || !text.trim() || provider.name === "mock") {
    const r = await whileVisitorWaits(() => provider.check(text));
    if (who && r.usage && r.usage.costUsd > 0) await recordInlineSpend(who.userId, "moderation.check", r.usage, { bookId: who.bookId });
    return r;
  }
  const key = cacheKey(who.userId, text);
  const cached = recentResults.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.result;
  const problem = await inlineCallProblem(who.userId, "moderation.check", CHECK_USD);
  if (problem) return { ok: false, categories: [], message: problem, limited: true };
  const r = await oneAtATime(who.userId, () => checkAndCharge(text, who));
  if (!r) return { ok: false, categories: [], message: BUSY_MESSAGE, limited: true };
  if (!r.limited) remember(key, r);
  return r;
}

/**
 * A word check whose place in the account's limits was already taken (inlineCallProblem was
 * called first, and the caller holds oneAtATime). For checks that must not fail on a limit
 * after money was already spent, such as checking a theme the model has just drafted.
 */
export async function moderateReserved(text: string, who: { userId: string; bookId?: string }): Promise<ModerationResult & { limited?: boolean }> {
  const provider = getModeration();
  if (!text.trim() || provider.name === "mock") return whileVisitorWaits(() => provider.check(text));
  return checkAndCharge(text, who);
}
