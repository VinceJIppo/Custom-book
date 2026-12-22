import { getConfig } from "@/lib/config";
import { paymentsGiveCredits } from "@/lib/payments/realMoney";
import { paymentNote } from "@/lib/payments/paymentNote";
import { getCredits } from "@/lib/credits";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { orderableExports } from "@/lib/orders/service";
import { ensurePrintFiles } from "@/lib/books/export";
import { AutoRefresh } from "@/components/AutoRefresh";
import { COUNTRIES } from "@/lib/orders/address";
import { activeProviderNames } from "@/lib/providers/registry";
import { OrderForm } from "@/components/OrderForm";
import { isAdminEmail } from "@/lib/admin";
import { addToCartAction } from "@/app/cart/actions";
import { viewerTimes } from "@/lib/time";
import { WaitNote } from "@/components/WaitNote";

export const dynamic = "force-dynamic";

export default async function OrderBook({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ cancelled?: string }> }) {
  const user = await requireOnboardedUser();
  const credits = await getCredits(user.id);
  const bookId = (await params).id;
  const found = await orderableExports(user.id, bookId);
  const book = found.book;
  let exports = found.exports;
  if (!book) notFound();
  // Hardcover only; the print files are made automatically if they aren't ready yet.
  exports = exports.filter((x) => x.product.binding === "hardcover");
  const files = exports.length ? null : await ensurePrintFiles(user.id, bookId);
  // The wait note's first text (components/WaitNote.tsx), from the server's clock.
  const drawnAt = new Date().getTime();
  if (files?.state === "ready") exports = (await orderableExports(user.id, bookId)).exports.filter((x) => x.product.binding === "hardcover");
  const sp = await searchParams;
  const providers = activeProviderNames();
  // Customers never see test-mode wording; an admin is told when Stripe has a test key.
  const payment = paymentNote(user.email);
  const times = await viewerTimes();
  return (
    <div className="space-y-6">
      <Link href={`/books/${book.id}`} className="ss-link body-s inline-flex min-h-11 items-center">
        ← Back to the book
      </Link>
      <div className="min-w-0">
        <h1 className="heading break-words">Order a printed copy of {book.title}</h1>
        <p className="mt-2 text-ink-muted">
          Printed and shipped by {providers.print === "lulu" ? "Lulu" : "the test printer (offline mock)"}. <span data-testid="payment-line">{payment.line}</span>
        </p>
        {payment.adminNote && (
          <p className="body-s mt-1 text-ink-muted" data-testid="payment-test-mode">
            Admin only: {payment.adminNote}
          </p>
        )}
      </div>
      {sp.cancelled && (
        <p className="ss-note" role="status">
          Checkout was cancelled. Nothing was charged; you can try again below.
        </p>
      )}
      {book.status === "ready" && (
        <section className="ss-card flex flex-wrap items-center justify-between gap-x-6 gap-y-3" data-testid="cart-offer">
          <p className="min-w-0 flex-1 basis-64">
            <span className="font-semibold">Ordering more than one book?</span> Add this one to your cart, then add the others. They&apos;re printed together and shipped together, so you pay for shipping once.
          </p>
          <form action={addToCartAction}>
            <input type="hidden" name="bookId" value={book.id} />
            <button className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="add-to-cart">
              Add to cart
            </button>
          </form>
        </section>
      )}
      {exports.length === 0 ? (
        <section className="ss-card" data-testid="needs-print-files">
          <AutoRefresh active={files?.state === "making"} what="print" id={book.id} everyMs={10_000} />
          {files?.state === "failed" ? (
            <>
              <p className="font-semibold">We couldn&apos;t get the book ready to print yet.</p>
              <p className="mt-1 text-ink-muted">{files.message}</p>
            </>
          ) : (
            <>
              <p className="animate-pulse font-semibold">Getting your book ready for the printer...</p>
              <p className="mt-1 text-ink-muted" data-testid="print-files-wait">
                <WaitNote since={files?.state === "making" ? files.since.toISOString() : null} serverNow={drawnAt} /> The page updates on its own, and you can leave it: we keep going.
              </p>
            </>
          )}
        </section>
      ) : (
        <OrderForm
          bookId={book.id}
          files={exports.map((x) => ({
            exportId: x.export.id,
            label: x.product.label,
            detail: (
              <>
                {x.export.pageCount} pages · {x.export.validationStatus === "passed" ? "checked by the printer" : "passed our print checks"} · made {times.moment(x.export.createdAt, "date")}
              </>
            ),
          }))}
          countries={COUNTRIES}
          paymentName={providers.payment}
          credits={credits.enabled ? { redeemableUsd: credits.redeemableUsd, balanceUsd: credits.balanceUsd, keepUsd: getConfig().CREDIT_REDEEM_KEEP_USD, perBookUsd: paymentsGiveCredits(user.email) && !isAdminEmail(user.email) ? getConfig().CREDIT_PER_BOOK_USD : 0 } : undefined}
        />
      )}
    </div>
  );
}
