"use client";

import { startTransition, useActionState } from "react";
import type { SampleAction, SampleFormState } from "@/app/admin/samples/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { useReady } from "./useReady";

function Status({ state }: { state: SampleFormState }) {
  if (!state?.message) return null;
  return (
    <p role="status" className={`ss-note py-2 ${state.ok ? "ss-note--success" : "ss-note--error"}`}>
      {state.message}
    </p>
  );
}

/** Sends the form without emptying its boxes (a form's own `action` resets it). */
function useKept(action: SampleAction) {
  const [state, send, busy] = useActionState(action, null);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => send(fd));
  };
  return { state, busy, onSubmit };
}

/** One button on a story's sample (lib/samples), with why it couldn't be done under it. */
export function SampleButton({ story, action, label, busyLabel, primary = false, confirmText, testId }: { story: string; action: SampleAction; label: string; busyLabel: string; primary?: boolean; confirmText?: string; testId: string }) {
  const ready = useReady();
  const { state, busy, onSubmit } = useKept(action);
  const button = { disabled: !ready || busy, className: `ss-btn w-full sm:w-auto ${primary ? "ss-btn--primary" : "ss-btn--secondary"}`, "data-testid": testId, children: busy ? busyLabel : label };
  return (
    <form method="post" onSubmit={onSubmit} className="flex w-full flex-col gap-2 sm:w-auto">
      <input type="hidden" name="story" value={story} />
      {confirmText ? <ConfirmButton confirmText={confirmText} {...button} /> : <button {...button} />}
      <Status state={state} />
    </form>
  );
}

/** A page's words, to change and save. */
export function SampleWords({ story, page, number, words, action }: { story: string; page: string; number: number; words: string; action: SampleAction }) {
  const ready = useReady();
  const { state, busy, onSubmit } = useKept(action);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="story" value={story} />
      <input type="hidden" name="page" value={page} />
      <textarea key={words} name="words" defaultValue={words} rows={4} maxLength={900} required aria-label={`The words on page ${number}`} className="ss-input" data-testid="sample-words" />
      <button disabled={!ready || busy} className="ss-btn ss-btn--secondary ss-btn--sm">
        {busy ? "Saving..." : "Save words"}
      </button>
      <Status state={state} />
    </form>
  );
}

/** Draws a page's picture, or the cover (no `page`), again with a note. */
export function SampleRedraw({ story, page, what, label, drawing, waiting, action }: { story: string; page?: string; what: string; label: string; /** It is being drawn now. */ drawing: boolean; /** Something else has to finish first. */ waiting: boolean; action: SampleAction }) {
  const ready = useReady();
  const { state, busy, onSubmit } = useKept(action);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="story" value={story} />
      {page && <input type="hidden" name="page" value={page} />}
      <input name="note" maxLength={300} placeholder="Optional: what should change?" aria-label={`What should change ${what}`} className="ss-input" />
      <button disabled={!ready || busy || drawing || waiting} className="ss-btn ss-btn--secondary ss-btn--sm">
        {drawing ? "Drawing..." : busy ? "Starting..." : label}
      </button>
      <Status state={state} />
    </form>
  );
}
