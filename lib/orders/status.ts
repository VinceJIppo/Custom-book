import { COUPON_PAYMENT } from "../coupons/rules";
import { TEST_PRINTER, type PrintOrderStatus } from "../providers/print/types";

export const ORDER_STATUSES = [
  "awaiting_payment",
  "payment_failed",
  "expired",
  "paid",
  "created",
  "in_production",
  "shipped",
  "delivered",
  "rejected",
  "cancelled",
  "failed",
  "refunded",
  "disputed",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STATUS_LABELS: Record<OrderStatus, string> = {
  awaiting_payment: "Waiting for payment",
  payment_failed: "Payment failed",
  expired: "Checkout expired",
  paid: "Paid, sending to the printer",
  created: "With the printer",
  in_production: "Printing",
  shipped: "Shipped",
  delivered: "Delivered",
  rejected: "Needs a fix",
  cancelled: "Cancelled",
  failed: "Couldn't reach the printer",
  refunded: "Refunded",
  disputed: "Payment disputed",
};

/** What an order's label is made from. `book` is the book it was bought for, when the caller has read it. */
export interface Labelled {
  status: string;
  prepaid: boolean;
  printApprovedAt: Date | null;
  book?: LabelledBook | null;
  paymentProvider: string;
}
interface LabelledBook {
  status: string;
  coverImageKey?: string | null;
  /** Its story pages with no picture (BOOK_FOR_LABEL reads one). */
  pages?: unknown[];
}
/** What a query reads of the book behind an order, for its label. */
export const BOOK_FOR_LABEL = { select: { status: true, coverImageKey: true, pages: { where: { kind: "story", imageKey: null }, select: { id: true }, take: 1 } } } as const;

/** The book's status, but "failed" for a finished book that misses a picture: "Try again" draws it. */
export const bookStage = (b: LabelledBook | null | undefined) => (b?.status === "ready" && (b.coverImageKey === null || !!b.pages?.length) ? "failed" : (b?.status ?? ""));

/** A paid order the printer hasn't been sent, because its book isn't approved yet. */
export const waitsForApproval = (o: Pick<Labelled, "status" | "prepaid" | "printApprovedAt">) => o.status === "paid" && o.prepaid && !o.printApprovedAt;

/** Placed with a test coupon: it goes through every step, and nothing is printed or sent (lib/providers/print/practice.ts). */
export const isTestOrder = (o: { provider: string }) => o.provider === TEST_PRINTER;
/** Said on a test order's pages and in its emails. */
export const TEST_ORDER_LINE = "This is a test order, so nothing is printed or sent.";

/** An order that a coupon paid for, stopped by an admin. */
export const cancelledForFree = (o: { status: string; paymentProvider: string }) => o.status === "refunded" && o.paymentProvider === COUPON_PAYMENT;

/** Whether an admin can still stop an order: it is paid for, and as far as we know the printer hasn't started on it. */
export const canCancel = (o: { status: string; paidAt: Date | null; paymentRef: string | null }) => !!o.paidAt && !!o.paymentRef && (o.status === "paid" || o.status === "created");

/** What the parent has to do before a book they paid for can be printed, by the book's status. */
const TO_DO: Record<string, string> = { story_review: "Story ready to read", ready: "Ready to approve", failed: "Book needs another try" };

/** What to show for an order: a paid one whose book is still to be made and approved isn't on its way to the printer yet. */
export function orderLabel(o: Labelled): string {
  if (waitsForApproval(o)) return TO_DO[bookStage(o.book)] ?? "Paid, book being made";
  // No money went back: a coupon had paid for all of it.
  if (cancelledForFree(o)) return STATUS_LABELS.cancelled;
  return STATUS_LABELS[o.status as OrderStatus] ?? o.status;
}

/**
 * Paid orders whose money was taken back: refunded, or charged back through the bank (disputed).
 * They never count as paid: not for paying status or the admin totals.
 */
export const REVERSED_STATUSES: OrderStatus[] = ["refunded", "disputed"];
export const isReversed = (status: string) => (REVERSED_STATUSES as string[]).includes(status);

/** Orders nothing was paid for: they are simply removed when their book or account is deleted. */
export const UNPAID_ORDER_STATUSES: OrderStatus[] = ["awaiting_payment", "payment_failed", "expired"];

/** Orders the worker keeps checking with the printer. */
export const OPEN_PRINT_STATUSES: OrderStatus[] = ["created", "in_production", "shipped"];

/** Paid orders still on their way: the only ones that show an estimated arrival date. */
export const IN_FLIGHT_STATUSES: OrderStatus[] = ["paid", "created", "in_production", "shipped"];
export const showsArrival = (status: string) => (IN_FLIGHT_STATUSES as string[]).includes(status);
/** Whether a printed copy is on its way: paid for, not arrived, not still waiting for its book to be approved, and not a test. */
export const onTheWay = (o: Pick<Labelled, "status" | "prepaid" | "printApprovedAt"> & { provider: string }) => showsArrival(o.status) && !waitsForApproval(o) && !isTestOrder(o);

/** Progress order for printer statuses; an older update never moves an order backwards. */
const RANK: Partial<Record<OrderStatus, number>> = { created: 1, in_production: 2, shipped: 3, delivered: 4 };

/**
 * Whether a printer update should change the order's status. Rejected and
 * cancelled always apply (except over a refund or chargeback); otherwise only
 * forward moves do (webhooks can arrive out of order). A disputed order keeps
 * that status, so it never counts as paid again; the printer's own status and
 * tracking are still saved on it.
 */
export function shouldApply(current: string, next: PrintOrderStatus): boolean {
  if (current === next) return false;
  if (next === "rejected" || next === "cancelled") return !isReversed(current);
  if (!(current in RANK)) return current === "paid" || current === "rejected";
  return (RANK[next] ?? 0) > (RANK[current as OrderStatus] ?? 0);
}

export interface StatusEvent {
  at: string;
  status: string;
  /** Plain words for the customer. */
  message?: string;
  /** The printer's own code and where it came from (shown to admins only). */
  detail?: string;
  /**
   * The printer's status, on an update that left the order's own status alone: a refunded or
   * disputed order keeps that status while the printer carries on (see printerStatus).
   */
  printer?: PrintOrderStatus;
}

const PRINT_STATUSES: string[] = ["created", "in_production", "shipped", "delivered", "rejected", "cancelled"];
/** Printer statuses after which the printer does nothing more with the job. */
const PRINT_DONE: string[] = ["delivered", "rejected", "cancelled"];

/**
 * The printer's latest status for the current print job, from the history: also known for a
 * refunded or disputed order, whose own status stays put. Null before the job was sent (or sent again).
 */
export function printerStatus(history: unknown): PrintOrderStatus | null {
  const list = Array.isArray(history) ? (history as StatusEvent[]) : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.printer) return e.printer;
    if (PRINT_STATUSES.includes(e.status)) return e.status as PrintOrderStatus;
    if (e.status === "paid") return null;
  }
  return null;
}

