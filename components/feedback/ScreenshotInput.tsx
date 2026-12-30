"use client";

import { useState } from "react";
import { MAX_SCREENSHOTS } from "@/lib/feedback/rules";

/** Picks the screenshots for a form ("photos"), and says which are chosen. `problem`: what is wrong with them. */
export function ScreenshotInput({ id, problem, onPick }: { id: string; problem?: string | null; onPick?: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <div className="min-w-0">
      <span className="label">
        Screenshots <span className="font-normal text-ink-muted">(optional, up to {MAX_SCREENSHOTS})</span>
      </span>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* The real file input is hidden; the label is the brand button that opens it. */}
        <label className="ss-btn ss-btn--secondary ss-btn--sm cursor-pointer focus-within:shadow-[0_0_0_3px_var(--paper),0_0_0_5px_var(--focus-ring)]">
          {chosen.length ? "Choose others" : "Add screenshots"}
          <input
            name="photos"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif"
            className="sr-only"
            aria-describedby={`${id}-chosen${problem ? ` ${id}-problem` : ""}`}
            data-testid="feedback-photos"
            onChange={(e) => {
              setChosen([...(e.currentTarget.files ?? [])].map((f) => f.name));
              onPick?.();
            }}
          />
        </label>
        <span id={`${id}-chosen`} className="body-s min-w-0 text-ink-muted wrap-anywhere" aria-live="polite">
          {chosen.length ? chosen.join(", ") : "None chosen"}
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
