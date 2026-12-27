import type { PrintQuote, ShippingLevel } from "../providers/print/types";

export interface PricingConfig {
  /** Margin on the printer's charge for the book itself (printing, fulfillment and fees). Never on shipping. */
  marginPercent: number;
  marginFlatUsd: number;
  coverCardFees: boolean;
  /** An admin's own order: bought at cost, so no margin (the card fee still applies). */
  atCost?: boolean;
}

/** Stripe's standard card fee for US cards (used only to cover it in the price). */
export const CARD_FEE_PERCENT = 2.9;
export const CARD_FEE_FIXED_CENTS = 30;

/**
 * What the customer pays, with the internal breakdown stored on the order.
 * Customers see `customerLines` (margin is never shown to them); admins see everything.
 */
export interface CustomerQuote {
  currency: string;
  shippingLevel: ShippingLevel;
  /** The printer's full charge to you (print, shipping, fulfillment, fees, tax). */
  printer: PrintQuote;
  margin: number;
  /** Only on orders from when an account credit came with every book. */
  creditCharge?: number;
  cardFees: number;
  totalCents: number;
  /** Bought at cost by an admin: no margin. */
  atCost?: boolean;
  /** What the buyer's coupon takes off totalCents, and what it is worth in words. */
  coupon?: { label: string; cents: number };
  /** How many books the order holds, every copy counted (missing on orders from before the cart: 1). */
  copies?: number;
  arrivalMin?: string;
  arrivalMax?: string;
  quotedAt: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The customer's price for one print job (`copies` books, every copy counted). Shipping is passed
 * through at cost; the margin applies to everything else the printer charges, with the flat part
 * once per book. An admin's own order (`atCost`) has none.
 */
export function priceQuote(printer: PrintQuote, cfg: PricingConfig, arrival: { min?: string; max?: string } = {}, copies = 1): CustomerQuote {
  const books = Math.max(1, Math.floor(copies));
  const bookCost = Math.max(0, printer.total - printer.shippingCost);
  const margin = cfg.atCost ? 0 : round2((bookCost * cfg.marginPercent) / 100 + cfg.marginFlatUsd * books);
  const subtotalCents = Math.round((printer.total + margin) * 100);
  // Gross up so that after the card fee, what's left still covers cost + margin.
  const totalCents = cfg.coverCardFees ? Math.ceil((subtotalCents + CARD_FEE_FIXED_CENTS) / (1 - CARD_FEE_PERCENT / 100)) : subtotalCents;
  return {
    currency: printer.currency,
    shippingLevel: printer.shippingLevel,
    printer,
    margin,
    cardFees: round2((totalCents - subtotalCents) / 100),
    totalCents,
    ...(cfg.atCost ? { atCost: true } : {}),
    copies: books,
    arrivalMin: arrival.min,
    arrivalMax: arrival.max,
    quotedAt: new Date().toISOString(),
  };
}

/** What is left to pay once a coupon is taken off. */
export const chargeCents = (q: Pick<CustomerQuote, "totalCents" | "coupon">) => q.totalCents - (q.coupon?.cents ?? 0);

/** What an order took by card: its price without the part a coupon (or, long ago, account credits) covered. */
export const cardCents = (o: { totalCents: number; creditCents: number; couponCents: number }) => o.totalCents - o.creditCents - o.couponCents;

export interface PriceLine {
  key: string;
  label: string;
  cents: number;
}

/** A book in an order, for the customer's price lines. */
export interface BookLine {
  title: string;
  quantity: number;
}

/**
 * The breakdown customers see. Printing, fulfillment and fees, the card fee allowance and the
 * margin roll up into one line per book; shipping and the account credit are their own lines.
 * The books share their part in proportion to what the printer charges for each (evenly per copy
 * when it doesn't say). The lines always add up to what is charged exactly (the last book takes any
 * rounding); a coupon is the last one, below zero.
 */
export function customerLines(quote: Pick<CustomerQuote, "printer" | "creditCharge" | "totalCents" | "coupon">, books: string | BookLine[]): PriceLine[] {
  const shipping = Math.round(quote.printer.shippingCost * 100);
  const credit = Math.round((quote.creditCharge ?? 0) * 100);
  const list = typeof books === "string" ? [{ title: books, quantity: 1 }] : books.length ? books : [{ title: "Your books", quantity: 1 }];
  const bookCents = quote.totalCents - shipping - credit;
  const costs = quote.printer.itemCosts;
  const weights = costs && costs.length === list.length && costs.every((c) => c > 0) ? costs : list.map((b) => Math.max(1, b.quantity));
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  let left = bookCents;
  const lines: PriceLine[] = list.map((b, i) => {
    const cents = i === list.length - 1 ? left : Math.round((bookCents * weights[i]) / totalWeight);
    left -= cents;
    const copies = b.quantity > 1 ? ` (${b.quantity} copies)` : "";
    return { key: list.length === 1 ? "book" : `book-${i}`, label: `Book: ${b.title}${copies}`, cents };
  });
  lines.push({ key: "shipping", label: list.length > 1 || list[0].quantity > 1 ? "Shipping (all books together)" : "Shipping", cents: shipping });
  if (credit > 0) lines.push({ key: "credit", label: "Account credit", cents: credit });
  if (quote.coupon) lines.push({ key: "coupon", label: `Coupon: ${quote.coupon.label}`, cents: -quote.coupon.cents });
  return lines;
}

export function formatMoney(cents: number, currency = "USD") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

export const SHIPPING_LABELS: Record<ShippingLevel, string> = {
  MAIL: "Standard mail",
  PRIORITY_MAIL: "Priority mail",
  GROUND_HD: "Ground (home delivery)",
  GROUND_BUS: "Ground (business)",
  GROUND: "Ground",
  EXPEDITED: "Expedited (2-day)",
  EXPRESS: "Express (overnight)",
};
