import type { Book } from "@prisma/client";
import { LOOK_OVER_HOURS } from "@/lib/books/lookOver";
import { LookOverBy } from "@/components/LookOverBy";
import { paymentNote } from "@/lib/payments/paymentNote";
import { orderingOpen } from "@/lib/payments/realMoney";
import { couponBox, type CouponForBox } from "@/lib/coupons/service";
import { needsBuying, reversedPayment, titleBeforeWriting, UNPAID, wordsApproved } from "@/lib/books/paid";
import { db } from "@/lib/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { notOpen, orderableExports, printApproval, type ApprovalView } from "@/lib/orders/service";
import { ensurePrintFiles } from "@/lib/books/export";
import { AutoRefresh } from "@/components/AutoRefresh";
import { COUNTRIES } from "@/lib/orders/address";
import { activeProviderNames } from "@/lib/providers/registry";
import { CouponBox } from "@/components/CouponBox";
import { Disputed } from "@/components/Disputed";
import { OrderForm } from "@/components/OrderForm";
import { approveForPrintAction } from "@/app/orders/actions";
import { addToCartAction } from "@/app/cart/actions";
import { viewerTimes, type ViewerTimes } from "@/lib/time";
import { WaitNote } from "@/components/WaitNote";

export const dynamic = "force-dynamic";

export default async function OrderBook({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ cancelled?: string; error?: string }> }) {
  const user = await requireOnboardedUser();
  const bookId = (await params).id;
  const own = await db.book.findFirst({ where: { id: bookId, userId: user.id }, include: { child: { select: { firstName: true, nickname: true } }, preview: { select: { title: true } } } });
  if (!own) notFound();
  if (await needsBuying(own, user.email)) {
    const [coupon, reversed, approved] = await Promise.all([couponBox(user.id), reversedPayment(bookId), wordsApproved(bookId)]);
    return <BuyBook book={own} star={own.child.nickname || own.child.firstName} email={user.email} coupon={coupon} disputed={reversed === "disputed"} approved={approved} cancelled={!!(await searchParams).cancelled} />;
  }
  const approval = await printApproval(user.id, bookId);
  if (approval) return <ApproveBook book={own} finished={own.status === "ready"} approval={approval} times={await viewerTimes()} error={(await searchParams).error?.slice(0, 300)} />;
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
  const [times, coupon] = await Promise.all([viewerTimes(), couponBox(user.id)]);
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
      {exports.length > 0 && <CouponBox saved={coupon.saved} at={`/books/${book.id}/order`} />}
      {exports.length === 0 ? (
        <section className="ss-card" data-testid="needs-print-files">
          <AutoRefresh active={files?.state === "making"} what="print" id={book.id} everyMs={10_000} />
          {files?.state === "failed" ? (
            <FilesFailed bookId={book.id} message={files.message} brokeOff={files.brokeOff} />
          ) : (
            <>
              <p className="animate-pulse font-semibold">Getting your book ready for the printer...</p>
              <p className="mt-1 text-ink-muted" data-testid="print-files-wait">
                <WaitNote since={files?.state === "making" ? files.since.toISOString() : null} serverNow={drawnAt} /> The page updates on its own, and you can leave it: we keep going.
              </p>
            </>
          )}
        </section>
      ) : !orderingOpen(user.email, coupon.usable) ? (
        <NotOpen coupon={coupon} />
      ) : (
        <OrderForm
          bookId={book.id}
          coupon={coupon.usable?.code}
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
        />
      )}
    </div>
  );
}

/** What still happens to a book once it's bought, by how much of it there is (nothing yet, for almost every one). */
const NEXT_STEPS: Record<string, string[]> = {
  [UNPAID]: ["We write the story. You read it and change any words you like.", "You approve the words and we paint every page."],
  story_review: ["You read the story and change any words you like.", "You approve the words and we paint every page."],
  ready: [],
};
/** The same for a book whose first pages the parent has seen (lib/books/preview.ts). */
const REST_STEPS = ["We write the rest of the story around the pages you've seen. You read it and change any words you like.", "You approve the words and we paint the other pages."];
const CARRY_ON = ["We carry on with the book from where it stopped."];

type BookToBuy = Book & { preview?: { title: string | null } | null };

/** Buying a book before it is written (lib/books/paid.ts): what it is, what happens next, then address, shipping and payment. */
function BuyBook({ book, star, email, coupon, disputed, approved, cancelled }: { book: BookToBuy; star: string; email: string; coupon: CouponForBox; disputed: boolean; approved: boolean; cancelled: boolean }) {
  const providers = activeProviderNames();
  const payment = paymentNote(email);
  return (
    <div className="space-y-6" data-testid="buy-first">
      <Link href={`/books/${book.id}`} className="ss-link body-s inline-flex min-h-11 items-center">
        ← Back to the book
      </Link>
      <div className="min-w-0">
        <h1 className="heading break-words">Buy {titleBeforeWriting(book)}</h1>
        <p className="mt-2 text-ink-muted">
          One hardcover starring {star}, printed and shipped by {providers.print === "lulu" ? "Lulu" : "the test printer (offline mock)"}. <span data-testid="payment-line">{payment.line}</span>
        </p>
      </div>
      {cancelled && !disputed && (
        <p className="ss-note" role="status">
          Checkout was cancelled. Nothing was charged; you can try again below.
        </p>
      )}
      {/* Bought already, and the bank hasn't settled the dispute: paying again would buy it twice. */}
      {disputed ? (
        <p className="ss-note ss-note--warn" data-testid="disputed-note">
          <Disputed bookId={book.id} />
        </p>
      ) : (
        <BuyForm book={book} email={email} coupon={coupon} approved={approved} />
      )}
    </div>
  );
}

