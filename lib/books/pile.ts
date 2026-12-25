/**
 * Several of an order's books behind one gift link: it opens to a pile of wrapped presents, each with its
 * child's name on the front, to unwrap and read one after another on the same iPad or phone. Every parent
 * can make one for an order they have paid for.
 *
 * It follows the rules of a book's own gift link (lib/books/gift.ts), which each book can still have beside
 * it: /gift/ and a random key, no account needed, on until the parent turns it off, and none of the account's
 * ids in the page. The key and what the tags say are kept on the order (Order.giftKey, Order.gift).
 *
 * A present is known in the link by its number: its book's place in the order, which never changes. A book
 * that is deleted is taken out of what is kept (dropFromPiles), so its child's name goes with it.
 */
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Order } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { MAX_ORDER_BOOKS, orderLines, WITH_ITEMS } from "../orders/items";
import { IN_FLIGHT_STATUSES, isReversed } from "../orders/status";
import { getTrim } from "../print/geometry";
import { giftComplete, giftOf, GiftSchema, giftView, isStar, liveOwner, type OpenedGift, pictureLink, starName } from "./gift";
import { GIFT_KEY } from "./giftLink";
import type { BookView } from "./viewTypes";

const PileSchema = GiftSchema.omit({ to: true }).extend({
  presents: z
    .array(z.object({ n: z.number().int().min(1), bookId: z.string().min(1), to: GiftSchema.shape.to }))
    .min(1, "Choose at least one book.")
    .max(MAX_ORDER_BOOKS),
});
export type Pile = z.infer<typeof PileSchema>;

/** The saved presents, or null when there is no live link. */
export function pileOf(order: Pick<Order, "giftKey" | "gift">): { key: string; pile: Pile } | null {
  if (!order.giftKey) return null;
  const pile = PileSchema.safeParse(order.gift);
  return pile.success ? { key: order.giftKey, pile: pile.data } : null;
}

/** A book of the order, as the page that wraps them lists it. */
export interface PileBook {
  bookId: string;
  /** Its place in the order, from 1. */
  n: number;
  title: string;
  /** The name its tag starts with: the one saved, else the one on the book's own gift link, else the child's. */
  to: string;
  /** In the pile (every finished book is, until there is a saved one to say otherwise). */
  picked: boolean;
  /** Every picture is there. */
  finished: boolean;
}

const PAGES = { pages: { select: { kind: true, imageKey: true } } } as const;

/** The order (this account's own and paid for) with its books, for the page that wraps them; null when there is no such order. */
export async function pileFor(userId: string, orderId: string) {
  const order = await db.order.findFirst({ where: { id: orderId, userId, paidAt: { not: null } }, include: WITH_ITEMS });
  if (!order) return null;
  const live = pileOf(order);
  // A deleted book leaves its line in the order, so the places never move.
  const places = orderLines(order).map((l) => l.bookId);
  const ids = [...new Set(places.flatMap((id) => id ?? []))];
  const found = new Map((await db.book.findMany({ where: { id: { in: ids }, userId }, include: PAGES })).map((b) => [b.id, b]));
  const own = ids.flatMap((id) => found.get(id) ?? []).map((b) => ({ ...b, single: giftOf(b)?.gift }));
  const books = own.map((b): PileBook => {
    const finished = b.status === "ready" && giftComplete(b);
    const saved = live?.pile.presents.find((p) => p.bookId === b.id);
    return { bookId: b.id, n: places.indexOf(b.id) + 1, title: b.title || "Your book", to: saved?.to ?? b.single?.to ?? starName(b), picked: live ? !!saved : finished, finished };
  });
  return {
    order,
    live,
    books,
    printedComing: (IN_FLIGHT_STATUSES as readonly string[]).includes(order.status),
    /** Who the parent already said another of these books is from. */
    from: own.find((b) => b.single)?.single?.from ?? "",
  };
}

/** "to:" and a book's id: the name on that book's present. */
export type PileField = "from" | "message" | "presents" | `to:${string}`;
export type SavePileResult = { ok: true; key: string; made: boolean } | { ok: false; message: string; field?: PileField };

/**
 * Makes the one link, or changes what the presents of the one there is say (the link stays the same). `key`: the
 * link the parent was looking at, so a page left open never makes a new link in place of one turned off since.
 */
export async function savePile(userId: string, orderId: string, input: { key?: string; from: string; message: string; printed: boolean; presents: Array<{ bookId: string; to: string }> }): Promise<SavePileResult> {
  const found = await pileFor(userId, orderId);
  if (!found) return { ok: false, message: "Order not found." };
  const { order, live, books } = found;
  if (!live && !input.key && isReversed(order.status)) return { ok: false, message: "This order's payment was refunded or is disputed, so its books can't be sent as gifts." };
  if (input.key && input.key !== live?.key) return { ok: false, message: "This link was turned off. Reload the page to see what is there now." };
  // In the order's own order, one present for each book.
  const presents = books.flatMap((b) => {
    const typed = input.presents.find((p) => p.bookId === b.bookId);
    // A book already in the pile may be having a picture drawn again: it can stay.
    return typed && (b.finished || (live && b.picked)) ? [{ n: b.n, bookId: b.bookId, to: typed.to }] : [];
  });
  const parsed = PileSchema.safeParse({ from: input.from, message: input.message, printed: input.printed, presents });
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    const field = path[0] === "presents" && typeof path[1] === "number" ? (`to:${presents[path[1]].bookId}` as const) : (path[0] as PileField);
    return { ok: false, message, field };
  }
  const key = live?.key ?? crypto.randomBytes(18).toString("base64url");
  // Only over the link this was read with: two presses at once make one link, and a save never brings back a link turned off meanwhile.
  const saved = await db.order.updateMany({ where: { id: order.id, userId, giftKey: order.giftKey }, data: { giftKey: key, gift: parsed.data as unknown as Prisma.InputJsonValue } });
  if (saved.count !== 1) return { ok: false, message: "These gifts were changed a moment ago. Please check them and save again." };
  return { ok: true, key, made: !live };
}

