/**
 * Credits set aside for work already under way. Costs are charged when each job finishes, so
 * without a hold several books could start on the same balance and run far past it. The
 * credit check and the daily cap both count what's held.
 */
import { db } from "../db";
import { imageProviderChoice } from "../providers/registry";
import { IMAGE_PRICES, PLANNING_IMAGE_PRICE, VISION_CHECK_USD } from "../cost/prices";

/** A high-side figure for one job (a queued redraw, a retried step). */
export function jobEstimate(type: string): number {
  if (type === "book.outline" || type === "book.pages") return 1;
  if (type === "book.artdirect") return 0.25;
  const pic = (IMAGE_PRICES[imageProviderChoice()] ?? PLANNING_IMAGE_PRICE).perIllustration + (VISION_CHECK_USD.anthropic ?? 0.02);
  if (type === "page.illustrate" || type === "page.edit" || type === "book.cover") return pic;
  if (type === "character.sheet") return (IMAGE_PRICES[imageProviderChoice()] ?? PLANNING_IMAGE_PRICE).perSheetOption * 2;
  return 0.05;
}

/**
 * What this account's unfinished work may still cost: for each book being made, its estimate
 * less what it has spent; for other queued or running jobs (a redraw, a character drawing), a
 * high-side figure each.
 */
export async function heldUsd(userId: string): Promise<number> {
  const [books, jobs] = await Promise.all([
    db.book.findMany({ where: { userId, status: "generating" }, select: { id: true, estimatedCostUsd: true } }),
    db.generationJob.findMany({ where: { userId, status: { in: ["queued", "running"] } }, select: { type: true, bookId: true } }),
  ]);
  let held = 0;
  if (books.length) {
    const spent = await db.generationJob.groupBy({ by: ["bookId"], where: { bookId: { in: books.map((b) => b.id) } }, _sum: { costUsd: true } });
    for (const b of books) {
      const used = spent.find((s) => s.bookId === b.id)?._sum.costUsd ?? 0;
      held += Math.max(0, (b.estimatedCostUsd ?? 0) - used);
    }
  }
  const making = new Set(books.map((b) => b.id));
  for (const j of jobs) if (!j.bookId || !making.has(j.bookId)) held += jobEstimate(j.type);
  return Math.round(held * 1e4) / 1e4;
}