function BuyForm({ book, email, coupon, approved }: { book: BookToBuy; email: string; coupon: CouponForBox; approved: boolean }) {
  const providers = activeProviderNames();
  return (
    <>
      <section className="ss-card">
        <h2 className="title mb-3">What happens next</h2>
        <ol className="list-decimal space-y-2 pl-5">
          {(book.status === UNPAID && book.preview?.title ? REST_STEPS : (NEXT_STEPS[book.status] ?? CARRY_ON)).map((s) => (
            <li key={s}>{s}</li>
          ))}
          <li>You have {LOOK_OVER_HOURS} hours to look through the finished book and change any picture that isn&apos;t right.</li>
          <li>You approve it and we send it to the printer. If you don&apos;t get to it in that time, we print it as it is.</li>
        </ol>
        <p className="body-s mt-4 text-ink-muted">
          {book.status === "ready" ? "This book is painted already, so we can't refund it if you change your mind." : approved ? "You've approved the words of this book already, so we can't refund it if you change your mind." : "Changed your mind? You can cancel for a full refund until you approve the words."} The{" "}
          <Link href="/terms#cancellations-and-refunds" className="ss-link">
            refund rules
          </Link>{" "}
          are in our Terms.
        </p>
      </section>
      <CouponBox saved={coupon.saved} at={`/books/${book.id}/order`} />
      {orderingOpen(email, coupon.usable) ? <OrderForm bookId={book.id} toMake={book.status === UNPAID ? "new" : "started"} coupon={coupon.usable?.code} countries={COUNTRIES} paymentName={providers.payment} /> : <NotOpen coupon={coupon} />}
    </>
  );
}

/** The print files couldn't be made: why, and what the parent can do about it. */
function FilesFailed({ bookId, message, brokeOff }: { bookId: string; message: string; brokeOff?: boolean }) {
  return (
    <div data-testid="files-failed">
      <p className="font-semibold">We couldn&apos;t get the book ready to print yet.</p>
      <p className="mt-1 text-ink-muted">{message}</p>
      <p className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1">
        {!brokeOff && (
          <Link href={`/books/${bookId}/edit`} className="ss-link inline-flex min-h-11 items-center">
            Edit pages
          </Link>
        )}
        <Link href={`/contact?topic=changes&book=${bookId}#help`} className="ss-link inline-flex min-h-11 items-center">
          Ask for help
        </Link>
      </p>
    </div>
  );
}

/** Instead of the form, so nobody types an address in for nothing. */
function NotOpen({ coupon }: { coupon: CouponForBox }) {
  return (
    <p className="ss-note" role="status" data-testid="not-open">
      {notOpen(coupon.usable)}
    </p>
  );
}

/** The finished book, already paid for: one last look before it is printed. */
function ApproveBook({ book, finished, approval, times, error }: { book: Book; finished: boolean; approval: ApprovalView; times: ViewerTimes; error?: string }) {
  const { files } = approval;
  const drawnAt = new Date().getTime();
  return (
    <div className="space-y-6" data-testid="approve-print">
      <Link href={`/books/${book.id}`} className="ss-link body-s inline-flex min-h-11 items-center">
        ← Back to the book
      </Link>
      <div className="min-w-0">
        <h1 className="heading break-words">Print {titleBeforeWriting(book)}</h1>
        <p className="mt-2 max-w-2xl text-ink-muted">You&apos;ve paid for this book, so there is nothing more to pay. Once you approve it, it goes to the printer and can&apos;t be changed.</p>
      </div>
      {finished && <LookOverBy approveBy={approval.approveBy} times={times} test={approval.test} />}
      {error && (
        <p className="ss-note ss-note--error" role="alert">
          {error}
        </p>
      )}
      {!finished ? (
        <p className="ss-note">This book is still being made. You can approve it once it&apos;s finished.</p>
      ) : files.state === "ready" ? (
        <form action={approveForPrintAction} className="ss-card ss-card--piped space-y-4">
          <input type="hidden" name="bookId" value={book.id} />
          {/* The files this page is about: if a picture changes meanwhile, approving asks for another look. */}
          <input type="hidden" name="exportId" value={files.exportId} />
          <h2 className="title">Have one last look</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>Every name and spelling, with the dedication and the cover</li>
            <li>The words on every page</li>
            <li>Every picture, with faces, hands and backgrounds</li>
          </ul>
          <label className="ss-option min-w-0">
            <input type="checkbox" name="checked" required className="ss-check mt-0.5 shrink-0" />
            <span className="min-w-0">I&apos;ve checked all {files.pageCount} pages and the book is ready to print as it is.</span>
          </label>
          <button className="ss-btn ss-btn--primary" data-testid="approve-print-button">
            Approve and print
          </button>
        </form>
      ) : (
        <section className="ss-card" data-testid="needs-print-files">
          <AutoRefresh active={files.state === "making"} what="print" id={book.id} everyMs={10_000} />
          {files.state === "failed" ? (
            <FilesFailed bookId={book.id} message={files.message} brokeOff={files.brokeOff} />
          ) : (
            <>
              <p className="animate-pulse font-semibold">Getting your book ready for the printer...</p>
              <p className="mt-1 text-ink-muted">
                <WaitNote since={files.since?.toISOString() ?? null} serverNow={drawnAt} /> The page updates on its own, and you can leave it: we keep going.
              </p>
            </>
          )}
        </section>
      )}
    </div>
  );
}
