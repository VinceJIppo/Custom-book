/**
 * Lets the open feedback window (FeedbackButton.tsx) hear of a step back in the browser's history before the
 * page's router does, and keep it from the router: a step back calls off whatever the router is waiting for,
 * such as the move to the payment page.
 *
 * Browsers tell the window's listeners in the order they were added, and Chrome does so for "capture" ones
 * too. So ours is added by an inline <head> script (app/layout.tsx), before any of the page's code. The button's
 * own code would be too late: someone who signs in or saves a test coupon gets it long after the router started.
 * A page Next.js draws in the browser (one that wasn't found, or went wrong) never runs a <head> script, so there
 * this file adds the listener as it loads.
 */
export const STEP_BACK_KEY = "__ssStepBack";
export const STEP_BACK_SCRIPT = `window["${STEP_BACK_KEY}"]=null;window.addEventListener("popstate",function(e){var f=window["${STEP_BACK_KEY}"];if(f)f(e)});`;

type Tell = ((e: PopStateEvent) => void) | null;
const held = () => window as unknown as Record<string, Tell | undefined>;
if (typeof window !== "undefined" && held()[STEP_BACK_KEY] === undefined) {
  held()[STEP_BACK_KEY] = null;
  window.addEventListener("popstate", (e) => held()[STEP_BACK_KEY]?.(e));
}

/** What the open window does with a step back, or null once it is closed. */
export function onStepBack(tell: Tell) {
  held()[STEP_BACK_KEY] = tell;
}
