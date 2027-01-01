/**
 * Admins only: redraw every picture of a finished book with the current picture rules (the set and
 * the drawings its pages copy, the scene-continuity plan, the land line and the look at the whole book).
 *
 * In order: the art director plans every picture again from the words as they are now
 * (book.artdirect with `whole`, which keeps each page's words, layout and text position and replaces
 * only the scenes, the set and the continuity plan); its places, clothes and made-up characters are
 * drawn anew (book.set); every story page is redrawn (page.illustrate with `redraw`, so its current picture goes into its history
 * and can be restored) and the cover too (book.cover with `redraw`), one job each and never
 * overnight; then the whole-book check runs like for a new book. Meanwhile the book is "generating":
 * it shows the normal picture progress, can't be ordered, and is ready again at the end. Print
 * files made before are stale afterwards (the book view's contentKey).
 */
import type { Book, Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isHouseAccount, isSamplesEmail } from "../samples/account";
import { enqueue, NOT_BOOK_JOBS } from "../jobs/queue";
import { LOCK_BUSY, SITE_BUSY, withMoneyLock, withSiteLock } from "../spending/lock";
import { artDirectionUsd, bookSpentSoFar } from "../spending/hold";
import { estimateWholeRedraw, pictureExtras, type CostEstimate } from "../cost/estimate";
import { freeBudgetProblem } from "../cost/siteBudget";
import { dailyUsage } from "../cost/usage";
import { getUpscaler, imageProviderChoice } from "../providers/registry";
import { OutlineSchema } from "../schemas/story";
import { dropReferences } from "./outfitDrawings";
import { underBudget } from "./pages";
import { referencesOf } from "./references";
import { newBookCheckKey } from "./state";

/**
 * The whole-book redraws on Book.outline: how many were started, when the last one was, whether its
 * pictures still wait to be queued, and (once they are) the cover it started with, so the book waits
 * for its new cover (lib/jobs/handlers/finalize.ts).
 */
export type WholeRedraw = { n: number; at: string; pending: boolean; oldCover?: string | null };

export type WholeRedrawResult = { ok: true; pictures: number; estimateUsd: number } | { ok: false; message: string };

export const ADMIN_ONLY = "Only admins can redraw a whole book.";
const ALREADY = "This book is already being redrawn, or was just redrawn. Refresh the page to see where it is.";

/** The book's whole-book redraw record, or null when it has never had one. */
export function wholeRedrawOf(book: Pick<Book, "outline">): WholeRedraw | null {
  const raw = (book.outline as { wholeRedraw?: unknown } | null)?.wholeRedraw as Partial<WholeRedraw> | null | undefined;
  if (!raw || typeof raw !== "object" || !Number.isInteger(raw.n)) return null;
  return { n: raw.n as number, at: typeof raw.at === "string" ? raw.at : "", pending: raw.pending === true };
}

/** How many people are in the book beside the hero. */
export const castSizeOf = (book: Pick<Book, "castSnapshot">) => (Array.isArray(book.castSnapshot) ? book.castSnapshot.length : 0);

/** What redrawing every picture of a book with this many story pages (and people beside the hero) may cost, with today's providers and settings. */
export function wholeRedrawEstimate(storyPages: number, castSize = 0): CostEstimate {
  return estimateWholeRedraw({
    storyPages,
    planningUsd: artDirectionUsd(storyPages, castSize),
    // Priced like every other money check (lib/spending/hold.ts jobEstimate).
    imageProvider: imageProviderChoice(),
    upscaler: getUpscaler().name,
    ...pictureExtras(castSize),
  });
}

/** Why this book can't be redrawn as a whole right now, or null when it can. Nothing here costs anything. */
export async function wholeRedrawBlocker(book: Pick<Book, "id" | "status">, tx: Prisma.TransactionClient = db): Promise<string | null> {
  if (book.status === "generating") return "This book is being made or redrawn right now. It can be redrawn again once it's ready.";
  if (book.status === "story_review") return "This book's pictures haven't been drawn yet.";
  if (book.status === "failed") return "This book didn't finish. Use Try again on the book's page first.";
  if (book.status !== "ready") return "Only a finished book can be redrawn.";
  const active = await tx.generationJob.count({ where: { bookId: book.id, status: { in: ["queued", "running"] }, type: { notIn: NOT_BOOK_JOBS } } });
  return active ? "A picture in this book is being drawn right now. Try again once it's done." : null;
}

/**
 * Starts a whole-book redraw (admins only: of their own book, or of a sample book, whose account nobody can
 * sign in to). `seen` is the number of whole redraws the page showed
 * (wholeRedrawOf(book)?.n ?? 0): a double click or a retried request carries a count that is no
 * longer the book's, so it starts nothing. Every money gate applies, with the whole redraw's estimate
 * checked up front and held while it runs.
 */
export async function redrawWholeBook(userId: string, bookId: string, seen: number): Promise<WholeRedrawResult> {
  // Refused before anything else happens, the money lock included.
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  if (!user || !isHouseAccount(user.email)) return { ok: false, message: ADMIN_ONLY };
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as WholeRedrawResult, () => redrawWholeBookLocked(user, bookId, seen));
}

