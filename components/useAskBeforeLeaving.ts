"use client";

import { useEffect, type RefObject } from "react";

/** What the browser asks before typed words are left behind. */
export const LEAVE_WITHOUT_SAVING = "You have changes you haven't saved, and they will be lost. Go on without them?";

/** After a yes, how long the browser's own question stays away, so leaving is never asked about twice. */
const AGREED_MS = 10_000;

/** The parts of the window this needs (a test has no browser). */
export type LeaveWindow = Pick<Window, "addEventListener" | "removeEventListener" | "confirm" | "location"> & { navigation?: Pick<EventTarget, "addEventListener" | "removeEventListener"> };

/** The page a click opens in this same window, or null: a new tab, a download, a place further down this page and another site aren't. */
function opensHere(e: MouseEvent, here: Location): boolean {
  if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const link = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
  if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return false;
  const to = new URL(link.href, here.href);
  // Leaving the site is the browser's own question (beforeunload).
  return to.origin === here.origin && to.pathname + to.search !== here.pathname + here.search;
}

/**
 * Asks before anything on the page leaves it behind: a link, another form's button (`own` is the form with the
 * typed words, which may always be sent), closing or reloading the page, and Back where the browser lets a page
 * ask (it does in browsers with the Navigation API). A no stops it before anything else hears of it, so the
 * links and buttons themselves need nothing extra. Returns how to stop asking.
 */
export function askBeforeLeaving(win: LeaveWindow, own: () => EventTarget | null): () => void {
  let agreedAt = -Infinity;
  const ask = (e: Event) => {
    if (win.confirm(LEAVE_WITHOUT_SAVING)) {
      agreedAt = Date.now();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  // The testers' feedback button and its window open over the page and leave everything on it as it was.
  const overThePage = (e: Event) => !!(e.target as Element | null)?.closest?.(".ss-feedback, .ss-feedback-window");
  const onClick = (e: Event) => {
    if (!overThePage(e) && opensHere(e as MouseEvent, win.location)) ask(e);
  };
  const onSubmit = (e: Event) => {
    if (e.target !== own() && !overThePage(e)) ask(e);
  };
  const onUnload = (e: Event) => {
    if (Date.now() - agreedAt <= AGREED_MS) return;
    e.preventDefault();
    // Older browsers ask only for this. None of them shows the words.
    (e as BeforeUnloadEvent).returnValue = LEAVE_WITHOUT_SAVING;
  };
  const onNavigate = (e: Event) => {
    const { navigationType, destination } = e as NavigateEvent;
    // Closing that window is a step back that stays on this very page.
    if (destination?.sameDocument && destination.url === win.location.href) return;
    if (navigationType === "traverse" && e.cancelable) ask(e);
  };
  // On the window and on the way down, so before React and the links hear of it.
  win.addEventListener("click", onClick, { capture: true });
  win.addEventListener("submit", onSubmit, { capture: true });
  win.addEventListener("beforeunload", onUnload);
  win.navigation?.addEventListener("navigate", onNavigate);
  return () => {
    win.removeEventListener("click", onClick, { capture: true });
    win.removeEventListener("submit", onSubmit, { capture: true });
    win.removeEventListener("beforeunload", onUnload);
    win.navigation?.removeEventListener("navigate", onNavigate);
  };
}

/** Asks before leaving while there is something `unsaved` in the form. */
export function useAskBeforeLeaving(unsaved: boolean, own: RefObject<HTMLFormElement | null>) {
  useEffect(() => (unsaved ? askBeforeLeaving(window, () => own.current) : undefined), [unsaved, own]);
}
