"use client";

import { startTransition, useActionState, useState } from "react";
import { addFeedbackAction, type AddState } from "./actions";
import { KindPicker } from "@/components/feedback/KindPicker";
import { ScreenshotInput } from "@/components/feedback/ScreenshotInput";
import { useReady } from "@/components/useReady";
import { MAX_SCREENSHOTS, MESSAGE_MAX, NAME_MAX } from "@/lib/feedback/rules";

/** Adds a comment someone made in person or by text, so it is counted with the rest. */
export function AddForm() {
  const ready = useReady();
  const [state, action, pending] = useActionState<AddState | null, FormData>(addFeedbackAction, null);
  const [preparing, setPreparing] = useState(false);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const busy = pending || preparing;
  const problem = (field: AddState["field"]) => (!busy && state?.field === field ? state?.message : undefined);
  const note = (field: AddState["field"]) =>
    problem(field) && (
      <span id={`add-${field}-problem`} className="body-s mt-1 block text-persimmon" role="alert">
        {problem(field)}
      </span>
    );
  return (
    <form
      action={action}
      // Sent by hand, so it keeps what was typed when something needs fixing.
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setPhotoNote(null);
        if (fd.getAll("photos").some((f) => f instanceof File && f.size > 0)) {
          setPreparing(true);
          const wrong = await import("@/components/preparePhotos").then((m) => m.preparePhotos(fd, MAX_SCREENSHOTS)).catch(() => null);
          setPreparing(false);
          if (wrong) return setPhotoNote(wrong);
        }
        startTransition(() => action(fd));
      }}
      className="mt-4 space-y-5"
      data-testid="add-feedback"
    >
      <label className="block">
        <span className="label">Who said it?</span>
        <input name="who" required maxLength={NAME_MAX} autoComplete="off" className="ss-input mt-1" aria-describedby={`add-who-hint${problem("who") ? " add-who-problem" : ""}`} />
        <span id="add-who-hint" className="body-s mt-1 block text-ink-muted">
          A name, or the email of their account. Write it the same way each time and they count as one person.
        </span>
        {note("who")}
      </label>
      <KindPicker id="add-kind" problem={problem("kind")} />
      <label className="block">
        <span className="label">What they said</span>
        <textarea name="message" required maxLength={MESSAGE_MAX} rows={3} className="ss-input mt-1" aria-describedby={problem("message") ? "add-message-problem" : undefined} />
        {note("message")}
      </label>
      <ScreenshotInput id="add-photos" problem={photoNote ?? problem("photos")} onPick={() => setPhotoNote(null)} />
      <button className="ss-btn ss-btn--primary" disabled={!ready || busy} data-testid="add-feedback-save">
        {preparing ? "Getting pictures ready..." : pending ? "Saving..." : "Save comment"}
      </button>
    </form>
  );
}
