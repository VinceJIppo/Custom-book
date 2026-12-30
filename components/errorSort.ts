import { unstable_isUnrecognizedActionError } from "next/navigation";

/**
 * A form on a page opened before StoryStar was redeployed points at the old server code, so the
 * new server can't find it. Nothing is wrong with the person's data; reloading the page fixes it.
 */
export function isStalePage(error: unknown) {
  if (unstable_isUnrecognizedActionError(error)) return true;
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "UnrecognizedActionError" || /Server Action .* was not found on the server/.test(e?.message ?? "");
}

/** The phone lost its connection before the request went out or while it was on its way. */
export function isConnectionError(error: unknown) {
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "TypeError" && /load failed|failed to fetch|networkerror|network connection was lost|fetch failed/i.test(e?.message ?? "");
}

/**
 * The request went out but its answer never came as one: what Next.js says when a proxy (Cloudflare,
 * Render) answered in the server's place, usually because the server took too long or was
 * restarting. The work it asked for may still finish on the server, so the parent checks first.
 */
export function isNoAnswer(error: unknown) {
  return (error as { message?: string } | null)?.message === "An unexpected response was received from the server.";
}
