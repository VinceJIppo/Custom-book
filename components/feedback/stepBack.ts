/**
 * Lets the open feedback window (FeedbackButton.tsx) hear of a step back in the browser's history before the
 * page's router does, and keep it from the router: a step back calls off whatever the router is waiting for,
 * such as the move to the payment page.
 *
 * Browsers tell the window's listeners in the order they were added, and Chrome does so for "capture" ones
 * too. So ours is added by an inline <head> script (app/layout.tsx), before any of the page's code. The button's
 * own code would be too late: someone who signs in or saves a test coupon gets it long after the router started.
 */
export const STEP_BACK_KEY = "__ssStepBack";
export const STEP_BACK_SCRIPT = `window.addEventListener("popstate",function(e){var f=window["${STEP_BACK_KEY}"];if(f)f(e)});`;

/** What the open window does with a step back, or null once it is closed. */
export function onStepBack(tell: ((e: PopStateEvent) => void) | null) {
  (window as unknown as Record<string, unknown>)[STEP_BACK_KEY] = tell;
}
