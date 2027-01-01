/**
 * Print orders: quote, checkout, send to the printer after payment, and keep
 * the status up to date. The flow:
 *
 *   shippingQuotes -> startCheckout (order "awaiting_payment")
 *   -> customer pays -> fulfillCheckout (webhook or return page; runs once)
 *   -> "paid" + order.submit job -> print job created ("created")
 *   -> webhooks / polling -> in_production, shipped, delivered (or rejected)
 *
 * A book is bought before it is written (lib/books/paid.ts): its first order is `prepaid`. Paying
 * starts the book instead of the printer, and the order waits as "paid" until the parent approves
 * the finished book (approveForPrint), which sends it to the printer, or their time to look it over is up (./lookOver.ts).
 *
 * Prices are always recalculated on the server; nothing the browser sends
 * about money is trusted. The coupon saved on the buyer's account (lib/coupons) comes off the price;
 * one that covers all of it leaves nothing to pay, so that order is paid as it is placed.
 */
import { DISPUTED, isBookPaid, needsBuying, notYetPrintable, plannedPages, reversedPayment, startLookOver, startPaidBook, storyPagesOf, titleBeforeWriting, UNPAID, waitingOrderFor, waitsForApproval } from "../books/paid";
import { starDrawn } from "../books/preview";
import { ensurePrintFiles } from "../books/export";
import { closeCheckouts } from "./closeCheckouts";
import { LOCK_BUSY, withMoneyLock } from "../spending/lock";
import { orderingOpen, paymentsCount, printsForReal } from "../payments/realMoney";
import { holdCoupon, spendCoupon, usableCoupon } from "../coupons/service";
import { COUPON_PAYMENT, couponCents, couponLabel } from "../coupons/rules";
import { forgetPayer } from "../payments/payer";
import type { Book, BookExport, Coupon, Order, Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { log, errorMessage } from "../log";
import { enqueue } from "../jobs/queue";
import { getStorage, keys } from "../storage";
import { getPaymentProvider, getPrintRouter } from "../providers/registry";
import type { PaymentEvent } from "../providers/payment/types";
import { WebhookSignatureError, type PrintItem, type PrintOrderState, type PrintProvider, type ProductSpec, type ShippingAddress, type ShippingLevel, type ShippingOption, SHIPPING_LEVELS, TEST_PRINTER } from "../providers/print/types";
import { buildBookView } from "../books/view";
import { isAdminEmail } from "../admin";
import { alertSetupProblem, emailAdminsOnce } from "../adminMail";
import { brandedHtml } from "../email/layout";
import { ProviderAuthError } from "../providers/types";
import { notifyOrderStatus } from "./notify";
import { GiftNoteSchema, parseAddress } from "./address";
import type { Delivery } from "./delivery";
import { cardCents, chargeCents, customerLines, priceQuote, type BookLine, type CustomerQuote, type PricingConfig } from "./pricing";
import { bookLinesOf, copiesIn, MAX_COPIES, MAX_ORDER_BOOKS, orderLines, orderTitle, WITH_ITEMS, type OrderLine, type OrderWithItems } from "./items";
import { BOOK_FOR_LABEL, canCancel, isReversed, isTestOrder, OPEN_PRINT_STATUSES, orderLabel, PRINT_STOPPED, printerIsDone, STOPPED_BY_ADMIN, stoppedByAdmin, printerStatus, printerStillWorking, pushHistory, REVERSED_STATUSES, shouldApply, statusBeforeDispute, STATUS_LABELS, type OrderStatus } from "./status";

export type Result<T> = ({ ok: true } & T) | { ok: false; message: string; errors?: Record<string, string> };

/**
 * How the buyer's order is priced. An admin buys at cost: what the printer charges, plus the card
 * fee the payment service keeps, with no margin. Everyone else pays the margin.
 */
export function pricingConfig(email: string): PricingConfig {
  const c = getConfig();
  if (isAdminEmail(email)) return { marginPercent: 0, marginFlatUsd: 0, coverCardFees: c.ORDER_COVER_CARD_FEES, atCost: true };
  return { marginPercent: c.ORDER_MARGIN_PERCENT, marginFlatUsd: c.ORDER_MARGIN_FLAT_USD, coverCardFees: c.ORDER_COVER_CARD_FEES };
}

/** Print files that can be ordered: rendered, preflight passed, and made from the book as it is now. */
export async function orderableExports(userId: string, bookId: string) {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, include: { pages: true } });
  if (!book) return { book: null, exports: [] };
  if (book.status !== "ready") return { book, exports: [] };
  const currentKey = book.pages.length ? (await buildBookView(book)).contentKey : "";
  const exports = await db.bookExport.findMany({ where: { bookId, userId, status: "ready", preflightOk: true }, orderBy: { createdAt: "desc" } });
  const router = getPrintRouter();
  const products = await router.allProducts();
  return {
    book,
    exports: exports
      .filter((e) => e.contentKey === currentKey && e.validationStatus !== "failed")
      .map((e) => ({ export: e, product: products.find((p) => p.id === e.productId) }))
      .filter((x): x is { export: typeof x.export; product: NonNullable<typeof x.product> } => !!x.product),
  };
}

async function loadOrderable(userId: string, bookId: string, exportId: string) {
  const { book, exports } = await orderableExports(userId, bookId);
  if (!book) return { error: "Book not found." } as const;
  const found = exports.find((x) => x.export.id === exportId);
  if (!found) return { error: "Those print files are out of date or didn't pass the checks. Make new print files first." } as const;
  if (!found.export.pageCount || !found.export.interiorKey || !found.export.coverKey) return { error: "The print files are incomplete. Make new print files." } as const;
  return { book, exp: found.export, product: found.product } as const;
}

export interface ShippingQuote extends CustomerQuote {
  label?: string;
}

/** One book to order: which print files (none for a book bought before it's made), and how many copies. */
export interface OrderLineInput {
  bookId: string;
  exportId: string;
  quantity: number;
}

interface LoadedLine {
  book: Book & { preview?: { title: string | null } | null };
  /** Null for a book bought before it's made. */
  exp: BookExport | null;
  pageCount: number;
  product: ProductSpec;
  quantity: number;
}

export const NOT_OPEN = "Ordering isn't open yet, so nothing can be bought today. Your book is saved and will be here when it is.";
/** The same, for someone whose coupon doesn't cover the whole order. */
export const notOpen = (coupon: object | null) => (coupon ? `${NOT_OPEN} So is your coupon: it comes off the price then.` : NOT_OPEN);

const ALREADY_BOUGHT = "This book has been bought already. You'll find it on your Orders page.";

const DRAWING_GONE = "The drawing this book was made with has been deleted, so we can't paint it. Start a new book to use a newer drawing.";

/** A book bought before it is written: always one hardcover copy, with the pages it will have. */
async function prepaidLine(book: LoadedLine["book"]): Promise<{ error: string } | { line: LoadedLine }> {
  const product = (await getPrintRouter().allProducts()).find((p) => p.trimSize === book.trimSize && p.binding === "hardcover");
  if (!product) return { error: "This book's size can't be printed as a hardcover." };
  return { line: { book, exp: null, pageCount: plannedPages(storyPagesOf(book), product.pageRules), product, quantity: 1 } };
}

/** Checks every book can be ordered from those print files, in those numbers; or the one book that is bought before it's made. */
async function loadLines(userId: string, input: OrderLineInput[], email: string): Promise<{ error: string } | { lines: LoadedLine[] }> {
  if (!input.length) return { error: "Add a book to order first." };
  if (input.length === 1 && !input[0].exportId) {
    const book = await db.book.findFirst({ where: { id: input[0].bookId, userId }, include: { preview: { select: { title: true } } } });
    if (!book) return { error: "Book not found." };
    if (!(await needsBuying(book, email))) return { error: ALREADY_BOUGHT };
    if ((await reversedPayment(book.id)) === "disputed") return { error: DISPUTED };
    if (book.status === UNPAID && !(await starDrawn(book))) return { error: DRAWING_GONE };
    const p = await prepaidLine(book);
    return "error" in p ? p : { lines: [p.line] };
  }
  if (input.length > MAX_ORDER_BOOKS) return { error: `One order can hold up to ${MAX_ORDER_BOOKS} different books.` };
  const seen = new Set<string>();
  const lines: LoadedLine[] = [];
  for (const l of input) {
    if (seen.has(l.bookId)) return { error: "A book is in the order twice. Change its number of copies instead." };
    seen.add(l.bookId);
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_COPIES) return { error: `Choose from 1 to ${MAX_COPIES} copies of each book.` };
    const o = await loadOrderable(userId, l.bookId, l.exportId);
    if ("error" in o) return { error: input.length > 1 && o.book ? `${o.book.title ?? "A book"}: ${o.error}` : o.error! };
    const problem = await notYetPrintable(o.book, email);
    if (problem) return { error: input.length > 1 ? `${o.book.title ?? "A book"}: ${problem}` : problem };
    lines.push({ book: o.book, exp: o.exp, pageCount: o.exp.pageCount!, product: o.product, quantity: l.quantity });
  }
  return { lines };
}

