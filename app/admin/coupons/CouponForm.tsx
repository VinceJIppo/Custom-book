"use client";

import { startTransition, useActionState, useState } from "react";
import type { CouponKind } from "@/lib/coupons/rules";
import { createCouponAction, type CouponFormState } from "./actions";

const LASTS: Record<number, string> = { 30: "30 days", 90: "90 days", 180: "6 months", 365: "1 year", 0: "Until I turn it off" };

/** Makes a coupon. `main`: its button is the page's main one (not while a new coupon waits to be sent). */
export function CouponForm({ limits, days, main }: { limits: { note: number; uses: number }; days: readonly number[]; main: boolean }) {
  const [state, action, saving] = useActionState<CouponFormState | null, FormData>(createCouponAction, null);
  const [v, setV] = useState({ note: "", kind: "book" as CouponKind, shipping: true, amount: "", percent: "", uses: "1", days: "90" });
  const errors = (!saving && state?.errors) || {};
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  const field = (name: keyof typeof errors) => ({ readOnly: saving, "aria-invalid": errors[name] ? (true as const) : undefined, "aria-describedby": errors[name] ? `coupon-${name}-error` : undefined, className: "ss-input mt-1" });
  const error = (name: keyof typeof errors) =>
    errors[name] && (
      <span id={`coupon-${name}-error`} role="alert" className="body-s mt-1 block text-persimmon">
        {errors[name]}
      </span>
    );
  const choice = (kind: CouponKind, title: string, more: string) => (
    <label className="flex min-h-11 items-start gap-3">
      <input type="radio" name="kind" value={kind} checked={v.kind === kind} onChange={() => set({ kind })} className="ss-check mt-0.5 shrink-0" />
      <span>
        <span className="font-semibold">{title}</span>
        <span className="body-s block text-ink-muted">{more}</span>
      </span>
    </label>
  );
  return (
    <form
      action={action}
      // Sent by hand: after an action React puts a form's choices back to their first ones, so what is
      // ticked would no longer be what was picked.
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => action(fd));
      }}
      className="space-y-5"
      data-testid="coupon-form"
    >
      <label className="block">
        <span className="label">Who is it for?</span>
        <input name="note" value={v.note} onChange={(e) => set({ note: e.target.value })} maxLength={limits.note} required autoComplete="off" placeholder="Aunt Rose" {...field("note")} />
        <span className="body-s mt-1 block text-ink-muted">Only you see this.</span>
        {error("note")}
      </label>
      <fieldset className="space-y-3">
        <legend className="label">What does it cover?</legend>
        {choice("book", "One whole book", "The story, the pictures and one hardcover copy. You pay the printer for it.")}
        {v.kind === "book" && (
          <label className="ml-9 flex min-h-11 items-center gap-3">
            <input type="checkbox" name="shipping" checked={v.shipping} onChange={(e) => set({ shipping: e.target.checked })} className="ss-check shrink-0" />
            <span>Cover standard shipping too</span>
          </label>
        )}
        {choice("amount", "Money off", "A set amount off their order.")}
        {v.kind === "amount" && (
          <label className="ml-9 block max-w-44">
            <span className="label">Dollars off</span>
            <input name="amount" value={v.amount} onChange={(e) => set({ amount: e.target.value })} inputMode="decimal" required autoComplete="off" placeholder="20" {...field("amount")} />
            {error("amount")}
          </label>
        )}
        {choice("percent", "Percent off", "Off the price of the books, not the shipping.")}
        {v.kind === "percent" && (
          <label className="ml-9 block max-w-44">
            <span className="label">Percent off</span>
            <input name="percent" value={v.percent} onChange={(e) => set({ percent: e.target.value })} inputMode="numeric" required autoComplete="off" placeholder="25" {...field("percent")} />
            {error("percent")}
          </label>
        )}
        {choice("test", "Test order", "Everything, however it is sent. Every step works, but the order never goes to Lulu and nothing is printed. You still pay for the writing and the pictures.")}
        {error("kind")}
      </fieldset>
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block">
          <span className="label">{v.kind === "test" ? "How many test orders?" : "How many people can use it?"}</span>
          <input name="uses" type="number" min={1} max={limits.uses} value={v.uses} onChange={(e) => set({ uses: e.target.value })} required {...field("uses")} />
          <span className="body-s mt-1 block text-ink-muted">{v.kind === "test" ? "The same person can place them all." : "Once each."}</span>
          {error("uses")}
        </label>
        <label className="block">
          <span className="label">How long does it last?</span>
          <select name="days" value={v.days} onChange={(e) => set({ days: e.target.value })} className="ss-input mt-1">
            {days.map((d) => (
              <option key={d} value={d}>
                {LASTS[d]}
              </option>
            ))}
          </select>
          {error("days")}
        </label>
      </div>
      <button className={`ss-btn ${main ? "ss-btn--primary" : "ss-btn--secondary"}`} disabled={saving} data-testid="make-coupon">
        {saving ? "Making..." : "Make coupon"}
      </button>
    </form>
  );
}
