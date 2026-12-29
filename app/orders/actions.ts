"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { arrivalLine, travelLine } from "@/lib/orders/delivery";
import { chargeCents, customerLines, formatMoney } from "@/lib/orders/pricing";
import { approveForPrint, closeDispute, isAdmin, refreshOrderStatus, refundOrder, resendOrder, shippingQuotes, startCheckout, getOrder } from "@/lib/orders/service";
import { cartQuotes, startCartCheckout } from "@/lib/orders/cart";
import { giveMoreTime } from "@/lib/orders/lookOver";
import { getPaymentProvider } from "@/lib/providers/registry";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { saveHeardFrom } from "@/lib/orders/heardFrom";
import { getConfig } from "@/lib/config";
import type { ShippingAddress } from "@/lib/providers/print/types";

export interface QuoteOption {
  level: string;
  /** What is left to pay, after any coupon. */
  totalCents: number;
  total: string;
  /** What the customer sees: the book (margin and fees rolled in), shipping and a coupon. */
  lines: Array<{ key: string; label: string; amount: string }>;
  /** Tax already included in the total, or null when there is none. */
  tax: string | null;
  /** An admin's own order, priced at cost (no margin). */
  atCost?: boolean;
  /** The price covers the card fee. */
  cardFee?: boolean;
  /** "Arrives Dec 28 to Jan 2", or the days it takes when the book is still to be made. */
  arrival: string;
  /** How it travels and whether it can be followed. */
  travel: string;
}

export interface OrderFormState {
  message?: string;
  errors?: Record<string, string>;
  options?: QuoteOption[];
  warnings?: string[];
  suggestion?: Partial<ShippingAddress>;
}

function addressFrom(fd: FormData) {
  const v = (k: string) => String(fd.get(k) ?? "");
  return { name: v("name"), street1: v("street1"), street2: v("street2"), city: v("city"), stateCode: v("stateCode"), postcode: v("postcode"), countryCode: v("countryCode"), phone: v("phone"), email: v("email") };
}

/**
 * Step 1: prices for every shipping speed (the browser never sends a price). From a book's order
 * page, or for the whole cart ("cart" names the cart the parent sees, so prices match it).
 */
export async function quoteAction(_prev: OrderFormState | null, fd: FormData): Promise<OrderFormState> {
  const user = await getCurrentUser();
  const cart = fd.get("cart");
  const res =
    cart != null
      ? await cartQuotes(user.id, { key: String(cart), address: addressFrom(fd) })
      : await shippingQuotes(user.id, { bookId: String(fd.get("bookId") ?? ""), exportId: String(fd.get("exportId") ?? ""), address: addressFrom(fd) });
  if (!res.ok) {
    // The cart changed (or a book in it isn't ready): show the cart as it is now, keeping the address.
    if ("stale" in res && res.stale) revalidatePath("/cart");
    return { message: res.message, errors: "errors" in res ? res.errors : undefined };
  }
  return {
    options: res.quotes.map((q) => ({
      level: q.shippingLevel,
      totalCents: chargeCents(q),
      total: formatMoney(chargeCents(q), q.currency),
      lines: customerLines(q, res.books).map((l) => ({ key: l.key, label: l.label, amount: formatMoney(l.cents, q.currency) })),
      tax: q.printer.tax > 0 ? formatMoney(Math.round(q.printer.tax * 100), q.currency) : null,
      atCost: q.atCost,
      cardFee: q.cardFees > 0,
      arrival: arrivalLine(q),
      travel: travelLine(q.shippingLevel, q.tracked),
    })),
    warnings: res.warnings,
    suggestion: res.suggestion,
  };
}

/** Step 2: create the order at a fresh server-side price and go to checkout (one book, or the whole cart). */
export async function checkoutAction(_prev: OrderFormState | null, fd: FormData): Promise<OrderFormState> {
  const user = await getCurrentUser();
  const common = {
    address: addressFrom(fd),
    giftNote: String(fd.get("giftNote") ?? ""),
    shippingLevel: String(fd.get("shippingLevel") ?? ""),
    couponCode: String(fd.get("couponCode") ?? ""),
  };
  const cart = fd.get("cart");
  const res =
    cart != null
      ? await startCartCheckout(user.id, { key: String(cart), ...common })
      : await startCheckout(user.id, { bookId: String(fd.get("bookId") ?? ""), exportId: String(fd.get("exportId") ?? ""), ...common });
  if (!res.ok) {
    if ("stale" in res && res.stale) revalidatePath("/cart");
    // The page shows the coupon as it is now, and the form asks for new prices.
    if ("couponChanged" in res) revalidatePath(cart != null ? "/cart" : `/books/${String(fd.get("bookId") ?? "")}/order`);
    return { message: res.message, errors: "errors" in res ? res.errors : undefined };
  }
  redirect(res.url);
}

