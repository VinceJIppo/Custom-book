/**
 * Buying first: a parent picks a story, pays for the printed book, and only then is it written and drawn.
 * They read the words, see every picture and change what they like, and the book goes to the printer once
 * they approve it (approveForPrint in lib/orders/service.ts) or the time to look it over is up (lib/orders/lookOver.ts).
 *
 * A book chosen but not bought yet has the status "unpaid" and has cost nothing. Its first order is
 * `prepaid`: paid before the book exists. Once it is approved it is an order like any other, and more
 * copies are ordered the usual way. Admins never buy first, and neither do the sample books (lib/samples).
 */
import { Prisma, type Book } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isHouseAccount } from "../samples/account";
import { countedPayments } from "../payments/realMoney";
import { REVERSED_STATUSES, waitsForApproval } from "../orders/status";
import { enqueue } from "../jobs/queue";
import { DEFAULT_STORY_LENGTH } from "../schemas/book";
import type { ThemeConfig } from "../schemas/theme";
import { lookOverUntil } from "./lookOver";
import { NOT_WHOLE } from "./missing";
import { paginate } from "./paginate";
import type { PageCountRules } from "../print/padding";

/** Chosen, not bought. */
export const UNPAID = "unpaid";

export const mustPayFirst = (email: string) => getConfig().PAY_FIRST && !isHouseAccount(email);

/** An order that still counts for this book: paid, and the money never went back. */
const paidFor = (bookId: string): Prisma.OrderWhereInput => ({
  paidAt: { not: null },
  status: { notIn: REVERSED_STATUSES },
  ...countedPayments(),
  OR: [{ bookId }, { items: { some: { bookId } } }],
});

export async function isBookPaid(bookId: string, tx: Prisma.TransactionClient = db): Promise<boolean> {
  return !!(await tx.order.findFirst({ where: paidFor(bookId), select: { id: true } }));
}

/** For a book that isn't paid for: how its last payment went back ("refunded" or "disputed"), or null when it was never bought. */
export async function reversedPayment(bookId: string): Promise<string | null> {
  const last = await db.order.findFirst({ where: { bookId, prepaid: true, status: { in: REVERSED_STATUSES } }, orderBy: { createdAt: "desc" }, select: { status: true } });
  return last?.status ?? null;
}

/** Whether its parent has approved the words: only then are its pictures planned. */
export async function wordsApproved(bookId: string): Promise<boolean> {
  return !!(await db.book.count({ where: { id: bookId, OR: [{ status: "ready" }, { pages: { some: { kind: "story", OR: [{ scene: { not: Prisma.DbNull } }, { imageKey: { not: null } }] } } }] } }));
}

/** The paid order waiting for this book to be finished and approved, or null. */
export async function waitingOrderFor(userId: string, bookId: string) {
  return db.order.findFirst({ where: { userId, bookId, prepaid: true, printApprovedAt: null, status: "paid" }, orderBy: { createdAt: "asc" }, include: { items: { orderBy: { position: "asc" } } } });
}

export { waitsForApproval };

/** Books with every picture there and none being drawn: the only ones to look over, or to print. */
export const SETTLED = { status: "ready", NOT: NOT_WHOLE, pages: { none: { kind: "story", imageStatus: "pending" } } } satisfies Prisma.BookWhereInput;

/**
 * The finished book is there for its parent to look over: their time to do it starts, once. Changes they
 * ask for don't start it again. Does nothing for a book that isn't finished, or has no paid order waiting.
 */
export async function startLookOver(bookId: string, now = new Date()): Promise<void> {
  await db.order.updateMany({ where: { bookId, prepaid: true, printApprovedAt: null, status: "paid", approveBy: null, book: SETTLED }, data: { approveBy: lookOverUntil(now) } });
}

export const BUY_FIRST = "This book hasn't been bought yet. Buy it first, then you can carry on with it.";
export const DISPUTED = "Your bank is disputing the payment for this book, so we've stopped work on it until that is settled.";

/** Null when this account may have paid AI work done on this book: it's bought, or its owner never buys first. */
export async function unpaidProblem(email: string, bookId: string): Promise<string | null> {
  if (!mustPayFirst(email) || (await isBookPaid(bookId))) return null;
  return (await reversedPayment(bookId)) === "disputed" ? DISPUTED : BUY_FIRST;
}

/**
 * Whether this book is still to be bought: chosen, started before books were bought first, or its payment
 * went back. A finished one too: buying it opens its picture changes, and it prints once it's approved.
 */
export async function needsBuying(book: Pick<Book, "id" | "status">, email: string): Promise<boolean> {
  if (book.status === UNPAID) return true;
  return mustPayFirst(email) && !(await isBookPaid(book.id));
}

/** Why a finished book can't be printed as it is with others (from the cart), or null when it can: its parent looks it over first. */
export async function notYetPrintable(book: Pick<Book, "id" | "status" | "userId">, email: string): Promise<string | null> {
  if (await needsBuying(book, email)) return (await reversedPayment(book.id)) === "disputed" ? DISPUTED : "This book hasn't been bought yet. Buy it on its own page first, so you can look it over before it's printed.";
  return (await waitingOrderFor(book.userId, book.id)) ? "This book is paid for and waits for you to approve it. Do that first, then you can order more copies." : null;
}

