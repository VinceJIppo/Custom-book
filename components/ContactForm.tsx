"use client";

import Link from "next/link";
import Script from "next/script";
import { startTransition, useActionState, useCallback, useEffect, useRef, useState } from "react";
import { sendContactAction, type ContactFormState } from "@/app/contact/actions";
import { cropToJpeg, openPhoto } from "@/components/PhotoCropper";
import { useReady } from "@/components/useReady";
import type { CategoryInfo, SupportCategory } from "@/lib/support/categories";

const input = "ss-input mt-1";
const MB = 1024 * 1024;
/** The server takes 20 MB per photo and 25 MB per message; bigger sends fail before we can explain why. */
const MAX_PHOTO_BYTES = 20 * MB;
const MAX_TOTAL_BYTES = 24 * MB;

/** Cloudflare's Turnstile script (explicit rendering, so the widget comes back when the form does). */
interface Turnstile {
  render: (el: HTMLElement, opts: { sitekey: string; theme: "light" | "dark" }) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
}
const turnstile = () => (window as unknown as { turnstile?: Turnstile }).turnstile;

/**
 * Shrinks each photo the browser can read to a JPEG (most phone photos become 1 to 3 MB) and
 * checks the count and sizes, so a big send gets a clear message instead of an error page.
 * A HEIC photo the browser can't show is read by openPhoto too. Anything it still can't read
 * goes as it is, for the server to convert.
 */
async function preparePhotos(fd: FormData, maxPhotos: number): Promise<string | null> {
  const files = fd.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
  fd.delete("photos");
  if (files.length > maxPhotos) return `Please choose up to ${maxPhotos} photos.`;
  let bytes = 0;
  for (const file of files) {
    const bitmap = await openPhoto(file);
    const out = bitmap ? await cropToJpeg(bitmap, { left: 0, top: 0, width: 1, height: 1 }, file.name).catch(() => file) : file;
    bitmap?.close();
    if (out.size > MAX_PHOTO_BYTES) return `${file.name} is larger than 20 MB. Please choose a smaller photo.`;
    bytes += out.size;
    fd.append("photos", out);
  }
  if (bytes > MAX_TOTAL_BYTES) return `These photos add up to ${Math.round(bytes / MB)} MB, more than we can take at once (24 MB). Please send fewer or smaller photos.`;
  return null;
}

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
  const ready = useReady();
  const [state, action, pending] = useActionState<ContactFormState | null, FormData>(sendContactAction, null);
  const [preparing, setPreparing] = useState(false);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);

  // Turnstile: drawn by hand (on first load and whenever the form comes back), in the site's theme.
  const useTurnstile = !signedIn && !!turnstileSiteKey;
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const renderTurnstile = useCallback(() => {
    const ts = turnstile();
    if (!ts || !box.current || !turnstileSiteKey || widget.current) return;
    widget.current = ts.render(box.current, {
      sitekey: turnstileSiteKey,
      theme: document.documentElement.getAttribute("data-theme") === "bedtime" ? "dark" : "light",
    });
  }, [turnstileSiteKey]);
  useEffect(
    () => () => {
      if (widget.current) turnstile()?.remove(widget.current);
      widget.current = null;
    },
    [],
  );
  // A check is used up by a send, so a failed send gets a fresh one.
  useEffect(() => {
    if (state && widget.current) turnstile()?.reset(widget.current);
  }, [state]);

  const err = (k: string) =>
    state?.errors?.[k] ? (
      <span className="body-s mt-1 block text-persimmon" role="alert">
        {state.errors[k]}
      </span>
    ) : null;
  const asks = info.asks;
  // Photos come with a report about one of the parent's paid orders.
  const takesPhotos = asks.photos && signedIn && orders.length > 0;
  const busy = pending || preparing;
  return (
    <form
      // The action also lets the form send before the page's scripts load (or if they fail).
      action={action}
      // Otherwise it's sent by hand, so the form keeps what was typed (and the photos) when a check fails.
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setPhotoNote(null);
        if (takesPhotos) {
          setPreparing(true);
          const problem = await preparePhotos(fd, maxPhotos).catch(() => null);
          setPreparing(false);
          if (problem) {
            setPhotoNote(problem);
            return;
          }
        }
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
            <input name="email" type="email" required autoComplete="email" maxLength={254} className={input} />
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
            Order number <span className="font-normal text-ink-muted">(optional, shown at the top of your order page and in our order emails)</span>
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
        (takesPhotos ? (
          <div className="min-w-0">
            <span className="label">
              Photos <span className="font-normal text-ink-muted">(up to {maxPhotos})</span>
            </span>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              {/* The real file input is hidden; the label is the brand button that opens it. */}
              <label className="ss-btn ss-btn--secondary ss-btn--sm cursor-pointer focus-within:shadow-[0_0_0_3px_var(--paper),0_0_0_5px_var(--focus-ring)]">
                {chosen.length ? "Choose different photos" : "Choose photos"}
                <input
                  name="photos"
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif"
                  className="sr-only"
                  aria-describedby="contact-photos-hint"
                  data-testid="contact-photos"
                  onChange={(e) => {
                    setPhotoNote(null);
                    setChosen([...(e.currentTarget.files ?? [])].map((f) => f.name));
                  }}
                />
              </label>
              <span className="body-s min-w-0 break-words text-ink-muted" aria-live="polite">
                {chosen.length ? chosen.join(", ") : "No photos chosen"}
              </span>
            </div>
            <span id="contact-photos-hint" className="body-s mt-1 block text-ink-muted">
              Clear photos in good light, taken with a phone rather than scanned, get a replacement fastest. Show every affected page and the box. Only our support team and Lulu see them, for your claim.
            </span>
            {photoNote && (
              <span className="body-s mt-1 block text-persimmon" role="alert">
                {photoNote}
              </span>
            )}
            {err("photos")}
          </div>
        ) : signedIn ? (
          <p className="ss-note body-s">Send your message and we&apos;ll ask you for photos by email.</p>
        ) : (
          <p className="ss-note body-s">
            <Link href="/signin" className="ss-link">
              Sign in
            </Link>{" "}
            to attach photos, or send your message and we&apos;ll ask you for them by email.
          </p>
        ))}

      <label className="block min-w-0">
        <span className="label">{info.prompt}</span>
        <textarea name="message" required minLength={10} maxLength={2000} rows={5} className={input} data-testid="contact-message" />
        {err("message")}
      </label>
      <p className="body-s text-ink-muted">Please never include a card number or a sign-in link. We never ask for either.</p>

      {useTurnstile && (
        <>
          <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" onReady={renderTurnstile} />
          <div ref={box} />
        </>
      )}

      {state?.message && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <button className="ss-btn ss-btn--primary" disabled={!ready || busy} data-testid="contact-send">
        {preparing ? "Getting your photos ready..." : pending ? "Sending..." : "Send message"}
      </button>
    </form>
  );
}
