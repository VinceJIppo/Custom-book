/**
 * Seeing a book before buying it: its cover and first pages, written in one go and painted at full size.
 *
 * Nothing of it goes on the book itself until its words are approved: no pages, no title, no cover (a book
 * with two pages would look like a finished one to everything that reads books). It all waits in
 * BookPreview. Once the book is bought the whole story is written around it (lib/books/opening.ts), and its
 * pictures go into the book when the rest are planned (paintedOpening), as long as the words on those pages
 * and the drawings of the people in them are still the same.
 *
 * What a parent is told about it is worked out from the row and its jobs, so nothing can be left "being
 * made" for good: with no job on its way and something missing, it didn't work, and can be tried again.
 */
import { Prisma, type Book, type BookPreview } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isApproved } from "../accounts/mode";
import { emailKeyHash } from "../accounts/emailKey";
import { couponBox } from "../coupons/service";
import { freeBudgetProblem } from "../cost/siteBudget";
import { enqueue, enqueueMany } from "../jobs/queue";
import { NotYetError } from "../jobs/types";
import { REVERSED_STATUSES } from "../orders/status";
import { countedPayments, orderingOpen } from "../payments/realMoney";
import { imageProviderChoice } from "../providers/registry";
import { DAY, recent } from "../rateLimit";
import type { Opening } from "../schemas/opening";
import { approvalProblem } from "../spending";
import { jobEstimate } from "../spending/hold";
import { LOCK_BUSY, SITE_BUSY, withMoneyLock, withSiteLock } from "../spending/lock";
import { drawnFrom, openingBook, openingPage, readOpening } from "./opening";
import { notifyPreviewStopped } from "./notify";
import { mustPayFirst, UNPAID } from "./paid";
import { buildBookView } from "./view";
import type { BookView } from "./viewTypes";

export type PreviewPicture = "cover" | "page1" | "page2";
export const PREVIEW_PICTURES: PreviewPicture[] = ["cover", "page1", "page2"];
/** The story page a picture is on, or null for the cover. */
export const pageOf = (which: PreviewPicture) => (which === "cover" ? null : which === "page1" ? 1 : 2);

type Pictures = Pick<BookPreview, "coverKey" | "page1Key" | "page2Key">;
const keyOf = (p: Pictures, which: PreviewPicture) => (which === "cover" ? p.coverKey : which === "page1" ? p.page1Key : p.page2Key);
const missingPictures = (p: Pictures) => PREVIEW_PICTURES.filter((w) => !keyOf(p, w));

const LIVE = ["queued", "running"];
const PREVIEW_JOBS = ["preview.words", "preview.picture"];
const liveJobs = (bookId: string, types = PREVIEW_JOBS): Prisma.GenerationJobWhereInput => ({ bookId, type: { in: types }, status: { in: LIVE } });

/** making: on its way. ready: all of it is there. failed: something is missing and nothing is on its way. */
export type PreviewState = "making" | "ready" | "failed";

export interface Preview {
  state: PreviewState;
  /** The title, words and plans, once written. */
  opening: Opening | null;
  /** Which pictures are painted. */
  painted: PreviewPicture[];
  row: BookPreview;
}

/** This book's preview, or null when it never had one. */
export async function previewOf(bookId: string): Promise<Preview | null> {
  const row = await db.bookPreview.findUnique({ where: { bookId } });
  if (!row) return null;
  const opening = readOpening(row.opening);
  const missing = missingPictures(row);
  const state = opening && !missing.length ? "ready" : (await db.generationJob.count({ where: liveJobs(bookId) })) ? "making" : "failed";
  return { state, opening, painted: PREVIEW_PICTURES.filter((w) => !missing.includes(w)), row };
}

type Account = { id: string; email: string; approval: string; testerAt: Date | null; previewsUsed: number };
const ACCOUNT = { id: true, email: true, approval: true, testerAt: true, previewsUsed: true } satisfies Prisma.UserSelect;

/** Whether this account is offered previews at all. */
const switchedOn = (user: Pick<Account, "email" | "testerAt">) => {
  const mode = getConfig().FREE_PREVIEW;
  return mustPayFirst(user.email) && (mode === "on" || (mode === "testers" && !!user.testerAt));
};

/**
 * How many more books this account may see the first pages of: the free ones, and one for each book it
 * bought and kept. One counts as used once its words are written (User.previewsUsed), or while they are being
 * written, so one that never gets that far takes nothing away. The accounts of one inbox share all of it.
 */
