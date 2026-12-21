"use client";

import { useEffect, useState } from "react";

/** An honest wait message for the print files: how long they usually take, and how long it has been. */
export function waitNoteText(since: number | null, now: number): string {
  const minutes = since === null ? 0 : Math.floor((now - since) / 60000);
  if (minutes < 1) return "This usually takes a few minutes.";
  if (minutes < 10) return `This usually takes a few minutes (started ${minutes} minute${minutes === 1 ? "" : "s"} ago).`;
  return `This is taking longer than usual (started ${minutes} minutes ago).`;
}

/**
 * waitNoteText, kept up to date in the browser once a minute. The page itself is drawn again only
 * when the print files change (components/AutoRefresh.tsx), so a note worked out on the server would
 * say "a few minutes" for the whole wait. The first text uses the server's clock (`serverNow`), so the
 * server and the browser draw the same thing.
 */
export function WaitNote({ since, serverNow }: { since: string | null; serverNow: number }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  return <>{waitNoteText(since ? new Date(since).getTime() : null, now)}</>;
}
