"use client";

import Script from "next/script";
import { startTransition, useActionState } from "react";
import { sendContactAction, type ContactFormState } from "@/app/contact/actions";
import type { CategoryInfo, SupportCategory } from "@/lib/support/categories";

const input = "ss-input mt-1";

/** The short form under a contact choice. It only asks what that kind of problem needs. */
export function ContactForm({
  category,
  info,
  signedIn,
  orders,
  books,
  defaults,
  turnstileSiteKey,
  maxPhotos,
}: {
  category: SupportCategory;
  info: CategoryInfo;
  signedIn: boolean;
  orders: Array<{ id: string; label: string }>;
  books: Array<{ id: string; label: string }>;
  defaults: { orderId?: string; bookId?: string; fromPath?: string; errorRef?: string };
  /** Cloudflare Turnstile for visitors, when it's set up. */
  turnstileSiteKey?: string;
  maxPhotos: number;
}) {
  const [state, action, pending] = useActionState<ContactFormState | null, FormData>(sendContactAction, null);
  const err = (k: string) =>
    state?.errors?.[k] ? (
      <span className="body-s mt-1 block text-persimmon" role="alert">
        {state.errors[k]}
      </span>
    ) : null;
  const asks = info.asks;
  return (
    <form
      // Submitted by hand so the form keeps what was typed (and the photos) when a check fails.
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => action(fd));
      }}
      className="space-y-5"
      data-testid="contact-form"
    >
      <input type="hidden" name="category" value={category} />
      {defaults.fromPath && <input type="hidden" name="fromPath" value={defaults.fromPath} />}
      {defaults.errorRef && <input type="hidden" name="errorRef" value={defaults.errorRef} />}
      {/* A field people never see; bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      {!signedIn && (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="label">Your email</span>
            <input name="email" type="email" required autoComplete="email" maxLength={200} className={input} />
            {err("email")}
          </label>
          <label className="block min-w-0">
            <span className="label">
              Your name <span className="font-normal text-ink-muted">(optional)</span>
            </span>
            <input name="name" autoComplete="name" maxLength={80} className={input} />
          </label>
        </div>
      )}

      {asks.order && signedIn && orders.length > 0 && (
        <label className="block min-w-0">
          <span className="label">
            Which order?{asks.order === "optional" && <span className="font-normal text-ink-muted"> (optional)</span>}
          </span>
          <select name="orderId" defaultValue={defaults.orderId ?? ""} required={asks.order === "required"} className={input}>
            <option value="">{asks.order === "required" ? "Choose an order" : "Not about an order"}</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          {err("orderId")}
        </label>
      )}
      {asks.order && !signedIn && (
        <label className="block min-w-0">
          <span className="label">
            Order number <span className="font-normal text-ink-muted">(optional, from your confirmation email)</span>
          </span>
          <input name="orderNumber" maxLength={40} className={input} />
        </label>
      )}

      {asks.book && signedIn && books.length > 0 && (
        <label className="block min-w-0">
          <span className="label">
            Which book? <span className="font-normal text-ink-muted">(optional)</span>
          </span>
          <select name="bookId" defaultValue={defaults.bookId ?? ""} className={input}>
            <option value="">Not about one book</option>
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {asks.pages && (
        <label className="block min-w-0">
          <span className="label">
            Which pages? <span className="font-normal text-ink-muted">(optional)</span>
          </span>
          <input name="pages" maxLength={120} placeholder="For example: pages 4 and 5, or the cover" className={input} />
        </label>
      )}

      {asks.kind && (
        <fieldset className="min-w-0">
          <legend className="label">{asks.kind.label}</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {asks.kind.options.map((o, i) => (
              <label key={o.value} className="ss-option min-h-11 items-center gap-3">
                <input type="radio" name="kind" value={o.value} required defaultChecked={i === 0 && asks.kind!.options.length === 1} className="ss-check shrink-0" />
                <span className="min-w-0">{o.label}</span>
              </label>
            ))}
          </div>
          {err("kind")}
        </fieldset>
      )}

      {asks.photos &&
        (signedIn ? (
          <label className="block min-w-0">
            <span className="label">
              Photos <span className="font-normal text-ink-muted">(up to {maxPhotos})</span>
            </span>
            <input name="photos" type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif" className="mt-1 block w-full text-sm" data-testid="contact-photos" />
            <span className="body-s mt-1 block text-ink-muted">Clear photos in good light, taken with a phone rather than scanned, get a replacement fastest. Show every affected page and the box.</span>
            {err("photos")}
          </label>
        ) : (
          <p className="ss-note body-s">Sign in to attach photos, or send your message and we&apos;ll ask you for them by email.</p>
        ))}

      <label className="block min-w-0">
        <span className="label">{info.prompt}</span>
        <textarea name="message" required minLength={10} maxLength={2000} rows={5} className={input} data-testid="contact-message" />
        {err("message")}
      </label>
      <p className="body-s text-ink-muted">Please never include card numbers or passwords. We never ask for them.</p>

      {!signedIn && turnstileSiteKey && (
        <>
          <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer />
          <div className="cf-turnstile" data-sitekey={turnstileSiteKey} />
        </>
      )}

      {state?.message && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <button className="ss-btn ss-btn--primary" disabled={pending} data-testid="contact-send">
        {pending ? "Sending..." : "Send message"}
      </button>
    </form>
  );
}
