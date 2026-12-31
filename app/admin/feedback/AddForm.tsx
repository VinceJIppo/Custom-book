"use client";

import { useState } from "react";
import { addFeedbackAction, type AddState } from "./actions";
import { AboutPicker, KindPicker } from "@/components/feedback/KindPicker";
import { ScreenshotInput } from "@/components/feedback/ScreenshotInput";
import { useSend } from "@/components/feedback/useSend";
import { photosAsText } from "@/lib/images/photoText";
import { useReady } from "@/components/useReady";
import { MAX_SCREENSHOTS, MESSAGE_MAX, NAME_MAX } from "@/lib/feedback/rules";

/** Adds a comment someone made in person or by text, so it is counted with the rest. */
export function AddForm() {
  const ready = useReady();
  const { state, action, pending, send } = useSend<AddState>(addFeedbackAction);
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
          const wrong = await import("@/components/preparePhotos").then((m) => m.preparePhotos(fd, MAX_SCREENSHOTS, { keepTall: true })).catch(() => photosAsText(fd));
          setPreparing(false);
          if (wrong) return setPhotoNote(wrong);
        }
        send(fd);
      }}
      className="mt-4 space-y-5"
      data-testid="add-feedback"
    >
      <label className="block">
        <span className="label">Who said it?</span>
        <input name="who" required maxLength={NAME_MAX} autoComplete="off" className="ss-input mt-1" aria-describedby={`add-who-hint${problem("who") ? " add-who-problem" : ""}`} />
        <span id="add-who-hint" className="body-s mt-1 block text-ink-muted">
          If they have an account, use its email: this then counts with what they sent, and goes when they delete their account. Otherwise write their name, the same way each time.
        </span>
        {note("who")}
      </label>
      <KindPicker id="add-kind" problem={problem("kind")} />
      <AboutPicker id="add-about" problem={problem("about")} />
      <label className="block">
        <span className="label">What they said</span>
        <textarea name="message" required maxLength={MESSAGE_MAX} rows={3} className="ss-input mt-1" aria-describedby={problem("message") ? "add-message-problem" : undefined} />
        {note("message")}
      </label>
      <ScreenshotInput id="add-photos" problem={photoNote ?? problem("photos")} onPick={() => setPhotoNote(null)} />
      {state?.message && !state.field && !busy && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <button className="ss-btn ss-btn--primary" disabled={!ready || busy} data-testid="add-feedback-save">
        {preparing ? "Getting pictures ready..." : pending ? "Saving..." : "Save comment"}
      </button>
    </form>
  );
}
