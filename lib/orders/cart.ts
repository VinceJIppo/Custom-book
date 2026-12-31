/**
 * The cart: books waiting to be ordered together. Checking out sends every book in it to the
 * printer in one print job, so they ship together with one shipping charge.
 *
 * The cart keeps only which books and how many copies. The print files are chosen when the cart
 * is shown (always the book as it is now), and made automatically when a book has none yet.
 */
import { db } from "../db";
import { ensurePrintFiles } from "../books/export";
import { notYetPrintable } from "../books/paid";
import { bookThumbs } from "../books/thumbs";
import { orderableExports, startCheckout, shippingQuotes, type OrderLineInput, type Result } from "./service";
import { MAX_COPIES, MAX_ORDER_BOOKS } from "./items";

export type CartLineState =
  | { state: "ready"; exportId: string; productLabel: string; pageCount: number }
  | { state: "making"; since: Date | null }
  | { state: "failed"; message: string };

export interface CartLine {
  bookId: string;
  title: string;
  quantity: number;
  /** A picture of the book (its cover, or its first page), when there is one. */
  thumb?: string;
  print: CartLineState;
}

export interface Cart {
  lines: CartLine[];
  /** Every copy counted. */
  copies: number;
  /** Every book has print files ready, so the cart can be checked out. */
  ready: boolean;
  /** Names exactly what's being bought (books, print files and copies): prices are for this cart only. */
  key: string;
}

const keyOf = (lines: OrderLineInput[]) => lines.map((l) => `${l.bookId}:${l.exportId}:${l.quantity}`).join("|");

/** Every copy in the cart (the header's count). */
export async function cartCount(userId: string): Promise<number> {
  const r = await db.cartItem.aggregate({ where: { userId }, _sum: { quantity: true } });
  return r._sum.quantity ?? 0;
}

/**
 * Adds a finished book to the cart (one copy). A book already there stays as it is.
 * Returns the book's title for the confirmation.
 */
export async function addToCart(userId: string, bookId: string): Promise<Result<{ title: string; already: boolean }>> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, select: { id: true, userId: true, title: true, status: true, user: { select: { email: true } } } });
  if (!book) return { ok: false, message: "Book not found." };
  const title = book.title ?? "Your book";
  if (book.status !== "ready") return { ok: false, message: `${title} isn't finished yet. Add it to your cart once its pictures are done.` };
  const problem = await notYetPrintable(book, book.user.email);
  if (problem) return { ok: false, message: problem };
  const existing = await db.cartItem.findUnique({ where: { userId_bookId: { userId, bookId } } });
  if (existing) return { ok: true, title, already: true };
  if ((await db.cartItem.count({ where: { userId } })) >= MAX_ORDER_BOOKS) {
    return { ok: false, message: `Your cart holds up to ${MAX_ORDER_BOOKS} different books. Check out these first, then start a new cart.` };
  }
  // Two clicks at once both find it missing: the second simply finds it there.
  await db.cartItem.upsert({ where: { userId_bookId: { userId, bookId } }, create: { userId, bookId, quantity: 1 }, update: {} });
  return { ok: true, title, already: false };
}

/**
 * One more copy (step 1) or one fewer (step -1), as one update, so quick taps each count and the
 * number stays from 1 to MAX_COPIES.
 */
export async function stepCartQuantity(userId: string, bookId: string, step: number): Promise<Result<{ changed: boolean }>> {
  if (step !== 1 && step !== -1) return { ok: false, message: "Choose how many copies." };
  const r = await db.cartItem.updateMany({ where: { userId, bookId, quantity: step > 0 ? { lt: MAX_COPIES } : { gt: 1 } }, data: { quantity: { increment: step } } });
  if (r.count) return { ok: true, changed: true };
  // At the limit already (nothing to change), or not in the cart any more.
  return (await db.cartItem.count({ where: { userId, bookId } })) ? { ok: true, changed: false } : { ok: false, message: "That book isn't in your cart any more." };
}

export async function setCartQuantity(userId: string, bookId: string, quantity: number): Promise<Result<{ quantity: number }>> {
  if (!Number.isFinite(quantity)) return { ok: false, message: "Choose how many copies." };
  const q = Math.min(MAX_COPIES, Math.max(1, Math.round(quantity)));
  const r = await db.cartItem.updateMany({ where: { userId, bookId }, data: { quantity: q } });
  return r.count ? { ok: true, quantity: q } : { ok: false, message: "That book isn't in your cart any more." };
}

