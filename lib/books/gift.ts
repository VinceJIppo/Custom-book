/**
 * A book as a digital gift: a private link that opens like a wrapped present and then reads as a flip
 * book, with no account. It is for the days between ordering a printed book and its arrival, so a
 * parent can make one for a book they have ordered (admins for any finished book).
 *
 * - The link is /gift/ and a random key (lib/books/giftLink.ts). The parent sends it themselves, so we
 *   never ask for the other person's phone number or email address.
 * - It works until the parent turns it off, or the book, the child or the account is deleted. Turning it
 *   off throws the key away: a link that was turned off never works again.
 * - What a visitor gets is the finished book's words and pictures, who it is for and from, and the note.
 *   Nothing else of the account: no photos, no order details beyond "a printed copy is coming", and no ids
 *   in the page (only the pictures' short-lived storage links have them).
 * - Pictures go through /gift/<key>/picture/..., which checks the link each time and passes on to a
 *   short-lived private link. So a gift can sit wrapped on a phone all day and still open, and a link
 *   that was turned off shows no more pictures.
 *
 * One link can also hold several books of an order, each its own present: lib/books/pile.ts.
 */
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Book, Page } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { isAdminEmail } from "../admin";
import { getConfig } from "../config";
import { screenUrl } from "../images/screen";
import { IN_FLIGHT_STATUSES, REVERSED_STATUSES } from "../orders/status";
import { TEST_PRINTER } from "../providers/print/types";
import { storyContextFor } from "./context";
import { COMMAS } from "./cover";
import { heroCallName } from "./familyNames";
import { GIFT_KEY, giftPath } from "./giftLink";
import { readingSpeed } from "./readingSpeed";
import { buildBookView } from "./view";
import type { BookView } from "./viewTypes";

export const GIFT_LIMITS = { name: 60, message: 300 } as const;

/** One line, with no control characters. */
const oneLine = (s: string) => s.replace(/[\s\p{Cc}]+/gu, " ").trim();
/** Line breaks stay (two in a row at most); other control characters go. */
const note = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/[^\P{Cc}\n]/gu, "")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** The gift tag and the note, as typed by the parent and as saved on the book (Book.gift). */
export const GiftSchema = z.object({
  // The heading of the gift's page, so it follows the brand's rule for headings: a capital first letter and no comma.
  to: z
    .string()
    .transform((s) => oneLine(s).replace(/\p{L}/u, (c) => c.toUpperCase()))
    .pipe(
      z
        .string()
        .min(1, "Tell us who it's for.")
        .max(GIFT_LIMITS.name, `Please keep this to ${GIFT_LIMITS.name} characters.`)
        .refine((s) => !COMMAS.test(s), 'Names on the tag never have a comma. Try "and" instead.'),
    ),
  from: z.string().transform(oneLine).pipe(z.string().min(1, "Tell them who it's from.").max(GIFT_LIMITS.name, `Please keep this to ${GIFT_LIMITS.name} characters.`)),
  message: z.string().default("").transform(note).pipe(z.string().max(GIFT_LIMITS.message, `Please keep the note to ${GIFT_LIMITS.message} characters.`)),
  /** Say that a printed copy is coming in the mail, while an order with this book is on its way. */
  printed: z.boolean().default(false),
});
export type Gift = z.infer<typeof GiftSchema>;
export type GiftField = keyof Gift;

type BookWithPages = Book & { pages: Page[] };

/** The name a book's gift tag starts with: what the story calls its star. */
export const starName = (book: Parameters<typeof storyContextFor>[0]) => heroCallName(storyContextFor(book).child);

/** Is the tag for the book's own star? Theirs is the one name the script face is for. */
export const isStar = (to: string, book: Parameters<typeof storyContextFor>[0]) => to.toLowerCase() === starName(book).toLowerCase();

/** Every picture is there, so nobody unwraps a book with a gap in it. A picture being drawn again keeps the old one until then. */
export const giftComplete = (book: Pick<Book, "title" | "coverImageKey"> & { pages: Array<Pick<Page, "kind" | "imageKey">> }) =>
  !!book.title && !!book.coverImageKey && book.pages.some((p) => p.kind === "story") && book.pages.every((p) => p.kind !== "story" || !!p.imageKey);