/**
 * Stops a book whose payment went back (or that was never bought) while it was being made: it is left
 * "failed" and unfinished, so it can be bought again and carries on, and nobody is told it is ready.
 * A finished book that was only getting a new picture is left alone. True when the book is stopped.
 */
export async function stopUnpaidBook(bookId: string): Promise<boolean> {
  const { stopBooks } = await import("../jobs/aiJobs");
  await stopBooks({ id: bookId, ...NOT_WHOLE });
  return !!(await db.book.count({ where: { id: bookId, status: "failed" } }));
}

/** The book was just paid for: it starts being written (inside the save that marks the order paid). One already under way carries on. */
export async function startPaidBook(tx: Prisma.TransactionClient, userId: string, bookId: string) {
  const r = await tx.book.updateMany({ where: { id: bookId, userId, status: UNPAID }, data: { status: "generating" } });
  if (r.count) await enqueue("book.outline", {}, { userId, bookId }, tx);
}

export type IncludedWork = "picture" | "rewrite";
const limitOf = (what: IncludedWork) => (what === "picture" ? getConfig().PICTURE_CHANGES_PER_BOOK : getConfig().STORY_REWRITES_PER_BOOK);

/** How many picture changes or story rewrites this book has left, or null when there is no limit (admins). */
export async function changesLeft(email: string, bookId: string, what: IncludedWork): Promise<number | null> {
  if (!mustPayFirst(email)) return null;
  const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, select: { pictureChanges: true, storyRewrites: true } });
  return Math.max(0, limitOf(what) - (what === "picture" ? book.pictureChanges : book.storyRewrites));
}

/** Null when this many more changes fit in what comes with the book, else why not. */
export async function changesProblem(email: string, bookId: string, what: IncludedWork, count = 1): Promise<string | null> {
  const left = await changesLeft(email, bookId, what);
  if (left === null || left >= count) return null;
  const all = limitOf(what);
  if (left > 0) return `That needs ${count} picture changes and this book has ${left} left.`;
  return what === "picture"
    ? `You've used all ${all} picture changes that come with this book. If something is still wrong, tell us on the contact page and we'll help.`
    : `You've used all ${all} rewrites that come with this book. You can still change any words yourself with Edit.`;
}

/**
 * What a picture job's payload says about the changes that come with the book: `counted`, it uses one of
 * them; `included`, it belongs to the one switch of drawing that comes with the book and uses none.
 */
type ChangePayload = { counted?: unknown; included?: unknown } | null;
/** Whether a change is given back when this job fails for good, and counted again when it is tried again. */
export const givesChangeBack = (payload: unknown) => (payload as ChangePayload)?.counted === true || (payload as ChangePayload)?.included === true;

/**
 * A picture that failed for good gives its change back. One of the included switch gives one too, though it
 * never used any (the count may go below zero): that page can then be redrawn without using up the parent's own.
 */
export async function giveChangeBack(bookId: string) {
  await db.book.updateMany({ where: { id: bookId }, data: { pictureChanges: { decrement: 1 } } });
}

/** Whether the one switch to a newer drawing that comes with a book is still there to use (lib/books/currentDrawing.ts). */
export const switchIncluded = (email: string, book: Pick<Book, "switchUsed">) => mustPayFirst(email) && !book.switchUsed;

/** Counts changes as they start (inside the save that starts them). */
export async function countChanges(tx: Prisma.TransactionClient, bookId: string, what: IncludedWork, count = 1) {
  await tx.book.update({ where: { id: bookId }, data: what === "picture" ? { pictureChanges: { increment: count } } : { storyRewrites: { increment: count } } });
}

/** The printed pages a story of this many pages comes to, before it is written (lib/books/paginate.ts pads it the same way). */
export function plannedPages(storyPages: number, rules: PageCountRules): number {
  const page = (id: string, layout: "belongsTo" | "dedication" | "title" | "theEnd" | "fullBleed") => ({ id, kind: layout === "fullBleed" ? "story" : layout, layout });
  return paginate([page("a", "belongsTo"), page("b", "dedication"), page("c", "title"), ...Array.from({ length: storyPages }, (_, i) => page(`s${i}`, "fullBleed")), page("e", "theEnd")], rules).pages.length;
}

export const storyPagesOf = (book: Pick<Book, "options">) => (book.options as { length?: number } | null)?.length ?? DEFAULT_STORY_LENGTH;

/** An order placed before the book was written is called what the book is called, until it goes to the printer. */
export async function nameWaitingOrder(client: Pick<Prisma.TransactionClient, "order" | "orderItem">, bookId: string, bookTitle: string) {
  const waiting = { bookId, prepaid: true, status: "paid", printApprovedAt: null };
  await client.orderItem.updateMany({ where: { bookId, order: waiting }, data: { bookTitle } });
  await client.order.updateMany({ where: waiting, data: { bookTitle } });
}

/** What to call a book: its own title, the one on its first pages (lib/books/preview.ts), or the story's before it is written. */
export function titleBeforeWriting(book: Pick<Book, "title" | "options" | "themeSnapshot"> & { preview?: { title: string | null } | null }): string {
  if (book.title) return book.title;
  if (book.preview?.title) return book.preview.title;
  const starters = (book.themeSnapshot as unknown as Pick<ThemeConfig, "starters"> | null)?.starters ?? [];
  const id = (book.options as { starterId?: string } | null)?.starterId;
  return (starters.find((s) => s.id === id) ?? starters[0])?.title ?? "Your book";
}
