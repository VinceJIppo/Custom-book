"use client";

import { useReady } from "./useReady";

/**
 * An email address as text on a page. Use it wherever a page shows one.
 *
 * Cloudflare's Email Address Obfuscation, which is on for this site, replaces every address it finds in
 * a page's HTML with "[email protected]" and a script that puts it back. When that script is blocked or
 * late, React finds other words than it wrote and draws the whole page again. The website asks
 * Cloudflare not to (lib/noTransform.ts); this is the second lock. The page is sent with the "@" in an
 * element of its own, so no text in it is a whole address, while it looks, reads, selects and copies
 * the same. Once the page's code runs it is one plain piece of text again, which a screen reader on a
 * phone reads in one go.
 */
export function EmailText({ email }: { email: string }) {
  const started = useReady();
  const at = email.lastIndexOf("@");
  if (started || at < 0) return <>{email}</>;
  return (
    <>
      {email.slice(0, at)}
      <span>@</span>
      {email.slice(at + 1)}
    </>
  );
}
