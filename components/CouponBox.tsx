"use client";

import { useActionState, type ClipboardEvent } from "react";
import { removeCouponAction, enterCouponAction } from "@/app/coupon/actions";
import { Disclosure } from "@/components/Disclosure";
import { CODE_TEXT_MAX, readCode, showCode } from "@/lib/coupons/rules";

export interface SavedCoupon {
  /** As people read it: STAR-7KQ4-M2XP */
  code: string;
  label: string;
  /** Why it can't be used now, or null when it comes off the price. */
  problem: string | null;
  /** It places a test order. */
  test: boolean;
  /** They are testing the site: saving a test coupon starts that. */
  tester: boolean;
}

/** A pasted link or message turns into the code in it, so people see what will be used. Anything else, like another shop's code, is pasted as it is. */
function pasteCode(e: ClipboardEvent<HTMLInputElement>) {
  const text = e.clipboardData.getData("text") || e.clipboardData.getData("text/uri-list");
  const code = /star/i.test(text) ? readCode(text) : null;
  if (!code) return;
  e.preventDefault();
  e.currentTarget.value = showCode(code);
}

/** The coupon saved on the account, or a place to type one, above the order form. `at` is the page it is on, shown again after a change. */
export function CouponBox({ saved, at }: { saved: SavedCoupon | null; at: string }) {
  const [state, submit, busy] = useActionState(enterCouponAction, null);
  if (saved)
    return (
      <section className="ss-card flex flex-wrap items-center justify-between gap-x-6 gap-y-3" data-testid="coupon-box">
        <p className="min-w-0 flex-1 basis-64">
          <span className="font-semibold">Coupon: {saved.label}.</span> {saved.problem ?? (saved.test ? "It pays for everything, and nothing is printed or sent." : "It comes off the price below.")} {saved.test && !saved.problem && saved.tester && "You're one of our testers: tap Send feedback on any page to tell us what you think. "}
          <span className="whitespace-nowrap text-ink-muted">{saved.code}</span>
        </p>
        <form action={removeCouponAction}>
          <input type="hidden" name="at" value={at} />
          <button className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="coupon-remove">
            Remove coupon
          </button>
        </form>
      </section>
    );
  return (
    <section className="ss-card" data-testid="coupon-box">
      <Disclosure summary="Have a coupon?" summaryClassName="ss-summary">
        <form action={submit} className="mt-3 flex flex-wrap items-end gap-3">
          <input type="hidden" name="at" value={at} />
          <label className="block min-w-0 flex-1 basis-56">
            <span className="label">Coupon code or link</span>
            <input name="code" required maxLength={CODE_TEXT_MAX} onPaste={pasteCode} autoComplete="off" autoCapitalize="characters" spellCheck={false} defaultValue={state?.code} aria-invalid={!!state} aria-describedby={state ? "coupon-problem" : undefined} placeholder="STAR-XXXX-XXXX" className="ss-input mt-1" data-testid="coupon-code" />
          </label>
          <button disabled={busy} className="ss-btn ss-btn--secondary" data-testid="coupon-use">
            {busy ? "Checking..." : "Use coupon"}
          </button>
        </form>
        {state && (
          <p id="coupon-problem" className="ss-note ss-note--error mt-3" role="alert">
            {state.message}
          </p>
        )}
      </Disclosure>
    </section>
  );
}
