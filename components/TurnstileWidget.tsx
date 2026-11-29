"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

/** Cloudflare's Turnstile script (explicit rendering, so the widget comes back when the form does). */
interface Turnstile {
  render: (el: HTMLElement, opts: { sitekey: string; theme: "light" | "dark"; "error-callback"?: () => void; "unsupported-callback"?: () => void }) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
}
const turnstile = () => (window as unknown as { turnstile?: Turnstile }).turnstile;

/**
 * Cloudflare Turnstile inside a form: it adds a hidden "cf-turnstile-response" field the server
 * checks. Drawn in the site's theme (Bedtime gets the dark widget), removed when the form goes
 * away, and reset whenever `resetKey` changes (a send uses up the check).
 */
export function TurnstileWidget({ siteKey, resetKey }: { siteKey: string; resetKey?: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const [broken, setBroken] = useState(false);
  const render = useCallback(() => {
    const ts = turnstile();
    if (!ts || !box.current || widget.current) return;
    const fail = () => setBroken(true);
    widget.current = ts.render(box.current, { sitekey: siteKey, theme: document.documentElement.getAttribute("data-theme") === "bedtime" ? "dark" : "light", "error-callback": fail, "unsupported-callback": fail });
  }, [siteKey]);
  // The check never loaded (a blocker, a strict network): say so, and let the person carry on.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!turnstile()) setBroken(true);
    }, 8000);
    return () => clearTimeout(t);
  }, []);
  useEffect(
    () => () => {
      if (widget.current) turnstile()?.remove(widget.current);
      widget.current = null;
    },
    [],
  );
  useEffect(() => {
    if (resetKey && widget.current) turnstile()?.reset(widget.current);
  }, [resetKey]);
  return (
    <>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" onReady={render} onError={() => setBroken(true)} />
      <div ref={box} className="min-h-[65px]" data-testid="turnstile" />
      {broken && (
        <p className="ss-note body-s" role="status">
          The robot check couldn&apos;t load here. You can still carry on; a new account may wait for a quick review.
        </p>
      )}
    </>
  );
}
