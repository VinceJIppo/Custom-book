/**
 * The last pages a tester opened and any errors there, kept in this tab and sent only with their feedback,
 * so whoever reads it can see how they got there. Nothing is kept for anyone else: the Send feedback button
 * starts it (followTrail), and only testers have one.
 */
import { caughtError } from "@/components/brand/codeReport";
import { keptPath, TRAIL_MAX, type TrailStep } from "@/lib/feedback/rules";

const KEY = "ss-feedback-trail";
let following = false;
const atSignOut = new Set<() => void>();

const read = (): TrailStep[] => {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(kept) ? (kept as TrailStep[]) : [];
  } catch {
    return [];
  }
};
const add = (step: Omit<TrailStep, "at">) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify([...read(), { at: new Date().toISOString(), ...step }].slice(-TRAIL_MAX)));
  } catch {
    // Storage is off or full: the feedback goes without it.
  }
};

/** An error on the page, in short words with no names in them (caughtError). */
export function noteError(err: unknown) {
  if (!following) return;
  const digest = (err as { digest?: unknown } | null | undefined)?.digest;
  const caught = caughtError(err);
  const error = typeof digest === "string" || typeof digest === "number" ? `Server error ${digest}` : [caught?.what, caught?.at].filter(Boolean).join(" at ");
  if (error && read().at(-1)?.error !== error) add({ error });
}

/** Something else this tab remembers of a tester, to forget with the rest when they sign out. */
export const whenSignedOut = (forget: () => void) => atSignOut.add(forget);

/** Starts noting errors on every page of this tab. Returns how to stop, which is when they sign out: whoever is next in this tab doesn't send what they did. */
export function followTrail() {
  following = true;
  const failed = (e: ErrorEvent) => noteError(e.error ?? e.message);
  const refused = (e: PromiseRejectionEvent) => noteError(e.reason);
  window.addEventListener("error", failed);
  window.addEventListener("unhandledrejection", refused);
  return () => {
    window.removeEventListener("error", failed);
    window.removeEventListener("unhandledrejection", refused);
    following = false;
    // React may take the button away and put it straight back.
    setTimeout(() => {
      if (following) return;
      atSignOut.forEach((forget) => forget());
      try {
        sessionStorage.removeItem(KEY);
      } catch {
        // Storage is off: nothing was kept.
      }
    });
  };
}

export function notePage(address: string) {
  const path = keptPath(address);
  if (path && read().findLast((s) => s.path)?.path !== path) add({ path });
}

/** Adds what a form can fill in by itself to what it sends: the trail, the size of the window and how the site looks. */
export function fillIn(fd: FormData) {
  fd.set("trail", JSON.stringify(read()));
  const root = document.documentElement;
  fd.set("screen", `${window.innerWidth}x${window.innerHeight}${root.hasAttribute("data-app") ? " app" : ""}${root.dataset.theme === "bedtime" ? " bedtime" : ""}`);
}