/** Undoes an order whose coupon stopped working while it was being placed. */
class CouponGoneError extends Error {}
const COUPON_CHANGED = { ok: false as const, message: "Your coupon changed since these prices. Get new prices and check them.", couponChanged: true as const };

/** Thrown when the books can't go in one print job. */
class MixedPrintersError extends Error {}

/** The printer for these books (all of them go in one print job) and what to tell it. */
async function printJobFor(lines: LoadedLine[], address: ShippingAddress): Promise<{ provider: PrintProvider; items: PrintItem[]; products: ProductSpec[] }> {
  const router = getPrintRouter();
  const chosen = [];
  for (const l of lines) chosen.push(await router.choose(l.product.id, address));
  const provider = chosen[0].provider;
  if (chosen.some((c) => c.provider.name !== provider.name)) throw new MixedPrintersError("These books are printed by different printers, so they can't ship together. Order them separately.");
  return { provider, products: chosen.map((c) => c.product), items: chosen.map((c, i) => ({ product: c.product, pageCount: lines[i].pageCount, quantity: lines[i].quantity })) };
}

const titleOf = titleBeforeWriting;
/** When it gets there. The printer's dates count from today, so a book still to be made has only the days it takes. */
const deliveryOf = (lines: LoadedLine[], opt: ShippingOption): Delivery => ({
  ...(lines.some((l) => !l.exp) ? {} : { arrivalMin: opt.arrivalMin, arrivalMax: opt.arrivalMax }),
  daysMin: opt.daysMin,
  daysMax: opt.daysMax,
  transitDays: opt.transitDays,
  tracked: opt.traceable,
});
const booksOf = (lines: LoadedLine[]): BookLine[] => lines.map((l) => ({ title: titleOf(l.book), quantity: l.quantity }));

/**
 * Whether this order can be placed at this price. Until checkout takes real money a test card must
 * never pay for a book on the live site, so only an admin buys, or someone whose coupon covers it all.
 * With a test coupon it doesn't matter whether the printer prints: a test order never goes there.
 */
const canPlace = (email: string, q: CustomerQuote, coupon: Coupon | null) => paymentsCount(email) || (chargeCents(q) === 0 && (printsForReal() || coupon?.kind === "test"));

/** The price with the buyer's coupon taken off. */
function withCoupon(q: CustomerQuote, coupon: Coupon | null, lines: LoadedLine[], options: ShippingOption[]): CustomerQuote {
  if (!coupon) return q;
  const shippingCents = Math.round(q.printer.shippingCost * 100);
  // The cheapest way to this address, at this way's rate of tax (the printer lists options without it).
  const mine = options.find((o) => o.level === q.shippingLevel)?.costExclTax ?? 0;
  const least = Math.min(...options.map((o) => o.costExclTax));
  const books = booksOf(lines);
  const prices = customerLines(q, books);
  const cents = couponCents(coupon, {
    totalCents: q.totalCents,
    shippingCents,
    cheapestShippingCents: mine > 0 ? Math.round((shippingCents * least) / mine) : shippingCents,
    books: books.map((b, i) => ({ cents: prices[i].cents, quantity: b.quantity })),
  });
  return cents > 0 ? { ...q, coupon: { label: couponLabel(coupon), cents } } : q;
}

/** The single book of the order page as a line, or the given lines. */
type LinesOrBook = { bookId: string; exportId: string } | { lines: OrderLineInput[] };
const linesFrom = (input: LinesOrBook): OrderLineInput[] => ("lines" in input ? input.lines : [{ bookId: input.bookId, exportId: input.exportId, quantity: 1 }]);

/**
 * One price per shipping speed for these books to this address (what the customer sees). Every
 * book goes in one print job, so they ship together with one shipping charge.
 */
export async function shippingQuotes(
  userId: string,
  input: LinesOrBook & { address: unknown },
): Promise<Result<{ quotes: CustomerQuote[]; bookTitle: string; books: BookLine[]; address: ShippingAddress; warnings: string[]; suggestion?: Partial<ShippingAddress> }>> {
  const parsed = parseAddress(input.address);
  if (!parsed.ok) return { ok: false, message: "Please check the address.", errors: parsed.errors };
  const buyer = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const o = await loadLines(userId, linesFrom(input), buyer.email);
  if ("error" in o) return { ok: false, message: o.error };
  const coupon = await usableCoupon(userId);
  const copies = copiesIn(o.lines);
  if (!orderingOpen(buyer.email, coupon, copies)) return { ok: false, message: notOpen(coupon) };
  const pricing = pricingConfig(buyer.email);
  try {
    const { provider, items } = await printJobFor(o.lines, parsed.address);
    const options = await provider.shippingOptions(items, parsed.address);
    if (!options.length) return { ok: false, message: "The printer doesn't ship to this address. Check the country and postcode." };
    const all = await Promise.all(
      options.map(async (opt) => withCoupon(priceQuote(await provider.quote(items, parsed.address, opt.level), pricing, deliveryOf(o.lines, opt), copies), coupon, o.lines, options)),
    );
    const quotes = all.filter((q) => canPlace(buyer.email, q, coupon)).sort((a, b) => a.totalCents - b.totalCents);
    if (!quotes.length) return { ok: false, message: notOpen(coupon) };
    const first = quotes[0]?.printer;
    return {
      ok: true,
      quotes,
      bookTitle: orderTitle(o.lines.map((l) => titleOf(l.book))),
      books: booksOf(o.lines),
      address: parsed.address,
      warnings: first?.addressWarnings?.map((w) => w.message) ?? [],
      suggestion: first?.suggestedAddress,
    };
  } catch (err) {
    if (err instanceof ProviderAuthError) return setupProblem(err, buyer.email, "We can't reach the printer right now, so shipping prices aren't available. We've been told and are fixing it. Please try again later.");
    if (err instanceof MixedPrintersError) return { ok: false, message: err.message };
    log.warn("Shipping quote failed", { err: errorMessage(err) });
    return { ok: false, message: `The printer couldn't price this address: ${friendly(err)}` };
  }
}


const ORDERS_PAUSED = "We can't take orders right now. We've been told and are fixing it. Please try again later.";

/**
 * The site's own settings stopped the printer or the payment service (refused keys, or live keys
 * while live orders are off): the owner has to fix them. The customer gets `customerMessage`, an
 * admin sees the detail, and the admins get one email a day while it lasts.
 */
async function setupProblem(err: ProviderAuthError, email: string, customerMessage: string): Promise<{ ok: false; message: string }> {
  log.error("Order settings problem", { err: errorMessage(err) });
  await alertSetupProblem(errorMessage(err)).catch((e) => log.warn("Settings alert not sent", { err: errorMessage(e) }));
  return { ok: false, message: isAdminEmail(email) ? `Admin only: ${friendly(err)}` : customerMessage };
}

function friendly(err: unknown) {
  const m = errorMessage(err);
  // Provider errors can be long JSON; keep the start.
  return m.length > 300 ? `${m.slice(0, 300)}...` : m;
}

/** A failure that trying again won't fix (the job gives up at once and the order needs a person). */
const permanent = (message: string) => Object.assign(new Error(message), { permanent: true });

async function freezeFiles(order: { id: string; userId: string }, book: { id: string; childId: string }, exp: { interiorKey: string | null; coverKey: string | null }, attempt: number) {
  const storage = getStorage();
  const out: { interiorPdfKey: string; coverPdfKey: string } = {
    interiorPdfKey: keys.orderFile(order.userId, book.childId, book.id, order.id, "interior", attempt),
    coverPdfKey: keys.orderFile(order.userId, book.childId, book.id, order.id, "cover", attempt),
  };
  for (const [from, to] of [
    [exp.interiorKey, out.interiorPdfKey],
    [exp.coverKey, out.coverPdfKey],
  ] as const) {
    const obj = from ? await storage.get(from) : null;
    if (!obj) throw permanent("The print files are missing. Make new print files.");
    await storage.put(to, obj.data, "application/pdf");
  }
  return out;
}