export async function previewsLeft(user: Pick<Account, "id" | "email" | "previewsUsed">): Promise<number> {
  const others = (await db.signupEvent.findMany({ where: { emailKeyHash: emailKeyHash(user.email), userId: { not: user.id } }, select: { userId: true } })).map((e) => e.userId);
  const userId = { in: [user.id, ...others] };
  const [earlier, bought, underway] = await Promise.all([
    others.length ? db.user.aggregate({ where: { id: { in: others } }, _sum: { previewsUsed: true } }) : null,
    db.order.count({ where: { userId, prepaid: true, paidAt: { not: null }, status: { notIn: REVERSED_STATUSES }, ...countedPayments() } }),
    db.bookPreview.count({ where: { opening: { equals: Prisma.AnyNull }, book: { userId, jobs: { some: { type: "preview.words", status: { in: LIVE } } } } } }),
  ]);
  return Math.max(0, getConfig().FREE_PREVIEWS_PER_ACCOUNT + bought - user.previewsUsed - (earlier?._sum.previewsUsed ?? 0) - underway);
}

/** Whether the site tells every visitor they can see first pages before buying: they can, and could then buy the book. */
export const previewsForAll = () => getConfig().PAY_FIRST && getConfig().FREE_PREVIEW === "on" && getConfig().FREE_PREVIEWS_PER_ACCOUNT > 0 && orderingOpen("", null);

/** What the whole preview may cost, set aside as it starts. */
export const previewUsd = () => jobEstimate("preview.words");

export const PREVIEWS_USED = "You've used your free first pages. Each book you buy lets you see the first pages of another before you decide.";
const BUSY_TODAY = "We can't paint any more first pages today. Your choices are saved, so you can come back tomorrow or buy the book now.";

/** Whether this account may see a book's first pages now. `why` is worth telling them, or null when previews simply aren't for them. */
export type PreviewOffer = { ok: true } | { ok: false; why: string | null };

export async function previewOffer(userId: string): Promise<PreviewOffer> {
  const user = await db.user.findUnique({ where: { id: userId }, select: ACCOUNT });
  if (!user || !switchedOn(user)) return { ok: false, why: null };
  if (!isApproved(user)) return { ok: false, why: approvalProblem(user.approval) };
  // Only someone who could then buy the book.
  if (!orderingOpen(user.email, (await couponBox(user.id)).usable)) return { ok: false, why: null };
  if ((await previewsLeft(user)) < 1) return { ok: false, why: getConfig().FREE_PREVIEWS_PER_ACCOUNT || user.previewsUsed ? PREVIEWS_USED : null };
  return { ok: true };
}

/** The approved drawing of the star must still be there: pages painted without it would show a stranger. */
export async function starDrawn(book: Pick<Book, "characterSheetId">): Promise<boolean> {
  if (imageProviderChoice() === "mock" && !book.characterSheetId) return true;
  return !!book.characterSheetId && (await db.characterSheet.count({ where: { id: book.characterSheetId, selectedIndex: { not: null } } })) > 0;
}

export type PreviewResult = { ok: true } | { ok: false; message: string };
const no = (message: string): PreviewResult => ({ ok: false, message });
const NOT_FOUND = "Book not found.";
const ALREADY_BOUGHT = "This book is bought already, so all of it is being made.";
const NO_DRAWING = "The drawing this book was made with has been deleted, so we can't paint its first pages. Start a new book to use a newer drawing.";

/** Starts painting the cover and first pages of a book that isn't bought yet. Asking twice does nothing more. */
export async function startPreview(userId: string, bookId: string): Promise<PreviewResult> {
  return withMoneyLock(userId, no(LOCK_BUSY), async () => {
    const book = await db.book.findFirst({ where: { id: bookId, userId }, include: { preview: { select: { id: true } } } });
    if (!book) return no(NOT_FOUND);
    if (book.preview) return { ok: true };
    if (book.status !== UNPAID) return no(ALREADY_BOUGHT);
    const offer = await previewOffer(userId);
    if (!offer.ok) return no(offer.why ?? "First pages aren't available just now. You can still buy the book.");
    if (!(await starDrawn(book))) return no(NO_DRAWING);
    // The free accounts' budget for today, checked together with the save that sets this preview's cost aside.
    // So is what is left, once more: another account of the same inbox may be asking at this very moment.
    return withSiteLock(
      async () => {
        const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: ACCOUNT });
        if ((await previewsLeft(user)) < 1) return no(PREVIEWS_USED);
        if (await freeBudgetProblem(user, previewUsd())) return no(BUSY_TODAY);
        return db.$transaction(async (tx) => {
          // Bought or deleted at this very moment: nothing to show before buying.
          if (!(await tx.book.count({ where: { id: bookId, userId, status: UNPAID } }))) return no(ALREADY_BOUGHT);
          await tx.bookPreview.create({ data: { bookId, drawnFrom: drawnFrom(book) } });
          await enqueue("preview.words", {}, { userId, bookId, maxAttempts: 2 }, tx);
          return { ok: true as const };
        });
      },
      { busy: no(SITE_BUSY) },
    );
  });
}

