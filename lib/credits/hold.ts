/**
 * Credits set aside for work already under way. Costs are charged when each job finishes, so
 * without a hold several books could start on the same balance and run far past it. The
 * credit check, the daily cap and the site's free budget all count what's held.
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
 * What each account's unfinished work may still cost (only accounts with work under way appear):
 * - a book still being built (no cover yet, or story pages waiting for pictures) holds the rest
 *   of its estimate, and at least the price of its queued and running jobs;
 * - a finished book sent back for a redraw, and work outside a book being made (a character
 *   drawing, a redraw), hold a high-side figure per queued or running job.
 */
export async function heldByUser(userIds?: string[]): Promise<Map<string, number>> {
  const scope = userIds ? { userId: { in: userIds } } : {};
  const [books, jobs] = await Promise.all([
    db.book.findMany({
      where: { ...scope, status: "generating" },
      select: { id: true, userId: true, estimatedCostUsd: true, coverImageKey: true, pages: { where: { kind: "story", imageStatus: { in: ["pending", "failed"] } }, select: { id: true }, take: 1 } },
    }),
    db.generationJob.findMany({ where: { ...scope, status: { in: ["queued", "running"] } }, select: { type: true, bookId: true, userId: true } }),
  ]);
  const held = new Map<string, number>();
  const add = (userId: string | null, usd: number) => {
    if (userId && usd > 0) held.set(userId, (held.get(userId) ?? 0) + usd);
  };
  const building = books.filter((b) => !b.coverImageKey || b.pages.length > 0);
  const buildingIds = new Set(building.map((b) => b.id));
  const activeByBook = new Map<string, number>();
  for (const j of jobs) {
    if (j.bookId && buildingIds.has(j.bookId)) activeByBook.set(j.bookId, (activeByBook.get(j.bookId) ?? 0) + jobEstimate(j.type));
    else add(j.userId, jobEstimate(j.type));
  }
  if (building.length) {
    const spent = await db.generationJob.groupBy({ by: ["bookId"], where: { bookId: { in: building.map((b) => b.id) } }, _sum: { costUsd: true } });
    for (const b of building) {
      const used = spent.find((s) => s.bookId === b.id)?._sum.costUsd ?? 0;
      add(b.userId, Math.max(0, (b.estimatedCostUsd ?? 0) - used, activeByBook.get(b.id) ?? 0));
    }
  }
  for (const [k, v] of held) held.set(k, Math.round(v * 1e4) / 1e4);
  return held;
}

/** What this account's unfinished work may still cost. */
export async function heldUsd(userId: string): Promise<number> {
  return (await heldByUser([userId])).get(userId) ?? 0;
}

/** What a book has cost so far (all its jobs, finished or not). */
export async function bookSpentSoFar(bookId: string): Promise<number> {
  return (await db.generationJob.aggregate({ where: { bookId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
}