/**
 * Copies one book's print files into the order's own files: the exact files the printer gets,
 * kept with the order. Done when the order is sent, not at checkout, so a cart of many books
 * never makes the checkout page wait for big copies.
 */
async function freezeLine(order: { id: string; userId: string }, line: OrderLine, attempt: number): Promise<OrderLine> {
  const book = line.bookId ? await db.book.findUnique({ where: { id: line.bookId }, select: { id: true, childId: true } }) : null;
  if (!book) throw permanent(`The book "${line.bookTitle || "Your book"}" was deleted, so it can't be printed.`);
  const exp = line.exportId ? await db.bookExport.findUnique({ where: { id: line.exportId }, select: { interiorKey: true, coverKey: true } }) : null;
  if (!exp) throw permanent(`The print files for "${line.bookTitle || "Your book"}" are missing. Make new print files and send the order again.`);
  const out = await freezeFiles(order, book, exp, attempt);
  if (line.id) await db.orderItem.update({ where: { id: line.id }, data: out });
  else await db.order.update({ where: { id: order.id }, data: out });
  return { ...line, ...out };
}

/** Removes the order's copies of the print files (every book's). */
async function deleteFrozen(order: OrderWithItems) {
  const storage = getStorage();
  const all = [order.interiorPdfKey, order.coverPdfKey, ...(order.items ?? []).flatMap((i) => [i.interiorPdfKey, i.coverPdfKey])];
  for (const k of all) if (k) await storage.delete(k).catch(() => undefined);
}

/** How many times the order was sent to the printer again (each time gets its own copies of the files). */
function sentAgainCount(history: Prisma.JsonValue | null) {
  return Array.isArray(history) ? (history as Array<{ message?: string }>).filter((h) => h?.message?.startsWith("Sent again")).length : 0;
}

/**
 * The order's id at the printer. Each sending (the first, and each "send again" with new files) has its own,
 * so a retry finds this sending's print job and never the earlier, rejected one.
 */
function externalIdOf(order: Pick<Order, "id" | "statusHistory">) {
  const copyNumber = sentAgainCount(order.statusHistory) + 1;
  return copyNumber > 1 ? `${order.id}-${copyNumber}` : order.id;
}

/**
 * Creates the order at a freshly calculated price and opens a checkout. Returns where to send the
 * browser. One book from its order page, or several (`lines`); `fromCart` when they come from the
 * cart, which they leave once the order is paid. Every book goes in one print job, shipped together.
 * `couponCode` names the coupon in the prices the buyer saw ("" for none), so an order never costs
 * more than it said because a coupon ran out meanwhile. One at a time for each account, so two tabs
 * never leave two payment pages open for one book or one coupon.
 */
export async function startCheckout(userId: string, input: CheckoutInput, opts: { fromCart?: boolean } = {}): Promise<CheckoutResult> {
  return withMoneyLock<CheckoutResult>(userId, { ok: false, message: LOCK_BUSY }, () => startCheckoutLocked(userId, input, opts));
}

type CheckoutInput = LinesOrBook & { address: unknown; giftNote?: string; shippingLevel: string; couponCode?: string };
type CheckoutResult = Result<{ orderId: string; url: string }> | { ok: false; message: string; couponChanged: true };

