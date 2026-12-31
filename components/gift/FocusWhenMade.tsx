"use client";

import { useEffect, useRef } from "react";

/**
 * When a gift has just been made, the form (and the button that was pressed) gives way to the link:
 * focus moves to the new heading, so a screen reader reads it out and a keyboard carries on from there.
 * Nothing moves when the page is simply opened. `made`: the link has a page of its own, opened by making it.
 */
export function FocusWhenMade({ live, made = false, headingId }: { live: boolean; made?: boolean; headingId: string }) {
  const was = useRef(live && !made);
  useEffect(() => {
    if (live && !was.current) document.getElementById(headingId)?.focus();
    was.current = live;
  }, [live, headingId]);
  return null;
}