/** How often a preview that didn't work can be tried again in a day. */
export const PREVIEW_RETRIES_PER_DAY = 2;

/** Whether these first pages may be tried again: their pictures always, their words while there is one left. */
export const canRetry = async (userId: string, preview: Pick<Preview, "opening">) => !!preview.opening || (await previewsLeft(await db.user.findUniqueOrThrow({ where: { id: userId }, select: ACCOUNT }))) > 0;

/**
 * "Try again" on first pages that didn't work: only what is missing is made, and it uses up nothing more. One
 * whose words were never written hasn't been counted, so there must still be one left for it.
 */
export async function retryPreview(userId: string, bookId: string): Promise<PreviewResult> {
  return withMoneyLock(userId, no(LOCK_BUSY), async () => {
    const book = await db.book.findFirst({ where: { id: bookId, userId } });
    const preview = book && (await previewOf(bookId));
    if (!book || !preview) return no(NOT_FOUND);
    if (book.status !== UNPAID) return no(ALREADY_BOUGHT);
    if (preview.state !== "failed") return { ok: true };
    const account = await db.user.findUniqueOrThrow({ where: { id: userId }, select: ACCOUNT });
    if (!isApproved(account)) return no(approvalProblem(account.approval));
    if (!(await starDrawn(book))) return no(NO_DRAWING);
    if ((await recent("preview.retry", bookId, DAY)) >= PREVIEW_RETRIES_PER_DAY) return no("We've tried these pages again a few times today. Please try once more tomorrow, or tell us on the contact page and we'll take a look.");
    const missing = missingPictures(preview.row);
    const usd = preview.opening ? missing.length * jobEstimate("preview.picture") : previewUsd();
    return withSiteLock(
      async () => {
        if (await freeBudgetProblem(account, usd)) return no(BUSY_TODAY);
        if (!(await canRetry(userId, preview))) return no(PREVIEWS_USED);
        await db.$transaction(async (tx) => {
          await tx.rateEvent.create({ data: { kind: "preview.retry", key: bookId } });
          if (preview.opening) await queuePreviewPictures(tx, { userId, bookId }, missing);
          else await enqueue("preview.words", {}, { userId, bookId, maxAttempts: 2 }, tx);
        });
        return { ok: true as const };
      },
      { busy: no(SITE_BUSY) },
    );
  });
}

/** Emails the parent when this was the last step on its way and something is still missing. `but` is a job that is just finishing. */
export async function tellIfStopped(bookId: string, but?: string) {
  const row = await db.bookPreview.findUnique({ where: { bookId } });
  if (!row || (readOpening(row.opening) && !missingPictures(row).length)) return;
  if (await db.generationJob.count({ where: { ...liveJobs(bookId), ...(but ? { id: { not: but } } : {}) } })) return;
  await notifyPreviewStopped(bookId);
}

/** Queues these pictures of a preview whose words are written. */
export async function queuePreviewPictures(tx: Prisma.TransactionClient, book: { userId: string; bookId: string }, which: PreviewPicture[] = PREVIEW_PICTURES) {
  await enqueueMany(
    which.map((w) => ({ type: "preview.picture" as const, payload: { which: w }, opts: { ...book, maxAttempts: 2 } })),
    tx,
  );
}

const WAIT_MS = 5000;

/**
 * The opening a bought book is written around, or null. When it was bought while its first pages were
 * still being written, the book waits for them (the job goes back in the queue).
 */
export async function openingToKeep(bookId: string): Promise<Opening | null> {
  const row = await db.bookPreview.findUnique({ where: { bookId }, select: { opening: true } });
  if (!row) return null;
  const opening = readOpening(row.opening);
  if (!opening && (await db.generationJob.count({ where: liveJobs(bookId, ["preview.words"]) }))) throw new NotYetError(WAIT_MS, {}, "its first pages are still being written");
  return opening;
}

/** A preview's pictures that go into the bought book, by what they are of. */
export interface PaintedOpening {
  opening: Opening;
  cover: string | null;
  pages: Map<number, { imageKey: string; workingImageKey: string }>;
}

/**
 * The pictures of this book's preview that still fit it: a page's while its words are the ones the parent
 * saw, and none once someone in the book is drawn from another drawing. Waits for any still being painted.
 */