async function startCheckoutLocked(userId: string, input: CheckoutInput, opts: { fromCart?: boolean }): Promise<CheckoutResult> {
  const level = SHIPPING_LEVELS.find((l) => l === input.shippingLevel) as ShippingLevel | undefined;
  if (!level) return { ok: false, message: "Choose a shipping option." };
  const gift = GiftNoteSchema.safeParse(input.giftNote);
  if (!gift.success) return { ok: false, message: gift.error.issues[0].message, errors: { giftNote: gift.error.issues[0].message } };
  const parsed = parseAddress(input.address);
  if (!parsed.ok) return { ok: false, message: "Please check the address.", errors: parsed.errors };
  const buyer = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const o = await loadLines(userId, linesFrom(input), buyer.email);
  if ("error" in o) return { ok: false, message: o.error };
  const lines = o.lines;
  const prepaid = lines.some((l) => !l.exp);
  const copies = copiesIn(lines);
  const coupon = await usableCoupon(userId);
  if (input.couponCode !== undefined && input.couponCode !== (coupon?.code ?? "")) return COUPON_CHANGED;

  let quote: CustomerQuote;
  let job: Awaited<ReturnType<typeof printJobFor>>;
  try {
    job = await printJobFor(lines, parsed.address);
    const options = await job.provider.shippingOptions(job.items, parsed.address);
    const opt = options.find((x) => x.level === level);
    if (!opt) return { ok: false, message: "That shipping option isn't available for this address any more. Get new prices and choose again." };
    quote = withCoupon(priceQuote(await job.provider.quote(job.items, parsed.address, level), pricingConfig(buyer.email), deliveryOf(lines, opt), copies), coupon, lines, options);
  } catch (err) {
    if (err instanceof ProviderAuthError) return setupProblem(err, buyer.email, ORDERS_PAUSED);
    if (err instanceof MixedPrintersError) return { ok: false, message: err.message };
    return { ok: false, message: `The printer couldn't price this order: ${friendly(err)}` };
  }

  if (!canPlace(buyer.email, quote, coupon)) return { ok: false, message: notOpen(coupon) };

  // One payment for a book still to be made, and one order for a coupon: an earlier checkout left open is closed first.
  const used = quote.coupon ? coupon! : null;
  const problem =
    (prepaid && (await closeEarlierCheckouts(userId, { bookId: lines[0].book.id, prepaid: true }, "Your payment has just gone through, so this book is bought. You'll find it on your Orders page."))) ||
    (used && (await closeEarlierCheckouts(userId, { couponUse: { couponId: used.id } }, "An order with this coupon has just been paid, so it can't be used again. You'll find the order on your Orders page.")));
  if (problem) return { ok: false, message: problem };
  // Paid on an earlier checkout while the printer was working out the price: closing that one couldn't tell.
  if (prepaid && (await isBookPaid(lines[0].book.id))) return { ok: false, message: ALREADY_BOUGHT };

  // The print files are copied for the printer once the order is paid: they must still be there.
  const storage = getStorage();
  for (const l of lines) {
    if (!l.exp) continue;
    const there = !!l.exp.interiorKey && !!l.exp.coverKey && (await storage.exists(l.exp.interiorKey)) && (await storage.exists(l.exp.coverKey));
    if (!there) return { ok: false, message: `${lines.length > 1 ? `${titleOf(l.book)}: ` : ""}The print files are missing. Make new print files.` };
  }

  // Nothing left to pay: there is no checkout, and the order is paid as it is placed.
  const payment = chargeCents(quote) === 0 ? null : getPaymentProvider();
  const first = lines[0];
  const title = orderTitle(lines.map((l) => titleOf(l.book)));
  const row = {
    userId,
    // The first book stands for the order in lists and job records; every book is an item.
    bookId: first.book.id,
    bookTitle: title,
    exportId: first.exp?.id,
    prepaid,
    productId: job.products[0].id,
    productSku: job.products[0].sku,
    // A test order names the practice printer from the start, so no later step can send it to a real one.
    provider: used?.kind === "test" ? TEST_PRINTER : job.provider.name,
    pageCount: first.pageCount,
    status: "awaiting_payment",
    statusHistory: pushHistory(null, { status: "awaiting_payment", message: "Checkout started" }) as unknown as Prisma.InputJsonValue,
    address: parsed.address as unknown as Prisma.InputJsonValue,
    giftNote: gift.data,
    shippingLevel: level,
    quote: quote as unknown as Prisma.InputJsonValue,
    currency: quote.currency,
    totalCents: quote.totalCents,
    couponCents: quote.coupon?.cents ?? 0,
    paymentProvider: payment?.name ?? COUPON_PAYMENT,
    estimatedArrival: quote.arrivalMax,
    fromCart: !!opts.fromCart,
    items: {
      create: lines.map((l, i) => ({
        bookId: l.book.id,
        bookTitle: titleOf(l.book),
        exportId: l.exp?.id,
        productId: job.products[i].id,
        productSku: job.products[i].sku,
        pageCount: l.pageCount,
        quantity: l.quantity,
        position: i,
      })),
    },
  } satisfies Prisma.OrderUncheckedCreateInput;
  let order: Order;
  try {
    order = await db.$transaction(async (tx) => {
      const o = await tx.order.create({ data: row });
      // Another account may have taken the coupon's last use a moment ago: then this order is undone.
      if (used && !(await holdCoupon(tx, used.id, userId, o.id, quote.coupon!.cents)).ok) throw new CouponGoneError();
      return o;
    });
  } catch (err) {
    if (err instanceof CouponGoneError) return COUPON_CHANGED;
    throw err;
  }
  if (!payment) {
    await markPaid(order.id, `${COUPON_PAYMENT}-${order.id}`);
    return { ok: true, orderId: order.id, url: `/orders/${order.id}` };
  }
  try {
    const appUrl = getConfig().APP_URL.replace(/\/$/, "");
    const one = lines.length === 1 && copies === 1;
    const session = await payment.createCheckout({
      orderId: order.id,
      amountCents: chargeCents(quote),
      currency: quote.currency.toLowerCase(),
      productName: one ? `${titleOf(first.book)} (${job.products[0].label})` : `${copies} printed picture books`,
      description: one
        ? `Printed picture book, ${first.pageCount} pages, shipped to ${parsed.address.name}`
        : `${lines.map((l) => (l.quantity > 1 ? `${titleOf(l.book)} (${l.quantity} copies)` : titleOf(l.book))).join("; ")}. Printed and shipped together to ${parsed.address.name}`.slice(0, 500),
      customerEmail: buyer.email.endsWith(".local") ? undefined : buyer.email,
      successUrl: `${appUrl}/orders/${order.id}?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: opts.fromCart ? `${appUrl}/cart?cancelled=${order.id}` : `${appUrl}/books/${first.book.id}/order?cancelled=${order.id}`,
    });
    await db.order.update({ where: { id: order.id }, data: { checkoutSessionId: session.id } });
    return { ok: true, orderId: order.id, url: session.url };
  } catch (err) {
    log.error("Could not start checkout", { err: errorMessage(err) });
    await db.order.delete({ where: { id: order.id } }).catch(() => undefined);
    if (err instanceof ProviderAuthError) return setupProblem(err, buyer.email, ORDERS_PAUSED);
    return { ok: false, message: `Checkout couldn't start: ${friendly(err)}` };
  }
}

/** Closes the account's open checkouts of a book still to be made, or with a coupon, so neither is used twice. Says why when one can't be closed. */
async function closeEarlierCheckouts(userId: string, which: Prisma.OrderWhereInput, paid: string): Promise<string | null> {
  const open = await db.order.findMany({ where: { ...which, userId, status: { in: ["awaiting_payment", "payment_failed"] } }, select: { id: true, checkoutSessionId: true, paymentProvider: true, status: true } });
  if (!open.length) return null;
  try {
    const r = await closeCheckouts(open.flatMap((o) => (o.checkoutSessionId ? [{ id: o.checkoutSessionId, provider: o.paymentProvider, failed: o.status === "payment_failed" }] : [])));
    if (r === "paid") return paid;
    if (r === "processing") return "Your earlier payment is still being processed by your bank. We'll email you when it clears.";
    await db.order.updateMany({ where: { id: { in: open.map((o) => o.id) }, status: { in: ["awaiting_payment", "payment_failed"] } }, data: { status: "expired" } });
    return null;
  } catch (err) {
    log.warn("Couldn't close an earlier checkout", { userId, err: errorMessage(err) });
    return "We couldn't reach the payment service. Please try again in a few minutes.";
  }
}

/**
 * Called by the payment webhook AND the return page. Safe to call many times,
 * even at once: the move to "paid" is a conditional update, so the print job
 * is queued exactly once.
 */
export async function fulfillCheckout(sessionId: string): Promise<Order | null> {
  const order = await db.order.findUnique({ where: { checkoutSessionId: sessionId } });
  if (!order) return null;
  if (order.status !== "awaiting_payment" && order.status !== "payment_failed") return order;
  const state = await getPaymentProvider().getCheckout(sessionId);
  if (state.status === "expired" && !state.paid) return markExpired(order);
  if (!state.paid) return order;
  if (state.amountCents != null && state.amountCents !== cardCents(order)) {
    log.error("Paid amount differs from the order total", { orderId: order.id, paid: state.amountCents, expected: cardCents(order) });
  }
  return markPaid(order.id, state.paymentRef, state.live === true);
}

/**
 * Moves an order to "paid" exactly once: queues the print job, or for a
 * book bought before it's made, starts writing it. `live` records whether real
 * money was taken (only those orders count as paid on the live site).
 */
async function markPaid(orderId: string, paymentRef: string | undefined, live = false): Promise<Order | null> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: WITH_ITEMS });
  if (!order) return null;
  const lines = orderLines(order);
  // Bought before it was made, and deleted while the payment was on its way: there is nothing to make or print.
  const noBook = order.prepaid && !order.bookId;
  const moved = await db.$transaction(async (tx) => {
    const r = await tx.order.updateMany({
      where: { id: order.id, status: { in: ["awaiting_payment", "payment_failed"] } },
      data: {
        status: "paid",
        paidAt: new Date(),
        paymentRef,
        live,
        statusHistory: pushHistory(order.statusHistory, { status: "paid", message: order.paymentProvider === COUPON_PAYMENT ? "Paid with a coupon" : "Payment received" }) as unknown as Prisma.InputJsonValue,
      },
    });
    if (r.count !== 1) return false;
    await spendCoupon(tx, order.id);
    // Not tied to a book: deleting one book's child must not cancel sending the whole order.
    if (!order.prepaid) await enqueue("order.submit", { orderId: order.id }, { userId: order.userId, maxAttempts: 5 }, tx);
    else if (order.bookId) await startPaidBook(tx, order.userId, order.bookId);
    // Ordered from the cart: those books leave it.
    const bookIds = lines.map((l) => l.bookId).filter((id): id is string => !!id);
    if (order.fromCart && bookIds.length) await tx.cartItem.deleteMany({ where: { userId: order.userId, bookId: { in: bookIds } } });
    return true;
  });
  if (moved) {
    forgetPayer(order.userId);
    log.info("Order paid", { orderId: order.id });
    if (noBook) return paidWithoutBook(order.id);
    // One that had stopped (its earlier payment went back, say) carries on where it was.
    if (order.prepaid) {
      await carryOn(order.userId, order.bookId!);
      // Finished already: the time to look it over starts now.
      await startLookOver(order.bookId!);
    }
  }
  const fresh = await db.order.findUnique({ where: { id: order.id } });
  if (moved && fresh) await notifyOrderStatus(fresh, "paid");
  return fresh;
}

/** Starts a stopped book again once its order is paid. It never undoes the payment: "Try again" on the book does the same. */
async function carryOn(userId: string, bookId: string) {
  try {
    const { carryOnPaidBook } = await import("../books/service");
    await carryOnPaidBook(userId, bookId);
  } catch (err) {
    log.error("Couldn't start a paid book again", { bookId, err: errorMessage(err) });
  }
}

/** A payment that landed after its book was deleted: said to the parent, and flagged for an admin to refund. */
async function paidWithoutBook(orderId: string): Promise<Order> {
  // The parent reads this too; the log and the admin's email (lib/orders/notify.ts) ask for the refund.
  const message = "This book was deleted before the payment arrived, so there is nothing to print. We'll refund you in full.";
  log.error("A payment arrived for a deleted book: refund the order", { orderId });
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
  const failed = await db.order.update({
    where: { id: orderId },
    data: { status: "failed", statusReason: message, statusHistory: pushHistory(order.statusHistory, { status: "failed", message: "The book was deleted before the payment arrived" }) as unknown as Prisma.InputJsonValue },
  });
  await notifyOrderStatus(failed, "failed");
  return failed;
}

async function markExpired(order: Order) {
  const r = await db.order.updateMany({
    where: { id: order.id, status: "awaiting_payment" },
    data: { status: "expired", statusHistory: pushHistory(order.statusHistory, { status: "expired", message: "Checkout expired without payment" }) as unknown as Prisma.InputJsonValue },
  });
  // Orders from before the cart copied their files at checkout.
  if (r.count) await deleteFrozen((await db.order.findUnique({ where: { id: order.id }, include: WITH_ITEMS })) ?? order);
  return db.order.findUnique({ where: { id: order.id } });
}

export async function handlePaymentEvent(event: PaymentEvent) {
  if (event.type === "payment.reversed") return handlePaymentReversed(event.paymentRef, event.reason);
  if (event.type === "payment.dispute_closed") return handleDisputeClosed(event.paymentRef, event.won);
  if (event.type === "checkout.completed") {
    const order = await fulfillCheckout(event.sessionId);
    if (!order) await warnUnmatchedPayment(event.sessionId);
    return order;
  }
  const order = await db.order.findUnique({ where: { checkoutSessionId: event.sessionId } });
  if (!order) return null;
  if (event.type === "checkout.expired") return markExpired(order);
  await db.order.updateMany({
    where: { id: order.id, status: "awaiting_payment" },
    data: { status: "payment_failed", statusHistory: pushHistory(order.statusHistory, { status: "payment_failed", message: "The payment didn't go through" }) as unknown as Prisma.InputJsonValue },
  });
  return db.order.findUnique({ where: { id: order.id } });
}

