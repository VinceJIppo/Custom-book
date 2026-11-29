import crypto from "node:crypto";
import { getModeration } from "../providers/registry";
import { recordInlineSpend } from "../credits/spend";
import { BUSY_MESSAGE, inlineCallProblem, oneAtATime } from "../cost/inlineGuard";
import type { ModerationResult } from "../providers/moderation/types";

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

async function checkAndCharge(text: string, who: { userId: string; bookId?: string }): Promise<ModerationResult> {
  const res = await getModeration().check(text);
  if (res.usage && res.usage.costUsd > 0) await recordInlineSpend(who.userId, "moderation.check", res.usage, { bookId: who.bookId });
  return res;
}

/**
 * Moderation, with the cost of any model call recorded and charged to the user when known.
 * A paid check (the model, not the free word list) for an account goes through the account's
 * limits first (lib/cost/inlineGuard.ts). `limited` marks a refusal from those limits (not a
 * judgement on the words).
 */
export async function moderate(text: string, who?: { userId: string; bookId?: string }): Promise<ModerationResult & { limited?: boolean }> {
  const provider = getModeration();
  if (!who || !text.trim() || provider.name === "mock") {
    const r = await provider.check(text);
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
  remember(key, r);
  return r;
}

/**
 * A word check whose place in the account's limits was already taken (inlineCallProblem was
 * called first, and the caller holds oneAtATime). For checks that must not fail on a limit
 * after money was already spent, such as checking a theme the model has just drafted.
 */
export async function moderateReserved(text: string, who: { userId: string; bookId?: string }): Promise<ModerationResult> {
  const provider = getModeration();
  if (!text.trim() || provider.name === "mock") return provider.check(text);
  return checkAndCharge(text, who);
}
