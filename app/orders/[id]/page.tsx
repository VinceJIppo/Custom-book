import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { fulfillCheckout, getOrder, isAdmin, orderBooks, quoteOf } from "@/lib/orders/service";
import { booksPhrase, copiesIn, orderLines } from "@/lib/orders/items";
import { SHIPPING_LABELS } from "@/lib/orders/delivery";
import { cardCents, customerLines, formatMoney } from "@/lib/orders/pricing";
import { bookStage, canCancel, cancelledForFree, historyMessage, isReversed, isTestOrder, TEST_ORDER_LINE, type StatusEvent, onTheWay, orderLabel, printerIsDone, showsArrival, stoppedByAdmin } from "@/lib/orders/status";
import { getStorage } from "@/lib/storage";
import { viewerTimes } from "@/lib/time";
import { EstimatedArrival } from "@/components/EstimatedArrival";
import { AutoRefresh } from "@/components/AutoRefresh";
import { AWAITING_PAYMENT_MS } from "@/lib/watch/stamps";
import { OrderStatusBadge, OrderSteps } from "@/components/OrderStatus";
import { HEARD_FROM } from "@/lib/orders/heardFrom";
import { checkStatusAction, heardFromAction, resendOrderAction } from "@/app/orders/actions";
import { HomeScreenTip } from "@/components/HomeScreenTip";
import { HideTips } from "@/components/homeScreen/HideTips";
import { homeScreenTipsWanted, orderShowsTip } from "@/lib/homeScreen/tips";
import { testPaymentOf, testPaymentProblem } from "@/lib/orders/testOrders";
import { Disclosure } from "@/components/Disclosure";
import { GiftIcon } from "@/components/gift/GiftIcon";
import { GiftLinks } from "@/components/gift/GiftLinks";
import { linksOf } from "@/lib/books/pile";
import { db } from "@/lib/db";
import { waitsForApproval } from "@/lib/books/paid";
import { LOOK_OVER_LINE } from "@/lib/books/lookOver";
import { LookOverBy } from "@/components/LookOverBy";
import { ShortQuestion } from "@/components/feedback/ShortQuestion";
import { questionForOrder } from "@/lib/feedback/service";
import { CancelOrder } from "@/app/admin/orders/CancelOrder";
import { DeleteTestOrder } from "@/app/admin/orders/DeleteTestOrder";
import type { ParcelTracking, ShippingAddress, ShippingLevel } from "@/lib/providers/print/types";

export const dynamic = "force-dynamic";