/**
 * A refund made in the payment dashboard, or a chargeback. An order refunded outside the app is
 * marked refunded. A chargeback marks the order disputed, so it no
 * longer counts as paid (paying status), and is logged loudly for an admin.
 */
async function handlePaymentReversed(paymentRef: string, reason: "refunded" | "disputed") {
  // A refund or chargeback message can only reverse a payment that this provider took. An order
  // paid fully with credits (paymentProvider "credits", with a reference anyone can work out) is
  // never touched by one: those are refunded with the admin Refund button. After a switch of
  // provider (the offline checkout to Stripe), messages no longer reach the old provider's orders.
  const provider = getPaymentProvider().name;
  const order = await db.order.findFirst({ where: { paymentRef, paymentProvider: provider } });
  if (!order) return null;
  if (reason === "disputed") {
    // The bank is taking the money back. The order keeps this status until the dispute closes
    // (a printer update can't move it back to a paid one), and one not yet sent to the printer
    // isn't sent. A book still being made stops too (lib/jobs/runner.ts).
    const mark = async (o: Order, statusNow: Prisma.StringFilter | string) => {
      const r = await db.order.updateMany({
        where: { id: o.id, status: statusNow },
        data: { status: "disputed", statusHistory: pushHistory(o.statusHistory, { status: "disputed", message: "Payment disputed with the bank" }) as unknown as Prisma.InputJsonValue },
      });
      return r.count === 1;
    };
    // Written only over the status read here, so a printer update landing at the same moment
    // keeps its history line; if one did, the order is read again and marked whatever it says.
    let opened = !isReversed(order.status) && (await mark(order, order.status));
    if (!opened) {
      const fresh = await db.order.findUnique({ where: { id: order.id } });
      if (fresh && !isReversed(fresh.status)) opened = await mark(fresh, { notIn: REVERSED_STATUSES });
    }
    forgetPayer(order.userId);
    if (opened) log.error("Chargeback opened on an order: check it in the payment dashboard, and block the account if it's abuse", { orderId: order.id, userId: order.userId });
    return db.order.findUnique({ where: { id: order.id } });
  }
  await db.order.updateMany({
    where: { id: order.id, status: { not: "refunded" } },
    data: { status: "refunded", statusHistory: pushHistory(order.statusHistory, { status: "refunded", message: "Refunded" }) as unknown as Prisma.InputJsonValue },
  });
  forgetPayer(order.userId);
  return db.order.findUnique({ where: { id: order.id } });
}

/** A chargeback closed at the bank: only for a payment this provider took (see handlePaymentReversed). */
async function handleDisputeClosed(paymentRef: string, won: boolean) {
  const provider = getPaymentProvider().name;
  const order = await db.order.findFirst({ where: { paymentRef, paymentProvider: provider } });
  if (!order) return null;
  const r = await closeDispute(order.id, won, "payment provider");
  // Already closed by an admin (or the message came twice). The bank's answer is the final one,
  // so a mismatch with what an admin chose needs a look.
  if (!r.ok) log.warn("A dispute closed for an order that isn't disputed any more: check it matches the payment dashboard", { orderId: order.id, status: order.status, won });
  return db.order.findUnique({ where: { id: order.id } });
}

/**
 * Closes a chargeback on an order: from the payment provider's message, or by an admin when that
 * message never came. Won: the order goes back to the status it had (moved on by any printer
 * updates meanwhile) and counts as paid again; one that never reached the printer is sent now
 * (unless its book still waits to be approved). Lost: the bank returned the money to the card, so
 * the order is refunded.
 */
export async function closeDispute(orderId: string, won: boolean, by: string): Promise<Result<{ status: OrderStatus }>> {
  const message = won ? "Payment dispute closed: the payment stands" : "Payment dispute closed: the bank returned the payment to the card";
  // Read inside the transaction, just before the write, so a printer update saved a moment
  // earlier is part of the history the order is restored from.
  const closed = await db.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== "disputed") return null;
    const { before, restored } = statusBeforeDispute(order.statusHistory);
    const status: OrderStatus = won ? restored : "refunded";
    const r = await tx.order.updateMany({
      where: { id: order.id, status: "disputed" },
      // A book that still waits for its parent gets its full time to be looked over again.
      data: { status, statusHistory: pushHistory(order.statusHistory, { status, message, detail: by }) as unknown as Prisma.InputJsonValue, ...(won && waitsForApproval({ ...order, status }) ? { approveBy: null, approvalRemindedAt: null } : {}) },
    });
    if (r.count !== 1) return null;
    if (won) {
      // The print job was skipped while the payment was disputed: send it now, unless a job for
      // it is still waiting its turn (it sends the order when it runs).
      if (status === "paid" && !order.providerOrderId && !waitsForApproval({ ...order, status })) {
        const queued = await tx.generationJob.findMany({ where: { type: "order.submit", status: "queued" }, select: { payload: true } });
        if (!queued.some((j) => (j.payload as { orderId?: string }).orderId === order.id)) {
          await enqueue("order.submit", { orderId: order.id }, { userId: order.userId, maxAttempts: 5 }, tx);
        }
      }
    }
    return { order, before, status };
  });
  if (!closed) {
    const exists = await db.order.findUnique({ where: { id: orderId }, select: { id: true } });
    return { ok: false, message: exists ? "This order's payment isn't disputed." : "Order not found." };
  }
  const { order, before, status } = closed;
  forgetPayer(order.userId);
  log.info(won ? "Chargeback won: the order counts as paid again" : "Chargeback lost: the order is refunded", { orderId: order.id, userId: order.userId, by });
  // The parent wasn't told what the printer did during the dispute (it shipped, say): tell them now.
  const fresh = await db.order.findUnique({ where: { id: order.id } });
  if (fresh && won && status !== before) await notifyOrderStatus(fresh, status);
  // Making its book stopped while the payment was disputed.
  if (fresh?.bookId && won && waitsForApproval(fresh)) {
    await carryOn(fresh.userId, fresh.bookId);
    await startLookOver(fresh.bookId);
  }
  return { ok: true, status };
}

/**
 * A paid checkout that matches no order (for example the account was deleted while a
 * bank payment was still clearing). Nothing can be fulfilled, so the money needs refunding by hand.
 */
async function warnUnmatchedPayment(sessionId: string) {
  try {
    const state = await getPaymentProvider().getCheckout(sessionId);
    if (state.paid) log.error("Payment received for an order that no longer exists: refund it in the payment dashboard", { sessionId, paymentRef: state.paymentRef, amountCents: state.amountCents });
  } catch (err) {
    log.warn("Couldn't check an unmatched payment", { sessionId, err: errorMessage(err) });
  }
}

/** Verifies and applies a payment webhook. Throws WebhookSignatureError on a bad signature. */
export async function handlePaymentWebhook(rawBody: string, headers: Record<string, string>) {
  const event = await getPaymentProvider().parseWebhook(rawBody, headers);
  if (event) await handlePaymentEvent(event);
  return event;
}

/**
 * Applies a printer status update to an order (from a webhook, a poll, or order creation).
 * `order` may have been read before a slow call to the printer, so the status and history are
 * written only if the status is still the one read: a refund or chargeback that landed meanwhile
 * is never overwritten (the update is applied again to the order as it is now). `quiet`: nobody is emailed.
 */
