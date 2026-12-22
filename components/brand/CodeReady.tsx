"use client";

import { useEffect } from "react";
import { CODE_RAN_KEY, CODE_RETRY_KEY } from "./codeKeys";

/**
 * Marks the page's code as running (components/brand/codeGuard.ts): hides the "didn't finish loading"
 * note if a slow page showed it, and clears the guard's retry marker. window[CODE_RAN_KEY] stays set
 * even if an error page replaces the page later, so a report can say so.
 */
export function CodeReady() {
  useEffect(() => {
    document.documentElement.setAttribute("data-code", "ready");
    (window as unknown as Record<string, unknown>)[CODE_RAN_KEY] = true;
    try {
      sessionStorage.removeItem(CODE_RETRY_KEY);
    } catch {}
  }, []);
  return null;
}