/** Where a book bought before it was made has got to. */
const WAITING: Record<string, string> = {
  story_review: "Your story is written and ready for you to read.",
  ready: "Your book is finished. Read it through, then approve it for printing.",
  failed: "Something went wrong on our side while we were making your book. Open it and choose Try again. It doesn't cost anything extra.",
};

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ session_id?: string; error?: string; resent?: string }> }) {
  const user = await requireOnboardedUser();
  const admin = isAdmin(user);
  const id = (await params).id;
  const sp = await searchParams;
  let order = await getOrder(user.id, id, { admin });
  if (!order) notFound();
  // Coming back from checkout: confirm the payment now rather than waiting for the webhook.
  if (sp.session_id && sp.session_id === order.checkoutSessionId && (await fulfillCheckout(sp.session_id))) order = (await getOrder(user.id, id, { admin })) ?? order;
  const lines = orderLines(order);
  const many = lines.length > 1;
  const copies = copiesIn(lines);
  // The printer sent the books in more than one parcel: each has its own tracking.
  const parcels = Array.isArray(order.trackings) ? (order.trackings as unknown as ParcelTracking[]).filter((p) => p?.number) : [];

  const a = order.address as unknown as ShippingAddress | null;
  const quote = quoteOf(order);
  const history = (Array.isArray(order.statusHistory) ? (order.statusHistory as unknown as StatusEvent[]) : []).slice().reverse();
  const storage = getStorage();
  // The exact files sent to the printer, for each book.
  const files = await Promise.all(
    lines.map(async (l, i) =>
      l.interiorPdfKey && l.coverPdfKey
        ? {
            interior: await storage.signedUrl(l.interiorPdfKey, 600, { downloadName: many ? `order-book-${i + 1}-interior.pdf` : "order-interior.pdf" }),
            cover: await storage.signedUrl(l.coverPdfKey, 600, { downloadName: many ? `order-book-${i + 1}-cover.pdf` : "order-cover.pdf" }),
          }
        : null,
    ),
  );
  // A paid book can be sent as a digital gift right away (lib/books/gift.ts). Only its parent sends it, not an admin looking at the order.
  const paidOwn = order.userId === user.id && !!order.paidAt;
  const giftable = paidOwn && !isReversed(order.status) ? lines.flatMap((l) => l.bookId ?? []) : [];
  const [times, tips, gifts, giftLinks] = await Promise.all([
    viewerTimes(),
    homeScreenTipsWanted(user),
    giftable.length ? db.book.findMany({ where: { id: { in: giftable }, userId: user.id, status: "ready" }, select: { id: true, title: true }, orderBy: { title: "asc" } }) : [],
    paidOwn ? linksOf(order) : [],
  ]);
  // Several books go behind one link, or one for each family (lib/books/pile.ts). One that is on can still be turned off after a refund.
  const piled = gifts.length > 1 || giftLinks.length > 0;
  // Not one paid for after its book was deleted: there is nothing to fix or send.
  const fixable = (order.status === "rejected" || order.status === "failed" || order.status === "cancelled") && !!order.paidAt && !(order.prepaid && !order.bookId) && !stoppedByAdmin(order);
  const disputed = order.status === "disputed";
  // Bought before it was made: the book is being made, or finished and waiting for the parent to approve it.
  const waiting = waitsForApproval(order);
  const test = isTestOrder(order);
  // A printed copy is really on its way: not one still waiting for its book.
  const coming = onTheWay(order);
  // Something for a tester to answer, only while all is well with the order and its book: never under a problem.
  const question = orderShowsTip(order) && !(waiting && bookStage(order.book) === "failed") ? await questionForOrder(user, order) : null;

  return (
    <div className="space-y-6">
      {/* An order left waiting for its payment stops asking after a few minutes (the parent may have left checkout). */}
      <AutoRefresh active={order.status === "awaiting_payment" || (order.status === "paid" && !waiting)} what="order" id={order.id} everyMs={10_000} stopAfterMs={order.status === "awaiting_payment" ? AWAITING_PAYMENT_MS : undefined} />
      <Link href="/orders" className="ss-link body-s inline-flex min-h-11 items-center">
        ← All orders
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="heading break-words">{order.bookTitle}</h1>
          <p className="mt-1 text-ink-muted" data-testid="order-placed">
            Order {order.id.slice(-8).toUpperCase()} · placed {times.moment(order.createdAt)}
          </p>
        </div>
        <OrderStatusBadge order={order} />
      </div>
      {sp.error && (
        <p className="ss-note ss-note--error" role="alert">
          {sp.error}
        </p>
      )}
      {sp.resent && (
        <p className="ss-note ss-note--success" role="status">
          Sent to the printer again with the new print files.
        </p>
      )}

      {test && (
        <p className="ss-note" role="status" data-testid="test-order-note">
          {TEST_ORDER_LINE} Everything else works as it does for a real one.
        </p>
      )}

      <section className="ss-card ss-card--piped space-y-4">
        {cancelledForFree(order) && <p data-testid="cancelled-note">This order was cancelled, so nothing is printed or sent.</p>}
        {!waiting && <OrderSteps status={order.status} />}
        {order.status === "awaiting_payment" && <p className="animate-pulse text-delft">Waiting for the payment to be confirmed...</p>}
        {order.status === "paid" && !waiting && <p className="animate-pulse text-delft">Payment received. Sending {booksPhrase(lines)} to the printer...</p>}
        {waiting && (
          <div className="space-y-3" data-testid="order-waiting">
            <p className="font-semibold">{WAITING[bookStage(order.book)] ?? "Your book is being made."}</p>
            {bookStage(order.book) === "ready" ? <LookOverBy approveBy={order.approveBy} times={times} /> : <p className="text-ink-muted">{LOOK_OVER_LINE}</p>}
            {order.bookId && (
              <Link href={`/books/${order.bookId}`} className="ss-btn ss-btn--primary" data-testid="open-book">
                Open your book
              </Link>
            )}
          </div>
        )}
        {disputed && (
          <p className="ss-note ss-note--warn" data-testid="disputed-note">
            Your bank has told us this payment is disputed. If that&apos;s a mistake, please use Report a problem below.
          </p>
        )}
        {stoppedByAdmin(order) && <p data-testid="stopped-note">This order was cancelled, so nothing is printed or sent. {cardCents(order) > 0 ? "We're sending your money back." : ""}</p>}
        {order.statusReason && !fixable && !stoppedByAdmin(order) && (
          <p className="text-ink-muted" data-testid="status-reason">
            {order.statusReason}
          </p>
        )}
        {fixable && (
          <div className="ss-note ss-note--warn" data-testid="fix-path">
            <p className="font-semibold">{order.status === "failed" ? "We couldn't send this order to the printer." : order.status === "cancelled" ? "The printer cancelled this order." : "The printer couldn't print this order."}</p>
            {order.statusReason && <p className="mt-1">Reason: {order.statusReason}</p>}
            <p className="mt-2">How to fix it: correct the book if needed, make new print files on the Print files page, then send the order again. You won&apos;t be charged again.</p>
            <div className="mt-3 flex flex-wrap gap-3">
              {lines.map((l) =>
                l.bookId ? (
                  <Link key={l.id ?? l.bookId} href={`/books/${l.bookId}/print`} className="ss-btn ss-btn--secondary ss-btn--sm h-auto min-h-11 max-w-full py-2 text-center">
                    {many ? `New print files for ${l.bookTitle}` : "Make new print files"}
                  </Link>
                ) : null,
              )}
              <form action={resendOrderAction}>
                <input type="hidden" name="orderId" value={order.id} />
                <button className="ss-btn ss-btn--primary ss-btn--sm" data-testid="resend">
                  Send to the printer again
                </button>
              </form>
            </div>
          </div>
        )}
        {parcels.length > 1 ? (
          <div className="break-words" data-testid="tracking">
            <p>Your books went in {parcels.length} parcels:</p>
            <ul className="mt-1 space-y-1">
              {parcels.map((p, i) => (
                <li key={p.number}>
                  Parcel {i + 1}: {p.carrier ? `${p.carrier} ` : ""}
                  {p.url && /^https?:\/\//.test(p.url) ? (
                    <a href={p.url} className="ss-link" target="_blank" rel="noreferrer">
                      {p.number}
                    </a>
                  ) : (
                    p.number
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : (order.trackingUrl || order.trackingNumber) && (
          <p className="break-words" data-testid="tracking">
            Tracking: {order.carrier ? `${order.carrier} ` : ""}
            {order.trackingUrl ? (
              <a href={order.trackingUrl} className="ss-link" target="_blank" rel="noreferrer">
                {order.trackingNumber ?? "track the parcel"}
              </a>
            ) : (
              order.trackingNumber
            )}
          </p>
        )}
        {order.estimatedArrival && showsArrival(order.status) && (
          <EstimatedArrival orderId={order.id} day={order.estimatedArrival} shipped={order.status === "shipped"} tracked={!!(order.trackingUrl || order.trackingNumber)} />
        )}
        {/* A disputed order's own status isn't the printer's, so only admins see the printer job then. */}
        {order.providerOrderId && (admin || !disputed) && !printerIsDone(order) && (
          <form action={checkStatusAction} className="body-s flex flex-wrap items-center gap-3 text-ink-muted">
            <input type="hidden" name="orderId" value={order.id} />
            <span className="min-w-0 wrap-anywhere">
              {admin ? `${test || order.provider === "mock" ? "Test printer" : "Lulu"} job ${order.providerOrderId}${order.providerStatus ? ` (${order.providerStatus})` : ""}` : `Printer status: ${orderLabel(order)}`}
              {order.lastCheckedAt && <> · checked {times.moment(order.lastCheckedAt, "dayTime")}</>}
            </span>
            {/* The one primary per view: "Send to the printer again" when the order needs a fix, otherwise this. */}
            <button className={`ss-btn ss-btn--sm ${fixable ? "ss-btn--secondary" : "ss-btn--primary"}`} data-testid="check-status">
              Check status now
            </button>
          </form>
        )}
        {order.paidAt && (
          <p className="body-s text-ink-muted">
            Something wrong with this order?{" "}
            <Link href={`/contact?topic=${disputed ? "billing" : order.status === "shipped" || order.status === "delivered" ? "damaged" : "where"}&order=${order.id}#help`} className="ss-link" data-testid="report-order-problem">
              Report a problem
            </Link>
          </p>
        )}
      </section>

      {question && <ShortQuestion key={question} question={question} id={order.id} />}

      {(piled || gifts.length > 0) && (
        <section className="ss-card space-y-3" data-testid="order-gift">
          <h2 className="title">{!gifts.length ? "Your gift links" : coming ? (piled ? "Something to unwrap today" : "Let them open it today") : piled ? "Send them as gifts" : "Send it as a gift"}</h2>
          {!gifts.length ? (
            // The money went back: nothing new to send, but what was sent still opens.
            <>
              <p className="text-ink-muted">Whoever has one of these links can open its presents until you turn it off.</p>
              <GiftLinks orderId={order.id} links={giftLinks} times={times} />
            </>
          ) : piled ? (
            <>
              <p className="text-ink-muted">
                {coming ? "While the printed books are on their way, send" : "Send"} one link that opens to a pile of wrapped presents, each with its child&apos;s name on the front. It&apos;s made for sharing one iPad: they unwrap
                a present, read the whole book, then go back for the next, with no account.{gifts.length > 1 && " Are the books for more than one family? Make a link for each."}
              </p>
              {giftLinks.length > 0 && <GiftLinks orderId={order.id} links={giftLinks} times={times} />}
              <Link href={`/orders/${order.id}/gift`} className="ss-btn ss-btn--secondary" data-testid="order-pile-link">
                <GiftIcon />
                {giftLinks.length ? "Make another link" : "Send one link"}
              </Link>
            </>
          ) : (
            <>
              <p className="text-ink-muted">
                {coming ? "While the printed book is on its way, send" : "Send"} a link that opens like a wrapped present. They tap to unwrap it and read the whole book on a phone or a computer, with no account.
              </p>
              <Link href={`/books/${gifts[0].id}/gift?order=${order.id}`} className="ss-btn ss-btn--secondary" data-testid="order-gift-link">
                <GiftIcon />
                Send gift link
              </Link>
            </>
          )}
          {piled && gifts.length > 0 && (
            <Disclosure summary="Or send each book on its own" summaryClassName="ss-summary" testId="order-gift-each">
              <ul className="mt-2 space-y-3">
                {gifts.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <span className="min-w-0 break-words font-semibold">{b.title}</span>
                    <Link href={`/books/${b.id}/gift?order=${order.id}`} aria-label={`Send gift link for ${b.title}`} className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="order-gift-link">
                      <GiftIcon />
                      Send gift link
                    </Link>
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </section>
      )}

      {/* Once paid and on its way as it should be, below the status: a quiet home screen tip, unless hidden (lib/homeScreen/tips.ts).
          Never under a problem (a failed, rejected, cancelled, refunded or disputed order). Hidden inside the home screen app (ss-home-tip). */}
      {tips && !waiting && orderShowsTip(order) && (
        <HomeScreenTip label={null} dismiss={<HideTips />} testId="order-tip">
          Check on this order in one tap from your phone&apos;s home screen.
        </HomeScreenTip>
      )}

      {/* Asked once, of the buyer only, and never under a problem. The site has no trackers, so this is how the owner learns what works. */}
      {paidOwn &&
        !fixable &&
        !isReversed(order.status) &&
        !disputed &&
        (order.heardFrom ? (
          <p className="body-s text-ink-muted" role="status" data-testid="heard-thanks">
            Thank you for telling us how you found StoryStar.
          </p>
        ) : (
          <form action={heardFromAction} className="ss-card space-y-3" data-testid="heard-from">
            <input type="hidden" name="orderId" value={order.id} />
            <label className="title block" htmlFor="heardFrom">
              How did you hear about us?
            </label>
            <p className="body-s text-ink-muted">Only if you&apos;d like to say. We have no trackers, so this is the one way we know.</p>
            <div className="flex flex-wrap items-center gap-3">
              <select id="heardFrom" name="heardFrom" required defaultValue="" className="ss-field__input min-w-0 max-w-full flex-1">
                <option value="" disabled>
                  Choose one
                </option>
                {HEARD_FROM.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.label}
                  </option>
                ))}
              </select>
              <button className="ss-btn ss-btn--secondary ss-btn--sm">Send answer</button>
            </div>
          </form>
        ))}

      {many && (
        <section className="ss-card" data-testid="order-books">
          <h2 className="title mb-1">Books in this order</h2>
          <p className="body-s mb-3 text-ink-muted">Printed together and shipped together.</p>
          <ul className="divide-y divide-line">
            {lines.map((l, i) => (
              <li key={l.id ?? i} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0" data-testid="order-book">
                <span className="min-w-0 break-words">
                  {l.bookId ? (
                    <Link href={`/books/${l.bookId}`} className="ss-link font-semibold">
                      {l.bookTitle || "Your book"}
                    </Link>
                  ) : (
                    <span className="font-semibold">{l.bookTitle || "Your book"}</span>
                  )}
                  <span className="body-s block text-ink-muted">
                    {l.pageCount} pages
                    {files[i] && (
                      <>
                        {" · "}
                        <a href={files[i]!.interior} className="ss-link">
                          interior PDF
                        </a>{" "}
                        and{" "}
                        <a href={files[i]!.cover} className="ss-link">
                          cover PDF
                        </a>{" "}
                        sent to the printer
                      </>
                    )}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">{l.quantity === 1 ? "1 copy" : `${l.quantity} copies`}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <section className="ss-card min-w-0">
          <h2 className="title mb-3">Shipping to</h2>
          {a && (
            <address className="not-italic break-words">
              {a.name}
              <br />
              {a.street1}
              {a.street2 ? `, ${a.street2}` : ""}
              <br />
              {a.city}
              {a.stateCode ? `, ${a.stateCode}` : ""} {a.postcode}
              <br />
              {a.countryCode} · {a.phone}
            </address>
          )}
          <p className="body-s mt-2 text-ink-muted">{SHIPPING_LABELS[order.shippingLevel as ShippingLevel] ?? order.shippingLevel}</p>
          {order.giftNote && (
            <p className="body-s mt-4 break-words rounded-[var(--radius-sm)] bg-paper-sunk p-3">
              <span className="font-semibold">Gift note:</span> {order.giftNote}
            </p>
          )}
        </section>
        <section className="ss-card min-w-0">
          <h2 className="title mb-3">Total</h2>
          <p className="text-2xl font-bold" data-testid="order-total">
            {formatMoney(order.totalCents - order.couponCents, order.currency)}
          </p>
          <p className="body-s mt-1 text-ink-muted">
            {order.couponCents > 0 && order.totalCents <= order.couponCents ? "Paid with your coupon." : quote && quote.printer.tax > 0 ? `Includes ${formatMoney(Math.round(quote.printer.tax * 100), order.currency)} tax.` : "Tax included."} {many || copies > 1 ? `${copies} books shipped together.` : `${lines[0].pageCount} pages.`}
          </p>
          {quote && (
            <dl className="body-s mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dd]:text-right [&_dd]:tabular-nums" data-testid="price-lines">
              {customerLines({ ...quote, totalCents: order.totalCents }, orderBooks(order)).map((l) => (
                <Fragment key={l.key}>
                  <dt className="min-w-0 break-words">{l.label}</dt>
                  <dd>{formatMoney(l.cents, order.currency)}</dd>
                </Fragment>
              ))}
            </dl>
          )}
          {order.creditCents > 0 && (
            <p className="body-s mt-3" data-testid="order-credits">
              {formatMoney(order.creditCents, order.currency)} paid with credits, {formatMoney(cardCents(order), order.currency)} by card.
            </p>
          )}
          {admin && quote && (
            <dl className="body-s mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-t border-line pt-3 [&_dd]:m-0 [&_dd]:text-right [&_dd]:tabular-nums" data-testid="price-breakdown">
              <dt className="col-span-2 font-semibold">Full breakdown (admins only)</dt>
              {quote.atCost && (
                <dd className="col-span-2 text-left text-ink-muted" data-testid="at-cost-order">
                  An admin&apos;s order at cost: no margin.
                </dd>
              )}
              <dt>Printer: printing</dt>
              <dd>{formatMoney(Math.round(quote.printer.printCost * 100))}</dd>
              <dt>Printer: shipping</dt>
              <dd>{formatMoney(Math.round(quote.printer.shippingCost * 100))}</dd>
              <dt>Printer: fulfillment and fees</dt>
              <dd>{formatMoney(Math.round((quote.printer.fulfillmentCost + quote.printer.fees) * 100))}</dd>
              <dt>Printer: tax (included above)</dt>
              <dd>{formatMoney(Math.round(quote.printer.tax * 100))}</dd>
              <dt>Your margin</dt>
              <dd>{formatMoney(Math.round(quote.margin * 100))}</dd>
              {order.couponCents > 0 && (
                <>
                  <dt>{test ? "Coupon (a test, nothing to pay)" : "Coupon (yours to pay)"}</dt>
                  <dd>{formatMoney(-order.couponCents)}</dd>
                </>
              )}
              {!!quote.creditCharge && (
                <>
                  <dt>Account credit</dt>
                  <dd>{formatMoney(Math.round(quote.creditCharge * 100))}</dd>
                </>
              )}
              <dt>Card fee allowance</dt>
              <dd>{formatMoney(Math.round(quote.cardFees * 100))}</dd>
            </dl>
          )}
          {!many && files[0] && (
            <p className="body-s mt-4">
              Exact files sent to the printer:{" "}
              <a href={files[0].interior} className="ss-link">
                interior PDF
              </a>
              ,{" "}
              <a href={files[0].cover} className="ss-link">
                cover PDF
              </a>
            </p>
          )}
        </section>
      </div>

      {history.length > 0 && (
        <section className="ss-card">
          <h2 className="title mb-3">History</h2>
          <ul className="body-s space-y-1" data-testid="order-history">
            {history.map((h, i) => (
              <li key={i} className="break-words">
                <span className="text-ink-muted">{times.moment(h.at)}</span> · {historyMessage(h)}
                {admin && h.detail && <span className="text-ink-muted"> (admin: {h.detail})</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Admins only: until the printer starts, an order can be stopped. */}
      {admin && canCancel(order) && (
        <section className="ss-card space-y-3" data-testid="cancel-order-admin">
          <h2 className="title">Cancel this order</h2>
          <p className="body-s text-ink-muted">
            {test ? "Nothing would be printed either way." : order.providerOrderId ? "The printer has it already, and can stop it until printing starts." : "It hasn't gone to the printer yet."} Only admins see this.
          </p>
          <CancelOrder order={order} back={`/orders/${order.id}`} />
        </section>
      )}
      {/* Admins only: a test order (placed with a test coupon or a test card, no real money) can be deleted to clear the noise it leaves. */}
      {admin && testPaymentOf(order) && (
        <section className="ss-card space-y-3" data-testid="test-order-admin">
          <h2 className="title">Test order</h2>
          <p className="body-s text-ink-muted">{test ? "Placed with a test coupon, so nothing is printed." : "Paid with a test card, so no real money was taken."} Only admins see this.</p>
          <DeleteTestOrder orderId={order.id} back={`/orders/${order.id}`} coupon={test} />
        </section>
      )}
      {/* Admins only: an order that took no live payment but can't be proven a test says why there is no Delete here. */}
      {admin && !order.live && !testPaymentOf(order) && (
        <section className="ss-card space-y-3" data-testid="test-order-refused">
          <h2 className="title">Deleting this order</h2>
          <p className="body-s text-ink-muted">
            Only test orders can be deleted here. {testPaymentProblem(order)} Only admins see this.
          </p>
        </section>
      )}
    </div>
  );
}
