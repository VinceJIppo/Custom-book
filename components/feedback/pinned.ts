/**
 * Keeps the Send feedback button in the corner of what is really on the screen. After the keyboard goes away,
 * iPhones (iOS 26 on, most of all in the Home Screen app) can go on treating the page as if it were still
 * there: whatever is fixed to the window is put up to a keyboard's height too high and moves along with the page,
 * until the app is closed and opened again (WebKit bug 297779). So when the page is still and its fixed things
 * are above the bottom of the screen, they are moved down by the difference (--feedback-drop in feedback.css),
 * which is followed while the page scrolls. The page is also nudged by a pixel, which can set the iPhone right.
 * Where nothing is wrong this only looks, once after each scroll.
 */
const DROP = "--feedback-drop";
/** Rounding, and a page being zoomed, are less than this. */
const SLACK = 4;
/** The page is still when it hasn't moved for this long. */
const STILL_MS = 150;
/** How often a nudge is tried before the button is only moved. It starts again with the next field left. */
const NUDGES = 3;

const typing = () => !!document.activeElement?.matches("input, textarea, select, [contenteditable]");

/** Starts keeping `button` in its corner. Returns what stops it. */
export function keepPinned(button: HTMLElement): () => void {
  const view = window.visualViewport;
  if (!view) return () => {};
  const root = document.documentElement;
  let drop = 0;
  let loose = false;
  let nudges = 0;
  let touching = false;
  let timer = 0;

  /** How far above the bottom of the screen the iPhone puts what is fixed to the bottom of the window. */
  const gap = () => {
    const box = button.getBoundingClientRect();
    if (!box.height) return 0;
    const bottom = box.bottom - drop + parseFloat(getComputedStyle(button).bottom);
    // Never more than what was left over: a browser's bar sliding away also makes the window taller for a moment.
    return Math.max(0, Math.round(Math.min(view.offsetTop, view.offsetTop + view.height - bottom)));
  };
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
    loose = off > SLACK;
    move(loose ? off : 0);
    if (!loose) nudges = 0;
    // Never under a finger, while the keyboard may be up, or behind an open window, whose page is held where it was.
    else if (nudges < NUDGES && !touching && !typing() && !document.querySelector("dialog[open]")) nudge();
  };
  const look = () => {
    if (loose) move(gap());
    clearTimeout(timer);
    timer = window.setTimeout(still, STILL_MS);
  };
  const left = () => {
    nudges = 0;
    look();
  };
  const touch = (e: TouchEvent) => {
    touching = e.touches.length > 0;
    if (!touching) look();
  };

  const stop = new AbortController();
  const on = { signal: stop.signal, passive: true };
  view.addEventListener("resize", look, on);
  view.addEventListener("scroll", look, on);
  window.addEventListener("scroll", look, on);
  window.addEventListener("pageshow", look, on);
  document.addEventListener("visibilitychange", look, on);
  document.addEventListener("focusout", left, on);
  for (const type of ["touchstart", "touchend", "touchcancel"] as const) document.addEventListener(type, touch, on);
  look();
  return () => {
    stop.abort();
    clearTimeout(timer);
    move(0);
  };
}