/** Orders of this account with the book in them (orders from before the cart name their one book themselves). */
const withBook = (userId: string, bookId: string): Prisma.OrderWhereInput => ({ userId, paidAt: { not: null }, OR: [{ bookId }, { items: { some: { bookId } } }] });

/** May this person send the book as a digital gift? They ordered it (and the money wasn't taken back), or they are an admin. */
export async function giftAllowed(user: { id: string; email: string }, bookId: string): Promise<boolean> {
  if (isAdminEmail(user.email)) return true;
  return !!(await db.order.findFirst({ where: { ...withBook(user.id, bookId), status: { notIn: REVERSED_STATUSES } }, select: { id: true } }));
}

/** The order to go back to from the book's gift page: the one they came from (`cameFrom`), else the latest one with this book. Null for a book that was never ordered. */
export async function giftOrderId(userId: string, bookId: string, cameFrom?: string): Promise<string | null> {
  const orders = await db.order.findMany({ where: withBook(userId, bookId), select: { id: true }, orderBy: { createdAt: "desc" } });
  return (orders.find((o) => o.id === cameFrom) ?? orders[0])?.id ?? null;
}

/** A printed copy is paid for and hasn't arrived yet (a test order has none). */
export async function printedOnTheWay(userId: string, bookId: string): Promise<boolean> {
  return !!(await db.order.findFirst({ where: { ...withBook(userId, bookId), status: { in: IN_FLIGHT_STATUSES }, provider: { not: TEST_PRINTER }, NOT: { status: "paid", prepaid: true, printApprovedAt: null } }, select: { id: true } }));
}

/** The saved tag and note, or null when there is no live link. */
export function giftOf(book: Pick<Book, "shareEnabled" | "shareToken" | "gift">): { key: string; gift: Gift } | null {
  if (!book.shareEnabled || !book.shareToken) return null;
  const gift = GiftSchema.safeParse(book.gift);
  return gift.success ? { key: book.shareToken, gift: gift.data } : null;
}

/** The full address to send. */
export const giftUrl = (key: string) => `${getConfig().APP_URL.replace(/\/$/, "")}${giftPath(key)}`;

export type SaveGiftResult = { ok: true; key: string; made: boolean } | { ok: false; message: string; field?: GiftField };

/** Makes the gift link, or changes the tag and note of the one there is (the link stays the same). */
export async function saveGift(user: { id: string; email: string }, bookId: string, input: { to: string; from: string; message: string; printed: boolean }): Promise<SaveGiftResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId: user.id }, include: { pages: { select: { kind: true, imageKey: true } } } });
  if (!book) return { ok: false, message: "Book not found." };
  const parsed = GiftSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, message: issue.message, field: issue.path[0] as GiftField };
  }
  const live = giftOf(book);
  if (!live) {
    if (book.status !== "ready" || !giftComplete(book)) return { ok: false, message: "You can wrap this book as soon as every picture is finished." };
    if (!(await giftAllowed(user, bookId))) return { ok: false, message: "Order a printed copy first. Then you can send the book as a digital gift right away." };
  }
  const key = live?.key ?? crypto.randomBytes(18).toString("base64url");
  // Only over the link this was read with: two presses at once make one link, and a save never brings back a link turned off meanwhile.
  const saved = await db.book.updateMany({
    where: { id: book.id, userId: user.id, shareEnabled: book.shareEnabled, shareToken: book.shareToken },
    data: { shareEnabled: true, shareToken: key, gift: parsed.data as unknown as Prisma.InputJsonValue },
  });
  if (saved.count !== 1) return { ok: false, message: "This gift was changed a moment ago. Please check it and save again." };
  return { ok: true, key, made: !live };
}

/** Turns the link off for good: its key is thrown away with the tag and the note. */
export async function stopGift(userId: string, bookId: string): Promise<boolean> {
  const r = await db.book.updateMany({ where: { id: bookId, userId }, data: { shareEnabled: false, shareToken: null, gift: Prisma.DbNull } });
  return r.count === 1;
}

