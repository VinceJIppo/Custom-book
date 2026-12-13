"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-renders the server page every few seconds while background work is running, one refresh at a
 * time: a tick is skipped while the last one is still on its way, so refreshes never pile up in front
 * of something the parent does (a button's request waits behind them).
 */
export function AutoRefresh({ active, everyMs = 2000 }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const busy = useRef(false);
  useEffect(() => {
    busy.current = refreshing;
  }, [refreshing]);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (!busy.current) startRefresh(() => router.refresh());
    }, everyMs);
    return () => clearInterval(id);
  }, [active, everyMs, router]);
  return null;
}
