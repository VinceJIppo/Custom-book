"use client";

import { useEffect, useRef, useState } from "react";
import { useReady } from "@/components/useReady";
import { MAX_SCREENSHOTS } from "@/lib/feedback/rules";

/**
 * Picks the screenshots for a form ("photos"), and says which are chosen. `problem`: what is wrong with them.
 * Until the page's code runs none can be picked: the code packs them so that they always arrive
 * (lib/images/photoText.ts), and a picture that doesn't would take the words with it.
 */
export function ScreenshotInput({ id, problem, onPick }: { id: string; problem?: string | null; onPick?: () => void }) {
  const ready = useReady();
  const [chosen, setChosen] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const names = () => [...(input.current?.files ?? [])].map((f) => f.name);
  useEffect(() => {
    // A browser that brings the page back may bring its files back too.
    if (input.current?.files?.length) setChosen(names());
  }, []);
  return (
    <div className="min-w-0">
      <span className="label">
        Screenshots <span className="font-normal text-ink-muted">(optional, up to {MAX_SCREENSHOTS})</span>
      </span>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* The real file input is hidden; the label is the brand button that opens it. */}
        <label className={ready ? "ss-btn ss-btn--secondary ss-btn--sm cursor-pointer focus-within:shadow-[0_0_0_3px_var(--paper),0_0_0_5px_var(--focus-ring)]" : "sr-only"}>
          {chosen.length ? "Choose others" : "Add screenshots"}
          <input
            ref={input}
            name="photos"
            type="file"
            multiple
            disabled={!ready}
            accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif"
            className="sr-only"
            aria-describedby={`${id}-chosen${problem ? ` ${id}-problem` : ""}`}
            data-testid="feedback-photos"
            onChange={() => {
              setChosen(names());
              onPick?.();
            }}
          />
        </label>
        <span id={`${id}-chosen`} className="body-s min-w-0 text-ink-muted wrap-anywhere" aria-live="polite">
          {!ready ? "You can add screenshots once this page has finished loading." : chosen.length ? chosen.join(", ") : "None chosen"}
        </span>
      </div>
      {problem && (
        <span id={`${id}-problem`} className="body-s mt-1 block text-persimmon" role="alert">
          {problem}
        </span>
      )}
    </div>
  );
}