/** Printer statuses of a job that won't be printed. */
export const PRINT_STOPPED: string[] = ["cancelled", "rejected"];

/** The detail of the history line for an order that an admin stopped at the printer (cancelOrder in ./service.ts). */
export const STOPPED_BY_ADMIN = "stopped by an admin";
/** Stopped at the printer on purpose, with the money still to go back: nothing for the parent to fix or send again. */
export function stoppedByAdmin(o: { status: string; statusHistory: unknown }): boolean {
  const list = Array.isArray(o.statusHistory) ? (o.statusHistory as StatusEvent[]) : [];
  // Sent again by an admin since then: that line starts a new print job.
  const lastSent = list.findLastIndex((e) => e.status === "paid");
  return PRINT_STOPPED.includes(o.status) && list.slice(lastSent + 1).some((e) => e.detail === STOPPED_BY_ADMIN);
}

/** Closed here, and the printer has stopped too: there is nothing left to ask it. */
export const printerIsDone = (o: { status: string; statusHistory: unknown }) => o.status === "refunded" && PRINT_STOPPED.includes(printerStatus(o.statusHistory) ?? "");

/** Whether the printer may still change a print job (so its tracking is worth checking for). */
export const printerStillWorking = (history: unknown) => {
  const s = printerStatus(history);
  return s !== null && !PRINT_DONE.includes(s);
};

/**
 * For a disputed order whose dispute is won: the status it had before the chargeback (before),
 * and the one it goes back to (restored), which is that status moved on by what the printer
 * reported meanwhile, by the usual rules.
 */
export function statusBeforeDispute(history: unknown): { before: OrderStatus; restored: OrderStatus } {
  const list = Array.isArray(history) ? (history as StatusEvent[]) : [];
  let start = list.length;
  while (start > 0 && list[start - 1].status === "disputed") start--;
  // A history cut to its last 50 lines may have lost the line before the chargeback.
  const before = (start > 0 ? list[start - 1].status : "paid") as OrderStatus;
  let restored = before;
  for (const e of list.slice(start)) if (e.printer && shouldApply(restored, e.printer)) restored = e.printer;
  return { before, restored };
}

/** A history line in plain words. Older entries carry the printer code in brackets in the message itself; it is dropped. */
export function historyMessage(e: StatusEvent): string {
  const raw = e.message ?? STATUS_LABELS[e.status as OrderStatus] ?? e.status;
  return raw
    .replace(/\s*\((?:status check|print job created|found existing print job|webhook)(?::\s*[A-Z0-9_]+)?\)\s*(?=\S)/g, ". ")
    .replace(/\s*\((?:status check|print job created|found existing print job|webhook)(?::\s*[A-Z0-9_]+)?\)\s*$/g, "")
    .replace(/\.\s*\./g, ".");
}

export function pushHistory(history: unknown, event: Omit<StatusEvent, "at">): StatusEvent[] {
  const list = Array.isArray(history) ? (history as StatusEvent[]) : [];
  return [...list, { at: new Date().toISOString(), ...event }].slice(-50);
}
