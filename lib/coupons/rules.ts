/**
 * What a coupon takes off an order, with no database: shared by checkout, the admin page and the
 * coupon's own page.
 *
 * - "book": one whole book. One hardcover copy, and (when the coupon says so) standard shipping. A faster
 *   delivery or more copies are paid by the buyer.
 * - "amount": money off the order.
 * - "percent": a part of the books' price off, never shipping (the printer's charge, passed on at cost).
 * - "test": the whole order, however it is sent. It becomes a test order: every step works, and nothing is
 *   printed or sent (lib/providers/print/practice.ts). The same account can use it more than once.
 */

/** The payment provider of an order that a coupon paid in full: there was no checkout, and no card. */
export const COUPON_PAYMENT = "coupon";

export const COUPON_KINDS = ["book", "amount", "percent", "test"] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];

export interface CouponTerms {
  kind: string;
  shipping: boolean;
  amountCents: number | null;
  percent: number | null;
}

/** An order's price in cents, as the coupon sees it. */
export interface CouponBasket {
  /** What the customer pays without a coupon. */
  totalCents: number;
  /** The shipping they chose, and the cheapest offered to that address. */
  shippingCents: number;
  cheapestShippingCents: number;
  /** One line for each book: its price for every copy. */
  books: Array<{ cents: number; quantity: number }>;
}

/** A card can't be charged less than this: a smaller rest is taken off too. */
export const SMALLEST_CHARGE_CENTS = 50;

/** What the coupon takes off, in whole cents: never more than the order. */
export function couponCents(c: CouponTerms, b: CouponBasket): number {
  const books = Math.max(0, b.totalCents - b.shippingCents);
  let off = 0;
  if (c.kind === "book") {
    // The dearest book, so it never matters which one is first in the cart.
    off = Math.max(0, ...b.books.map((x) => Math.ceil(x.cents / Math.max(1, x.quantity))));
    if (c.shipping) off += Math.min(b.shippingCents, b.cheapestShippingCents);
  } else if (c.kind === "amount") off = c.amountCents ?? 0;
  else if (c.kind === "percent") off = Math.round((books * (c.percent ?? 0)) / 100);
  else if (c.kind === "test") off = b.totalCents;
  off = Math.min(b.totalCents, Math.max(0, Math.round(off)));
  return off > 0 && b.totalCents - off < SMALLEST_CHARGE_CENTS ? b.totalCents : off;
}

const dollars = (cents: number) => (cents % 100 ? `$${(cents / 100).toFixed(2)}` : `$${cents / 100}`);

/** What it is worth, for a list or a price line: "One free book with shipping". */
export function couponLabel(c: CouponTerms): string {
  if (c.kind === "book") return c.shipping ? "One free book with shipping" : "One free book";
  if (c.kind === "amount") return `${dollars(c.amountCents ?? 0)} off`;
  if (c.kind === "test") return "Test order";
  return `${c.percent ?? 0}% off`;
}

/** The same in a sentence, for the person who gets it. */
export function couponPromise(c: CouponTerms): string {
  if (c.kind === "book")
    return c.shipping
      ? "It covers one whole book: the story, the pictures, one hardcover copy and standard shipping. You only pay if you want faster delivery or more copies."
      : "It covers one whole book: the story, the pictures and one hardcover copy. You pay for shipping, and for more copies if you want them.";
  if (c.kind === "amount") return `It takes ${dollars(c.amountCents ?? 0)} off your order.`;
  if (c.kind === "test") return "It pays for a test order, so you can try every step: writing the story, painting the pictures, approving the book and following the order. Nothing is printed or sent. It also makes you one of our testers: you'll see a Send feedback button on every page, and a few short questions you can skip.";
  return `It takes ${c.percent ?? 0}% off the price of your books. Shipping isn't included.`;
}

/** Letters and digits that can't be taken for one another (no I, L, O, 0 or 1). */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PREFIX = "STAR";
const RANDOM = 8;

/** A code from random numbers, one for each letter after STAR (each from 0 up to the alphabet's length). */
export const codeFrom = (numbers: number[]) => PREFIX + numbers.slice(0, RANDOM).map((n) => CODE_ALPHABET[n]).join("");
export const CODE_LETTERS = RANDOM;

/** The longest text a code is looked for in: a whole message with the coupon's link in it. */
export const CODE_TEXT_MAX = 1000;
const FOUR = `([${CODE_ALPHABET}]{4})`;
// %2F is a slash in a link that an email program put inside its own. No lookbehind: it stops the whole page on an iPhone older than iOS 16.4.
const WRITTEN_OUT = new RegExp(`(?:^|[^A-Z0-9]|%2F)${PREFIX}-${FOUR}-${FOUR}(?![A-Z0-9])`);

/**
 * The code in what someone typed, pasted or followed, as it is stored: capitals, no dashes. People paste the
 * coupon's link, the message it came in, or the code with the full stop after it, and type it with spaces or
 * without STAR. Null when there is no code in it.
 */
export function readCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > CODE_TEXT_MAX) return null;
  const text = raw
    .toUpperCase()
    .replace(/[\u2010-\u2015\u2212]/g, "-") // every kind of dash
    .replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, ""); // characters nobody sees
  const found = WRITTEN_OUT.exec(text);
  if (found) return PREFIX + found[1] + found[2];
  const typed = text.replace(/[^A-Z0-9]/g, "");
  const letters = typed.startsWith(PREFIX) ? typed.slice(PREFIX.length) : typed;
  return letters.length === RANDOM && [...letters].every((x) => CODE_ALPHABET.includes(x)) ? PREFIX + letters : null;
}

/** As people read it: STAR-7KQ4-M2XP */
export const showCode = (code: string) => (code.match(/.{1,4}/g) ?? [code]).join("-");

export const couponPath = (code: string) => `/coupon/${showCode(code)}`;

/** The code of a coupon's own page, or null for any other path. */
export const codeInPath = (path: string | null) => readCode(path?.match(/^\/coupon\/([^/?#]+)(?:[/?#]|$)/)?.[1]);
