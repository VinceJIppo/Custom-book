"use client";

import { useRef, useState } from "react";
import { useReady } from "@/components/useReady";

/** Copies a long text in one tap. Without a clipboard it is shown and selected, to copy by hand. */
export function CopyText({ text }: { text: string }) {
  const ready = useReady();
  const [said, setSaid] = useState("");
  const [byHand, setByHand] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid("Copied. Paste it into a chat with Claude or a note.");
    } catch {
      setByHand(true);
      setSaid("Copy it from the box below.");
      requestAnimationFrame(() => box.current?.select());
    }
  };
  return (
    <div className="space-y-3">
      <button type="button" onClick={copy} disabled={!ready} className="ss-btn ss-btn--primary" data-testid="copy-record">
        Copy everything
      </button>
      <p role="status" className="body-s text-ink-muted empty:hidden" data-testid="copy-said">
        {said}
      </p>
      {byHand && <textarea ref={box} readOnly value={text} rows={8} className="ss-input" aria-label="Everything about how it was made" />}
    </div>
  );
}
