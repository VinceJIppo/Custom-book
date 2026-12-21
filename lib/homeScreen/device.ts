/**
 * Which steps the help page (/home-screen) opens for a visitor. Plain code with no server settings,
 * so the page (from the request's browser name) and the browser (after load) share it.
 */

/** The help page's address, linked from the footer, the account page, the book page and the first "Your book is ready" email. */
export const HOME_SCREEN_PATH = "/home-screen";

/** The page's three sets of steps. "iphone" covers iPad too. */
export type HomeScreenDevice = "iphone" | "android" | "computer";
export const HOME_SCREEN_DEVICES: readonly HomeScreenDevice[] = ["iphone", "android", "computer"];

/**
 * The visitor's device from the browser's name (its user agent) and, in the browser, how many
 * touch points the screen has. iPad's Safari names itself as a Mac, so a "Mac" with a touch screen
 * is an iPad. The server can't see the touch screen (`touchPoints` null), so for a Mac it answers
 * null (don't know yet) and the browser decides after load. Null for an empty name too.
 */
export function deviceFrom(userAgent: string, touchPoints: number | null): HomeScreenDevice | null {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "iphone";
  if (/Android/i.test(userAgent)) return "android";
  if (/Macintosh|Mac OS X/i.test(userAgent)) {
    if (touchPoints === null) return null;
    return touchPoints > 1 ? "iphone" : "computer";
  }
  if (/Windows|CrOS|X11|Linux/i.test(userAgent)) return "computer";
  return null;
}
