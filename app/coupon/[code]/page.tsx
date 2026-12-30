import type { Metadata } from "next";
import Link from "next/link";
import { getOptionalUser } from "@/lib/auth";
import { couponPath, couponPromise, readCode, showCode } from "@/lib/coupons/rules";
import { couponFor, savedCoupon } from "@/lib/coupons/service";
import { viewerTimes } from "@/lib/time";
import { saveCouponAction } from "./actions";

export const dynamic = "force-dynamic";
// Its address is the coupon: never in a search engine.
export const metadata: Metadata = { title: "A coupon for you | StoryStar", robots: { index: false, follow: false } };

/** The address's last part as it was typed, or as it is when a cut-off link left half a character in it. */
function decoded(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Where a coupon's link leads: what it is worth, and saving it on the account until they buy. */
export default async function CouponPage({ params }: { params: Promise<{ code: string }> }) {
  const code = readCode(decoded((await params).code));
  const user = await getOptionalUser();
  const [found, saved] = await Promise.all([couponFor(code, user?.id ?? null), user ? savedCoupon(user.id) : null]);
  if (!found.ok)
    return (
      <div className="mx-auto max-w-md">
        <div className="ss-card ss-card--piped space-y-5 p-6 text-center sm:p-8" data-testid="coupon-problem">
          <h1 className="heading">This coupon can&apos;t be used</h1>
          <p className="text-ink-muted">{found.message} Ask the person who sent it to you for a new one.</p>
          <Link href="/" className="ss-btn ss-btn--secondary">
            See the books
          </Link>
        </div>
      </div>
    );
  const { coupon } = found;
  const mine = !!saved?.ok && saved.coupon.id === coupon.id;
  return (
    <div className="mx-auto max-w-md">
      <div className="ss-card ss-card--piped space-y-5 p-6 text-center sm:p-8" data-testid="coupon">
        <div>
          <p className="eyebrow">{mine ? "Saved to your account" : "A coupon for you"}</p>
          <h1 className="heading mt-2">{coupon.kind === "test" ? "Make a test book" : coupon.kind === "book" ? "A picture book starring your child" : "Something off your picture book"}</h1>
        </div>
        <p>{couponPromise(coupon)}</p>
        {mine ? (
          <>
            <p className="text-ink-muted" role="status">
              {coupon.kind === "test" ? "It pays for your next order by itself." : "It comes off the price by itself when you buy."}
            </p>
            <Link href="/books/new" className="ss-btn ss-btn--primary" data-testid="coupon-start">
              Make their book
            </Link>
          </>
        ) : user ? (
          <form action={saveCouponAction}>
            <input type="hidden" name="code" value={coupon.code} />
            <button className="ss-btn ss-btn--primary" data-testid="coupon-save">
              Save coupon
            </button>
          </form>
        ) : (
          <>
            <p className="text-ink-muted">Sign in first and it is kept for you. All you need is an email address.</p>
            <Link href={`/signin?next=${encodeURIComponent(couponPath(coupon.code))}`} className="ss-btn ss-btn--primary" data-testid="coupon-signin">
              Sign in
            </Link>
          </>
        )}
        <p className="body-s text-ink-muted">
          Code <span className="whitespace-nowrap">{showCode(coupon.code)}</span>.
          {coupon.expiresAt && <> Good until {(await viewerTimes()).moment(coupon.expiresAt, "date")}.</>} {coupon.kind === "test" ? `It works for ${coupon.maxUses === 1 ? "one test order" : `${coupon.maxUses} test orders`}` : "It works once for each account"} and has no cash value.
        </p>
      </div>
    </div>
  );
}
