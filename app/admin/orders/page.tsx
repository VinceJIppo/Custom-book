import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { requireOnboardedUser } from "@/lib/session";
import { db } from "@/lib/db";
import { isAdmin, quoteOf } from "@/lib/orders/service";
import { cardCents, formatMoney } from "@/lib/orders/pricing";
import { BOOK_FOR_LABEL, bookStage, isReversed, isTestOrder, printerIsDone, STATUS_LABELS, type OrderStatus, waitsForApproval } from "@/lib/orders/status";
import { OrderStatusBadge } from "@/components/OrderStatus";
import { EmailText } from "@/components/EmailText";
import { checkStatusAction, closeDisputeAction, giveMoreTimeAction, refundOrderAction, resendOrderAction } from "@/app/orders/actions";
import type { ShippingAddress } from "@/lib/providers/print/types";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { viewerTimes } from "@/lib/time";
import { LOOK_OVER_HOURS } from "@/lib/books/lookOver";
import { COUPON_PAYMENT } from "@/lib/coupons/rules";
import { testPaymentOf } from "@/lib/orders/testOrders";
import { heardFromCounts, heardFromLabel } from "@/lib/orders/heardFrom";
import { CancelOrder } from "./CancelOrder";
import { DeleteTestOrder } from "./DeleteTestOrder";

export const dynamic = "force-dynamic";

/** The orders of one chip above the list, by the label they carry: a cancelled one that a coupon had paid for is "refunded" in the records (orderLabel). */
const withLabel = (status?: string): Prisma.OrderWhereInput => {
  const free = { status: "refunded", paymentProvider: COUPON_PAYMENT };
  if (status === "cancelled") return { OR: [{ status }, free] };
  return status ? { status, ...(status === "refunded" ? { paymentProvider: { not: COUPON_PAYMENT } } : {}) } : { status: { notIn: ["expired"] } };
};