export async function applyPrintState(order: Order, state: PrintOrderState, source: string, { quiet = false, again = false } = {}): Promise<Order> {
  if (order.providerOrderId && order.providerOrderId !== state.providerOrderId) return order;
  const tracking: Prisma.OrderUpdateManyMutationInput = { lastCheckedAt: new Date() };
  const changes: string[] = [];
  if (state.trackingNumber && state.trackingNumber !== order.trackingNumber) tracking.trackingNumber = state.trackingNumber;
  if (state.trackingUrl && state.trackingUrl !== order.trackingUrl) tracking.trackingUrl = state.trackingUrl;
  if (state.carrier && state.carrier !== order.carrier) tracking.carrier = state.carrier;
  if (state.trackings && JSON.stringify(state.trackings) !== JSON.stringify(order.trackings ?? null)) tracking.trackings = state.trackings as unknown as Prisma.InputJsonValue;
  if (state.estimatedArrival && state.estimatedArrival !== order.estimatedArrival) tracking.estimatedArrival = state.estimatedArrival;
  if (state.providerStatus && state.providerStatus !== order.providerStatus) {
    tracking.providerStatus = state.providerStatus;
    changes.push(state.providerStatus);
  }
  const data: Prisma.OrderUpdateManyMutationInput = { ...tracking };
  let status = order.status;
  if (shouldApply(order.status, state.status)) {
    status = state.status;
    data.status = state.status;
  }
  const reason = state.reason ?? null;
  if (reason !== order.statusReason) data.statusReason = reason;
  // A refunded or disputed order keeps its own status; what the printer says is kept beside it,
  // so the worker knows when the printer is done and a won dispute knows where the order got to.
  const keptOwn = isReversed(order.status);
  if (status !== order.status || changes.length || (keptOwn && state.status !== printerStatus(order.statusHistory))) {
    data.statusHistory = pushHistory(order.statusHistory, {
      status,
      message: [STATUS_LABELS[(keptOwn ? state.status : status) as OrderStatus] ?? status, state.reason].filter(Boolean).join(". "),
      detail: state.providerStatus ? `${source}: ${state.providerStatus}` : source,
      ...(keptOwn ? { printer: state.status } : {}),
    }) as unknown as Prisma.InputJsonValue;
  }
  const r = await db.order.updateMany({ where: { id: order.id, status: order.status }, data });
  if (r.count === 0) {
    const fresh = await db.order.findUnique({ where: { id: order.id } });
    if (!fresh) return order;
    if (!again) return applyPrintState(fresh, state, source, { quiet, again: true });
    // Changed twice while this update ran: keep only the tracking, which never decides anything.
    await db.order.updateMany({ where: { id: order.id }, data: tracking });
    return (await db.order.findUnique({ where: { id: order.id } })) ?? fresh;
  }
  const updated = await db.order.findUniqueOrThrow({ where: { id: order.id } });
  if (status !== order.status && !quiet) await notifyOrderStatus(updated, status);
  return updated;
}

/** The order.submit job: copies every book's print files for the order and sends them to the printer as one print job. */
export async function submitOrder(orderId: string, attempt: number) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { user: true, ...WITH_ITEMS } });
  // Cancelled or refunded after a first try, whose answer may have been lost: the printer may have it all the same.
  if (order?.status === "refunded" && attempt > 1) return stopSentOrder(order);
  if (!order || order.status !== "paid" || waitsForApproval(order)) return { skipped: true };
  const router = getPrintRouter();
  const provider = router.provider(order.provider);
  const copyNumber = sentAgainCount(order.statusHistory) + 1;
  const externalId = externalIdOf(order);
  // A retry after a crash must not create a second print job.
  if (attempt > 1) {
    const existing = await provider.findOrderByExternalId(externalId);
    if (existing) {
      await db.order.update({ where: { id: order.id }, data: { providerOrderId: existing.providerOrderId, submittedAt: new Date() } });
      const now = await applyPrintState({ ...order, providerOrderId: existing.providerOrderId }, existing, "found existing print job");
      // Refunded while the printer was asked.
      if (now.status === "refunded") return stopSentOrder(now, { sentNow: true });
      return { providerOrderId: existing.providerOrderId, reused: true };
    }
  }
  // Each book's files are copied once per sending; a retry reuses them while the book is still
  // there (a deleted book's copies went with it, so the order fails instead of sending dead links).
  const lines: OrderLine[] = [];
  for (const line of orderLines(order)) lines.push(line.interiorPdfKey && line.coverPdfKey && line.bookId ? line : await freezeLine(order, line, copyNumber));
  const cfg = getConfig();
  const storage = getStorage();
  // The printer may download the files a while after the job is created.
  const ttl = Math.max(cfg.PRINT_FILE_URL_TTL_SECONDS, 3 * 86400);
  const { isPrivateUrl, publicUrlHelp } = await import("../print/publicUrl");
  const items = [];
  for (const line of lines) {
    const { product } = await router.choose(line.productId);
    const interiorUrl = await storage.signedUrl(line.interiorPdfKey!, ttl, { absolute: true });
    const coverUrl = await storage.signedUrl(line.coverPdfKey!, ttl, { absolute: true });
    if (provider.name !== "mock" && !isTestOrder(order) && isPrivateUrl(interiorUrl)) throw permanent(publicUrlHelp(provider.name, interiorUrl));
    items.push({ product, pageCount: line.pageCount, quantity: line.quantity, interiorUrl, coverUrl, title: line.bookTitle || "Picture book", externalId: line.id ?? order.id });
  }

  // A refund or chargeback may have landed while the files were being prepared.
  const now = await db.order.findUnique({ where: { id: order.id }, select: { status: true } });
  if (now?.status !== "paid") return { skipped: true };
  const state = await provider.createOrder({
    items,
    address: order.address as unknown as ShippingAddress,
    shippingLevel: order.shippingLevel as ShippingLevel,
    externalId,
    contactEmail: cfg.ORDER_CONTACT_EMAIL ?? order.user.email,
  });
  const updated = await db.order.update({ where: { id: order.id }, data: { providerOrderId: state.providerOrderId, submittedAt: new Date() } });
  // ...or during the call itself, so the printer has the job by now. Cancelled or refunded: it is stopped there too.
  if (updated.status === "refunded") return stopSentOrder(updated, { sentNow: true });
  if (isReversed(updated.status)) {
    log.error("A print job was created for an order refunded or charged back while it was being sent: cancel it with the printer", { orderId: order.id, status: updated.status, providerOrderId: state.providerOrderId });
  }
  const applied = await applyPrintState(updated, state, "print job created");
  if (applied.status === "refunded") return stopSentOrder(applied, { sentNow: true });
  log.info("Print job created", { orderId: order.id, provider: provider.name, providerOrderId: state.providerOrderId, books: lines.length });
  return { providerOrderId: state.providerOrderId };
}

/**
 * A cancelled or refunded order whose print job reached the printer after all: it is stopped there. Throws
 * when the printer can't be asked, so the order.submit job tries again; an admin hears about it when that fails.
 * `sentNow`: the print job is new, so what the history says of an earlier one doesn't count.
 */
async function stopSentOrder(order: Order, { sentNow = false } = {}) {
  if (!sentNow && printerIsDone(order)) return { skipped: true };
  const provider = getPrintRouter().provider(order.provider);
  const id = order.providerOrderId ?? (await provider.findOrderByExternalId(externalIdOf(order)))?.providerOrderId;
  if (!id) return { skipped: true };
  const state = await provider.cancelOrder(id);
  const known = order.providerOrderId ? order : await db.order.update({ where: { id: order.id }, data: { providerOrderId: id, submittedAt: new Date() } });
  await applyPrintState(known, state, "cancelled while it was sent", { quiet: true });
  const cancelled = PRINT_STOPPED.includes(state.status);
  if (cancelled) log.warn("An order was cancelled while it was being sent: its print job is cancelled too", { orderId: order.id, providerOrderId: id });
  else await tellAdminsStillPrinting(order, id);
  return { providerOrderId: id, cancelled };
}

/** A closed order that the printer may still print: only a person can stop that now. */
async function tellAdminsStillPrinting(order: Order, providerOrderId: string | null) {
  const ref = order.id.slice(-8).toUpperCase();
  const link = `${getConfig().APP_URL.replace(/\/$/, "")}/orders/${order.id}`;
  const lines = [`Order ${ref} was cancelled or refunded while it was being sent, and we couldn't stop it at the printer.`, providerOrderId ? `Cancel print job ${providerOrderId} on the printer's own site, or it may still be printed and billed.` : "Look for it on the printer's own site and cancel it there, or it may still be printed and billed."];
  await emailAdminsOnce({
    kind: "book.stopped",
    key: `still-printing:${order.id}`,
    windowMs: 24 * 3600_000,
    what: "Cancelled order may still be printed",
    summary: `order ${ref}`,
    meta: { orderId: order.id, providerOrderId },
    build: (to) => ({
      subject: `[StoryStar admin] Order ${ref} is cancelled but may still be printed`,
      text: `${lines.join("\n\n")}\n\n${link}`,
      html: brandedHtml({ eyebrow: "Admin alert", heading: "A cancelled order may still be printed", lines, button: { label: "Open the order", href: link } }),
      idempotencyKey: `admin-still-printing-${order.id}-${to}`,
    }),
  });
}

