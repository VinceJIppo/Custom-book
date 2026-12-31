import type { Prisma } from "@prisma/client";
import { db } from "../../db";
import { getConfig } from "../../config";
import { getVisionProvider } from "../../providers/registry";
import { enqueue } from "../queue";
import { errorMessage, log } from "../../log";
import { isSamplesUser } from "../../samples/account";

/** The whole-book check's fields on Book.outline (lib/jobs/handlers/bookCheck.ts). */
type CheckOutline = { bookCheckKey?: unknown; bookCheck?: unknown } | null;

/** The key of the plans the whole-book check is for ("" for books made before it). */
export function bookCheckKeyOf(outline: unknown): string {
  const key = (outline as CheckOutline)?.bookCheckKey;
  return typeof key === "string" ? key : "";
}

/**
 * Records how the whole-book check ended (done, skipped or failed) as an outline merge, only while
 * its key is still the book's and nothing is recorded yet. False when it was not written.
 */
export async function recordBookCheck(bookId: string, key: string, value: Record<string, unknown>): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const book = await tx.book.findUnique({ where: { id: bookId }, select: { outline: true } });
    const outline = (book?.outline ?? null) as CheckOutline;
    if (!book || bookCheckKeyOf(outline) !== key || outline?.bookCheck) return false;
    await tx.book.update({ where: { id: bookId }, data: { outline: { ...(outline as object), bookCheck: value } as Prisma.InputJsonValue } });
    return true;
  });
}

/** Why the whole-book check can't run for this book, or null when it can. Nothing here costs anything. */
async function bookCheckSkip(bookId: string): Promise<string | null> {
  const c = getConfig();
  if (c.BOOK_CHECK === "off") return "BOOK_CHECK is off";
  if (!c.CONSISTENCY_QA) return "CONSISTENCY_QA is off";
  const vision = getVisionProvider();
  // The offline checker passes everything, so there is nothing real to check.
  if (vision.name === "mock" || typeof vision.checkBook !== "function") return "no checker that can look at a whole book";
  const pictures = await db.page.findMany({ where: { bookId, kind: "story", imageKey: { not: null } }, select: { imageKey: true } });
  if (pictures.length < 2) return "fewer than two pictures";
  if (pictures.some((p) => p.imageKey!.endsWith(".svg"))) return "offline (SVG) pictures";
  return null;
}

/**
 * Queues the one whole-book check for the book's current plans (its fixed id chk_<key> means a
 * parallel finalize can't queue a second). True while the check is queued or running, so the book
 * waits for it; false when there is nothing to wait for (an old book with no key, a check already
 * recorded, or one that can't run, which is recorded as skipped). Money is not checked here: the
 * worker gates every AI job, and a check that may not run gives up at once without a paid call.
 */
async function startBookCheck(book: { id: string; userId: string; outline: unknown }): Promise<boolean> {
  const key = bookCheckKeyOf(book.outline);
  if (!key || (book.outline as CheckOutline)?.bookCheck) return false;
  const skip = await bookCheckSkip(book.id);
  if (skip) {
    await recordBookCheck(book.id, key, { key, skipped: skip });
    return false;
  }
  const id = `chk_${key}`;
  try {
    await enqueue("book.check", { key }, { userId: book.userId, bookId: book.id, maxAttempts: 2, id });
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      // Already queued by a parallel finalize. One that already finished without a record (it found
      // nothing to do) must not hold the book: it is recorded as skipped.
      const job = await db.generationJob.findUnique({ where: { id }, select: { status: true } });
      if (job && (job.status === "queued" || job.status === "running")) return true;
      await recordBookCheck(book.id, key, { key, skipped: "the check for these plans already ran" });
      return false;
    }
    // The book still finishes; it just isn't checked as a whole.
    log.warn("Couldn't queue the whole-book check", { bookId: book.id, err: errorMessage(err) });
    await recordBookCheck(book.id, key, { key, skipped: `couldn't queue the check: ${errorMessage(err)}`.slice(0, 300) });
    return false;
  }
}

