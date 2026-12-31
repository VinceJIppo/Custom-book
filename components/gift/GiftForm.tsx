"use client";

import { useActionState, useState } from "react";
import { saveGiftAction, type GiftFormState } from "@/app/books/[id]/gift/actions";
import type { Gift, GiftField } from "@/lib/books/gift";

/** The gift tag and the note: makes the link the first time, then changes what the same link shows. */
export function GiftForm({ bookId, saved, limits, printedComing, live = false }: { bookId: string; saved: Gift; limits: { name: number; message: number }; printedComing: boolean; live?: boolean }) {
  const [state, action, saving] = useActionState<GiftFormState | null, FormData>(saveGiftAction, null);
  // Kept as typed (a form's own fields are cleared after each save), so a refused name can be fixed.
  const [v, setV] = useState(saved);
  const error = state && !state.ok ? state : null;
  const wrong = (field: GiftField) => (error?.field === field ? { "aria-invalid": true, "aria-describedby": `gift-${field}-error` } : {});
  const problem = (field: GiftField) =>
    error?.field === field && (
      <span className="body-s mt-1 block text-persimmon" id={`gift-${field}-error`} role="alert">
        {error.message}
      </span>
    );

  return (
    <form action={action} className="space-y-4" data-testid="gift-form">
      <input type="hidden" name="bookId" value={bookId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="label">Who is it for?</span>
          <input name="to" value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} readOnly={saving} maxLength={limits.name} required autoComplete="off" className="ss-input mt-1" {...wrong("to")} data-testid="gift-to-input" />
          {problem("to")}
        </label>
        <label className="block min-w-0">
          <span className="label">Who is it from?</span>
          <input name="from" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} readOnly={saving} maxLength={limits.name} required autoComplete="off" placeholder="Grandma and Grandpa" className="ss-input mt-1" {...wrong("from")} data-testid="gift-from-input" />
          {problem("from")}
        </label>
      </div>
      <label className="block min-w-0">
        <span className="label">
          A note to go with it <span className="font-normal text-ink-muted">(optional)</span>
        </span>
        <textarea name="message" value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} readOnly={saving} maxLength={limits.message} rows={3} placeholder="We can't wait to read this one with you." className="ss-input mt-1" {...wrong("message")} data-testid="gift-message-input" />
        {problem("message") || <span className="body-s mt-1 block text-ink-muted">They see it when the paper comes off. Up to {limits.message} characters.</span>}
      </label>
      {printedComing && (
        <label className="flex min-h-11 items-start gap-3">
          {/* defaultChecked, which follows the choice: after a save React puts a form's boxes back to their default. */}
          <input type="checkbox" name="printed" defaultChecked={v.printed} onChange={(e) => setV({ ...v, printed: e.target.checked })} className="ss-check mt-0.5" data-testid="gift-printed-input" />
          <span>
            Tell them a printed copy is coming in the mail
            <span className="body-s block text-ink-muted">Leave it off if the printed book is going to someone else. The line goes away once it&apos;s delivered.</span>
          </span>
        </label>
      )}
      {/* An order that has since arrived: the choice is kept as it was, with nothing to show. */}
      {!printedComing && v.printed && <input type="hidden" name="printed" value="on" />}
      {error && !error.field && (
        <p className="ss-note ss-note--error" role="alert">
          {error.message}
        </p>
      )}
      {/* Always there, so screen readers hear each new message. */}
      <div role="status" className="empty:mb-0">
        {state?.ok && (
          <p className="ss-note ss-note--success" data-testid="gift-saved">
            {state.message}
          </p>
        )}
      </div>
      <button disabled={saving} className={`ss-btn ${live ? "ss-btn--secondary" : "ss-btn--primary"} w-full sm:w-auto`} data-testid="gift-save">
        {saving ? "Saving..." : live ? "Save changes" : "Wrap the book"}
      </button>
    </form>
  );
}
