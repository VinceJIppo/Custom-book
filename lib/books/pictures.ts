import { underBudget } from "./pages";
import { LOCK_BUSY, SITE_BUSY, withMoneyLock, withSiteLock } from "../spending/lock";
import { bookSpentSoFar, jobEstimate } from "../spending/hold";
import { estimatePictures, pictureExtras } from "../cost/estimate";
import { getUpscaler, imageProviderChoice } from "../providers/registry";
import type { Book, Prisma } from "@prisma/client";
import { db } from "../db";
import { enqueue, enqueueMany } from "../jobs/queue";
import { PictureSpeedSchema, type PictureSpeed } from "../schemas/book";
import { plansAreStale } from "./review";
import { getConfig } from "../config";
import { plateOf, setOf } from "./set";
import { castSizeOf, queueWholeRedraw, wholeRedrawOf } from "./redraw";

/** The picture speed chosen for a book (older books, and anything unknown, read as "now"). */
export function pictureSpeedOf(book: Pick<Book, "options">): PictureSpeed {
  const parsed = PictureSpeedSchema.safeParse((book.options as { pictureSpeed?: unknown } | null)?.pictureSpeed);
  return parsed.success ? parsed.data : "now";
}

/** The cover, where pages go by their id. */
export const COVER_KEY = "cover";

/** The pictures of a book with a job waiting or running, by page id or "cover". */
export async function picturesUnderway(bookId: string, tx: Prisma.TransactionClient = db): Promise<Set<string>> {
  const jobs = await tx.generationJob.findMany({ where: { bookId, type: { in: ["page.illustrate", "page.edit", "book.cover"] }, status: { in: ["queued", "running"] } }, select: { type: true, pageId: true } });
  return new Set(jobs.flatMap((j) => (j.type === "book.cover" ? [COVER_KEY] : (j.pageId ?? []))));
}

/**
 * Queues the pictures for every story page still waiting for one, plus the cover.
 * "now" draws each picture as its own job; "overnight" sends them all to the
 * image service's batch queue in one go (about half price, ready within a day).
 * A book with a set first gets the drawings its pages copy (book.set, lib/books/references.ts), and that
 * job calls this again once they are settled.
 */
export async function queuePictures(book: Pick<Book, "id" | "userId" | "options" | "coverImageKey">, tx: Prisma.TransactionClient = db) {
  const pages = await tx.page.findMany({ where: { bookId: book.id, kind: "story", imageStatus: "pending" }, select: { id: true }, orderBy: { index: "asc" } });
  // Read the set fresh: callers may hold a copy of the book from before the plans were saved.
  const fresh = pages.length ? await tx.book.findUnique({ where: { id: book.id }, select: { outline: true, coverImageKey: true } }) : null;
  if (fresh && getConfig().SET_PICTURE && setOf(fresh) && !plateOf(fresh)) {
    const waiting = await tx.generationJob.count({ where: { bookId: book.id, type: "book.set", status: { in: ["queued", "running"] } } });
    // More tries than other jobs: each draws only what is left, and without them every page goes by the words.
    if (!waiting) await enqueue("book.set", {}, { userId: book.userId, bookId: book.id, maxAttempts: 6 }, tx);
    return { pages: pages.length, mode: pictureSpeedOf(book) };
  }
  // An admin's whole-book redraw (lib/books/redraw.ts): every page redrawn into its history and a new cover, always "now".
  if (fresh && wholeRedrawOf(fresh)?.pending) {
    await queueWholeRedraw({ id: book.id, userId: book.userId, coverImageKey: fresh.coverImageKey }, fresh.outline, pages.map((p) => p.id), tx);
    return { pages: pages.length, mode: "now" as const };
  }
  if (pictureSpeedOf(book) === "overnight") {
    await enqueue("book.batch", {}, { userId: book.userId, bookId: book.id }, tx);
    return { pages: pages.length, mode: "overnight" as const };
  }
  // A picture that already has a job waiting or running isn't queued twice.
  const busy = await picturesUnderway(book.id, tx);
  // One insert for the whole book, in page order and then the cover: this runs inside the approval's
  // save, which a busy database would otherwise hold open for one insert per page.
  await enqueueMany(
    [
      ...pages.filter((p) => !busy.has(p.id)).map((p) => ({ type: "page.illustrate" as const, payload: { pageId: p.id }, opts: { userId: book.userId, bookId: book.id, pageId: p.id } })),
      ...(book.coverImageKey || busy.has(COVER_KEY) ? [] : [{ type: "book.cover" as const, payload: {}, opts: { userId: book.userId, bookId: book.id } }]),
    ],
    tx,
  );
  return { pages: pages.length, mode: "now" as const };
}

export type ApproveResult = { ok: true; mode: PictureSpeed } | { ok: false; message: string };

/** The parent has read the story: start the pictures, at the speed they picked. */
export async function approveStory(userId: string, bookId: string, speed?: string): Promise<ApproveResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as ApproveResult, () => approveStoryLocked(userId, bookId, speed));
}

async function approveStoryLocked(userId: string, bookId: string, speed?: string): Promise<ApproveResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId } });
  if (!book) return { ok: false, message: "Book not found." };
  if (book.status !== "story_review") return { ok: false, message: "The pictures for this story have already been started." };
  const chosen = PictureSpeedSchema.safeParse(speed);
  // Room for everything the pictures may still cost: each one and its check, the usual redraws, the set
  // picture (drawn on its own before the pages, so at full price) and the look at the whole book. What the
  // offline checker does is free. Overnight is about half price for the pages and the cover.
  const storyPages = await db.page.count({ where: { bookId: book.id, kind: "story" } });
  const picturesUsd = estimatePictures({
    storyPages,
    imageProvider: imageProviderChoice(),
    upscaler: getUpscaler().name,
    ...pictureExtras(castSizeOf(book)),
    overnight: (chosen.success ? chosen.data : pictureSpeedOf(book)) === "overnight",
  });
  const options = { ...(book.options as object), ...(chosen.success ? { pictureSpeed: chosen.data } : {}) };
  // The budget check and the save that sets the pictures' money aside, together (see withSiteLock).
  return withSiteLock(async () => {
  const problem = await underBudget(userId, picturesUsd, book.id);
  if (problem) return { ok: false as const, message: /make for one family in a day/.test(problem) ? "Your story is saved. That's all the pictures we can paint for one family in a day, so please approve it again tomorrow." : problem };
  // What the book may still cost from here: what it has spent plus the pictures (the hold).
  const estimatedCostUsd = (await bookSpentSoFar(book.id)) + jobEstimate("book.artdirect") + picturesUsd;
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
  }, { busy: { ok: false as const, message: SITE_BUSY } });
}
