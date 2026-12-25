/**
 * Several of an order's books behind one gift link: it opens to a pile of wrapped presents, each with its
 * child's name on the front, to unwrap and read one after another on the same iPad or phone. Every parent
 * can make them for an order they have paid for: as many links as there are families to send books to, each
 * with only the books chosen for it and nothing that tells of the others.
 *
 * A link follows the rules of a book's own gift link (lib/books/gift.ts), which each book can still have
 * beside it: /gift/ and a random key, no account needed, on until the parent turns it off, and none of the
 * account's ids in the page. Its key and what its tags say are an OrderGift, deleted when it is turned off.
 *
 * A present is known in a link by its number, which it keeps for as long as it is in it. The numbers are the
 * link's own: a book's place in the order would show that there are more. A book that is deleted is taken out
 * of what is kept (dropFromPiles), so its child's name goes with it.
 */
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Order, OrderGift } from "@prisma/client";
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

/** One of an order's links. */
export interface PileLink {
  id: string;
  key: string;
  pile: Pile;
  createdAt: Date;
}

const linkOf = (row: OrderGift): PileLink[] => {
  const pile = PileSchema.safeParse(row.gift);
  return pile.success ? [{ id: row.id, key: row.key, pile: pile.data, createdAt: row.createdAt }] : [];
};

/** What an order made on the one day it could have a single link kept of it. */
export const NO_PILE = { giftKey: null, gift: Prisma.DbNull } as const;

/** Moves such a link to a row of its own. It stays the same link, with the same key. */
async function adopt(where: Prisma.OrderWhereInput) {
  for (const o of await db.order.findMany({ where: { AND: [where, { giftKey: { not: null } }] }, select: { id: true, giftKey: true, gift: true } })) {
    await db.$transaction(async (tx) => {
      // Only one of two pages opened at the same moment moves it.
      const { count } = await tx.order.updateMany({ where: { id: o.id, giftKey: o.giftKey }, data: NO_PILE });
      if (count) await tx.orderGift.create({ data: { orderId: o.id, key: o.giftKey!, gift: (o.gift ?? {}) as Prisma.InputJsonValue } });
    });
  }
}

