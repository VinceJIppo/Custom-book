"use client";

import { Fragment, startTransition, useActionState, useState, type ReactNode } from "react";
import { checkoutAction, quoteAction, type OrderFormState } from "@/app/orders/actions";
import { LOOK_OVER_LINE } from "@/lib/books/lookOver";
import { PRINT_TIME } from "@/lib/legal/printTime";
import { SHIPPING_LABELS } from "@/lib/orders/delivery";
import type { ShippingLevel } from "@/lib/providers/print/types";

type Fields = { name: string; street1: string; street2: string; city: string; stateCode: string; postcode: string; countryCode: string; phone: string; email: string; giftNote: string };

export function OrderForm({
  bookId,
  files = [],
  cart,
  countries,
  paymentName,
  toMake,
  coupon = null,
}: {
  /** One book from its order page, with its print files to choose from... */
  bookId?: string;
  files?: Array<{ exportId: string; label: string; detail: ReactNode }>;
  /** ...or the whole cart, listed above the form. `key` names exactly that cart, so prices are for it. */
  cart?: { key: string; copies: number };
  countries: Array<[string, string]>;
  paymentName: string;
  /** A book bought before it's made (lib/books/paid.ts), described above the form: it has no print files yet, and days to arrive instead of dates. */
  toMake?: "new" | "started";
  /** The code of the coupon that comes off the price (components/CouponBox.tsx, above the form), or null. */
  coupon?: string | null;
}) {
  const [quote, quoteFormAction, quoting] = useActionState<OrderFormState | null, FormData>(quoteAction, null);
  const [checkout, checkoutFormAction, paying] = useActionState<OrderFormState | null, FormData>(checkoutAction, null);
  const [v, setV] = useState<Fields>({ name: "", street1: "", street2: "", city: "", stateCode: "", postcode: "", countryCode: "US", phone: "", email: "", giftNote: "" });
  const [exportId, setExportId] = useState(files[0]?.exportId ?? "");
  // Prices belong to the address, files and coupon they were quoted for; any change asks for new prices.
  const [quotedFor, setQuotedFor] = useState<string | null>(null);
  const key = JSON.stringify({ ...v, giftNote: "", exportId, cart: cart?.key, coupon });
  const many = !!cart && cart.copies > 1;
  const fresh = !!quote?.options?.length && quotedFor === key;
  const [level, setLevel] = useState<string | null>(null);
  const selected = quote?.options?.find((o) => o.level === level) ?? quote?.options?.[0];
  const errors = { ...(quote?.errors ?? {}), ...(checkout?.errors ?? {}) };
  const free = selected?.totalCents === 0;
  // The last button pressed: what an earlier try at the checkout said doesn't stay under new prices.
  const [pressed, setPressed] = useState("");

  const field = (name: keyof Fields, label: string, opts: { required?: boolean; hint?: string; autoComplete?: string; max?: number; wide?: boolean } = {}) => (
    <label className={`block min-w-0 ${opts.wide ? "sm:col-span-2" : ""}`}>
      <span className="label">
        {label}
        {!opts.required && <span className="font-normal text-ink-muted"> (optional)</span>}
      </span>
      <input
        name={name}
        value={v[name]}
        maxLength={opts.max}
        autoComplete={opts.autoComplete}
        onChange={(e) => setV({ ...v, [name]: e.target.value })}
        aria-invalid={!!errors[name]}
        className="ss-input mt-1"
      />
      {errors[name] ? <span className="body-s mt-1 block text-persimmon">{errors[name]}</span> : opts.hint ? <span className="body-s mt-1 block text-ink-muted">{opts.hint}</span> : null}
    </label>
  );

  return (
    <form
      className="space-y-6"
      // For a press before the page's code has started: without it the browser would put the address into the page's own link.
      action={quoteFormAction}
      // After that it is sent by hand: a form action resets the form when it ends, which put the country back to the first in the list.
      onSubmit={(e) => {
        e.preventDefault();
        const submitter = (e.nativeEvent as SubmitEvent).submitter;
        const paid = submitter?.dataset.testid === "checkout";
        const fd = new FormData(e.currentTarget, submitter);
        setPressed(paid ? "checkout" : "prices");
        if (!paid) setQuotedFor(key);
        startTransition(() => (paid ? checkoutFormAction(fd) : quoteFormAction(fd)));
      }}
    >
      <input type="hidden" name="couponCode" value={coupon ?? ""} />
      {cart ? <input type="hidden" name="cart" value={cart.key} /> : <input type="hidden" name="bookId" value={bookId} />}

      {!cart && !toMake && (
      <section className="ss-card">
        <h2 className="title mb-4">1. The book</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {files.map((f) => (
            <label key={f.exportId} className="ss-option group min-w-0">
              <input type="radio" name="exportId" value={f.exportId} checked={exportId === f.exportId} onChange={() => setExportId(f.exportId)} className="ss-check mt-0.5 shrink-0" />
              <span className="min-w-0">
                <span className="block font-semibold">{f.label}</span>
                <span className="body-s text-ink-muted group-has-checked:text-ink">{f.detail}</span>
              </span>
            </label>
          ))}
        </div>
      </section>
      )}

      <section className="ss-card">
        <h2 className="title mb-1">{toMake ? "1" : "2"}. Ship to</h2>
        <p className="body-s mb-4 text-ink-muted">Sending a gift? Enter the recipient&apos;s address. The carrier needs a phone number for delivery.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {field("name", "Recipient's full name", { required: true, autoComplete: "name", max: 35, wide: true })}
          {field("street1", "Street address", { required: true, autoComplete: "address-line1", max: 30, hint: "Up to 30 characters; use line 2 for the rest." })}
          {field("street2", "Apartment, suite, etc.", { autoComplete: "address-line2", max: 30 })}
          {field("city", "City", { required: true, autoComplete: "address-level2", max: 30 })}
          {field("stateCode", "State or province code", { required: v.countryCode === "US" || v.countryCode === "CA" || v.countryCode === "AU" || v.countryCode === "MX", autoComplete: "address-level1", max: 3, hint: "For example CA, NY or NSW." })}
          {field("postcode", "ZIP or postcode", { required: true, autoComplete: "postal-code", max: 20 })}
          <label className="block min-w-0">
            <span className="label">Country</span>
            <select name="countryCode" value={v.countryCode} onChange={(e) => setV({ ...v, countryCode: e.target.value })} className="ss-input mt-1">
              {countries.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {field("phone", "Phone for delivery", { required: true, autoComplete: "tel", max: 20 })}
          {field("email", "Recipient email for delivery updates", { autoComplete: "email" })}
        </div>
        {quote?.warnings && quote.warnings.length > 0 && (
          <div className="ss-note ss-note--warn mt-4" data-testid="address-warnings">
            <p className="font-semibold">Please check the address:</p>
            <ul className="list-disc pl-5">
              {quote.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            {quote.suggestion && (
              <button
                type="button"
                className="ss-btn ss-btn--secondary ss-btn--sm mt-3 h-auto min-h-11 max-w-full py-2 text-center"
                onClick={() =>
                  setV({
                    ...v,
                    street1: quote.suggestion?.street1 ?? v.street1,
                    street2: quote.suggestion?.street2 ?? v.street2,
                    city: quote.suggestion?.city ?? v.city,
                    stateCode: quote.suggestion?.stateCode ?? v.stateCode,
                    postcode: quote.suggestion?.postcode ?? v.postcode,
                  })
                }
              >
                Use the printer&apos;s suggested address
              </button>
            )}
          </div>
        )}
      </section>

      <section className="ss-card">
        <h2 id="gift-note-heading" className="title mb-1">
          {toMake ? "2" : "3"}. Gift note
        </h2>
        <p className="body-s mb-4 text-ink-muted">
          {toMake
            ? "Saved with the order so you remember who it was for. The printer can't put notes in the box, but you can have a message printed inside on the dedication page. Once the book is finished you can also send a link they can unwrap and read the same day."
            : "Saved with the order so you remember who it was for. The printer can't put notes in the box; to have a message printed inside the book, edit its dedication page before making the print files. Once you've ordered, you can also send a link they can unwrap and read the same day."}
        </p>
        <textarea
          name="giftNote"
          value={v.giftNote}
          maxLength={500}
          rows={3}
          onChange={(e) => setV({ ...v, giftNote: e.target.value })}
          aria-labelledby="gift-note-heading"
          className="ss-input"
          placeholder="Happy birthday, Oliver! Love, Grandma"
        />
        {errors.giftNote && <span className="body-s mt-1 block text-persimmon">{errors.giftNote}</span>}
      </section>

      <section className="ss-card ss-card--piped">
        <h2 className="title mb-4">{toMake ? "3" : "4"}. Shipping and price</h2>
        {!fresh && (
          <button disabled={quoting || (!cart && !toMake && !exportId)} className="ss-btn ss-btn--primary" data-testid="get-prices">
            {quoting ? "Asking the printer..." : quote?.options?.length ? "Update prices for this address" : "See shipping options"}
          </button>
        )}
        {quote?.message && (
          <p className="ss-note ss-note--error mt-4" role="alert">
            {quote.message}
          </p>
        )}
        {fresh && (
          <div className="space-y-3" data-testid="shipping-options">
            <p id="ship-days">{toMake ? "The days count from when your book goes to the printer, with printing included." : "The dates include printing."}</p>
            {quote!.options!.map((o) => (
              <label key={o.level} className="ss-option group min-w-0" data-testid={`ship-${o.level}`}>
                <input
                  type="radio"
                  name="shippingLevel"
                  value={o.level}
                  checked={selected?.level === o.level}
                  onChange={() => setLevel(o.level)}
                  aria-labelledby={`ship-${o.level}-name`}
                  aria-describedby={`ship-${o.level}-about ship-days`}
                  className="ss-check mt-[3px] shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span id={`ship-${o.level}-name`} className="flex items-baseline justify-between gap-x-4">
                    <span className="min-w-0 font-semibold">{SHIPPING_LABELS[o.level as ShippingLevel] ?? o.level}</span>
                    <span className="shrink-0 text-lg font-bold">{o.total}</span>
                  </span>
                  <span id={`ship-${o.level}-about`} className="body-s block">
                    {o.arrival && <span className="block">{o.arrival}</span>}
                    <span className="block text-ink-muted group-has-checked:text-ink">{o.travel}</span>
                  </span>
                </span>
              </label>
            ))}
            <p className="body-s text-ink-muted" data-testid="delivery-note">
              Arrival {toMake ? "times" : "dates"} are the printer&apos;s estimates, not a promise. Printing can be {PRINT_TIME}, and a faster option doesn&apos;t speed it up. Only Standard mail and Priority mail can go to a PO box.
            </p>
            {selected && (
              <div className="rounded-[var(--radius-sm)] bg-paper-sunk p-4" data-testid="price-lines">
                <dl className="body-s m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dd]:text-right [&_dd]:tabular-nums">
                  {selected.lines.map((l) => (
                    <Fragment key={l.key}>
                      <dt className="min-w-0 break-words">{l.label}</dt>
                      <dd>{l.amount}</dd>
                    </Fragment>
                  ))}
                  <dt className="mt-1 border-t border-line pt-2 font-semibold">Total</dt>
                  <dd className="mt-1 border-t border-line pt-2 font-semibold">{selected.total}</dd>
                </dl>
                <p className="body-s mt-2 text-ink-muted">
                  {!free && (selected.tax ? `Includes ${selected.tax} tax. ` : "Tax included. ")}
                  {many && "Every book ships together."}
                </p>
                {free && (
                  <p className="body-s mt-2 font-semibold" data-testid="nothing-to-pay">
                    Your coupon covers all of it, so there is nothing to pay.
                  </p>
                )}
                {selected.atCost && (
                  <p className="body-s mt-2 font-semibold" data-testid="at-cost">
                    {selected.cardFee
                      ? "Admin price at cost: what the printer charges plus the card fee, with no margin."
                      : "Admin price at cost: what the printer charges, with no margin."}
                  </p>
                )}
              </div>
            )}
            {toMake && (
              <p className="body-s text-ink-muted" data-testid="to-make-note">
                {toMake === "new" && <>We start writing as soon as {free ? "your order is placed" : "you've paid"}. </>}{LOOK_OVER_LINE}
              </p>
            )}
            <button disabled={paying} className="ss-btn ss-btn--primary" data-testid="checkout">
              {free ? (paying ? "Placing your order..." : "Place order") : paying ? "Opening checkout..." : paymentName === "mock" ? "Continue to test checkout" : "Continue to secure checkout"}
            </button>
          </div>
        )}
        {checkout?.message && pressed === "checkout" && (
          <p className="ss-note ss-note--error mt-4" role="alert">
            {checkout.message}
          </p>
        )}
      </section>
    </form>
  );
}