/** The parent has checked the finished book they bought: send it to the printer. */
export async function approveForPrintAction(fd: FormData) {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = fd.get("checked") === "on" ? await approveForPrint(user.id, bookId, String(fd.get("exportId") ?? "")) : { ok: false as const, message: "Tick the box to say you've checked the book." };
  redirect(res.ok ? `/orders/${res.orderId}` : `/books/${bookId}/order?error=${encodeURIComponent(res.message)}`);
}

export async function checkStatusAction(fd: FormData) {
  const user = await getCurrentUser();
  const orderId = String(fd.get("orderId") ?? "");
  const order = await getOrder(user.id, orderId, { admin: isAdmin(user) });
  if (order) await refreshOrderStatus(order.id).catch(() => undefined);
  revalidatePath(`/orders/${orderId}`);
  redirect(String(fd.get("back") || `/orders/${orderId}`));
}

/** The buyer's optional answer to "How did you hear about us?", from their own order's page. */
export async function heardFromAction(fd: FormData) {
  const user = await getCurrentUser();
  const orderId = String(fd.get("orderId") ?? "");
  await saveHeardFrom(user.id, orderId, String(fd.get("heardFrom") ?? ""));
  revalidatePath(`/orders/${orderId}`);
}

function withParam(path: string, param: string) {
  return `${path}${path.includes("?") ? "&" : "?"}${param}`;
}

export async function resendOrderAction(fd: FormData) {
  const user = await getCurrentUser();
  const orderId = String(fd.get("orderId") ?? "");
  const res = await resendOrder(user.id, orderId, { admin: isAdmin(user) });
  redirect(withParam(String(fd.get("back") || `/orders/${orderId}`), res.ok ? "resent=1" : `error=${encodeURIComponent(res.message)}`));
}

export async function refundOrderAction(fd: FormData) {
  const user = await getCurrentUser();
  if (!isAdmin(user)) redirect("/orders");
  const res = await refundOrder(String(fd.get("orderId") ?? ""));
  redirect(`/admin/orders${res.ok ? "?refunded=1" : `?error=${encodeURIComponent(res.message)}`}`);
}

/** Admin: close a chargeback by hand when the payment provider's message never came. */
export async function closeDisputeAction(fd: FormData) {
  const user = await getCurrentUser();
  if (!isAdmin(user)) redirect("/orders");
  const outcome = fd.get("outcome");
  if (outcome !== "won" && outcome !== "lost") redirect(`/admin/orders?error=${encodeURIComponent("Choose whether the dispute was won or lost.")}`);
  const res = await closeDispute(String(fd.get("orderId") ?? ""), outcome === "won", "admin");
  redirect(`/admin/orders${res.ok ? "?disputeClosed=1" : `?error=${encodeURIComponent(res.message)}`}`);
}

/** Admins: a finished book gets its full time to be looked over again (lib/orders/lookOver.ts). */
export async function giveMoreTimeAction(fd: FormData) {
  const user = await getCurrentUser();
  if (!isAdmin(user)) redirect("/orders");
  const given = await giveMoreTime(String(fd.get("orderId") ?? ""));
  redirect(`/admin/orders?${given ? "moreTime=1" : `error=${encodeURIComponent("That book isn't waiting to be printed any more.")}`}`);
}

/** The offline test checkout's Pay and Cancel buttons. */
export async function mockPayAction(fd: FormData) {
  const payment = getPaymentProvider();
  if (!(payment instanceof MockPaymentProvider)) redirect("/orders");
  // The offline checkout pays anything: on a live site only admins may use it.
  if (getConfig().NODE_ENV === "production" && !isAdmin(await getCurrentUser())) redirect("/orders");
  const sessionId = String(fd.get("sessionId") ?? "");
  const next = fd.get("choice") === "pay" ? payment.pay(sessionId) : payment.cancel(sessionId);
  redirect(next ?? "/orders");
}
