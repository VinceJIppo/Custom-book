import { underBudget } from "./pages";
import { LOCK_BUSY, withMoneyLock, withSiteLock } from "../credits/lock";
import { bookSpentSoFar, jobEstimate } from "../credits/hold";
import { IMAGE_PRICES, PLANNING_IMAGE_PRICE } from "../cost/prices";
import { imageProviderChoice } from "../providers/registry";
import type { Book, Prisma } from "@prisma/client";
import { db } from "../db";
import { enqueue } from "../jobs/queue";
import { PictureSpeedSchema, type PictureSpeed } from "../schemas/book";
import { plansAreStale } from "./review";
import { getConfig } from "../config";
import { plateOf, setOf } from "./set";

/** The picture speed chosen for a book (older books, and anything unknown, read as "now"). */
export function pictureSpeedOf(book: Pick<Book, "options">): PictureSpeed {
  const parsed = PictureSpeedSchema.safeParse((book.options as { pictureSpeed?: unknown } | null)?.pictureSpeed);
  return parsed.success ? parsed.data : "now";
}

/**
 * Queues the pictures for every story page still waiting for one, plus the cover.
 * "now" draws each picture as its own job; "overnight" sends them all to the
 * image service's batch queue in one go (about half price, ready within a day).
 * A book with a set but no set picture yet draws that first (book.set), and its job
 * calls this again once the set picture is saved (or given up on).
 */
export async function queuePictures(book: Pick<Book, "id" | "userId" | "options" | "coverImageKey">, tx: Prisma.TransactionClient = db) {
  const pages = await tx.page.findMany({ where: { bookId: book.id, kind: "story", imageStatus: "pending" }, select: { id: true }, orderBy: { index: "asc" } });
  if (pages.length && getConfig().SET_PICTURE) {
    // Read the set fresh: callers may hold a copy of the book from before the plans were saved.
    const fresh = await tx.book.findUnique({ where: { id: book.id }, select: { outline: true } });
    if (fresh && setOf(fresh)?.platePlace && !plateOf(fresh)) {
      const waiting = await tx.generationJob.count({ where: { bookId: book.id, type: "book.set", status: { in: ["queued", "running"] } } });
      if (!waiting) await enqueue("book.set", {}, { userId: book.userId, bookId: book.id }, tx);
      return { pages: pages.length, mode: pictureSpeedOf(book) };
    }
  }
  if (pictureSpeedOf(book) === "overnight") {
    await enqueue("book.batch", {}, { userId: book.userId, bookId: book.id }, tx);
    return { pages: pages.length, mode: "overnight" as const };
  }
  // A page that already has a picture job waiting or running isn't queued twice.
  const busy = new Set((await tx.generationJob.findMany({ where: { bookId: book.id, type: { in: ["page.illustrate", "page.edit"] }, status: { in: ["queued", "running"] } }, select: { pageId: true } })).map((j) => j.pageId));
  for (const p of pages) if (!busy.has(p.id)) await enqueue("page.illustrate", { pageId: p.id }, { userId: book.userId, bookId: book.id, pageId: p.id }, tx);
  if (!book.coverImageKey) await enqueue("book.cover", {}, { userId: book.userId, bookId: book.id }, tx);
  return { pages: pages.length, mode: "now" as const };
}

export type ApproveResult = { ok: true; mode: PictureSpeed } | { ok: false; message: string };

/** The parent has read the story: start the pictures, at the speed they picked. */
export async function approveStory(userId: string, bookId: string, speed?: string): Promise<ApproveResult> {
  // One money decision at a time for this account (lib/credits/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as ApproveResult, () => approveStoryLocked(userId, bookId, speed));
}

async function approveStoryLocked(userId: string, bookId: string, speed?: string): Promise<ApproveResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId } });
  if (!book) return { ok: false, message: "Book not found." };
  if (book.status !== "story_review") return { ok: false, message: "The pictures for this story have already been started." };
  const chosen = PictureSpeedSchema.safeParse(speed);
  // Enough credits for the pictures (overnight is about half price).
  const pictures = (await db.page.count({ where: { bookId: book.id, kind: "story" } })) + 1;
  const each = (IMAGE_PRICES[imageProviderChoice()] ?? PLANNING_IMAGE_PRICE).perIllustration;
  const pictureStage = pictures * each * ((chosen.success ? chosen.data : pictureSpeedOf(book)) === "overnight" ? 0.5 : 1);
  // The set picture is drawn on its own before the pages (never in the overnight batch), so at full price.
  const setStage = getConfig().SET_PICTURE ? jobEstimate("book.set") : 0;
  const options = { ...(book.options as object), ...(chosen.success ? { pictureSpeed: chosen.data } : {}) };
  // The budget check and the save that sets the pictures' money aside, together (see withSiteLock).
  return withSiteLock(async () => {
  const credit = await underBudget(userId, pictureStage + setStage);
  if (credit) return { ok: false as const, message: /today's generation budget/.test(credit) ? `Your story is saved. ${credit.replace("That would", "Its pictures would")} Please approve it again tomorrow, or once your other books finish.` : credit };
  // What the book may still cost from here: what it has spent plus the pictures (the hold).
  const estimatedCostUsd = (await bookSpentSoFar(book.id)) + jobEstimate("book.artdirect") + pictureStage + setStage;
  return db.$transaction(async (tx) => {
    // Only one approval wins, even if the button is pressed twice.
    const claimed = await tx.book.updateMany({
      where: { id: book.id, status: "story_review" },
      data: { status: "generating", options: options as Prisma.InputJsonValue, estimatedCostUsd },
    });
    if (claimed.count !== 1) return { ok: false as const, message: "The pictures for this story have already been started." };
    const mode = chosen.success ? chosen.data : pictureSpeedOf(book);
    // Words changed since the picture plans were made: refresh the plans first (that job starts the pictures).
    const pages = await tx.page.findMany({ where: { bookId: book.id }, select: { storyNumber: true, text: true, kind: true, scene: true } });
    if (plansAreStale(book, pages)) {
      await enqueue("book.artdirect", {}, { userId: book.userId, bookId: book.id }, tx);
      return { ok: true as const, mode };
    }
    const queued = await queuePictures({ ...book, options: options as Prisma.JsonValue }, tx);
    return { ok: true as const, mode: queued.mode };
  });
  });
}
