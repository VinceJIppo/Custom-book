import Link from "next/link";
import { notFound } from "next/navigation";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Disclosure } from "@/components/Disclosure";
import { EmailText } from "@/components/EmailText";
import { GiftShare } from "@/components/gift/GiftShare";
import { isAdminEmail } from "@/lib/admin";
import { couponMessages } from "@/lib/coupons/messages";
import { COUPON_DAYS, COUPON_LIMITS, couponUrl, listCoupons, type CouponState } from "@/lib/coupons/service";
import { couponLabel, couponPath, showCode } from "@/lib/coupons/rules";
import { formatMoney } from "@/lib/orders/pricing";
import { paymentsCount, printsForReal } from "@/lib/payments/realMoney";
import { printerBlocked } from "@/lib/providers/registry";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { setCouponOffAction } from "./actions";
import { CouponForm } from "./CouponForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Coupons | StoryStar" };

const STATES: Record<CouponState, string> = { on: "Ready to use", used: "All used", expired: "Expired", off: "Turned off" };

/** What stands in the way of using them on the live site, until real orders are switched on. */
function notYet(): string | null {
  if (printerBlocked()) return "No coupon works right now, not even for a test order: live orders are switched off, so Lulu isn't asked for prices or cover sizes either. Switch on live orders, or use Lulu's sandbox for testing.";
  if (!printsForReal()) return "Only test coupons can be used yet: the printer is in test mode, so any other book would be ordered and never printed. Switch on live orders first.";
  return paymentsCount("") ? null : "Checkout doesn't take real payments yet, so for now a coupon only works when it covers the whole order: one free book with shipping, sent the cheapest way, or a test order.";
}

/** Coupons for friends and family: make one, send its link, see who used it, turn it off. */
export default async function AdminCoupons({ searchParams }: { searchParams: Promise<{ show?: string; made?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sp = await searchParams;
  const [coupons, times] = await Promise.all([listCoupons(), viewerTimes()]);
  const shown = coupons.find((c) => c.id === sp.show && c.state === "on");
  const messages = shown ? couponMessages(shown, couponUrl(shown.code)) : [];
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">Coupons</h1>
        <p className="mt-2 text-ink-muted">For friends and family. Send someone the link, and their coupon is ready when they buy a book.</p>
      </div>
      {notYet() && (
        <p className="ss-note ss-note--warn" role="status" data-testid="coupons-not-yet">
          {notYet()}
        </p>
      )}

      {shown && (
        <section className="ss-card ss-card--piped space-y-4" data-testid="coupon-share">
          <div>
            <h2 className="title break-words">{sp.made ? "Your coupon is ready" : "Send this coupon"}</h2>
            <p className="mt-1 break-words text-ink-muted">
              For {shown.note}: {couponLabel(shown)}. The code is <span className="whitespace-nowrap font-semibold text-ink">{showCode(shown.code)}</span>.
            </p>
          </div>
          <GiftShare key={shown.id} url={couponUrl(shown.code)} title="A StoryStar coupon" text={`Here is a coupon for a picture book starring your child. ${couponLabel(shown)}. Tap to use it:`} messages={messages} />
          {messages.length > 0 && (
            <Disclosure key={`texts-${shown.id}`} summary="Read both texts" summaryClassName="ss-summary" testId="coupon-texts">
              <div className="mt-3 space-y-4">
                <p className="text-ink-muted">You can change the words in your message before you send it.</p>
                {messages.map((m) => (
                  <div key={m.name}>
                    <h3 className="label first-letter:uppercase">{m.name}</h3>
                    <p className="ss-note mt-1 whitespace-pre-line break-words">{m.text}</p>
                  </div>
                ))}
              </div>
            </Disclosure>
          )}
          <p className="body-s text-ink-muted">
            {shown.kind === "test" ? `It works for ${shown.maxUses === 1 ? "one test order" : `${shown.maxUses} test orders`}, whoever places them` : shown.maxUses === 1 ? "The first person to buy with it uses it up" : `The first ${shown.maxUses} people to buy with it use it up`}, so send it only to who it&apos;s for.{" "}
            <Link href={couponPath(shown.code)} className="ss-link">
              See what they see
            </Link>
          </p>
        </section>
      )}

      <section className="ss-card">
        <h2 className="title mb-4">{coupons.length ? "Make another coupon" : "Make a coupon"}</h2>
        <CouponForm key={coupons.length} limits={COUPON_LIMITS} days={COUPON_DAYS} main={!shown} />
      </section>

      {coupons.length > 0 && (
        <section id="coupons" className="ss-card scroll-mt-24">
          <h2 className="title">Coupons you have made</h2>
          <ul className="divide-y divide-line" data-testid="coupons">
            {coupons.map((c) => (
              <li key={c.id} className="space-y-2 py-4">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="break-words font-semibold">{c.note}</p>
                    <p className="body-s text-ink-muted">
                      {couponLabel(c)} · <span className="whitespace-nowrap">{showCode(c.code)}</span>
                    </p>
                    <p className="body-s text-ink-muted">
                      {STATES[c.state]}. Used {c.uses.length} of {c.maxUses}.
                      {c.expiresAt && (
                        <>
                          {" "}
                          {c.expiresAt > new Date() ? "Lasts until" : "Ended"} {times.moment(c.expiresAt, "date")}.
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {c.state === "on" && (
                      <Link href={`/admin/coupons?show=${c.id}`} className="ss-btn ss-btn--secondary ss-btn--sm" aria-label={`Send the coupon for ${c.note}`}>
                        Send
                      </Link>
                    )}
                    {(c.state === "on" || c.state === "off") && (
                      <form action={setCouponOffAction}>
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="off" value={c.state === "on" ? "1" : "0"} />
                        {c.state === "on" ? (
                          <ConfirmButton confirmText={`Turn off the coupon for ${c.note}? Its link and code stop working.`} className="ss-btn ss-btn--danger ss-btn--sm" aria-label={`Turn off the coupon for ${c.note}`}>
                            Turn off
                          </ConfirmButton>
                        ) : (
                          <button className="ss-btn ss-btn--secondary ss-btn--sm" aria-label={`Turn on the coupon for ${c.note}`}>
                            Turn on
                          </button>
                        )}
                      </form>
                    )}
                  </div>
                </div>
                {c.uses.length > 0 && (
                  <ul className="body-s space-y-1" aria-label={`Who used the coupon for ${c.note}`}>
                    {c.uses.map((u) => (
                      <li key={u.id} className="break-words">
                        {!u.user || u.user.deletedAt ? "A deleted account" : <EmailText email={u.user.email} />}: {formatMoney(u.cents)} off
                        {u.order && (
                          <>
                            {" "}
                            <Link href={`/orders/${u.order.id}`} className="ss-link">
                              {u.order.bookTitle || "their order"}
                            </Link>
                          </>
                        )}
                        , {u.usedAt ? times.moment(u.usedAt, "date") : "at checkout now"}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
