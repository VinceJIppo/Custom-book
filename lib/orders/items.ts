/**
 * The books in an order. An order holds one or more books, all printed in one print job and
 * shipped together. Orders placed before the cart have no item rows: their one book
 * is described by the order's own fields, and `orderLines` reads it from there.
 */
import type { Order, OrderItem } from "@prisma/client";
import type { BookLine } from "./pricing";

/**
 * Most different books one order (and the cart) can hold. Neither Lulu (no limit on a print job's line
 * items) nor Stripe (one rolled-up line per order) needs a cap; this one only keeps an order's print
 * files and its one print job to a sensible size.
 */
export const MAX_ORDER_BOOKS = 25;
/** Most copies of one book in one order. */
export const MAX_COPIES = 10;

/** Prisma `include` for an order's books, first book first. */
export const WITH_ITEMS = { items: { orderBy: { position: "asc" as const } } };

export type OrderWithItems = Order & { items?: OrderItem[] | null };

export interface OrderLine {
  /** The OrderItem id, or null for an order placed before the cart (its book is on the order itself). */
  id: string | null;
  bookId: string | null;
  bookTitle: string;
  exportId: string | null;
  productId: string;
  productSku: string | null;
  pageCount: number;
  quantity: number;
  interiorPdfKey: string | null;
  coverPdfKey: string | null;
}

export function orderLines(order: OrderWithItems): OrderLine[] {
  if (order.items?.length) {
    return [...order.items]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({
        id: i.id,
        bookId: i.bookId,
        bookTitle: i.bookTitle,
        exportId: i.exportId,
        productId: i.productId,
        productSku: i.productSku,
        pageCount: i.pageCount,
        quantity: i.quantity,
        interiorPdfKey: i.interiorPdfKey,
        coverPdfKey: i.coverPdfKey,
      }));
  }
  return [
    {
      id: null,
      bookId: order.bookId,
      bookTitle: order.bookTitle,
      exportId: order.exportId,
      productId: order.productId,
      productSku: order.productSku,
      pageCount: order.pageCount,
      quantity: 1,
      interiorPdfKey: order.interiorPdfKey,
      coverPdfKey: order.coverPdfKey,
    },
  ];
}

/** Every copy counted. */
export function copiesIn(lines: Array<{ quantity: number }>) {
  return lines.reduce((n, l) => n + Math.max(1, l.quantity), 0);
}

/** The books as the customer's price lines name them. */
export function bookLinesOf(lines: Array<{ bookTitle: string; quantity: number }>): BookLine[] {
  return lines.map((l) => ({ title: l.bookTitle || "Your book", quantity: Math.max(1, l.quantity) }));
}

/**
 * The order's name in lists, emails and its page heading: the book's title, "A and B" for two
 * books, "A and 2 more books" for more (never a comma: it's used as a heading).
 */
export function orderTitle(titles: string[]): string {
  const t = titles.map((x) => x.trim() || "Your book");
  if (t.length <= 1) return t[0] ?? "Your book";
  if (t.length === 2) return `${t[0]} and ${t[1]}`;
  return `${t[0]} and ${t.length - 1} more books`;
}

/** How the order's books read in a sentence: "your book", "2 copies of your book", "your 3 books". */
export function booksPhrase(lines: Array<{ quantity: number }>) {
  const copies = copiesIn(lines);
  if (copies <= 1) return "your book";
  if (lines.length === 1) return `${copies} copies of your book`;
  return `your ${copies} books`;
}