/** What an order keeps once its gift link is off for good: neither the key nor the names and the note. */
export const NO_PILE = { giftKey: null, gift: Prisma.DbNull } as const;

/** Turns the one link off for good. Each book's own gift link, if it has one, isn't touched. */
export async function stopPile(userId: string, orderId: string): Promise<boolean> {
  return (await db.order.updateMany({ where: { id: orderId, userId }, data: NO_PILE })).count === 1;
}

/**
 * For when books are deleted: what to write on the orders whose link has them, so neither the present nor the
 * child's name stays behind. A link with no presents left is turned off, and one turned off meanwhile stays so.
 */
export async function dropFromPiles(userId: string, bookIds: string[]) {
  const orders = await db.order.findMany({ where: { userId, giftKey: { not: null } }, select: { id: true, giftKey: true, gift: true } });
  return orders.flatMap((o) => {
    const pile = pileOf(o)?.pile;
    const presents = pile?.presents.filter((p) => !bookIds.includes(p.bookId)) ?? [];
    if (pile && presents.length === pile.presents.length) return [];
    return db.order.updateMany({ where: { id: o.id, giftKey: o.giftKey }, data: pile && presents.length ? { gift: { ...pile, presents } as unknown as Prisma.InputJsonValue } : NO_PILE });
  });
}

const livePile = (key: string) => db.order.findFirst({ where: { giftKey: key, user: liveOwner }, select: { id: true, userId: true, status: true, giftKey: true, gift: true } });

export interface PilePresent {
  n: number;
  to: string;
  /** The tag has the name of the book's own star: it is in the brand's script. */
  starring: boolean;
  /** The shape of the book, for its parcel. */
  trim: { widthIn: number; heightIn: number };
  /** The book's cover, for once it is unwrapped (none of its pages). Null while a picture is missing. */
  cover: BookView | null;
}

export interface OpenedPile {
  /** Whose order it is (to greet the parent who made it); neither is sent to the browser of anyone else. */
  ownerId: string;
  orderId: string;
  from: string;
  message: string;
  presents: PilePresent[];
}

/** The presents behind a link, or null when there are none (never made, turned off or deleted). */
export async function openPile(key: string): Promise<OpenedPile | null> {
  if (!GIFT_KEY.test(key)) return null;
  const order = await livePile(key);
  const pile = order && pileOf(order)?.pile;
  if (!order || !pile) return null;
  const books = new Map((await db.book.findMany({ where: { id: { in: pile.presents.map((p) => p.bookId) }, userId: order.userId }, include: { pages: { orderBy: { index: "asc" } } } })).map((b) => [b.id, b]));
  const presents = await Promise.all(
    pile.presents.flatMap((p) => {
      const book = books.get(p.bookId);
      if (!book) return [];
      return [(async (): Promise<PilePresent> => ({ n: p.n, to: p.to, starring: isStar(p.to, book), trim: getTrim(book.trimSize), cover: giftComplete(book) ? { ...(await giftView(book, key, p.n)), pages: [] } : null }))()];
    }),
  );
  return presents.length ? { ownerId: order.userId, orderId: order.id, from: pile.from, message: pile.message, presents } : null;
}

/** One present of a link: its book to read, and the numbers of all the presents around it. */
export async function openPresent(key: string, n: number): Promise<(Omit<OpenedGift, "bookId"> & { all: number[] }) | null> {
  if (!GIFT_KEY.test(key)) return null;
  const order = await livePile(key);
  const pile = order && pileOf(order)?.pile;
  const present = pile?.presents.find((p) => p.n === n);
  if (!order || !pile || !present) return null;
  const books = await db.book.findMany({ where: { id: { in: pile.presents.map((p) => p.bookId) }, userId: order.userId }, select: { id: true } });
  const book = await db.book.findFirst({ where: { id: present.bookId, userId: order.userId }, include: { pages: { orderBy: { index: "asc" } } } });
  if (!book) return null;
  return {
    // The note is for all of them: it is on the page with the pile.
    gift: { to: present.to, from: pile.from, message: "", printed: pile.printed },
    ownerId: order.userId,
    starring: isStar(present.to, book),
    view: giftComplete(book) ? await giftView(book, key, n) : null,
    printedComing: pile.printed && (IN_FLIGHT_STATUSES as readonly string[]).includes(order.status),
    all: pile.presents.filter((p) => books.some((b) => b.id === p.bookId)).map((p) => p.n),
  };
}

/** The private link to one of a present's pictures ("3-cover-...", "3-p5-..."), or null when the link is off or there is no such picture. */
export async function presentPicture(key: string, name: string): Promise<string | null> {
  const [, n, slot] = /^(\d{1,3})-(.+)$/.exec(name) ?? [];
  if (!GIFT_KEY.test(key) || !slot) return null;
  const order = await livePile(key);
  const present = order && pileOf(order)?.pile.presents.find((p) => p.n === Number(n));
  return present ? pictureLink({ id: present.bookId, userId: order.userId }, slot) : null;
}
