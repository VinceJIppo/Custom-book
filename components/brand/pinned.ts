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
 *
 * Nothing pinned moves while it is being tapped: a tap outside a field leaves the field before it is counted, so a
 * button that moved down then would never be pressed.
 */
const DROP = "--pin-drop";
/** Rounding is less than this. */
const SLACK = 4;
/** Every keyboard is higher than this, and no browser's bar is. */
const KEYBOARD = 120;
/** The page is still when it hasn't moved for this long. */
const STILL_MS = 150;
/** A keyboard has gone away this long after its field was left. */
const CLOSED_MS = 450;
/** How often a nudge is tried before things are only moved. It starts again with the next field left. */
const NUDGES = 3;

/** What a keyboard may come up for: a field to type in, or a frame we can't see into. A list to choose from has none. */
const KEYS = "input:not([type=checkbox], [type=radio], [type=file], [type=range], [type=button], [type=submit]), textarea, iframe, [contenteditable]";
const typing = () => !!document.activeElement?.matches(KEYS);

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
  /** Until when a keyboard may still be closing, so the iPhone may rightly count it. */
  let closing = 0;

  /** A zoomed page is meant to show only a part, wherever it has slid to. */
  const zoomed = () => view.scale > 1.01;
  /** Whether a keyboard nobody is typing on is still counted. */
  const short = () => !zoomed() && window.innerHeight - view.height > KEYBOARD;
  /** How far above the bottom of the screen the iPhone puts what is pinned there. */
  const gap = () => (zoomed() || view.offsetTop < SLACK ? 0 : Math.round(view.offsetTop));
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
  const look = (ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(still, Math.max(ms, closing - performance.now()));
  };
  /** While someone types, where the iPhone puts things is right. */
  const wait = () => {
    loose = false;
    nudges = 0;
    move(0);
    // Their field can go away with the keyboard up (its note was sent), and then nothing says so.
    look(CLOSED_MS);
  };
  const still = () => {
    if (typing()) return wait();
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
    if (typing()) return wait();
    if (!loose && performance.now() >= closing) loose = short();
    if (loose) move(gap());
    look(STILL_MS);
  };
  const entered = () => (typing() ? wait() : look(STILL_MS));
  const left = (e: FocusEvent) => {
    if ((e.target as Element).matches(KEYS)) closing = performance.now() + CLOSED_MS;
    look(STILL_MS);
  };
  const touch = (e: TouchEvent) => {
    touching = e.touches.length > 0;
    if (!touching) look(STILL_MS);
  };

  const stop = new AbortController();
  const on = { signal: stop.signal, passive: true };
  view.addEventListener("resize", changed, on);
  view.addEventListener("scroll", changed, on);
  window.addEventListener("scroll", changed, on);
  window.addEventListener("pageshow", changed, on);
  document.addEventListener("visibilitychange", changed, on);
  document.addEventListener("focusin", entered, on);
  document.addEventListener("focusout", left, on);
  for (const type of ["touchstart", "touchend", "touchcancel"] as const) document.addEventListener(type, touch, on);
  changed();
  return () => {
    stop.abort();
    clearTimeout(timer);
    move(0);
  };
}
