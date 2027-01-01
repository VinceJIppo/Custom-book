/**
 * Credits set aside for work already under way. Costs are charged when each job finishes, so
 * without a hold several books could start on the same balance and run far past it. The
 * credit check, the daily cap and the site's free budget all count what's held.
 */
import type { GenerationJob } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { getStoryProvider, imageProviderChoice } from "../providers/registry";
import { USUAL_REFERENCES, picturePrices } from "../cost/pictures";
import { BOOK_CHECK_USD, STORY_TOKEN_BUDGET, VISION_CHECK_USD, tokenCostUsd } from "../cost/prices";
import { crowdPasses, estimateBookCost, pictureExtras } from "../cost/estimate";
import { ceilingFor, oneTryUsd, storyTryUsd } from "../cost/ceiling";
import { INPUT_TOKENS, LARGEST_PAGES_CALL, MAX_TOKENS } from "../providers/anthropic/limits";
import { verseShape } from "../schemas/storyText";
import { DEFAULT_STORY_LENGTH, type ReadingLevel } from "../schemas/book";
import type { VoiceId } from "../schemas/voices";

/** A high-side figure for one job (a queued redraw, a retried step). */
export function jobEstimate(type: string): number {
  if (type === "book.outline" || type === "book.pages") return 1;
  if (type === "book.artdirect") return 0.25;
  // The first pages shown before buying: starting them sets all of it aside, the words and three pictures.
  if (type === "preview.words") return openingUsd() + 3 * jobEstimate("preview.picture");
  if (type === "preview.picture") return picturePrices(imageProviderChoice()).perIllustration;
  // The whole-book check: one careful look at every story page.
  if (type === "book.check") return BOOK_CHECK_USD.anthropic ?? 0.2;
  // The admin story maker: a first outline or a round of changes, the dearer of its steps (three ideas cost less).
  if (type === "story.draft") return 0.17;
  const price = picturePrices(imageProviderChoice());
  const check = VISION_CHECK_USD.anthropic ?? 0.03;
  if (type === "page.illustrate" || type === "page.edit" || type === "book.cover") return price.perIllustration + check;
  // The drawings the pages copy: a usual book's, each with its check, and some of them drawn twice.
  if (type === "book.set") return (price.perSet + check) * USUAL_REFERENCES * 1.5;
  // A character drawing, of a customer's people or of a sample book's made-up ones.
  if (type === "character.sheet" || type === "sample.make") return price.perSheetOption * 2;
  // One sample book read aloud, at 24 pages (lib/samples/reading.ts).
  if (type === "sample.voice") return 0.4;
  // Clearing up after a deleted account or book never costs anything.
  if (type === "account.sweep" || type === "book.sweep") return 0;
  return 0.05;
}

/** A high-side figure for writing a book's title, cover and first pages before it is bought (preview.words), with one more try. */
function openingUsd(): number {
  const b = STORY_TOKEN_BUDGET.opening;
  return tokenCostUsd(getConfig().STORY_MODEL, { inputTokens: b.input, outputTokens: b.output });
}

/** A high-side figure for drawing this many of a finished book's pictures again. `castSize` is how many people are in the book beside the hero. */
export function redrawsUsd(pictures: number, castSize: number): number {
  const { crowd, vision } = pictureExtras(castSize);
  return pictures * jobEstimate("page.illustrate") + (crowd ? crowdPasses(pictures, imageProviderChoice(), vision ?? "mock").usd : 0);
}

/**
 * A high-side figure for planning the pictures of a book of this many story pages (book.artdirect):
 * the larger of the job estimate and its token budget at STORY_MODEL prices. A cast past four people
 * (a grandparent's whole family) adds to it.
 */
export function artDirectionUsd(pages: number, castSize = 0): number {
  const b = STORY_TOKEN_BUDGET.artDirection;
  const extra = Math.max(0, castSize - 4);
  const art = tokenCostUsd(getConfig().STORY_MODEL, {
    inputTokens: b.base.input + b.perPage.input * pages + b.perExtraPerson.input * extra,
    outputTokens: b.base.output + b.perPage.output * pages + b.perExtraPerson.output * extra,
  });
  return Math.max(jobEstimate("book.artdirect"), art);
}

/**
 * The cost ceiling for one try of a story job (lib/cost/ceiling.ts): COST_CEILING_FACTOR times
 * its high-side figure, and never less than that figure plus one full try of the job's largest call
 * (so a cut-off answer still gets its usual retry). For a book's words and its picture plans, the
 * figure grows with the book: the larger of the job estimate and that part of the book estimate for
 * its page count; the words get half as much again for a rhyming book (it is written as prose, then
 * put into verse and checked again). The whole-book check's figure is priced at VISION_MODEL. Null for
 * jobs with no ceiling: pictures (MAX_DRAWS_PER_PICTURE caps them), and jobs that make no AI call.
 * Never throws: a lookup that fails means no ceiling.
 */
