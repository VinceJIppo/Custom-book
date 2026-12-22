/**
 * Sign-in remembers where the parent was going. A signed-out visit to a page that needs an account
 * goes to /signin?next=<that page's path and query> (getCurrentUser in lib/auth.ts, which reads the
 * path proxy.ts passes on in NEXT_PATH_HEADER). The sign-in page keeps `next` in its own address and
 * in a hidden field of the email form and the code form, and the emailed link carries it, so after
 * the link or the code the parent lands back on that page (for example an order page that Stripe's
 * checkout returned to in a browser that wasn't signed in). Nothing is stored and no cookie is set.
 *
 * No imports, so proxy.ts can use the header's name without loading the app.
 */

/** The request header proxy.ts sets on every request it lets through: the path and query asked for. */
export const NEXT_PATH_HEADER = "x-storystar-path";

/** The longest `next` kept: an order page with Stripe's session id is well under it. */
export const MAX_NEXT_LENGTH = 512;

const BASE = "http://storystar.invalid";

/** Only the characters of an ordinary path, query and fragment: no spaces, quotes, angle brackets, backslashes or control characters. */
const PLAIN = /^[A-Za-z0-9\-._~/?#&=%+:@!$'()*,;]*$/;

/** Pages that are never a place to come back to after signing in. */
const NEVER = ["/signin", "/api"];

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** A control character (U+0000 to U+001F, or DEL), which no page address of ours has. */
const hasControl = (s: string) => Array.from(s).some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

/**
 * `next` as a path on this site, or null for anything else. Like safeReturnTo (lib/family.ts) but
 * stricter, because it decides where a sign-in lands:
 * - a string of at most MAX_NEXT_LENGTH characters that starts with exactly one "/" ("//host" and
 *   "/\host" lead to another site) and holds only PLAIN characters, so no scheme, host or control
 *   character can be in it;
 * - still on this site once dot segments are resolved ("/..//host" would become "//host");
 * - and once its %-escapes are read, still no leading "//" or "/\", backslash or control character
 *   ("/%2F%2Fhost"), and not the sign-in pages or /api, whatever the letter case.
 * Returns the resolved path, query and fragment.
 */
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_NEXT_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\") || !PLAIN.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || url.pathname.startsWith("//")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (decoded.startsWith("//") || decoded.includes("\\") || hasControl(decoded)) return null;
  const lower = decoded.toLowerCase();
  if (NEVER.some((root) => under(lower, root))) return null;
  const path = url.pathname + url.search + url.hash;
  return path.length <= MAX_NEXT_LENGTH ? path : null;
}

/** `href` with a `next` parameter added when `next` is a safe page other than the home page (where signing in goes anyway). */
export function withNext(href: string, next: unknown): string {
  const path = safeNextPath(next);
  return path && path !== "/" ? `${href}${href.includes("?") ? "&" : "?"}next=${encodeURIComponent(path)}` : href;
}

/** The sign-in page that comes back to `next`: /signin?next=..., or plain /signin. */
export function signInPathFor(next: unknown): string {
  return withNext("/signin", next);
}
