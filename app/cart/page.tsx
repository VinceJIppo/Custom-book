import Link from "next/link";
import { requireOnboardedUser } from "@/lib/session";
import { getCart } from "@/lib/orders/cart";
import { MAX_COPIES } from "@/lib/orders/items";
import { COUNTRIES } from "@/lib/orders/address";
import { activeProviderNames } from "@/lib/providers/registry";
import { AutoRefresh } from "@/components/AutoRefresh";
import { CouponBox } from "@/components/CouponBox";
import { OrderForm } from "@/components/OrderForm";
import { couponBox } from "@/lib/coupons/service";
import { notOpen } from "@/lib/orders/service";
import { orderingOpen } from "@/lib/payments/realMoney";
import { Star } from "@/components/brand/Star";
import { cartQuantityAction, removeFromCartAction } from "./actions";

export const dynamic = "force-dynamic";

/**
 * The cart: every book in it is printed in one print job and shipped together,
 * with one shipping charge and one payment.
 */
export default async function CartPage({ searchParams }: { searchParams: Promise<{ added?: string; already?: string; error?: string; cancelled?: string }> }) {
  const user = await requireOnboardedUser();
  const sp = await searchParams;
  const [cart, coupon] = await Promise.all([getCart(user.id, { prepare: true }), couponBox(user.id)]);
  const providers = activeProviderNames();
  const added = cart.lines.find((l) => l.bookId === (sp.added ?? sp.already));
  const making = cart.lines.some((l) => l.print.state === "making");
  const failed = cart.lines.some((l) => l.print.state === "failed");
  const one = cart.lines.length === 1;

  return (
    <div className="space-y-6">
      <AutoRefresh active={making} what="cart" everyMs={10_000} />
      <div className="min-w-0">
        <h1 className="heading">Your cart</h1>
        <p className="mt-2 max-w-2xl text-ink-muted">Every book in your cart is printed together and shipped together, so you pay for shipping once.</p>
      </div>

      {added && (
        <p className="ss-note ss-note--success" role="status" data-testid="cart-added">
          {sp.already ? `${added.title} is already in your cart. Change how many copies below.` : `Added ${added.title} to your cart.`}{" "}
          <Link href="/" className="ss-link">
            Add another book
          </Link>
        </p>
      )}
      {sp.error && (
        <p className="ss-note ss-note--error" role="alert">
          {sp.error}
        </p>
      )}
      {sp.cancelled && (
        <p className="ss-note" role="status">
          Checkout was cancelled. Nothing was charged, and your cart is just as you left it.
        </p>
      )}

      {cart.lines.length === 0 ? (
        <section className="ss-card ss-card--piped px-6 py-10 text-center" data-testid="cart-empty">
          <div className="flex items-end justify-center gap-2" aria-hidden="true">
            <Star className="h-4 w-4 rotate-[-18deg] text-persimmon" />
            <Star className="h-7 w-7 rotate-[8deg] text-buttercup" />
          </div>
          <h2 className="title mt-4">Your cart is empty</h2>
          <p className="mx-auto mt-2 max-w-md text-ink-muted">Open a finished book and choose Add to cart. Add as many books as you like, then check out once.</p>
          <Link href="/" className="ss-btn ss-btn--primary mt-6">
            Go to my books
          </Link>
        </section>
      ) : (
        <>
          <section className="ss-card" data-testid="cart-books">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="title">1. Your books</h2>
              <Link href="/" className="ss-link body-s inline-flex min-h-11 items-center">
                Add another book
              </Link>
            </div>
            <ul className="divide-y divide-line">
              {cart.lines.map((l) => (
                <li key={l.bookId} className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0" data-testid="cart-line">
                  <span className="block h-16 w-16 shrink-0 overflow-hidden rounded-[var(--radius-sm)] bg-paper-sunk" aria-hidden="true">
                    {l.thumb && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={l.thumb} alt="" className="h-full w-full object-cover" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 basis-40">
                    <Link href={`/books/${l.bookId}`} className="block font-semibold break-words hover:text-delft">
                      {l.title}
                    </Link>
                    {l.print.state === "ready" ? (
                      <p className="body-s text-ink-muted">
                        {l.print.productLabel} · {l.print.pageCount} pages
                      </p>
                    ) : l.print.state === "making" ? (
                      <p className="body-s animate-pulse text-delft" data-testid="cart-line-making">
                        Getting this book ready for the printer...
                      </p>
                    ) : (
                      <p className="body-s text-persimmon" data-testid="cart-line-problem">
                        {l.print.message}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <form action={cartQuantityAction} className="flex items-center gap-1" aria-label={`Copies of ${l.title}`}>
                      <input type="hidden" name="bookId" value={l.bookId} />
                      {/* Each tap is one copy more or fewer (the server keeps it from 1 to the most). Still focusable at
                          the limit, so a screen reader doesn't lose its place. */}
                      <button name="step" value="-1" aria-disabled={l.quantity <= 1} className="ss-iconbtn text-delft aria-disabled:cursor-not-allowed aria-disabled:opacity-40" aria-label={`One fewer copy of ${l.title}`} data-testid="cart-fewer">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                          <path d="M6 12h12" />
                        </svg>
                      </button>
                      <span className="min-w-16 text-center font-semibold tabular-nums" role="status" data-testid="cart-quantity">
                        {l.quantity} {l.quantity === 1 ? "copy" : "copies"}
                      </span>
                      <button name="step" value="1" aria-disabled={l.quantity >= MAX_COPIES} className="ss-iconbtn text-delft aria-disabled:cursor-not-allowed aria-disabled:opacity-40" aria-label={`One more copy of ${l.title}`} data-testid="cart-more">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                          <path d="M12 6v12M6 12h12" />
                        </svg>
                      </button>
                    </form>
                    <form action={removeFromCartAction}>
                      <input type="hidden" name="bookId" value={l.bookId} />
                      <button className="ss-link body-s min-h-11" data-testid="cart-remove">
                        Remove
                      </button>
                    </form>
                  </div>
                </li>
              ))}
            </ul>
            <p className="body-s mt-4 border-t border-line pt-3 text-ink-muted" data-testid="cart-count">
              {cart.copies === 1 ? "1 book" : `${cart.copies} books, shipped together`}.
            </p>
          </section>

          <CouponBox saved={coupon.saved} at="/cart" />
          {cart.ready && !orderingOpen(user.email, coupon.usable, cart.copies) ? (
            <p className="ss-note" role="status" data-testid="not-open">
              {coupon.usable && orderingOpen(user.email, coupon.usable)
                ? "Your coupon covers one copy of one book, and more can't be bought yet. Leave just one copy in your cart to order it today."
                : notOpen(coupon.usable)}
            </p>
          ) : cart.ready ? (
            // The address stays as typed when copies change; prices are asked for again (they belong to one cart).
            <OrderForm
              cart={{ key: cart.key, copies: cart.copies }}
              coupon={coupon.usable?.code}
              countries={COUNTRIES}
              paymentName={providers.payment}
            />
          ) : (
            <section className="ss-card" data-testid="cart-waiting">
              <p className="font-semibold">
                {failed
                  ? one
                    ? "Your book can't be ordered yet."
                    : "A book in your cart can't be ordered yet."
                  : one
                    ? "Getting your book ready for the printer..."
                    : "Getting your books ready for the printer..."}
              </p>
              <p className="mt-1 text-ink-muted">
                {failed
                  ? one
                    ? "Fix it, or take it out of your cart."
                    : "Fix it or take it out of your cart, and you can check out the rest."
                  : "This usually takes a few minutes. The page updates on its own, and you can leave it: we keep going."}
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