export async function paintedOpening(book: Book, words: Array<{ pageNumber: number; text: string }>): Promise<PaintedOpening | null> {
  const row = await db.bookPreview.findUnique({ where: { bookId: book.id } });
  if (!row || !stillDrawn(book, row)) return null;
  if (missingPictures(row).length && (await db.generationJob.count({ where: liveJobs(book.id) }))) throw new NotYetError(WAIT_MS, {}, "its first pages are still being painted");
  return whatFits(book, row, words);
}

/** Whether the people in the book are still drawn from the drawings its first pages were painted from. */
const stillDrawn = (book: Book, row: BookPreview) => row.drawnFrom === drawnFrom(book);

/** The painted pictures that still fit the book as it is now, or null for none. */
export function whatFits(book: Book, row: BookPreview, words: Array<{ pageNumber: number; text: string }>): PaintedOpening | null {
  const opening = readOpening(row.opening);
  if (!opening || !stillDrawn(book, row)) return null;
  const pages: PaintedOpening["pages"] = new Map();
  for (const p of opening.pages) {
    const [imageKey, working] = p.pageNumber === 1 ? [row.page1Key, row.page1WorkingKey] : [row.page2Key, row.page2WorkingKey];
    if (imageKey && words.find((w) => w.pageNumber === p.pageNumber)?.text === p.text) pages.set(p.pageNumber, { imageKey, workingImageKey: working ?? imageKey });
  }
  return row.coverKey || pages.size ? { opening, cover: row.coverKey, pages } : null;
}

/** For the picture plans: what is painted already (StoryContext.painted). */
export const paintedFor = (p: PaintedOpening) => ({ opening: p.opening, painted: { cover: !!p.cover, pages: [...p.pages.keys()] } });

/** The plans with the painted pages' own layouts and scenes, keeping where the new plan puts them. */
export function keepPainted<P extends { pageNumber: number; scene: { place?: string; plan?: unknown }; layout: string; textZone: string }>(pages: P[], painted: PaintedOpening | null): P[] {
  if (!painted) return pages;
  return pages.map((p) => {
    const seen = painted.pages.has(p.pageNumber) ? painted.opening.pages.find((o) => o.pageNumber === p.pageNumber) : undefined;
    return seen ? { ...p, scene: { ...seen.scene, place: p.scene.place, plan: p.scene.plan }, layout: seen.layout, textZone: seen.textZone } : p;
  });
}

/** What the check of a cover painted before the book was bought found, as the book keeps it (coverHandler). */
export const coverCheckOf = (opening: Opening) => (opening.notes?.cover?.length ? { issues: opening.notes.cover, score: null } : null);

/** What a page with a painted picture is saved with. */
export const paintedPage = (painted: PaintedOpening | null, pageNumber: number) => {
  const picture = painted?.pages.get(pageNumber);
  const notes = painted?.opening.notes?.[`page${pageNumber}`];
  return picture ? { ...picture, ...(notes?.length ? { imageStatus: "flagged", qaIssues: notes } : { imageStatus: "ready" }) } : {};
};

/** The story pages whose picture came from the book's preview, so the whole-book check never paints over what the parent chose. */
export async function pagesFromPreview(bookId: string, pages: Array<{ storyNumber: number | null; imageKey: string | null }>, tx: Prisma.TransactionClient = db): Promise<Set<number>> {
  const row = await tx.bookPreview.findUnique({ where: { bookId }, select: { page1Key: true, page2Key: true } });
  const keys = [row?.page1Key, row?.page2Key].filter(Boolean);
  return new Set(pages.flatMap((p) => (p.storyNumber != null && p.imageKey && keys.includes(p.imageKey) ? [p.storyNumber] : [])));
}

/** Whether the book's cover is still the one painted before it was bought. */
export const coverFromPreview = async (book: Pick<Book, "id" | "coverImageKey">) => !!book.coverImageKey && (await db.bookPreview.count({ where: { bookId: book.id, coverKey: book.coverImageKey } })) > 0;

/** The book's cover and first pages as they are so far, for the screen, or null before they are written. */
export async function previewView(book: Book, preview: Preview): Promise<BookView | null> {
  const { opening, row, state } = preview;
  if (!opening) return null;
  const picture = (key: string | null) => ({ imageKey: key, imageStatus: key ? "ready" : state === "failed" ? "failed" : "pending" });
  // "ready" says no cover is on its way (buildBookView).
  const made = { ...openingBook(book, opening), coverImageKey: row.coverKey, status: state === "making" ? "generating" : "ready" };
  return buildBookView({ ...made, pages: opening.pages.map((p) => openingPage(book, p, picture(p.pageNumber === 1 ? row.page1Key : row.page2Key))) }, { screen: true });
}
