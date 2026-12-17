"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";

/** How often a page re-renders while its background work runs, unless it asks for another pace. */
export const REFRESH_MS = 5000;

type VisibleDocument = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;

/**
 * Calls `refresh` every `everyMs` until the returned stop function is called, skipping a tick while
 * `busy()` (the last refresh is still on its way) or while the tab is hidden, and refreshing at once
 * when a hidden tab is shown again (unless busy).
 */
export function refreshWhileShown(doc: VisibleDocument, everyMs: number, refresh: () => void, busy: () => boolean): () => void {
  const tick = () => {
    if (!busy() && !doc.hidden) refresh();
  };
  const id = setInterval(tick, everyMs);
  const onVisibility = () => {
    if (!doc.hidden) tick();
  };
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(id);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}

/**
 * Re-renders the server page every few seconds while background work is running, one refresh at a
 * time: a tick is skipped while the last one is still on its way, so refreshes never pile up in front
 * of something the parent does (a button's request waits behind them). A hidden tab (another tab or
 * app in front) skips its ticks, and refreshes at once when it is shown again.
 */
export function AutoRefresh({ active, everyMs = REFRESH_MS }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const busy = useRef(false);
  useEffect(() => {
    busy.current = refreshing;
  }, [refreshing]);
  useEffect(() => {
    if (!active) return;
    return refreshWhileShown(
      document,
      everyMs,
      () => startRefresh(() => router.refresh()),
      () => busy.current,
    );
  }, [active, everyMs, router]);
  return null;
}