export type ApprovalView = { orderId: string; approveBy: Date | null; test: boolean; files: { state: "ready"; exportId: string; pageCount: number } | { state: "making"; since: Date | null } | { state: "failed"; message: string; brokeOff?: boolean } };

/** For a finished book whose paid order waits for the parent's approval: that order and its print files (made when missing). Null when none waits. */
export async function printApproval(userId: string, bookId: string): Promise<ApprovalView | null> {
  const order = await waitingOrderFor(userId, bookId);
  if (!order) return null;
  const about = { orderId: order.id, approveBy: order.approveBy, test: isTestOrder(order) };
  const hardcover = async () => (await orderableExports(userId, bookId)).exports.find((x) => x.product.id === order.productId);
  let found = await hardcover();
  if (!found) {
    const files = await ensurePrintFiles(userId, bookId);
    if (files.state !== "ready") return { ...about, files: files.state === "making" ? { state: "making", since: files.since } : { state: "failed", message: files.message, brokeOff: files.brokeOff } };
    found = await hardcover();
  }
  if (!found?.export.pageCount) return { ...about, files: { state: "failed", message: "We couldn't get this book ready to print yet." } };
  return { ...about, files: { state: "ready", exportId: found.export.id, pageCount: found.export.pageCount } };
}

/**
 * The parent has checked the finished book: its paid order goes to the printer, exactly once. `exportId` is
 * the print files the page they approved it on was for: a picture changed since is never printed unseen.
 * Once their time to look it over is up, the worker does it in their place (./lookOver.ts), with its own `message`.
 */
export async function approveForPrint(userId: string, bookId: string, exportId: string, { message = "Approved for printing", only = {} }: { message?: string; only?: Prisma.OrderWhereInput } = {}): Promise<Result<{ orderId: string }>> {
  const order = await waitingOrderFor(userId, bookId);
  if (!order) return { ok: false, message: "This book has no paid order waiting to be printed." };
  const { book, exports } = await orderableExports(userId, bookId);
  const found = exports.find((x) => x.export.id === exportId && x.product.id === order.productId);
  if (!book || !found?.export.pageCount) return { ok: false, message: "This book changed since you opened this page. Look through it once more, then approve it." };
  const files = { exportId: found.export.id, pageCount: found.export.pageCount, bookTitle: titleOf(book) };
  const sent = await db.$transaction(async (tx) => {
    const r = await tx.order.updateMany({
      where: { ...only, id: order.id, status: "paid", printApprovedAt: null },
      data: { ...files, printApprovedAt: new Date(), statusHistory: pushHistory(order.statusHistory, { status: "paid", message }) as unknown as Prisma.InputJsonValue },
    });
    if (r.count !== 1) return false;
    await tx.orderItem.updateMany({ where: { orderId: order.id, bookId }, data: files });
    await enqueue("order.submit", { orderId: order.id }, { userId, maxAttempts: 5 }, tx);
    return true;
  });
  return sent ? { ok: true, orderId: order.id } : { ok: false, message: "This book was approved already. You'll find it on your Orders page." };
}

/** When order.submit gives up: the customer paid, so flag it loudly for the admin. */
export async function submitGaveUp(orderId: string, message: string) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (order?.status === "refunded" && !printerIsDone(order)) return tellAdminsStillPrinting(order, order.providerOrderId);
  if (!order || order.status !== "paid" || waitsForApproval(order)) return;
  // Only if it is still paid: an admin may have cancelled it meanwhile.
  const r = await db.order.updateMany({
    where: { id: orderId, status: "paid" },
    data: { status: "failed", statusReason: message, statusHistory: pushHistory(order.statusHistory, { status: "failed", message }) as unknown as Prisma.InputJsonValue },
  });
  if (r.count === 1) await notifyOrderStatus(await db.order.findUniqueOrThrow({ where: { id: orderId } }), "failed");
}

/** Asks the printer for the latest status (the polling fallback, and the "Check now" button). */
export async function refreshOrderStatus(orderId: string) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order?.providerOrderId || printerIsDone(order)) return order;
  const state = await getPrintRouter().provider(order.provider).getOrderStatus(order.providerOrderId);
  return applyPrintState(order, state, "status check");
}

/** Verifies and applies a printer webhook. Throws WebhookSignatureError on a bad signature. */
export async function handlePrintWebhook(providerName: string, rawBody: string, headers: Record<string, string>) {
  let provider;
  try {
    provider = getPrintRouter().provider(providerName);
  } catch {
    throw new WebhookSignatureError(`No print provider named ${providerName}`);
  }
  const state = await provider.handleWebhook(rawBody, headers);
  if (!state) return null;
  const order = await db.order.findFirst({ where: { provider: provider.name, providerOrderId: state.providerOrderId } });
  if (!order) {
    log.warn("Webhook for an unknown print job", { provider: provider.name, providerOrderId: state.providerOrderId });
    return null;
  }
  return applyPrintState(order, state, "webhook");
}

/** Worker tick: queue a status check for open orders not checked recently. */
export async function scheduleOrderChecks(now = new Date()) {
  const cutoff = new Date(now.getTime() - getConfig().ORDER_POLL_MINUTES * 60_000);
  const notRecent = { providerOrderId: { not: null }, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: cutoff } }] };
  const open = await db.order.findMany({ where: { status: { in: OPEN_PRINT_STATUSES }, ...notRecent }, select: { id: true, userId: true, bookId: true }, take: 50 });
  // A disputed order keeps that status while the printer carries on, and its tracking and
  // delivery are the evidence for answering the chargeback: it's checked until the printer is
  // done with it. Ones still printing were checked most recently, so they come first.
  const disputed = await db.order.findMany({
    where: { status: "disputed", ...notRecent },
    select: { id: true, userId: true, bookId: true, statusHistory: true },
    orderBy: { lastCheckedAt: { sort: "desc", nulls: "first" } },
    take: 50,
  });
  const due = [...open, ...disputed.filter((o) => printerStillWorking(o.statusHistory))];
  const pendingJobs = await db.generationJob.findMany({ where: { type: "order.status", status: { in: ["queued", "running"] } }, select: { payload: true } });
  const pending = new Set(pendingJobs.map((j) => (j.payload as { orderId?: string }).orderId));
  let queued = 0;
  for (const o of due) {
    if (pending.has(o.id)) continue;
    await enqueue("order.status", { orderId: o.id }, { userId: o.userId, bookId: o.bookId ?? undefined, maxAttempts: 2 });
    queued++;
  }
  return queued;
}

/**
 * The fix path for a rejected order: send it again with newer print files for every book in it
 * (same product, no new charge). Owners and admins may do this.
 */
export async function resendOrder(userId: string, orderId: string, opts: { admin?: boolean } = {}): Promise<Result<{ orderId: string }>> {
  const order = await db.order.findFirst({ where: { id: orderId, ...(opts.admin ? {} : { userId }) }, include: WITH_ITEMS });
  if (!order) return { ok: false, message: "Order not found." };
  if (order.status !== "rejected" && order.status !== "failed" && order.status !== "cancelled") return { ok: false, message: "Only orders that need a fix can be sent again." };
  if (!order.paidAt) return { ok: false, message: "This order was never paid." };
  if (!opts.admin && stoppedByAdmin(order)) return { ok: false, message: "This order was cancelled, so it can't be sent again." };
  const lines = orderLines(order);
  const many = lines.length > 1;
  const next: Array<{ line: OrderLine; exportId: string; pageCount: number }> = [];
  for (const line of lines) {
    const book = line.bookId ? await db.book.findUnique({ where: { id: line.bookId }, select: { id: true, userId: true } }) : null;
    if (!book) return { ok: false, message: many ? `"${line.bookTitle || "A book"}" was deleted, so the order can't be sent again.` : "The book for this order was deleted, so it can't be sent again." };
    const { exports } = await orderableExports(book.userId, book.id);
    const found = exports.find((x) => x.product.id === line.productId);
    if (!found) return { ok: false, message: many ? `Make new print files for "${line.bookTitle || "the book"}" in the same format first (Print files page), then send it again.` : "Make new print files for the same book format first (Print files page), then send it again." };
    next.push({ line, exportId: found.export.id, pageCount: found.export.pageCount ?? line.pageCount });
  }
  // The earlier copies go; the new files are copied when the order is sent.
  await deleteFrozen(order);
  await db.$transaction(async (tx) => {
    for (const n of next) {
      if (n.line.id) await tx.orderItem.update({ where: { id: n.line.id }, data: { exportId: n.exportId, pageCount: n.pageCount, interiorPdfKey: null, coverPdfKey: null } });
    }
    await tx.order.update({
      where: { id: order.id },
      data: {
        // The order's own book fields describe its first book.
        exportId: next[0].exportId,
        pageCount: next[0].pageCount,
        interiorPdfKey: null,
        coverPdfKey: null,
        providerOrderId: null,
        providerStatus: null,
        statusReason: null,
        trackingNumber: null,
        trackingUrl: null,
        carrier: null,
        // The date was the old print job's.
        estimatedArrival: null,
        status: "paid",
        statusHistory: pushHistory(order.statusHistory, { status: "paid", message: "Sent again with new print files" }) as unknown as Prisma.InputJsonValue,
      },
    });
    await enqueue("order.submit", { orderId: order.id }, { userId: order.userId, maxAttempts: 5 }, tx);
  });
  return { ok: true, orderId: order.id };
}

