"use client";

import { useEffect } from "react";
import { INSTALLED_APP_ATTRIBUTE, INSTALLED_KEY } from "@/components/brand/installedApp";

/**
 * Puts <html data-app="installed"> back whenever it goes, on a page the head script found to be the
 * installed app (window[INSTALLED_KEY]). React can redraw <html> (after a "not found" in the middle
 * of a page), which drops the attributes the head scripts set; without this the home screen tips and
 * the account card would show inside the app. Returns the function that stops watching.
 */
export function keepInstalledMark(root: Pick<HTMLElement, "getAttribute" | "setAttribute">, win: object, Observer: typeof MutationObserver = MutationObserver): () => void {
  const restore = () => {
    if ((win as Record<string, unknown>)[INSTALLED_KEY] === true && root.getAttribute(INSTALLED_APP_ATTRIBUTE) !== "installed") root.setAttribute(INSTALLED_APP_ATTRIBUTE, "installed");
  };
  restore();
  const obs = new Observer(restore);
  obs.observe(root as HTMLElement, { attributes: true, attributeFilter: [INSTALLED_APP_ATTRIBUTE] });
  return () => obs.disconnect();
}

/** Keeps the installed app's mark on <html> (app/layout.tsx draws it on every page). Draws nothing. */
export function KeepInstalledMark() {
  useEffect(() => {
    try {
      return keepInstalledMark(document.documentElement, window);
    } catch {
      return undefined;
    }
  }, []);
  return null;
}
