"use client";

import { useSyncExternalStore } from "react";

const noChange = () => () => {};

/**
 * A moment in the viewer's own time zone, like "Dec 14, 9:05 PM". The server doesn't know the
 * viewer's zone, so its markup (and the first paint) shows UTC; the browser then shows local time.
 */
export function LocalTime({ iso, className = "" }: { iso: string; className?: string }) {
  const date = new Date(iso);
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  const text = useSyncExternalStore(
    noChange,
    () => date.toLocaleString("en-US", options),
    () => `${date.toLocaleString("en-US", { ...options, timeZone: "UTC" })} UTC`,
  );
  return (
    <time dateTime={iso} className={className}>
      {text}
    </time>
  );
}
