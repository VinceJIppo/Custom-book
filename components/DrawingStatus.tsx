"use client";

import { useEffect, useState } from "react";
import { Star } from "@/components/brand/Star";

/**
 * Shown where a new character drawing will appear while it is being drawn: says what is
 * happening, that nothing needs clicking, and counts up so the wait visibly moves.
 */
export function DrawingStatus({ name, startedAt, options }: { name: string; startedAt: string; options: number }) {
  // The clock starts after the page loads, so the server and browser render the same first text.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  const seconds = now === null ? 0 : Math.max(0, Math.round((now - new Date(startedAt).getTime()) / 1000));
  const elapsed = seconds < 60 ? `${seconds} second${seconds === 1 ? "" : "s"}` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  const long = seconds > 180;

  return (
    <div className="ss-card ss-card--sunk mt-3 flex items-start gap-4" data-testid="drawing-status">
      <Star className="mt-1 size-8 shrink-0 animate-pulse text-persimmon" />
      <div className="min-w-0 space-y-1">
        <p role="status" className="font-semibold">
          Drawing {name} now
        </p>
        <p className="body-s">
          {options > 1 ? `You’ll get ${options} versions to choose from. ` : ""}It usually takes about a minute and appears right here by
          itself, so there&apos;s nothing to click while you wait.
        </p>
        <p className="body-s text-ink-muted">
          {long ? "Taking longer than usual, but still drawing." : "Still drawing."}{now !== null && <span aria-hidden="true"> Started {elapsed} ago.</span>} You can leave this page: the drawing keeps going and will be here when you come back.
        </p>
      </div>
    </div>
  );
}