export async function removeFromCart(userId: string, bookId: string) {
  await db.cartItem.deleteMany({ where: { userId, bookId } });
}

/**
 * The cart as it is now: each book with its print files (made automatically when missing, as on a
 * book's own order page). `prepare: false` only reads, for checkout, which never starts new files.
 */
export async function getCart(userId: string, opts: { prepare?: boolean } = {}): Promise<Cart> {
  const rows = await db.cartItem.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    include: { book: { select: { id: true, userId: true, title: true, status: true, coverImageKey: true } }, user: { select: { email: true } } },
  });
  const thumbs = opts.prepare ? await bookThumbs(rows.map((r) => r.book)) : {};
  const lines: CartLine[] = [];
  for (const r of rows) {
    const title = r.book.title ?? "Your book";
    const quantity = Math.min(MAX_COPIES, Math.max(1, r.quantity));
    const base = { bookId: r.bookId, title, quantity, thumb: thumbs[r.bookId] };
    if (r.book.status !== "ready") {
      lines.push({ ...base, print: { state: "failed", message: "This book is being changed. It can be ordered once it's finished." } });
      continue;
    }
    const problem = await notYetPrintable(r.book, r.user.email);
    if (problem) {
      lines.push({ ...base, print: { state: "failed", message: problem } });
      continue;
    }
    // Hardcover only, newest first: the book as it is now.
    const hardcover = async () => (await orderableExports(userId, r.bookId)).exports.find((x) => x.product.binding === "hardcover");
    let found = await hardcover();
    if (!found && opts.prepare) {
      const files = await ensurePrintFiles(userId, r.bookId);
      if (files.state === "ready") found = await hardcover();
      else {
        lines.push({ ...base, print: files.state === "making" ? { state: "making", since: files.since ?? null } : { state: "failed", message: files.message } });
        continue;
      }
    }
    if (!found || !found.export.pageCount) {
      lines.push({ ...base, print: opts.prepare ? { state: "failed", message: "We couldn't get this book ready to print yet." } : { state: "making", since: null } });
      continue;
    }
    lines.push({ ...base, print: { state: "ready", exportId: found.export.id, productLabel: found.product.label, pageCount: found.export.pageCount } });
  }
  const ready = lines.length > 0 && lines.every((l) => l.print.state === "ready");
  return {
    lines,
    copies: lines.reduce((n, l) => n + l.quantity, 0),
    ready,
    key: ready ? keyOf(orderLinesOf(lines)) : "",
  };
}

function orderLinesOf(lines: CartLine[]): OrderLineInput[] {
  return lines.flatMap((l) => (l.print.state === "ready" ? [{ bookId: l.bookId, exportId: l.print.exportId, quantity: l.quantity }] : []));
}

const CART_CHANGED = "Your cart changed since these prices. Check the books and get new prices.";
const CART_NOT_READY = "A book in your cart isn't ready for the printer yet. Wait for it, or take it out of the cart.";

/** The cart's books, checked against what the parent saw (`key`), ready to price or buy. */
async function cartLines(userId: string, key: string): Promise<{ error: string } | { lines: OrderLineInput[] }> {
  const cart = await getCart(userId);
  if (!cart.lines.length) return { error: "Your cart is empty." };
  if (!cart.ready) return { error: CART_NOT_READY };
  if (!key || key !== cart.key) return { error: CART_CHANGED };
  return { lines: orderLinesOf(cart.lines) };
}

/** Shipping prices for everything in the cart, sent together. `stale`: the cart page needs showing again. */
export async function cartQuotes(userId: string, input: { key: string; address: unknown }) {
  const c = await cartLines(userId, input.key);
  if ("error" in c) return { ok: false as const, message: c.error, stale: true };
  return shippingQuotes(userId, { lines: c.lines, address: input.address });
}

/** Checks out the whole cart as one order: one payment, one print job, one shipping charge. */
export async function startCartCheckout(userId: string, input: { key: string; address: unknown; giftNote?: string; shippingLevel: string; couponCode?: string }) {
  const c = await cartLines(userId, input.key);
  if ("error" in c) return { ok: false as const, message: c.error, stale: true };
  return startCheckout(userId, { lines: c.lines, address: input.address, giftNote: input.giftNote, shippingLevel: input.shippingLevel, couponCode: input.couponCode }, { fromCart: true });
}
