import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { costOf, type Usage } from "../providers/types";
import { errorMessage, log } from "../log";
import { chargeUsage } from "./index";
import { accountBlockOf, AI_PAUSED } from "../ai/accountBlocked";

/**
 * Records an API call made outside the job queue (moderation, photo checks,
 * text rewrites, theme drafts) as a finished job row, so it shows in cost
 * reports, and charges it to the user's credits.
 */
export async function recordInlineSpend(
  userId: string,
  type: string,
  usage: Usage,
  opts: { bookId?: string; pageId?: string; payload?: Prisma.InputJsonValue } = {},
  tx?: Prisma.TransactionClient,
) {
  const run = async (t: Prisma.TransactionClient) => {
    const job = await t.generationJob.create({
      data: {
        type,
        status: "succeeded",
        payload: opts.payload ?? {},
        userId,
        bookId: opts.bookId,
        pageId: opts.pageId,
        attempts: 1,
        provider: usage.provider,
        costUsd: usage.costUsd,
        usage: usage as unknown as Prisma.InputJsonValue,
        finishedAt: new Date(),
      },
    });
    await chargeUsage(userId, usage.costUsd, { bookId: opts.bookId, jobId: job.id, note: type }, t);
    return job;
  };
  return tx ? run(tx) : db.$transaction(run);
}

/**
 * Charges what a failed inline call still cost (the AI service bills failed tries too), like any
 * other inline call: the spend log, credits, the daily cap and the cost reports all see it. The
 * row's payload says it failed (`failed`). Does nothing when the error carries no cost, and never throws: if the
 * book or page is gone, it is recorded without them, and as a last resort only charged.
 */
export async function recordFailedInlineSpend(
  userId: string,
  type: string,
  err: unknown,
  opts: { bookId?: string; pageId?: string; payload?: Record<string, unknown> } = {},
) {
  const usage = costOf(err);
  if (!usage) return;
  const payload = { ...(opts.payload ?? {}), failed: errorMessage(err).slice(0, 200) } as Prisma.InputJsonValue;
  try {
    await recordInlineSpend(userId, type, usage, { bookId: opts.bookId, pageId: opts.pageId, payload });
    return;
  } catch (first) {
    if (opts.bookId || opts.pageId) {
      try {
        await recordInlineSpend(userId, type, usage, { payload });
        return;
      } catch {
        // Below.
      }
    }
    log.warn("Couldn't record a failed call; charging it only", { type, err: errorMessage(first) });
  }
  try {
    await chargeUsage(userId, usage.costUsd, { bookId: opts.bookId, note: `${type} (failed)` });
  } catch (last) {
    log.error("Couldn't charge a failed call", { userId, type, costUsd: usage.costUsd, err: errorMessage(last) });
  }
}

/**
 * The message for a parent after an AI call they waited on failed. Errors whose message is
 * written for parents (a refusal, the cost ceiling) are shown as they are; the AI service refusing
 * StoryStar's own account gets the calm "paused on our side" note (lib/ai/accountBlocked.ts), never
 * a hint to word it differently; anything else gets `fallback`, so no provider detail reaches the page.
 */
export function failedCallMessage(err: unknown, fallback: string): string {
  if (accountBlockOf(err)) return AI_PAUSED;
  return (err as { forParents?: boolean } | null)?.forParents && err instanceof Error ? err.message : fallback;
}
