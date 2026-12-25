"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { savePileAction, type PileFormState } from "@/app/orders/[id]/gift/actions";
import type { PileBook, PileField } from "@/lib/books/pile";

const idOf = (field: PileField) => `pile-${field.replace(":", "-")}-error`;

/** Which books go behind the one link, the name on the front of each present, who they are from and the note. `liveKey`: the link there already is, when this changes what it shows. */
export function PileForm({ orderId, books, saved, limits, printedComing, liveKey }: { orderId: string; books: PileBook[]; saved: { from: string; message: string; printed: boolean }; limits: { name: number; message: number }; printedComing: boolean; liveKey?: string }) {
  const live = !!liveKey;
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, saving] = useActionState<PileFormState | null, FormData>(savePileAction, null);
  // Kept as typed (a form's own fields are cleared after each save), so a refused name can be fixed.
  const [v, setV] = useState(saved);
  const [tags, setTags] = useState(() => Object.fromEntries(books.map((b) => [b.bookId, { to: b.to, picked: b.picked }])));
  const tag = (id: string, change: Partial<{ to: string; picked: boolean }>) => setTags((t) => ({ ...t, [id]: { ...t[id], ...change } }));
  const error = state && !state.ok ? state : null;
  // With many books, what needs fixing can be far above the button that was pressed.
  useEffect(() => {
    if (!state || state.ok || !state.field) return;
    document.getElementById(idOf(state.field))?.scrollIntoView({ block: "center" });
    formRef.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus({ preventScroll: true });
  }, [state]);
  const wrong = (field: PileField) => (error?.field === field ? { "aria-invalid": true, "aria-describedby": idOf(field) } : {});
  const problem = (field: PileField) =>
    error?.field === field && (
      <span className="body-s mt-1 block text-persimmon" id={idOf(field)} role="alert">
        {error.message}
      </span>
    );

  return (
    <form ref={formRef} action={action} className="space-y-4" data-testid="pile-form">
      {liveKey && <input type="hidden" name="key" value={liveKey} />}
      <input type="hidden" name="orderId" value={orderId} />
      <fieldset className="min-w-0">
        <legend className="label">The presents</legend>
        <ul className="mt-1 divide-y divide-line">
          {books.map((b) => {
            const t = tags[b.bookId];
            // One already behind the link can stay while a picture is drawn again.
            const ready = b.finished || (live && b.picked);
            return (
              <li key={b.bookId} className="space-y-2 py-3" data-testid="pile-book">
                <label className="flex min-h-11 items-center gap-3">
                  {/* defaultChecked, which follows the choice: after a save React puts a form's boxes back to their default. */}
                  <input type="checkbox" name="book" value={b.bookId} defaultChecked={ready && t.picked} disabled={!ready} onChange={(e) => tag(b.bookId, { picked: e.target.checked })} className="ss-check" />
                  <span className="min-w-0 break-words font-semibold">
                    {b.title}
                    {!ready && <span className="body-s block font-normal text-ink-muted">You can add it as soon as every picture is finished.</span>}
                  </span>
                </label>
                {ready && t.picked && (
                  <label className="block min-w-0 pl-9">
                    <span className="label">
                      Name on the front<span className="ss-visually-hidden"> of {b.title}</span>
                    </span>
                    <input name={`to:${b.bookId}`} value={t.to} onChange={(e) => tag(b.bookId, { to: e.target.value })} readOnly={saving} maxLength={limits.name} required autoComplete="off" className="ss-input mt-1" {...wrong(`to:${b.bookId}`)} data-testid="pile-to-input" />
                    {problem(`to:${b.bookId}`)}
                  </label>
                )}
              </li>
            );
          })}
        </ul>
        {problem("presents")}
      </fieldset>
      <label className="block min-w-0">
        <span className="label">Who are they from?</span>
        <input name="from" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} readOnly={saving} maxLength={limits.name} required autoComplete="off" placeholder="Grandma and Grandpa" className="ss-input mt-1" {...wrong("from")} data-testid="pile-from-input" />
        {problem("from")}
      </label>
      <label className="block min-w-0">
        <span className="label">
          A note to go with them <span className="font-normal text-ink-muted">(optional)</span>
        </span>
        <textarea name="message" value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} readOnly={saving} maxLength={limits.message} rows={3} placeholder="We can't wait to read these with you." className="ss-input mt-1" {...wrong("message")} data-testid="pile-message-input" />
        {problem("message") || <span className="body-s mt-1 block text-ink-muted">One note for all of them, above the presents. Up to {limits.message} characters.</span>}
      </label>
      {printedComing && (
        <label className="flex min-h-11 items-start gap-3">
          <input type="checkbox" name="printed" defaultChecked={v.printed} onChange={(e) => setV({ ...v, printed: e.target.checked })} className="ss-check mt-0.5" data-testid="pile-printed-input" />
          <span>
            Tell them printed copies are coming in the mail
            <span className="body-s block text-ink-muted">They see it once a present is unwrapped. Leave it off if the printed books are going to someone else.</span>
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
          <p className="ss-note ss-note--success" data-testid="pile-saved">
            {state.message}
          </p>
        )}
      </div>
      <button disabled={saving} className={`ss-btn ${live ? "ss-btn--secondary" : "ss-btn--primary"} w-full sm:w-auto`} data-testid="pile-save">
        {saving ? "Saving..." : live ? "Save changes" : "Wrap the books"}
      </button>
    </form>
  );
}
