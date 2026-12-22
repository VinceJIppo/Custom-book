"use client";

import { useActionState, useState } from "react";
import { saveTitleAndCoverAction, type CoverTextState } from "@/app/actions";

/**
 * The book's title and the words on its cover, changed in one place: the title (front cover, spine
 * and title page), the line under the title on the front cover and the back cover's words.
 */
export function TitleCoverForm({
  bookId,
  title,
  coverLine,
  defaultLine,
  backBlurb,
  limits,
}: {
  bookId: string;
  title: string;
  /** The parent's own line under the title, or "" for the usual "starring ...". */
  coverLine: string;
  /** The usual line under the title ("starring Isla"). */
  defaultLine: string;
  backBlurb: string;
  limits: { title: number; coverLine: number; backBlurb: number };
}) {
  const [state, action, saving] = useActionState<CoverTextState | null, FormData>(saveTitleAndCoverAction, null);
  // Kept as typed (a form's own fields are cleared after each save), so a refused title can be fixed.
  // The fields are read-only while a save runs, so nothing typed then is replaced by the saved words.
  const [v, setV] = useState({ title, coverLine, backBlurb });
  // After a save the fields show the words as saved.
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok && state.saved) setV(state.saved);
  }
  const error = state && !state.ok ? state : null;
  const hint = (field: CoverTextState["field"], text: string) =>
    error && error.field === field ? (
      <span className="body-s mt-1 block text-persimmon" id={`${field}-error`} role="alert">
        {error.message}
      </span>
    ) : (
      <span className="body-s mt-1 block text-ink-muted">{text}</span>
    );

  return (
    <form action={action} className="space-y-4" data-testid="title-cover-form">
      <input type="hidden" name="bookId" value={bookId} />
      <label className="block min-w-0">
        <span className="label">Title</span>
        <input name="title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} readOnly={saving} maxLength={limits.title} required className="ss-input mt-1" aria-invalid={error?.field === "title"} aria-describedby={error?.field === "title" ? "title-error" : undefined} data-testid="title-input" />
        {hint("title", "On the front cover, the spine and the title page.")}
      </label>
      <label className="block min-w-0">
        <span className="label">
          Under the title on the cover <span className="font-normal text-ink-muted">(optional)</span>
        </span>
        <input name="coverLine" value={v.coverLine} onChange={(e) => setV({ ...v, coverLine: e.target.value })} readOnly={saving} maxLength={limits.coverLine} placeholder={defaultLine} className="ss-input mt-1" aria-invalid={error?.field === "coverLine"} aria-describedby={error?.field === "coverLine" ? "coverLine-error" : undefined} data-testid="cover-line-input" />
        {hint("coverLine", `Leave it empty to show "${defaultLine}".`)}
      </label>
      <label className="block min-w-0">
        <span className="label">Back cover</span>
        <textarea name="backBlurb" value={v.backBlurb} onChange={(e) => setV({ ...v, backBlurb: e.target.value })} readOnly={saving} maxLength={limits.backBlurb} rows={4} className="ss-input mt-1" aria-invalid={error?.field === "backBlurb"} aria-describedby={error?.field === "backBlurb" ? "backBlurb-error" : undefined} data-testid="back-blurb-input" />
        {hint("backBlurb", "A sentence or two about the story, printed on the back.")}
      </label>
      {error && !error.field && (
        <p className="ss-note ss-note--error" role="alert">
          {error.message}
        </p>
      )}
      {/* Always there, so screen readers hear each new message. */}
      <div role="status" className="empty:mb-0">
        {state?.ok && (
          <p className="ss-note ss-note--success" data-testid="title-cover-saved">
            {state.message}
          </p>
        )}
      </div>
      <button disabled={saving} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="save-title-cover">
        {saving ? "Saving..." : "Save changes"}
      </button>
    </form>
  );
}
