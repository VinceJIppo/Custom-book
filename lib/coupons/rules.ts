/**
 * What a coupon takes off an order, with no database: shared by checkout, the admin page and the
 * coupon's own page.
 *
 * - "book": one whole book. One hardcover copy, and (when the coupon says so) standard shipping. A faster
 *   delivery or more copies are paid by the buyer.
 * - "amount": money off the order.
 * - "percent": a part of the books' price off, never shipping (the printer's charge, passed on at cost).
 */

/** The payment provider of an order that a coupon paid in full: there was no checkout, and no card. */
export const COUPON_PAYMENT = "coupon";

export const COUPON_KINDS = ["book", "amount", "percent"] as const;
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
  off = Math.min(b.totalCents, Math.max(0, Math.round(off)));
  return off > 0 && b.totalCents - off < SMALLEST_CHARGE_CENTS ? b.totalCents : off;
}

const dollars = (cents: number) => (cents % 100 ? `$${(cents / 100).toFixed(2)}` : `$${cents / 100}`);

/** What it is worth, for a list or a price line: "One free book with shipping". */
export function couponLabel(c: CouponTerms): string {
  if (c.kind === "book") return c.shipping ? "One free book with shipping" : "One free book";
  if (c.kind === "amount") return `${dollars(c.amountCents ?? 0)} off`;
  return `${c.percent ?? 0}% off`;
}

/** The same in a sentence, for the person who gets it. */
export function couponPromise(c: CouponTerms): string {
  if (c.kind === "book")
    return c.shipping
      ? "It covers one whole book: the story, the pictures, one hardcover copy and standard shipping. You only pay if you want faster delivery or more copies."
      : "It covers one whole book: the story, the pictures and one hardcover copy. You pay for shipping, and for more copies if you want them.";
  if (c.kind === "amount") return `It takes ${dollars(c.amountCents ?? 0)} off your order.`;
  return `It takes ${c.percent ?? 0}% off the price of your books. Shipping isn't included.`;
}

/** Letters and digits that can't be taken for one another (no I, L, O, 0 or 1). */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PREFIX = "STAR";
const RANDOM = 8;

/** A code from random numbers, one for each letter after STAR (each from 0 up to the alphabet's length). */
export const codeFrom = (numbers: number[]) => PREFIX + numbers.slice(0, RANDOM).map((n) => CODE_ALPHABET[n]).join("");
export const CODE_LETTERS = RANDOM;

/** What someone typed or followed, as it is stored: capitals, no dashes or spaces. Null when it can't be a code. */
export function readCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 60) return null;
  const code = raw.toUpperCase().replace(/[\s\-\u2010-\u2015]/g, "");
  return code.startsWith(PREFIX) && code.length === PREFIX.length + RANDOM && [...code.slice(PREFIX.length)].every((x) => CODE_ALPHABET.includes(x)) ? code : null;
}

/** As people read it: STAR-7KQ4-M2XP */
export const showCode = (code: string) => (code.match(/.{1,4}/g) ?? [code]).join("-");

export const couponPath = (code: string) => `/coupon/${showCode(code)}`;

/** The code of a coupon's own page, or null for any other path. */
export const codeInPath = (path: string | null) => readCode(path?.match(/^\/coupon\/([^/?#]+)(?:[/?#]|$)/)?.[1]);
