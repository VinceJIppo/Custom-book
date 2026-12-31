"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { useReady } from "@/components/useReady";

const never = () => () => {};

/**
 * The gift link and the ways to send it. "Send the link" opens the phone's own share sheet (Messages,
 * email and the rest), so it goes from the parent, not from us, and we never learn who got it. A
 * browser without a share sheet has Copy link alone.
 *
 * `messages`: whole messages with the link already in them, each with its own button in place of "Send the
 * link". Without a share sheet the button copies the message.
 */
export function GiftShare({ url, title, text, messages = [] }: { url: string; title: string; text: string; messages?: { name: string; text: string }[] }) {
  const ready = useReady();
  const canShare = useSyncExternalStore(never, () => typeof navigator.share === "function", () => false);
  const boxRef = useRef<HTMLInputElement>(null);
  const handRef = useRef<HTMLTextAreaElement>(null);
  const [said, setSaid] = useState("");
  const [byHand, setByHand] = useState("");

  const share = async (data: ShareData, failed: () => void) => {
    setSaid("");
    setByHand("");
    try {
      await navigator.share(data);
    } catch (err) {
      // Closing the share sheet without sending isn't a problem, nor is a second tap while it is open.
      if (!["AbortError", "InvalidStateError"].includes((err as Error)?.name)) failed();
    }
  };
  const send = () => share({ title, text, url }, () => setSaid("Your phone couldn't open its share sheet. Copy the link instead."));
  const copyMessage = async (m: { name: string; text: string }) => {
    setByHand("");
    try {
      await navigator.clipboard.writeText(m.text);
      setSaid(`Copied the ${m.name}. Paste it into a text or an email.`);
    } catch {
      setByHand(m.text);
      setSaid("Copy it from the box below.");
      requestAnimationFrame(() => handRef.current?.select());
    }
  };
  // The link is in the message, so it isn't sent beside it as well.
  const sendMessage = (m: { name: string; text: string }) => (canShare ? share({ title, text: m.text }, () => void copyMessage(m)) : copyMessage(m));
  const copy = async () => {
    setByHand("");
    try {
      await navigator.clipboard.writeText(url);
      setSaid(messages.length ? "Copied the link. Paste it into a text or an email." : "Copied. Paste it into a text or an email.");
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
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {messages.map((m, i) => (
          <button key={m.name} type="button" onClick={() => sendMessage(m)} disabled={!ready} className={`ss-btn ${i ? "ss-btn--secondary" : "ss-btn--primary"}`}>
            {canShare ? "Send" : "Copy"} {m.name}
          </button>
        ))}
        {canShare && !messages.length && (
          <button type="button" onClick={send} className="ss-btn ss-btn--primary" data-testid="gift-send">
            Send the link
          </button>
        )}
        <button type="button" onClick={copy} disabled={!ready} className={`ss-btn ${canShare || messages.length ? "ss-btn--secondary" : "ss-btn--primary"}`} data-testid="gift-copy">
          Copy link
        </button>
      </div>
      <p role="status" className="body-s text-ink-muted empty:hidden" data-testid="gift-share-said">
        {said}
      </p>
      {byHand && <textarea ref={handRef} readOnly value={byHand} rows={8} className="ss-input" aria-label="The text to copy" />}
    </div>
  );
}