/** An account that is still there and wasn't turned away: only its links open. */
export const liveOwner = { deletedAt: null, approval: { not: "rejected" } } as const satisfies Prisma.UserWhereInput;
/** A link that is on. */
const live = (key: string): Prisma.BookWhereInput => ({ shareToken: key, shareEnabled: true, user: liveOwner });

export interface OpenedGift {
  gift: Gift;
  /** Whose book it is (to greet the parent who made it); never sent to the browser. */
  ownerId: string;
  bookId: string;
  /** The tag is for the book's own star. */
  starring: boolean;
  /** Null while a picture is missing. */
  view: BookView | null;
  /** The parent asked to say so, and a printed copy really is on its way. */
  printedComing: boolean;
}

/** The gift behind a link, or null when there is none (never made, turned off or deleted). */
export async function openGift(key: string): Promise<OpenedGift | null> {
  if (!GIFT_KEY.test(key)) return null;
  const book = await db.book.findFirst({ where: live(key), include: { pages: { orderBy: { index: "asc" } } } });
  const found = book && giftOf(book);
  if (!book || !found) return null;
  const { gift } = found;
  const [view, coming] = await Promise.all([giftComplete(book) ? giftView(book, key) : null, gift.printed ? printedOnTheWay(book.userId, book.id) : false]);
  return { gift, ownerId: book.userId, bookId: book.id, starring: isStar(gift.to, book), view, printedComing: coming };
}

/** Where a picture sits in the book: "cover", or "p" and its page's place. After the dash: changes with the picture, so a new one is never hidden by an old copy. */
const pictureName = (slot: string, imageKey: string) => `${slot}-${crypto.createHash("sha256").update(imageKey).digest("base64url").slice(0, 8)}`;

/**
 * The book as a visitor's browser gets it: words and picture links only, with none of the account's or the
 * book's ids. `present`: its number, when the link has several books (lib/books/pile.ts).
 */
export async function giftView(book: BookWithPages, key: string, present?: number): Promise<BookView> {
  const from = present === undefined ? "" : `${present}-`;
  const names = new Map<string, string>();
  if (book.coverImageKey) names.set(book.coverImageKey, pictureName("cover", book.coverImageKey));
  for (const p of book.pages) if (p.imageKey && !names.has(p.imageKey)) names.set(p.imageKey, pictureName(`p${p.index}`, p.imageKey));
  const view = await buildBookView(book, { resolveUrl: (k) => `${giftPath(key)}/picture/${from}${names.get(k)}` });
  return { ...view, id: "", warnings: [], voiceSpeed: await readingSpeed(), pages: view.pages.map((p) => ({ ...p, pageId: null })) };
}

/** The same book, with its id for the tester whose own it is: what they say with Send feedback is then about this book (components/feedback/reading.ts). */
export const viewFor = (user: { id: string; testerAt: Date | null } | null, gift: { ownerId: string; bookId: string; view: BookView }): BookView => (user?.testerAt && user.id === gift.ownerId ? { ...gift.view, id: gift.bookId } : gift.view);

/** How long a picture's private link works once handed out, and how long a browser may reuse it. */
export const GIFT_PICTURE_TTL = 600;
export const GIFT_PICTURE_REUSE = 240;

/** The private link to one of a gift's pictures, or null when the link is off or there is no such picture. */
export const giftPicture = async (key: string, name: string) => (GIFT_KEY.test(key) ? pictureLink(live(key), name) : null);

/** The private link to a book's cover ("cover-...") or a page's picture ("p5-..."), or null when there is no such book or picture. */
export async function pictureLink(where: Prisma.BookWhereInput, name: string): Promise<string | null> {
  const slot = /^(?:cover|p(\d{1,3}))(?=-|$)/.exec(name);
  if (!slot) return null;
  const index = slot[1] === undefined ? null : Number(slot[1]);
  const book = await db.book.findFirst({ where, select: { coverImageKey: true, pages: { where: { index: index ?? -1 }, select: { imageKey: true }, take: 1 } } });
  const imageKey = index === null ? book?.coverImageKey : book?.pages[0]?.imageKey;
  return imageKey ? screenUrl(imageKey, GIFT_PICTURE_TTL) : null;
}
