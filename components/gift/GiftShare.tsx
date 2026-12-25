"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { useReady } from "@/components/useReady";

const never = () => () => {};

/**
 * The gift link and the ways to send it. "Send the link" opens the phone's own share sheet (Messages,
 * email and the rest), so it goes from the parent, not from us, and we never learn who got it. A
 * browser without a share sheet has Copy link alone.
 */
export function GiftShare({ url, to, from }: { url: string; to: string; from: string }) {
  const ready = useReady();
  const canShare = useSyncExternalStore(never, () => typeof navigator.share === "function", () => false);
  const boxRef = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");

  const send = async () => {
    setSaid("");
    try {
      await navigator.share({ title: `A gift for ${to}`, text: `A gift for ${to} from ${from}. Tap to unwrap it:`, url });
    } catch (err) {
      // Closing the share sheet without sending isn't a problem, nor is a second tap while it is open.
      if (!["AbortError", "InvalidStateError"].includes((err as Error)?.name)) setSaid("Your phone couldn't open its share sheet. Copy the link instead.");
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setSaid("Copied. Paste it into a text or an email.");
    } catch {
      // No clipboard here (an older browser): the link is selected, ready to copy by hand.
      boxRef.current?.focus();
      boxRef.current?.select();
      setSaid("The link is selected. Copy it from there.");
    }
  };

  return (
    <div className="space-y-3">
      <label className="block min-w-0">
        <span className="label">The link</span>
        <input ref={boxRef} readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="ss-input mt-1" data-testid="gift-url" />
      </label>
      <div className="flex flex-col gap-3 sm:flex-row">
        {canShare && (
          <button type="button" onClick={send} className="ss-btn ss-btn--primary" data-testid="gift-send">
            Send the link
          </button>
        )}
        <button type="button" onClick={copy} disabled={!ready} className={`ss-btn ${canShare ? "ss-btn--secondary" : "ss-btn--primary"}`} data-testid="gift-copy">
          Copy link
        </button>
      </div>
      <p role="status" className="body-s text-ink-muted empty:hidden" data-testid="gift-share-said">
        {said}
      </p>
    </div>
  );
}