/** Every order with its printer status, plus the actions that need a human. */
export default async function AdminOrders({ searchParams }: { searchParams: Promise<{ error?: string; refunded?: string; resent?: string; status?: string; disputeClosed?: string; moreTime?: string; deleted?: string; cancelled?: string }> }) {
  const user = await requireOnboardedUser();
  if (!isAdmin(user)) notFound();
  const sp = await searchParams;
  const orders = await db.order.findMany({
    where: withLabel(sp.status),
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { user: { select: { email: true, deletedAt: true, approval: true } }, couponUse: { select: { coupon: { select: { note: true } } } }, book: { select: { ...BOOK_FOR_LABEL.select, exports: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true } } } } },
  });
  const times = await viewerTimes();
  // The worker sends a book whose time is up within minutes, or once its print files are made.
  const late = new Date(new Date().getTime() - 3600_000);
  const attention = orders.filter((o) => ["failed", "rejected", "disputed"].includes(o.status) || (o.status === "cancelled" && !!o.paidAt) || (o.providerStatus === "UNPAID" && o.status === "created") || (waitsForApproval(o) && (bookStage(o.book) === "failed" || o.book?.exports[0]?.status === "failed" || (!!o.approveBy && o.approveBy < late))));
  // Refunded and charged-back orders aren't money in, and test orders cost no printing.
  const counted = orders.filter((o) => o.paidAt && !isReversed(o.status) && !isTestOrder(o));
  const paidCents = counted.reduce((s, o) => s + cardCents(o), 0);
  // What a coupon took off is the site's to pay.
  const marginCents = counted.reduce((s, o) => s + Math.round((quoteOf(o)?.margin ?? 0) * 100) - o.couponCents, 0);
  const heard = heardFromCounts(counted);
  // The short number of an order just cancelled, or of a test order just deleted (lib/orders/testOrders.ts).
  const shortId = (v?: string) => (v && /^[A-Z0-9]{1,12}$/i.test(v) ? v.toUpperCase() : null);
  const [deleted, cancelled] = [shortId(sp.deleted), shortId(sp.cancelled)];

  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">All orders</h1>
        <Link href="/admin/users" className="ss-link body-s inline-flex min-h-11 items-center">
          Customers
        </Link>
        <p className="mt-2 text-ink-muted">
          {orders.length} shown · {formatMoney(paidCents)} paid · {formatMoney(marginCents)} margin · {attention.length} need attention
        </p>
        {heard.length > 0 && (
          <p className="body-s mt-1 text-ink-muted" data-testid="heard-counts">
            How buyers heard about us: {heard.map((h) => `${h.label} ${h.count}`).join(" · ")}
          </p>
        )}
      </div>
      {sp.error && (
        <p className="ss-note ss-note--warn break-words" role="alert">
          {sp.error}
        </p>
      )}
      {sp.refunded && (
        <p className="ss-note ss-note--success" role="status">
          Refunded.
        </p>
      )}
      {sp.moreTime && (
        <p className="ss-note ss-note--success" role="status">
          The parent has {LOOK_OVER_HOURS} hours from now to look over the book. They get a reminder a day before it goes to print.
        </p>
      )}
      {sp.disputeClosed && (
        <p className="ss-note ss-note--success" role="status">
          Dispute closed.
        </p>
      )}
      {cancelled && (
        <p className="ss-note ss-note--success" role="status" data-testid="order-cancelled">
          Order {cancelled} is cancelled. It won&apos;t be printed or sent. If a coupon paid for it, the coupon works again unless it has expired: turn it off on{" "}
          <Link href="/admin/coupons#coupons" className="ss-link">
            Coupons
          </Link>{" "}
          if it shouldn&apos;t.
        </p>
      )}
      {deleted && (
        <p className="ss-note ss-note--success" role="status" data-testid="test-order-deleted">
          Test order {deleted} deleted, with its printer checks. Its book is kept, and nothing changed at the printer or with Stripe.
        </p>
      )}
      <nav className="flex flex-wrap gap-2" aria-label="Filter by status">
        {["", "awaiting_payment", "paid", "created", "in_production", "shipped", "delivered", "rejected", "failed", "cancelled", "refunded", "disputed"].map((s) => (
          <Link key={s || "all"} href={s ? `/admin/orders?status=${s}` : "/admin/orders"} className={`ss-chip ${sp.status === s || (!sp.status && !s) ? "border-2 border-delft bg-delft-wash" : ""}`} aria-current={sp.status === s || (!sp.status && !s) ? "page" : undefined}>
            {s ? (STATUS_LABELS[s as OrderStatus] ?? s) : "All"}
          </Link>
        ))}
      </nav>
      <p className="body-s text-ink-muted sm:hidden">Scroll the table sideways to see every column.</p>
      <div className="overflow-x-auto rounded-[var(--radius-md)] border border-line bg-paper-raised">
        <table className="w-full min-w-[56rem] text-left text-sm" data-testid="admin-orders">
          <thead className="bg-paper-sunk">
            <tr>
              <th className="p-3">Order</th>
              <th className="p-3">Customer / ship to</th>
              <th className="p-3">Total</th>
              <th className="p-3">Status</th>
              <th className="p-3">Printer</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => {
              const a = o.address as unknown as ShippingAddress | null;
              const back = `/admin/orders${sp.status ? `?status=${sp.status}` : ""}`;
              // Placed with a test coupon or a test card: no real money, so an admin may delete it.
              const test = testPaymentOf(o);
              return (
                <tr key={o.id} className="border-t border-line align-top">
                  <td className="p-3">
                    <Link href={`/orders/${o.id}`} className="ss-link">
                      {o.id.slice(-8).toUpperCase()}
                    </Link>
                    {test && (
                      <div className="my-1">
                        <span className="ss-pill whitespace-nowrap" data-testid="test-payment">
                          {test === "coupon" ? "Test order" : "Test payment"}
                        </span>
                      </div>
                    )}
                    <div>{o.bookTitle}</div>
                    <div className="text-ink-muted">{times.moment(o.createdAt)}</div>
                    {o.heardFrom && <div className="text-ink-muted">Heard: {heardFromLabel(o.heardFrom)}</div>}
                  </td>
                  <td className="p-3">
                    <div>{o.user.deletedAt ? <span className="text-ink-muted">Deleted account</span> : <EmailText email={o.user.email} />}</div>
                    <div className="text-ink-muted">
                      {a?.name}, {a?.city} {a?.countryCode}
                    </div>
                  </td>
                  <td className="p-3">
                    {formatMoney(o.totalCents - o.couponCents, o.currency)}
                    {o.couponCents > 0 && (
                      <div className="text-ink-muted" data-testid="order-coupon">
                        after {formatMoney(o.couponCents, o.currency)} off with a coupon{o.couponUse?.coupon.note ? ` (${o.couponUse.coupon.note})` : ""}
                      </div>
                    )}
                    {o.couponCents > 0 && o.totalCents > o.couponCents && <div className="max-w-xs text-ink-muted">Refunding all of the card payment refunds the whole order and gives the coupon back. For goodwill, send back a little less in Stripe.</div>}
                    <div className="text-ink-muted">{o.paymentProvider}{o.paymentRef ? ` · ${o.paymentRef}` : ""}</div>
                  </td>
                  <td className="p-3">
                    <OrderStatusBadge order={o} />
                    {o.status === "disputed" && (
                      <div className="mt-1 max-w-xs text-ink-muted">Chargeback: respond in the payment dashboard. Not counted as paid. Closes here by itself when Stripe closes the dispute; use the buttons only if it doesn&apos;t.</div>
                    )}
                    {waitsForApproval(o) && o.approveBy && (
                      <div className="mt-1 max-w-xs text-ink-muted" data-testid="prints-by">
                        {o.user.approval === "rejected" ? (
                          "On hold: this account is blocked. Unblock it or cancel the order."
                        ) : (
                          <>Goes to print {times.moment(o.approveBy, "dayTime")} if the parent hasn&apos;t approved it by then.</>
                        )}
                      </div>
                    )}
                    {waitsForApproval(o) && !o.approveBy && o.wordsReadyAt && o.book?.status === "story_review" && (
                      <div className="mt-1 max-w-xs text-ink-muted">
                        The story is waiting to be read since {times.moment(o.wordsReadyAt, "dayTime")}.{o.wordsReminders > 0 && ` Reminded ${o.wordsReminders === 1 ? "once" : `${o.wordsReminders} times`}.`}
                      </div>
                    )}
                    {o.statusReason && <div className="mt-1 max-w-xs text-ink-muted">{o.statusReason}</div>}
                  </td>
                  <td className="p-3">
                    {isTestOrder(o) ? "Test printer" : o.provider}
                    {o.providerOrderId ? ` #${o.providerOrderId}` : ""}
                    <div className="text-ink-muted">{o.providerStatus ?? ""}</div>
                    {o.trackingNumber && <div>Tracking {o.trackingNumber}</div>}
                  </td>
                  <td className="space-y-2 p-3">
                    {o.providerOrderId && !printerIsDone(o) && (
                      <form action={checkStatusAction}>
                        <input type="hidden" name="orderId" value={o.id} />
                        <input type="hidden" name="back" value={back} />
                        <button className="ss-btn ss-btn--secondary ss-btn--sm whitespace-nowrap">Check now</button>
                      </form>
                    )}
                    {["rejected", "failed", "cancelled"].includes(o.status) && o.paidAt && !(o.prepaid && !o.bookId) && (
                      <form action={resendOrderAction}>
                        <input type="hidden" name="orderId" value={o.id} />
                        <input type="hidden" name="back" value={back} />
                        <button className="ss-btn ss-btn--secondary ss-btn--sm whitespace-nowrap">Send again</button>
                      </form>
                    )}
                    {waitsForApproval(o) && o.approveBy && o.user.approval !== "rejected" && (
                      <form action={giveMoreTimeAction}>
                        <input type="hidden" name="orderId" value={o.id} />
                        <button className="ss-btn ss-btn--secondary ss-btn--sm whitespace-nowrap" data-testid="more-time">Add {LOOK_OVER_HOURS} hours</button>
                      </form>
                    )}
                    {o.status === "disputed" && (
                      <>
                        <form action={closeDisputeAction}>
                          <input type="hidden" name="orderId" value={o.id} />
                          <input type="hidden" name="outcome" value="won" />
                          <button className="ss-btn ss-btn--secondary ss-btn--sm whitespace-nowrap">Dispute won</button>
                        </form>
                        <form action={closeDisputeAction}>
                          <input type="hidden" name="orderId" value={o.id} />
                          <input type="hidden" name="outcome" value="lost" />
                          <button className="ss-btn ss-btn--secondary ss-btn--sm whitespace-nowrap">Dispute lost</button>
                        </form>
                      </>
                    )}
                    <CancelOrder order={o} back={back} />
                    {["failed", "rejected", "cancelled"].includes(o.status) && o.paymentRef && (
                      <form action={refundOrderAction}>
                        <input type="hidden" name="orderId" value={o.id} />
                        <button className="ss-btn ss-btn--danger ss-btn--sm whitespace-nowrap">Refund</button>
                      </form>
                    )}
                    {test && <DeleteTestOrder orderId={o.id} back={back} coupon={test === "coupon"} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
