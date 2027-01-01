"use client";

import { useRef, useState } from "react";
import { useReady } from "@/components/useReady";

/**
 * Text to take elsewhere, in a read-only box, with a Copy button that says whether it worked. A browser can
 * turn the copy down (an old one, or a page without https): then the text is selected, ready to copy by hand.
 */
export function CopyBox({ text, label, testId }: { text: string; label: string; testId: string }) {
  const ready = useReady();
  const box = useRef<HTMLTextAreaElement>(null);
  // What was copied, so a box that has changed since (the story was saved again) never still says it worked.
  const [tried, setTried] = useState<{ text: string; ok: boolean } | null>(null);
  const said = tried?.text === text ? tried : null;
  async function copy() {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
      box.current?.focus();
      box.current?.select();
    }
    setTried({ text, ok });
  }
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="font-semibold">{label}</span>
        <textarea ref={box} readOnly value={text} rows={12} spellCheck={false} className="ss-input mt-1 font-mono" data-testid={testId} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!ready} onClick={copy} className="ss-btn ss-btn--secondary" data-testid={`${testId}-copy`}>
          Copy
        </button>
        {/* Always here, so a screen reader hears the words arrive. */}
        <span role="status">
          {said && (
            <span className={`ss-note ${said.ok ? "ss-note--success" : "ss-note--warn"}`}>
              {said.ok ? "Copied. You can paste it now." : "We couldn't copy it for you. The words are selected, so you can copy them yourself."}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
