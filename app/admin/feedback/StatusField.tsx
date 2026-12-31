"use client";

import { useState } from "react";
import { FEEDBACK_STATUSES, FIXED_NOTE_MAX, STATUS_LABELS, type FeedbackStatus } from "@/lib/feedback/rules";

/**
 * What is done with it. Once Fixed is picked, the people who raised it can be told by email, with a line of the
 * admin's own. Ticked by itself the first time it is marked as fixed.
 */
export function StatusField({ status, people, wroteDown, tick, note }: { status: FeedbackStatus; people: string[]; wroteDown: boolean; tick: boolean; note: string }) {
  const [picked, setPicked] = useState<string>(status);
  return (
    <div className="space-y-5">
      <label className="block min-w-0">
        <span className="label">Status</span>
        <select name="status" defaultValue={status} onChange={(e) => setPicked(e.target.value)} className="ss-input mt-1">
          {FEEDBACK_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      {picked === "fixed" && people.length > 0 && (
        <div className="ss-note space-y-4" data-testid="tell-them">
          <label className="flex min-h-11 items-start gap-3">
            <input type="checkbox" name="tellThem" defaultChecked={tick} className="ss-check mt-0.5 shrink-0" />
            <span className="min-w-0">
              <span className="font-semibold">Email them that it&apos;s fixed</span>
              <span className="body-s mt-1 block wrap-anywhere">To {people.join(" and ")}, when you save.</span>
            </span>
          </label>
          <label className="block min-w-0">
            <span className="label">
              Add a line <span className="font-normal">(they see it)</span>
            </span>
            <textarea name="fixedNote" defaultValue={note} maxLength={FIXED_NOTE_MAX} rows={2} className="ss-input mt-1" aria-describedby="fixed-hint" />
            <span id="fixed-hint" className="body-s mt-1 block">
              {wroteDown ? "The email doesn't repeat what you wrote down for them, so say what was fixed. " : "The email repeats what they told us and says it's fixed. "}
              Unless it is about the website, it also says that books and drawings they already have stay as they are.
            </span>
          </label>
        </div>
      )}
      {picked === "fixed" && status !== "fixed" && people.length === 0 && (
        <p className="body-s text-ink-muted" data-testid="nobody-to-tell">
          Nobody to email about this one, so tell them yourself.
        </p>
      )}
    </div>
  );
}
