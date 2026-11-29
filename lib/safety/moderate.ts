import { getModeration } from "../providers/registry";
import { recordInlineSpend } from "../credits/spend";
import { BUSY_MESSAGE, inlineCallProblem, oneAtATime } from "../cost/inlineGuard";
import type { ModerationResult } from "../providers/moderation/types";

/** High-side cost of one paid word check. */
const CHECK_USD = 0.02;

/**
 * Moderation, with the cost of any model call recorded and charged to the user when known.
 * A paid check (the model, not the free word list) for an account goes through the account's
 * limits first (lib/cost/inlineGuard.ts).
 */
export async function moderate(text: string, who?: { userId: string; bookId?: string }): Promise<ModerationResult> {
  const provider = getModeration();
  if (!who || !text.trim() || provider.name === "mock") {
    const r = await provider.check(text);
    if (who && r.usage && r.usage.costUsd > 0) await recordInlineSpend(who.userId, "moderation.check", r.usage, { bookId: who.bookId });
    return r;
  }
  const problem = await inlineCallProblem(who.userId, "moderation.check", CHECK_USD);
  if (problem) return { ok: false, categories: [], message: problem };
  const r = await oneAtATime(who.userId, async () => {
    const res = await provider.check(text);
    if (res.usage && res.usage.costUsd > 0) await recordInlineSpend(who.userId, "moderation.check", res.usage, { bookId: who.bookId });
    return res;
  });
  return r ?? { ok: false, categories: [], message: BUSY_MESSAGE };
}
