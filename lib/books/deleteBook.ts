/**
 * "Delete this book", done by the parent on the book's own page.
 *
 * What goes: the book with its words, pages, pictures, earlier versions and print files (in the database
 * and in storage), overnight pictures still waiting at the image provider, work not yet done on it, its
 * place in the cart, its own gift link, its present in links to several books, and checkouts with it that
 * were never paid for (their payment pages close first).
 *
 * What stays: the people in it and their characters; records of paid orders (their link to the book
 * clears, the title stays); and what counts toward the daily limits, which is kept
 * apart from the books (lib/cost, RateEvent), so deleting one never makes room for another.
 *
 * A book can't be deleted while a paid order still needs it (needsBook), or while a payment for it is
 * still being processed by the bank.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { enqueue } from "../jobs/queue";
import { errorMessage, log } from "../log";
import { closeCheckouts } from "../orders/closeCheckouts";
import { isTestOrder, orderLabel, printerStatus, stoppedByAdmin, UNPAID_ORDER_STATUSES, type OrderStatus, type StatusEvent } from "../orders/status";
import { getStorage, keys } from "../storage";
import { dropFromPiles } from "./pile";
import { waitsForApproval } from "./paid";
import { countDeletedStories } from "./storyCounts";

type OrderState = { status: string; statusHistory: unknown };

/** Where an order stands for its books: a disputed one keeps that status while the printer carries on, so the printer's own is used. */
const standing = (o: OrderState) => (o.status === "disputed" ? (printerStatus(o.statusHistory) ?? "paid") : o.status) as OrderStatus;

/**
 * Orders that still need their books: the printer may yet fetch the print files, or the order page offers to
 * fix the book and send it again. Once it has shipped, or an admin has stopped it, the printer is done with them.
 */
const NEEDS_BOOK: OrderStatus[] = ["paid", "created", "in_production", "rejected", "failed", "cancelled"];
const needsBook = (o: OrderState) => NEEDS_BOOK.includes(standing(o)) && !stoppedByAdmin(o);

/** How long after shipping a parent can still report a damaged or lost book (the terms, "How to make a claim"). */
const CLAIM_DAYS = 45;
function justShipped(o: OrderState & { createdAt: Date; provider: string }, now = Date.now()) {
  if (isTestOrder(o) || !["shipped", "delivered"].includes(standing(o))) return false;
  const history = Array.isArray(o.statusHistory) ? (o.statusHistory as StatusEvent[]) : [];
  const at = history.find((e) => e.status === "shipped" || e.printer === "shipped")?.at;
  return now - new Date(at ?? o.createdAt).getTime() < CLAIM_DAYS * 86_400_000;
}

/** A print order that holds up the delete. */
export interface BookBlocker {
  orderId: string;
  title: string;
  label: string;
  /** What frees the book: the printer shipping it, the parent sorting out what went wrong or approving the finished book, or the bank closing a dispute. */
  waitsFor: "shipping" | "fix" | "bank" | "approval";
}

function waitsFor(o: OrderState): BookBlocker["waitsFor"] {
  const withPrinter = ["paid", "created", "in_production"].includes(standing(o));
  // A disputed order that isn't with the printer isn't sent there either until the dispute closes.
  if (o.status === "disputed") return withPrinter && printerStatus(o.statusHistory) ? "shipping" : "bank";
  return withPrinter ? "shipping" : "fix";
}

/** What the book's page says before deleting it. */
export interface BookDeletion {
  blockers: BookBlocker[];
  /** A printed copy shipped so recently that it may still need replacing, whether or not it has arrived. */
  justShipped: boolean;
  /** It is in an order that was paid, whose record stays. */
  ordered: boolean;
}

const ordersWith = (userId: string, bookId: string): Prisma.OrderWhereInput => ({ userId, OR: [{ bookId }, { items: { some: { bookId } } }] });

/** Whether a book can be deleted now, and what to know first. */
export async function bookDeletion(userId: string, bookId: string): Promise<BookDeletion> {
  const orders = await db.order.findMany({
    where: { AND: [ordersWith(userId, bookId), { status: { notIn: UNPAID_ORDER_STATUSES } }] },
    orderBy: { createdAt: "desc" },
    select: { id: true, bookTitle: true, status: true, statusHistory: true, createdAt: true, prepaid: true, printApprovedAt: true, provider: true, paymentProvider: true },
  });
  return {
    blockers: orders.filter(needsBook).map((o) => ({ orderId: o.id, title: o.bookTitle || "Your book", label: orderLabel(o), waitsFor: waitsForApproval(o) ? "approval" : waitsFor(o) })),
    justShipped: orders.some((o) => justShipped(o)),
    ordered: orders.length > 0,
  };
}

export type DeleteBookFailure = "not_found" | "open_order" | "payment_went_through" | "payment_processing" | "payment_service" | "retry";
export type DeleteBookResult = { ok: true; files: number } | { ok: false; reason: DeleteBookFailure; message: string };

const MESSAGES: Record<DeleteBookFailure, string> = {
  not_found: "This book was not found. It may already be deleted.",
  open_order: "This book is in a print order that isn't finished yet, so it can't be deleted yet.",
  payment_went_through: "A payment for this book has just gone through, so it wasn't deleted. You'll find it on your Orders page.",
  payment_processing: "A payment for this book is still being processed by your bank, so it wasn't deleted.",
  payment_service: "We couldn't reach the payment service to cancel an unfinished checkout with this book, so it wasn't deleted. Please try again in a few minutes.",
  retry: "An order with this book was started while we were deleting it, so we stopped. Please try again.",
};
const fail = (reason: DeleteBookFailure): DeleteBookResult => ({ ok: false, reason, message: MESSAGES[reason] });

