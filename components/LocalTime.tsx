"use client";

import { useSyncExternalStore } from "react";
import { browserTimeZone, formatMoment, formatMomentUtc, type MomentStyle } from "@/lib/time/format";

const noChange = () => () => {};

/** What the browser shows: the moment in the browser's own time zone, written the way the server writes it. */
export const browserText = (iso: string, style: MomentStyle) => formatMoment(iso, browserTimeZone(), style);

/**
 * A moment in the viewer's own time zone, like "Dec 14, 9:05 PM", in a <time> element. Pages make
 * it with lib/time's viewerTimes().moment, which passes `text`: the words the server wrote, in the
 * zone the browser put in the ss-tz cookie, or in UTC (labelled UTC) on the very first page of a
 * first visit, before the cookie exists. The page's first paint shows exactly those words, so they
 * always match the server's markup. Then the browser writes the same moment in its own zone with
 * the same format (lib/time/format.ts): the same words when the cookie's zone is still the
 * browser's, so nothing changes on screen; local time on that first page, or after the phone
 * changed zone (the cookie catches up on the next page).
 */
export function LocalTime({ iso, text, style = "dayTime", className }: { iso: string; text?: string; style?: MomentStyle; className?: string }) {
  const shown = useSyncExternalStore(
    noChange,
    () => browserText(iso, style),
    () => text ?? formatMomentUtc(iso, style),
  );
  return (
    <time dateTime={iso} className={className}>
      {shown}
    </time>
  );
}