async function redrawWholeBookLocked(user: { id: string; email: string }, bookId: string, seen: number): Promise<WholeRedrawResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId: user.id }, include: { pages: { where: { kind: "story" }, select: { id: true } } } });
  if (!book) return { ok: false, message: "Book not found." };
  const busy = await wholeRedrawBlocker(book);
  if (busy) return { ok: false, message: busy };
  if (!book.pages.length || !OutlineSchema.safeParse(book.outline).success) return { ok: false, message: "This book has no story plan to draw from, so it can't be redrawn." };
  // The page shows how many whole redraws the book has had: a repeated request carries the old count.
  if (seen !== (wholeRedrawOf(book)?.n ?? 0)) return { ok: false, message: ALREADY };

  const estimate = wholeRedrawEstimate(book.pages.length, castSizeOf(book));
  const usd = estimate.totalUsd;
  // The usual checks: the book is bought, the free accounts' budget and the daily cap (admins pass all three).
  const budget = await underBudget(user.id, usd, book.id);
  if (budget) return { ok: false, message: budget };
  // Admins are charged but never held to the daily cap elsewhere. This is a large spend in one click,
  // so it is: today's spend and unfinished work plus this redraw must fit under DAILY_COST_CAP_USD.
  // The sample books share one account, where making a few in a day is already more than that, so they aren't.
  const cap = getConfig().DAILY_COST_CAP_USD;
  const today = (await dailyUsage(user.id)).costUsd;
  if (today + usd > cap && !isSamplesEmail(user.email)) {
    return { ok: false, message: `Redrawing this book needs about $${usd.toFixed(2)}, which would go over today's generation budget of $${cap.toFixed(2)} ($${today.toFixed(2)} spent or set aside today). Try again tomorrow, or raise DAILY_COST_CAP_USD.` };
  }
  // What the book may still cost from here: what it has spent plus the whole redraw (the hold, lib/spending/hold.ts).
  const estimatedCostUsd = (await bookSpentSoFar(book.id)) + usd;

  // The free accounts' budget again, together with the save that sets the money aside (see withSiteLock).
  const done = await withSiteLock(async (): Promise<WholeRedrawResult> => {
    const free = await freeBudgetProblem(user, usd);
    if (free) return { ok: false, message: free };
    return db.$transaction(async (tx): Promise<WholeRedrawResult> => {
      const late = await wholeRedrawBlocker(book, tx);
      if (late) return { ok: false, message: late };
      const outline = {
        ...(book.outline as object),
        // The drawings the pages copy are made again for the new plans (lib/books/references.ts).
        setPlate: null,
        references: null,
        // A fresh look at the whole book once the new pictures are drawn, even if the plans can't be refreshed
        // (the art director gives the new plans their own key).
        bookCheckKey: newBookCheckKey(),
        bookCheck: null,
        // An earlier redraw of only the cover is over.
        coverRedraw: null,
        // queuePictures (lib/books/pictures.ts) queues the redraws once the plans and the set picture are ready.
        wholeRedraw: { n: seen + 1, at: new Date().toISOString(), pending: true } satisfies WholeRedraw,
      };
      // Only one request wins: the book must still be ready and unchanged since it was read.
      const claimed = await tx.book.updateMany({
        where: { id: book.id, status: "ready", updatedAt: book.updatedAt },
        data: { status: "generating", estimatedCostUsd, outline: outline as Prisma.InputJsonValue },
      });
      if (claimed.count !== 1) return { ok: false, message: ALREADY };
      // Every page waits for its new picture (it keeps showing the old one until then).
      await tx.page.updateMany({ where: { bookId: book.id, kind: "story" }, data: { imageStatus: "pending" } });
      // Earlier tries that failed are replaced by these pictures, so nothing says they didn't work and "Try again" never draws both.
      await tx.generationJob.updateMany({ where: { bookId: book.id, type: { in: ["page.illustrate", "page.edit", "book.cover"] }, status: "failed" }, data: { status: "cancelled" } });
      await enqueue("book.artdirect", { whole: true }, { userId: user.id, bookId: book.id }, tx);
      return { ok: true, pictures: book.pages.length + 1, estimateUsd: usd };
    });
  }, { busy: { ok: false, message: SITE_BUSY } });
  if (done.ok) await dropReferences(referencesOf(book));
  return done;
}

/**
 * A whole-book redraw's pictures, queued by queuePictures once the new plans and the set picture are
 * ready (or given up on): every story page waiting for one, each keeping its current picture in its
 * history, and a new cover, one job each and never overnight. The redraw then no longer waits.
 */
export async function queueWholeRedraw(book: { id: string; userId: string; coverImageKey: string | null }, outline: Prisma.JsonValue, pageIds: string[], tx: Prisma.TransactionClient) {
  const busy = new Set(
    (await tx.generationJob.findMany({ where: { bookId: book.id, type: { in: ["page.illustrate", "page.edit"] }, status: { in: ["queued", "running"] } }, select: { pageId: true } })).map((j) => j.pageId),
  );
  for (const id of pageIds) if (!busy.has(id)) await enqueue("page.illustrate", { pageId: id, redraw: true, whole: true }, { userId: book.userId, bookId: book.id, pageId: id }, tx);
  const coverBusy = await tx.generationJob.count({ where: { bookId: book.id, type: "book.cover", status: { in: ["queued", "running"] } } });
  if (!coverBusy) await enqueue("book.cover", { redraw: true }, { userId: book.userId, bookId: book.id }, tx);
  const record = wholeRedrawOf({ outline });
  // oldCover: the book is ready only once a new cover replaces this one (or its job gives up).
  await tx.book.update({ where: { id: book.id }, data: { outline: { ...(outline as object), wholeRedraw: { ...record, pending: false, oldCover: book.coverImageKey } } as Prisma.InputJsonValue } });
}