/**
 * True while a whole-book redraw (lib/books/redraw.ts), a switch to someone's current drawing
 * (lib/books/currentDrawing.ts) or a cover redraw (lib/books/pages.ts) still shows the cover it started
 * with: its new cover has not been saved yet. The cover job saves its new key before it calls maybeFinalizeBook, so whichever of the cover and
 * the last page finishes second always sees both done (a job's own status only turns "succeeded" after
 * it returns, so it can't be the signal).
 */
function newCoverDue(outline: unknown, coverImageKey: string | null): boolean {
  const o = outline as { wholeRedraw?: { oldCover?: unknown } | null; drawingSwitch?: { oldCover?: unknown } | null; coverRedraw?: { oldCover?: unknown } | null } | null;
  return !!coverImageKey && [o?.wholeRedraw?.oldCover, o?.drawingSwitch?.oldCover, o?.coverRedraw?.oldCover].some((old) => typeof old === "string" && old === coverImageKey);
}

/**
 * Marks a book ready once no story page is still waiting for art, the cover is done or given up (a
 * first cover, or the new one of a whole-book redraw), and the whole-book check (for books whose
 * plans carry a key) has run, been skipped or given up. The cover job calls this while it is still
 * "running", so it passes its own id (coverJobId) and never waits for itself.
 */
export async function maybeFinalizeBook(bookId: string, opts: { coverJobId?: string } = {}) {
  const book = await db.book.findUnique({ where: { id: bookId }, select: { status: true, outline: true, userId: true, coverImageKey: true } });
  if (!book || book.status !== "generating") return false;
  const pending = await db.page.count({ where: { bookId, kind: "story", imageStatus: "pending" } });
  if (pending > 0) return false;
  // Wait for a cover job only while the cover it makes is still missing: no cover yet, or the new cover
  // of a whole-book redraw, a drawing switch or a cover redraw. Never for a cover job that has already saved its picture
  // (it is still "running" while it calls this, and the last page's call could otherwise see it and wait for ever).
  if (!book.coverImageKey || newCoverDue(book.outline, book.coverImageKey)) {
    const coverActive = await db.generationJob.count({ where: { bookId, type: "book.cover", status: { in: ["queued", "running"] }, ...(opts.coverJobId ? { id: { not: opts.coverJobId } } : {}) } });
    if (coverActive > 0) return false;
  }
  // One look at the whole book before it is ready (lib/jobs/handlers/bookCheck.ts). It finalizes the
  // book itself, or its continuity redraws do.
  if (await startBookCheck({ id: bookId, userId: book.userId, outline: book.outline })) return false;
  // Ready only while still no story page waits: a parallel finalize can't mark it ready over the
  // continuity redraws a check that has just finished set going.
  const res = await db.book.updateMany({ where: { id: bookId, status: "generating", pages: { none: { kind: "story", imageStatus: "pending" } } }, data: { status: "ready" } });
  if (res.count === 1) {
    // A book paid for before it was made: its parent has so long to look it over (the worker starts it if this fails).
    const { startLookOver } = await import("../../books/paid");
    await startLookOver(bookId).catch((err) => log.warn("Couldn't start the time to look over a book", { bookId, err: errorMessage(err) }));
    const { notifyBookReady } = await import("../../books/notify");
    await notifyBookReady(bookId);
    // Print files are made in the background so "Order" is ready when the parent is.
    try {
      // A sample book (lib/samples) is only ever read on the site.
      if (!getConfig().AUTO_PRINT_FILES || (await isSamplesUser(book.userId))) return true;
      const { ensurePrintFiles } = await import("../../books/export");
      await ensurePrintFiles(book.userId, bookId);
    } catch {
      // Never fail the book over this: the order page tries again.
    }
  }
  return res.count === 1;
}