/** An order's links, the first made first. Show them only to the order's own parent: a key opens the books. */
export async function linksOf(order: Pick<Order, "id" | "giftKey">): Promise<PileLink[]> {
  if (order.giftKey) await adopt({ id: order.id });
  return (await db.orderGift.findMany({ where: { orderId: order.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).flatMap(linkOf);
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });
/** The names on some presents, in a sentence: "Madison, Riley and Murph". */
export const namesOn = (presents: Array<{ to: string }>) => list.format(new Set(presents.map((p) => p.to)));

/** A book of the order, as the page that wraps them lists it. */
export interface PileBook {
  bookId: string;
  title: string;
  /** The name its tag starts with: the one saved, else the one on the book's own gift link, else the child's. */
  to: string;
  /** In this link. A new link starts with every finished book that isn't in one yet. */
  picked: boolean;
  /** The names on each other link it is in. */
  elsewhere: string[];
  /** Every picture is there. */
  finished: boolean;
}

const PAGES = { pages: { select: { kind: true, imageKey: true } } } as const;

/** The order (this account's own and paid for) with its links and books, for the pages that wrap them; null when there is no such order. `live`: the link asked for (by its id, or by its key from a page as old as Order.giftKey), when it is on. */
export async function pileFor(userId: string, orderId: string, linkId?: string) {
  const order = await db.order.findFirst({ where: { id: orderId, userId, paidAt: { not: null } }, include: WITH_ITEMS });
  if (!order) return null;
  const links = await linksOf(order);
  const live = links.find((l) => l.id === linkId || l.key === linkId) ?? null;
  const others = links.filter((l) => l !== live);
  const ids = [...new Set(orderLines(order).flatMap((l) => l.bookId ?? []))];
  const found = new Map((await db.book.findMany({ where: { id: { in: ids }, userId }, include: PAGES })).map((b) => [b.id, b]));
  const own = ids.flatMap((id) => found.get(id) ?? []).map((b) => ({ ...b, single: giftOf(b)?.gift }));
  const books = own.map((b): PileBook => {
    const finished = b.status === "ready" && giftComplete(b);
    const saved = live?.pile.presents.find((p) => p.bookId === b.id);
    const elsewhere = others.filter((l) => l.pile.presents.some((p) => p.bookId === b.id)).map((l) => namesOn(l.pile.presents));
    return { bookId: b.id, title: b.title || "Your book", to: saved?.to ?? b.single?.to ?? starName(b), picked: live ? !!saved : finished && !elsewhere.length, elsewhere, finished };
  });
  return {
    order,
    links,
    live,
    books,
    printedComing: (IN_FLIGHT_STATUSES as readonly string[]).includes(order.status),
    /** Who the parent already said others of these books are from. */
    from: links.at(-1)?.pile.from ?? own.find((b) => b.single)?.single?.from ?? "",
  };
}

/** What the page gives a form as its `once`: crypto.randomUUID(). */
const ONCE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** "to:" and a book's id: the name on that book's present. */
export type PileField = "from" | "message" | "presents" | `to:${string}`;
export type SavePileResult = { ok: true; id: string; key: string; made: boolean } | { ok: false; message: string; field?: PileField };

/**
 * Makes a link, or with `linkId` changes what the presents of that one say (it stays the same link). `once`: an id
 * the form was given for the link it makes, so a button pressed twice makes one link, while two made on purpose
 * for two families are always two, however alike.
 */
export async function savePile(userId: string, orderId: string, input: { linkId?: string; once?: string; from: string; message: string; printed: boolean; presents: Array<{ bookId: string; to: string }> }): Promise<SavePileResult> {
  const found = await pileFor(userId, orderId, input.linkId);
  if (!found) return { ok: false, message: "Order not found." };
  const { order, links, live, books } = found;
  // A page left open never makes a new link in place of one turned off since.
  const off = { ok: false, message: "This link was turned off. Reload the page to see what is there now." } as const;
  if (input.linkId && !live) return off;
  if (!live && isReversed(order.status)) return { ok: false, message: "This order's payment was refunded or is disputed, so its books can't be sent as gifts." };
  const before = live?.pile.presents ?? [];
  let last = Math.max(0, ...before.map((p) => p.n));
  // In the order's own order, one present for each book.
  const presents = books.flatMap((b) => {
    const typed = input.presents.find((p) => p.bookId === b.bookId);
    // A book already in the pile may be having a picture drawn again: it can stay.
    return typed && (b.finished || (live && b.picked)) ? [{ n: before.find((p) => p.bookId === b.bookId)?.n ?? ++last, bookId: b.bookId, to: typed.to }] : [];
  });
  const parsed = PileSchema.safeParse({ from: input.from, message: input.message, printed: input.printed, presents });
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    const field = path[0] === "presents" && typeof path[1] === "number" ? (`to:${presents[path[1]].bookId}` as const) : (path[0] as PileField);
    return { ok: false, message, field };
  }
  const gift = parsed.data as unknown as Prisma.InputJsonValue;
  if (live) {
    // Never brings back one turned off meanwhile.
    const { count } = await db.orderGift.updateMany({ where: { id: live.id }, data: { gift } });
    return count ? { ok: true, id: live.id, key: live.key, made: false } : off;
  }
  const pressedTwice = (l?: PileLink) => (l && JSON.stringify(l.pile) === JSON.stringify(parsed.data) ? ({ ok: true, id: l.id, key: l.key, made: true } as const) : null);
  const already = pressedTwice(links.find((l) => l.id === input.once));
  if (already) return already;
  if (links.length >= MAX_ORDER_BOOKS) return { ok: false, message: `An order can have ${MAX_ORDER_BOOKS} links. Turn one off to make another.` };
  const create = (id?: string) => db.orderGift.create({ data: { id, orderId: order.id, key: crypto.randomBytes(18).toString("base64url"), gift } });
  try {
    const made = await create(ONCE.test(input.once ?? "") ? input.once : undefined);
    return { ok: true, id: made.id, key: made.key, made: true };
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    // The other press got there first, or the form was changed and sent once more.
    const first = pressedTwice((await linksOf(order)).find((l) => l.id === input.once));
    if (first) return first;
    const made = await create();
    return { ok: true, id: made.id, key: made.key, made: true };
  }
}

/** Turns one link off for good. The order's other links, and each book's own, aren't touched. */
export async function stopPile(userId: string, orderId: string, linkId: string): Promise<boolean> {
  return (await db.orderGift.deleteMany({ where: { id: linkId, orderId, order: { userId } } })).count === 1;
}

/**
 * For when books are deleted: what to write on the links that have them, so neither the present nor the
 * child's name stays behind. A link with no presents left is turned off, and one turned off meanwhile stays so.
 */
export async function dropFromPiles(userId: string, bookIds: string[]) {
  await adopt({ userId });
  return (await db.orderGift.findMany({ where: { order: { userId } } })).flatMap((row) => {
    const pile = linkOf(row)[0]?.pile;
    const presents = pile?.presents.filter((p) => !bookIds.includes(p.bookId)) ?? [];
    if (pile && presents.length === pile.presents.length) return [];
    const where = { id: row.id };
    return presents.length ? db.orderGift.updateMany({ where, data: { gift: { ...pile, presents } as unknown as Prisma.InputJsonValue } }) : db.orderGift.deleteMany({ where });
  });
}

/** The link a key opens, with what is needed of its order. */
async function livePile(key: string) {
  if (!GIFT_KEY.test(key)) return null;
  const find = () => db.orderGift.findFirst({ where: { key, order: { user: liveOwner } }, include: { order: { select: { id: true, userId: true, status: true } } } });
  let row = await find();
  if (!row) {
    await adopt({ giftKey: key });
    row = await find();
  }
  const link = row && linkOf(row)[0];
  return row && link ? { ...link, order: row.order } : null;
}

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
  /** Whose order it is and the link's id (to greet the parent who made it): never sent to anyone else's browser. */
  ownerId: string;
  orderId: string;
  linkId: string;
  from: string;
  message: string;
  presents: PilePresent[];
}

