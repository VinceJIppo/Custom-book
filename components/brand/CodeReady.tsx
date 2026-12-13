"use client";

import { useEffect } from "react";
import { CODE_RETRY_KEY } from "./codeGuard";

/**
 * Marks the page's code as running (components/brand/codeGuard.ts): hides the "didn't finish loading"
 * note if a slow page showed it, and clears the guard's retry marker.
 */
export function CodeReady() {
  useEffect(() => {
    document.documentElement.setAttribute("data-code", "ready");
    try {
      sessionStorage.removeItem(CODE_RETRY_KEY);
    } catch {}
  }, []);
  return null;
}
