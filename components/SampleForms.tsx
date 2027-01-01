"use client";

import { startTransition, useActionState, useState } from "react";
import type { SampleAction, SampleFormState } from "@/app/admin/samples/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { useReady } from "./useReady";

function Status({ state }: { state: SampleFormState }) {
  if (!state?.message) return null;
  return (
    <p role="status" className={`ss-note py-2 ${state.ok ? "ss-note--success" : state.ask ? "ss-note--warn" : "ss-note--error"}`}>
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

/** One button on a story's sample (lib/samples), with why it couldn't be done under it. `askedLabel`: what it says once the action has asked first, and the next press does it. */
export function SampleButton({ story, action, label, askedLabel, busyLabel, primary = false, confirmText, testId }: { story: string; action: SampleAction; label: string; askedLabel?: string; busyLabel: string; primary?: boolean; confirmText?: string; testId: string }) {
  const ready = useReady();
  const { state, busy, onSubmit } = useKept(action);
  const button = { disabled: !ready || busy, className: `ss-btn w-full sm:w-auto ${primary ? "ss-btn--primary" : "ss-btn--secondary"}`, "data-testid": testId, children: busy ? busyLabel : (state?.ask && askedLabel) || label };
  return (
    <form method="post" onSubmit={onSubmit} className="flex w-full flex-col gap-2 sm:w-auto">
      <input type="hidden" name="story" value={story} />
      {state?.ask && <input type="hidden" name="seen" value={state.ask} />}
      {confirmText ? <ConfirmButton confirmText={confirmText} {...button} /> : <button {...button} />}
      <Status state={state} />
    </form>
  );
}

/** One button for every sample not made yet, with what they cost together at either speed. */
export function MakeAllSamples({ count, usd, action }: { count: number; usd: { now: number; overnight: number }; action: SampleAction }) {
  const ready = useReady();
  const { state, busy, onSubmit } = useKept(action);
  const [overnight, setOvernight] = useState(false);
  const cost = `$${(overnight ? usd.overnight : usd.now).toFixed(0)}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <label className="flex min-h-11 cursor-pointer items-center gap-2">
        <input type="checkbox" name="pictureSpeed" value="overnight" checked={overnight} onChange={(e) => setOvernight(e.currentTarget.checked)} className="ss-check shrink-0" data-testid="all-overnight" />
        <span>No rush: draw overnight for about ${usd.overnight.toFixed(0)}</span>
      </label>
      <ConfirmButton confirmText={`Make ${count} sample books? They cost about ${cost} together.`} disabled={!ready || busy} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="make-all-samples">
        {busy ? "Starting..." : "Make all samples"}
      </ConfirmButton>
      <Status state={state} />
    </form>
  );
}