/** The presents behind a link, or null when there are none (never made, turned off or deleted). */
export async function openPile(key: string): Promise<OpenedPile | null> {
  const live = await livePile(key);
  if (!live) return null;
  const { order, pile } = live;
  const books = new Map((await db.book.findMany({ where: { id: { in: pile.presents.map((p) => p.bookId) }, userId: order.userId }, include: { pages: { orderBy: { index: "asc" } } } })).map((b) => [b.id, b]));
  const presents = await Promise.all(
    pile.presents.flatMap((p) => {
      const book = books.get(p.bookId);
      if (!book) return [];
      return [(async (): Promise<PilePresent> => ({ n: p.n, to: p.to, starring: isStar(p.to, book), trim: getTrim(book.trimSize), cover: giftComplete(book) ? { ...(await giftView(book, key, p.n)), pages: [] } : null }))()];
    }),
  );
  return presents.length ? { ownerId: order.userId, orderId: order.id, linkId: live.id, from: pile.from, message: pile.message, presents } : null;
}

/** One present of a link: its book to read, and the numbers of all the presents around it. */
export async function openPresent(key: string, n: number): Promise<(Omit<OpenedGift, "bookId"> & { all: number[] }) | null> {
  const live = await livePile(key);
  const present = live?.pile.presents.find((p) => p.n === n);
  if (!live || !present) return null;
  const { order, pile } = live;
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
  const live = slot ? await livePile(key) : null;
  const present = live?.pile.presents.find((p) => p.n === Number(n));
  return live && present ? pictureLink({ id: present.bookId, userId: live.order.userId }, slot) : null;
}