/** Thrown inside the delete, to undo it. */
class Stopped extends Error {
  constructor(readonly reason: DeleteBookFailure) {
    super(reason);
  }
}

/** Closes the payment pages of the book's unpaid orders. Gives the ones it dealt with, or the reason to stop. */
async function closeCheckoutsWith(userId: string, bookId: string): Promise<{ closed: string[] } | { stop: DeleteBookFailure }> {
  const unpaid = await db.order.findMany({
    where: { AND: [ordersWith(userId, bookId), { status: { in: ["awaiting_payment", "payment_failed"] }, checkoutSessionId: { not: null } }] },
    select: { checkoutSessionId: true, paymentProvider: true, status: true },
  });
  const checkouts = unpaid.map((o) => ({ id: o.checkoutSessionId!, provider: o.paymentProvider, failed: o.status === "payment_failed" }));
  try {
    const r = await closeCheckouts(checkouts);
    return r === "closed" ? { closed: checkouts.map((c) => c.id) } : { stop: r === "paid" ? "payment_went_through" : "payment_processing" };
  } catch (err) {
    log.error("Couldn't close checkouts before deleting a book", { bookId, err: errorMessage(err) });
    return { stop: "payment_service" };
  }
}

/** Deletes one of the account's books for good (see the top of this file). When it isn't ok, the book is as it was. */
export async function deleteBook(userId: string, bookId: string): Promise<DeleteBookResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, select: { id: true, childId: true } });
  if (!book) return fail("not_found");
  if ((await bookDeletion(userId, bookId)).blockers.length) return fail("open_order");
  const checkouts = await closeCheckoutsWith(userId, bookId);
  if ("stop" in checkouts) return fail(checkouts.stop);
  const { stopBatches, takeBatchPolls } = await import("../jobs/handlers/batch");

  let overnight: Awaited<ReturnType<typeof takeBatchPolls>>;
  try {
    overnight = await db.$transaction(async (tx) => {
      const exports = (await tx.bookExport.findMany({ where: { bookId }, select: { id: true } })).map((e) => e.id);
      // Unpaid orders with this book go (a cart order may hold others too: it is checked out again without
      // it), but never one whose payment page opened since: that one stops the delete, below.
      const nothingToPay: Prisma.OrderWhereInput = { OR: [{ status: "expired" }, { checkoutSessionId: null }, { checkoutSessionId: { in: checkouts.closed } }] };
      await tx.order.deleteMany({ where: { AND: [ordersWith(userId, bookId), { status: { in: UNPAID_ORDER_STATUSES } }, nothingToPay] } });
      // Paid ones stay, without links to the print files that go with the book.
      const noFiles = { interiorPdfKey: null, coverPdfKey: null };
      await tx.order.updateMany({ where: { userId, bookId }, data: noFiles });
      await tx.orderItem.updateMany({ where: { bookId, order: { userId } }, data: noFiles });
      const polls = await takeBatchPolls({ bookId }, tx);
      await countDeletedStories(userId, { id: bookId }, tx);
      // Its pages, versions, print files, place in the cart and jobs go with it. Work already running
      // finishes, is still charged, and removes what it stored when it finds no book to save it on.
      if ((await tx.book.deleteMany({ where: { id: bookId, userId } })).count !== 1) throw new Stopped("not_found");
      // Looked at once the book is gone, when no new order can name it: one placed since the checks above
      // still names its print files (or was for a book to be made, and has lost it), and could otherwise be
      // paid for with nothing left to print.
      const late = await tx.order.findMany({ where: { userId, OR: [{ exportId: { in: exports } }, { items: { some: { exportId: { in: exports } } } }, { prepaid: true, bookId: null, status: { in: ["awaiting_payment", "payment_failed"] } }] }, select: { status: true, statusHistory: true } });
      if (late.some((o) => needsBook(o) || UNPAID_ORDER_STATUSES.includes(o.status as OrderStatus))) throw new Stopped("retry");
      await enqueue("book.sweep", { childId: book.childId, bookId }, { userId, runAfter: new Date(Date.now() + 30 * 60_000), maxAttempts: 5 }, tx);
      return polls;
    });
  } catch (err) {
    if (err instanceof Stopped) return fail(err.reason);
    throw err;
  }
  // The book is gone. What fails from here on never brings it back: the files and presents are gone over
  // again by the book.sweep job.
  await stopBatches(overnight).catch((err) => log.warn("Couldn't stop a deleted book's overnight pictures", { bookId, err: errorMessage(err) }));
  const files = await clearUp(userId, book.childId, bookId).catch((err) => {
    log.warn("Clearing up after a deleted book failed; it is tried again later", { bookId, err: errorMessage(err) });
    return 0;
  });
  log.info("Book deleted", { bookId, files });
  return { ok: true, files };
}

/** Everything stored for a deleted book, and its present (with the name on it) in links to several books (lib/books/pile.ts). */
async function clearUp(userId: string, childId: string, bookId: string): Promise<number> {
  await Promise.all(await dropFromPiles(userId, [bookId]));
  return getStorage().deletePrefix(keys.bookPrefix(userId, childId, bookId));
}

/** The book.sweep job, half an hour after a delete: finishes what failed then, and removes anything work still running wrote afterwards. */
export async function sweepDeletedBook(userId: string, payload: { childId: string; bookId: string }) {
  if (await db.book.count({ where: { id: payload.bookId } })) return { skipped: true };
  return { files: await clearUp(userId, payload.childId, payload.bookId) };
}
