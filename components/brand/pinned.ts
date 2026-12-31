/**
 * Keeps what is pinned to the bottom of the screen there: the bar with "Draw the pictures", Send feedback, the
 * small notes. After the keyboard goes away, iPhones (iOS 26 on, most of all in the Home Screen app) can go on
 * as if it were still there, until the app is closed and opened again (WebKit bug 297779). The part of the page
 * they count as visible (visualViewport) is then a keyboard shorter than the screen, and slides down inside the
 * window before the window follows: whatever is pinned goes up with the page, by as much as a keyboard's height.
 * With nobody typing and the page not zoomed, the visible part should never have slid at all, so everything pinned
 * is moved down by exactly as much as it has (offsetTop; --pin-drop in pinned.css), at once and all the while the
 * page scrolls.
 *
 * It can also be left slid with its full height back. That looks like a page being pulled past its end, so it is
 * believed only once the page is still. The page is then nudged by a pixel too, which can set the iPhone right.
 * Where nothing is wrong this only looks.
 */
const DROP = "--pin-drop";
/** Rounding is less than this. */
const SLACK = 4;
/** Every keyboard is higher than this, and no browser's bar is. */
const KEYBOARD = 120;
/** The page is still when it hasn't moved for this long. */
const STILL_MS = 150;
/** How often a nudge is tried before things are only moved. It starts again with the next field left. */
const NUDGES = 3;

/** Whether the keyboard may really be up: in a field to type in, or in a frame we can't see into. */
const typing = () =>
  !!document.activeElement?.matches(
    "input:not([type=checkbox], [type=radio], [type=file], [type=range], [type=button], [type=submit]), textarea, select, iframe, [contenteditable]",
  );

/** Starts keeping things pinned. Returns what stops it. */
export function keepPinned(): () => void {
  const view = window.visualViewport;
  if (!view) return () => {};
  const root = document.documentElement;
  let drop = 0;
  let loose = false;
  let nudges = 0;
  let touching = false;
  let timer = 0;

  /** A keyboard really up, or a zoomed page, is meant to show only a part, wherever it has slid to. */
  const meant = () => typing() || view.scale > 1.01;
  /** Whether a keyboard nobody is typing on is still counted. */
  const short = () => !meant() && window.innerHeight - view.height > KEYBOARD;
  /** How far above the bottom of the screen the iPhone puts what is pinned there. */
  const gap = () => (meant() || view.offsetTop < SLACK ? 0 : Math.round(view.offsetTop));
  const move = (to: number) => {
    if (to === drop) return;
    drop = to;
    if (to) root.style.setProperty(DROP, `${to}px`);
    else root.style.removeProperty(DROP);
  };
  const nudge = () => {
    nudges += 1;
    const y = window.scrollY;
    window.scrollTo(window.scrollX, y > 0 ? y - 1 : 1);
    requestAnimationFrame(() => window.scrollTo(window.scrollX, y));
  };
  const still = () => {
    // A finger resting on the page may be halfway through a scroll or a zoom. Lifting it looks again.
    if (touching && !loose) return;
    const off = gap();
    move(off);
    loose = off > 0 || short();
    if (!loose) nudges = 0;
    // Never under a finger, or behind an open window, whose page is held where it was.
    else if (off && nudges < NUDGES && !touching && !document.querySelector("dialog[open]")) nudge();
  };
  const changed = () => {
    if (!loose) loose = short();
    if (loose) move(gap());
    clearTimeout(timer);
    timer = window.setTimeout(still, STILL_MS);
  };
  const left = () => {
    nudges = 0;
    changed();
  };
  const touch = (e: TouchEvent) => {
    touching = e.touches.length > 0;
    if (!touching) changed();
  };

  const stop = new AbortController();
  const on = { signal: stop.signal, passive: true };
  view.addEventListener("resize", changed, on);
  view.addEventListener("scroll", changed, on);
  window.addEventListener("scroll", changed, on);
  window.addEventListener("pageshow", changed, on);
  document.addEventListener("visibilitychange", changed, on);
  document.addEventListener("focusin", changed, on);
  document.addEventListener("focusout", left, on);
  for (const type of ["touchstart", "touchend", "touchcancel"] as const) document.addEventListener(type, touch, on);
  changed();
  return () => {
    stop.abort();
    clearTimeout(timer);
    move(0);
  };
}