export async function jobCeilingUsd(job: Pick<GenerationJob, "type" | "bookId">): Promise<number | null> {
  try {
    if (job.type === "book.outline") return ceilingFor(jobEstimate(job.type), storyTryUsd(MAX_TOKENS.outline, INPUT_TOKENS.outline));
    if (job.type === "preview.words") return ceilingFor(openingUsd(), storyTryUsd(MAX_TOKENS.opening, INPUT_TOKENS.opening));
    if (job.type === "character.bible") return ceilingFor(jobEstimate(job.type), storyTryUsd(MAX_TOKENS.describeCharacter, INPUT_TOKENS.describeCharacter));
    // The whole-book check, for all its automatic tries together (about $0.52 at Sonnet prices).
    if (job.type === "book.check") return ceilingFor(jobEstimate(job.type), oneTryUsd(getConfig().VISION_MODEL, MAX_TOKENS.bookCheck, INPUT_TOKENS.bookCheck));
    // The admin story maker, for all of a step's automatic tries together. Admins have no other limit on what a step may cost.
    if (job.type === "story.draft") return ceilingFor(jobEstimate(job.type), storyTryUsd(MAX_TOKENS.planStory, INPUT_TOKENS.planStory));
    if (job.type !== "book.pages" && job.type !== "book.artdirect") return null;
    const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId }, select: { options: true, castSnapshot: true } }) : null;
    const castSize = Array.isArray(book?.castSnapshot) ? book.castSnapshot.length : 0;
    const o = (book?.options ?? {}) as { length?: number; voice?: VoiceId; readingLevel?: ReadingLevel };
    const pages = o.length ?? DEFAULT_STORY_LENGTH;
    const model = getConfig().STORY_MODEL;
    if (job.type === "book.artdirect") return ceilingFor(artDirectionUsd(pages, castSize), storyTryUsd(MAX_TOKENS.artDirection, INPUT_TOKENS.artDirection));
    const story = estimateBookCost({ storyPages: pages, storyProvider: getStoryProvider().name, storyModel: model, imageProvider: "mock", upscaler: "mock" }).lines[0]?.usd ?? 0;
    const rhymes = o.readingLevel && verseShape(o.voice, o.readingLevel) ? 1.5 : 1;
    // Without a story review, book.pages plans the pictures too: a big cast's plans add their part.
    const bigCast = artDirectionUsd(pages, castSize) - artDirectionUsd(pages);
    return ceilingFor(Math.max(jobEstimate(job.type), story) * rhymes + bigCast, storyTryUsd(LARGEST_PAGES_CALL, INPUT_TOKENS.pages));
  } catch {
    return null;
  }
}

/**
 * What each account's unfinished work may still cost (only accounts with work under way appear):
 * - a book still being built (no cover yet, or story pages waiting for pictures) holds the rest
 *   of its estimate, and at least the price of its queued and running jobs;
 * - a finished book sent back for a redraw, and work outside a book being made (a character
 *   drawing, a redraw), hold a high-side figure per queued or running job.
 * `previews: false` leaves out the first pages of books that aren't bought yet: they have their own limit.
 */
export async function heldByUser(userIds?: string[], { previews = true }: { previews?: boolean } = {}): Promise<Map<string, number>> {
  const scope = userIds ? { userId: { in: userIds } } : {};
  const [books, jobs] = await Promise.all([
    db.book.findMany({
      where: { ...scope, status: "generating" },
      select: { id: true, userId: true, estimatedCostUsd: true, coverImageKey: true, pages: { where: { kind: "story", imageStatus: { in: ["pending", "failed"] } }, select: { id: true }, take: 1 } },
    }),
    db.generationJob.findMany({ where: { ...scope, status: { in: ["queued", "running"] }, ...(previews ? {} : { NOT: { type: { startsWith: "preview." } } }) }, select: { type: true, bookId: true, userId: true } }),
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
export async function heldUsd(userId: string, opts?: { previews?: boolean }): Promise<number> {
  return (await heldByUser([userId], opts)).get(userId) ?? 0;
}

/** What a book has cost so far (all its jobs, finished or not). */
export async function bookSpentSoFar(bookId: string): Promise<number> {
  return (await db.generationJob.aggregate({ where: { bookId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
}
