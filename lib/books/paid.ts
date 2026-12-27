/**
 * Buying first: a parent picks a story, pays for the printed book, and only then is it written and drawn.
 * They read the words, see every picture and change what they like, and nothing goes to the printer until
 * they approve it (approveForPrint in lib/orders/service.ts).
 *
 * A book chosen but not bought yet has the status "unpaid" and has cost nothing. Its first order is
 * `prepaid`: paid before the book exists. Once it is approved it is an order like any other, and more
 * copies are ordered the usual way. Admins never buy first.
 */
import type { Book, Order, Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { countedPayments } from "../payments/realMoney";
import { REVERSED_STATUSES } from "../orders/status";
import { enqueue } from "../jobs/queue";
import { DEFAULT_STORY_LENGTH } from "../schemas/book";
import type { ThemeConfig } from "../schemas/theme";
import { paginate } from "./paginate";
import type { PageCountRules } from "../print/padding";

/** Chosen, not bought. */
export const UNPAID = "unpaid";

export const mustPayFirst = (email: string) => getConfig().PAY_FIRST && !isAdminEmail(email);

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

/** The paid order waiting for this book to be finished and approved, or null. */
export async function waitingOrderFor(userId: string, bookId: string) {
  return db.order.findFirst({ where: { userId, bookId, prepaid: true, printApprovedAt: null, status: "paid" }, orderBy: { createdAt: "asc" }, include: { items: { orderBy: { position: "asc" } } } });
}

/** A paid order the printer hasn't been sent, because its book isn't approved yet. */
export const waitsForApproval = (o: Pick<Order, "status" | "prepaid" | "printApprovedAt">) => o.status === "paid" && o.prepaid && !o.printApprovedAt;

export const BUY_FIRST = "This book hasn't been bought yet. Buy it first, then you can carry on with it.";

/** Null when this account may have paid AI work done on this book: it's bought, or its owner never buys first. */
export async function unpaidProblem(email: string, bookId: string): Promise<string | null> {
  return !mustPayFirst(email) || (await isBookPaid(bookId)) ? null : BUY_FIRST;
}

/** Whether this book is still to be bought: chosen, or started before buying first and not finished. */
export async function needsBuying(book: Pick<Book, "id" | "status">, email: string): Promise<boolean> {
  if (book.status === UNPAID) return true;
  return mustPayFirst(email) && book.status !== "ready" && !(await isBookPaid(book.id));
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

/** What to call a book: its own title, or the story's before it is written. */
export function titleBeforeWriting(book: Pick<Book, "title" | "options" | "themeSnapshot">): string {
  if (book.title) return book.title;
  const starters = (book.themeSnapshot as unknown as Pick<ThemeConfig, "starters"> | null)?.starters ?? [];
  const id = (book.options as { starterId?: string } | null)?.starterId;
  return (starters.find((s) => s.id === id) ?? starters[0])?.title ?? "Your book";
}