/** Stops an order's print job at the printer. The parent isn't emailed: no part of this is for them to fix. */
async function cancelAtPrinter(order: Order): Promise<Result<object>> {
  let state: PrintOrderState;
  try {
    state = await getPrintRouter().provider(order.provider).cancelOrder(order.providerOrderId!);
  } catch (err) {
    return { ok: false, message: `The printer didn't cancel it: ${friendly(err)}` };
  }
  if (!PRINT_STOPPED.includes(state.status)) {
    await applyPrintState(order, state, "status check");
    return { ok: false, message: `It's too late: the printer is already working on it (${state.providerStatus ?? state.status}).` };
  }
  const now = await applyPrintState(order, state, STOPPED_BY_ADMIN, { quiet: true });
  // Its own line: the printer's message may have been here first (stoppedByAdmin in ./status.ts reads it).
  await db.order.update({ where: { id: order.id }, data: { statusHistory: pushHistory(now.statusHistory, { status: now.status, message: "Stopped before it was printed", detail: STOPPED_BY_ADMIN }) as unknown as Prisma.InputJsonValue } });
  return { ok: true };
}

/**
 * Admin: stops an order before it is printed. One the printer has already is cancelled there first, which
 * it allows until it starts printing. Then the money goes back to the card and the coupon can be used again.
 */
export async function cancelOrder(orderId: string): Promise<Result<{ refundId: string }>> {
  let order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, message: "Order not found." };
  if (!canCancel(order)) return { ok: false, message: `This order can't be cancelled any more: it is "${orderLabel(order)}".` };
  const sending = await db.generationJob.findMany({ where: { userId: order.userId, type: "order.submit", status: "running" }, select: { payload: true } });
  if (sending.some((j) => (j.payload as { orderId?: string }).orderId === orderId)) return { ok: false, message: "This order is being sent to the printer right now. Try again in a minute." };
  if (!order.providerOrderId && !waitsForApproval(order)) {
    // A worker that stopped halfway may have sent it without writing down the print job's number.
    try {
      const sent = await getPrintRouter().provider(order.provider).findOrderByExternalId(externalIdOf(order));
      // Looked up again: the worker may have finished sending it meanwhile.
      order = sent ? await db.order.update({ where: { id: orderId }, data: { providerOrderId: sent.providerOrderId } }) : await db.order.findUniqueOrThrow({ where: { id: orderId } });
    } catch (err) {
      return { ok: false, message: `The order wasn't cancelled. We couldn't ask the printer whether it has it: ${friendly(err)}` };
    }
  }
  if (order.providerOrderId) {
    const stopped = await cancelAtPrinter(order);
    if (!stopped.ok) return { ok: false, message: `The order wasn't cancelled. ${stopped.message}` };
  }
  const done = await refundOrder(orderId, { cancelled: true });
  const now = await db.order.findUnique({ where: { id: orderId } });
  const sentMeanwhile = !!now?.providerOrderId && now.providerOrderId !== order.providerOrderId;
  if (!done.ok && sentMeanwhile) return { ok: false, message: "The order wasn't cancelled: it reached the printer just now. Try again to stop it there." };
  if (!done.ok) return { ok: false, message: order.providerOrderId ? `It won't be printed, but the money hasn't gone back yet. ${done.message} Press Refund to try again.` : `The order wasn't cancelled, so it can still be printed. ${done.message} Try again.` };
  // Sent in the moment before it was closed here: submitOrder may not have seen that.
  if (now && sentMeanwhile && !PRINT_STOPPED.includes(printerStatus(now.statusHistory) ?? "")) {
    const late = await cancelAtPrinter(now);
    if (!late.ok) return { ok: false, message: `The order is closed, but it reached the printer just before and may still be printed (job ${now.providerOrderId}). ${late.message}` };
  }
  log.info("Order cancelled by an admin", { orderId });
  return done;
}

/** Admin: refund an order that won't be printed (only before or after a failed print job). `cancelled`: it was stopped on purpose (cancelOrder). */
export async function refundOrder(orderId: string, { cancelled = false } = {}): Promise<Result<{ refundId: string }>> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, message: "Order not found." };
  if (!order.paymentRef || !order.paidAt) return { ok: false, message: "This order has no payment to refund." };
  if (!["paid", "failed", "rejected", "cancelled"].includes(order.status)) {
    return { ok: false, message: "Only orders that aren't being printed can be refunded here. Cancel the print job with the printer first." };
  }
  try {
    const payment = getPaymentProvider();
    // Only the provider that took the payment can refund it. An order paid fully with a coupon
    // (which can then be used again) or with credits, or one paid through an earlier provider (the offline checkout before Stripe was set), has
    // no card payment here: it's only marked refunded.
    const byCard = order.paymentProvider === payment.name;
    const r = byCard ? await payment.refund(order.paymentRef) : { id: order.paymentProvider };
    const free = ["credits", COUPON_PAYMENT].includes(order.paymentProvider);
    const money = byCard ? `Refunded (${r.id})` : free ? "Refunded (no card payment)" : `Refunded (no card refund: paid through ${order.paymentProvider})`;
    const message = !cancelled ? money : free ? "Cancelled before it was printed" : `Cancelled before it was printed. ${money}`;
    // The refund webhook can arrive first and mark the order itself. Read again, as the payment service may have
    // taken a while: the parent may have sent the order again meanwhile, and that stays in its history.
    let now = await db.order.findUnique({ where: { id: order.id } });
    while (now && now.status !== "refunded") {
      const closed = await db.order.updateMany({
        where: { id: order.id, status: now.status },
        data: { status: "refunded", statusHistory: pushHistory(now.statusHistory, { status: "refunded", message }) as unknown as Prisma.InputJsonValue },
      });
      if (closed.count) break;
      now = await db.order.findUnique({ where: { id: order.id } });
    }
    forgetPayer(order.userId);
    // One that was tried before stays: the printer may have it, and that job is what finds out and stops it (submitOrder).
    const queuedJobs = await db.generationJob.findMany({ where: { type: "order.submit", status: "queued", attempts: 0 }, select: { id: true, payload: true } });
    const ids = queuedJobs.filter((j) => (j.payload as { orderId?: string }).orderId === orderId).map((j) => j.id);
    if (ids.length) await db.generationJob.updateMany({ where: { id: { in: ids } }, data: { status: "cancelled" } });
    // It reached the printer while the money went back: stopped there too.
    if (now && (OPEN_PRINT_STATUSES as string[]).includes(now.status)) {
      const sent = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      await stopSentOrder(sent, { sentNow: true }).catch(() => tellAdminsStillPrinting(sent, sent.providerOrderId));
    }
    return { ok: true, refundId: r.id };
  } catch (err) {
    return { ok: false, message: `The refund didn't go through: ${friendly(err)}` };
  }
}

/** What the label of an order whose book is still being made goes by (orderLabel in ./status.ts). */
const WITH_BOOK_STATUS = { ...WITH_ITEMS, book: BOOK_FOR_LABEL } as const;

export async function listOrders(userId: string) {
  return db.order.findMany({ where: { userId, status: { not: "expired" } }, orderBy: { createdAt: "desc" }, include: WITH_BOOK_STATUS });
}

export async function getOrder(userId: string, orderId: string, opts: { admin?: boolean } = {}) {
  return db.order.findFirst({ where: { id: orderId, ...(opts.admin ? {} : { userId }) }, include: WITH_BOOK_STATUS });
}

/** The order's books for the customer's price lines. */
export function orderBooks(order: OrderWithItems): BookLine[] {
  return bookLinesOf(orderLines(order));
}

export function isAdmin(user: { email: string }) {
  return isAdminEmail(user.email);
}

export function quoteOf(order: Order): CustomerQuote | null {
  return (order.quote as unknown as CustomerQuote | null) ?? null;
}
