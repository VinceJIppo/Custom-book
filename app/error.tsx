"use client";

import { useEffect } from "react";
import Link from "next/link";
import { unstable_isUnrecognizedActionError, usePathname } from "next/navigation";
import { Star } from "@/components/brand/Star";
import { pageBuild, reportErrorOnce } from "@/components/clientReport";
import { caughtError } from "@/components/brand/codeReport";
import { hideGiftKey } from "@/lib/books/giftLink";

/**
 * A form on a page opened before StoryStar was redeployed points at the old server code, so the
 * new server can't find it. Nothing is wrong with the person's data; reloading the page fixes it.
 */
function isStalePage(error: unknown) {
  if (unstable_isUnrecognizedActionError(error)) return true;
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "UnrecognizedActionError" || /Server Action .* was not found on the server/.test(e?.message ?? "");
}

/** The phone lost its connection before the request went out or while it was on its way. */
function isConnectionError(error: unknown) {
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "TypeError" && /load failed|failed to fetch|networkerror|network connection was lost|fetch failed/i.test(e?.message ?? "");
}

/**
 * The request went out but its answer never came as one: what Next.js says when a proxy (Cloudflare,
 * Render) answered in the server's place, usually because the server took too long or was
 * restarting. The work it asked for may still finish on the server, so the parent checks first.
 */
function isNoAnswer(error: unknown) {
  return (error as { message?: string } | null)?.message === "An unexpected response was received from the server.";
}

/**
 * Friendly page for unexpected errors. The technical details stay in the server log (matched by the
 * reference). Once shown, a small report goes to /api/client-report: kind "page-error" with which
 * of these it was, the digest, the path and the page's build (and for an error in the browser what it
 * said, cleaned as in components/brand/codeReport.ts), so /admin/health counts these too.
 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  const stale = isStalePage(error);
  const noAnswer = !stale && isNoAnswer(error);
  const offline = !stale && !noAnswer && isConnectionError(error);
  const path = usePathname();
  const contact = `/contact?${new URLSearchParams({ topic: "other", ...(digest ? { ref: digest } : {}), ...(path ? { from: hideGiftKey(path) } : {}) }).toString()}#help`;
  const sort = stale ? "stale" : noAnswer ? "no-answer" : offline ? "offline" : "error";
  useEffect(() => {
    reportErrorOnce(error, () => ({ kind: "page-error", sort, digest: (digest ?? "").slice(0, 64), path: location.pathname.slice(0, 200), pageBuild: pageBuild(), error: caughtError(error) }));
  }, [error, digest, sort]);
  return (
    <div className="ss-card mx-auto w-full max-w-md space-y-4 p-6 text-center sm:p-8" data-testid={stale ? "error-stale-page" : noAnswer ? "error-no-answer" : offline ? "error-connection" : "error-page"}>
      <div className="flex items-end justify-center gap-2" aria-hidden="true">
        <Star className="h-4 w-4 rotate-[-18deg] text-delft" />
        <Star className="h-7 w-7 rotate-[8deg] text-buttercup" />
        <Star className="h-4 w-4 rotate-[24deg] text-persimmon" />
      </div>
      {noAnswer ? (
        <>
          <h1 className="heading">We didn&apos;t get an answer in time</h1>
          <p className="text-ink-muted">It may still finish. Reload to check before trying again. Your books and photos are safe.</p>
        </>
      ) : offline ? (
        <>
          <h1 className="heading">We couldn&apos;t reach StoryStar</h1>
          <p className="text-ink-muted">The connection dropped before we could answer, so nothing changed. Check your signal and try again. Your books and photos are safe.</p>
        </>
      ) : stale ? (
        <>
          <h1 className="heading">StoryStar was just updated</h1>
          <p className="text-ink-muted">We made an update while this page was open, so it needs a fresh start. Reload the page and try again. Your books and photos are safe.</p>
        </>
      ) : (
        <>
          <p className="font-display text-4xl text-delft">Oops!</p>
          <h1 className="heading">Something went wrong on our side</h1>
          <p className="text-ink-muted">Your books and photos are safe. Please try again; if it keeps happening, wait a few minutes.</p>
        </>
      )}
      <div className="flex flex-wrap justify-center gap-3">
        {/* Without an answer the page is fetched again (retry) before trying anything: it shows whether the work went through. */}
        <button onClick={() => (stale ? window.location.reload() : retry())} className="ss-btn ss-btn--primary">
          {stale || noAnswer ? "Reload page" : "Try again"}
        </button>
        <Link href="/" className="ss-btn ss-btn--secondary">
          Go to my books
        </Link>
      </div>
      {digest && <p className="break-words text-xs text-ink-muted">Reference: {digest}</p>}
      {!stale && !offline && !noAnswer && (
        <p className="body-s text-ink-muted">
          Still stuck?{" "}
          <Link href={contact} className="ss-link" data-testid="error-contact">
            Tell us what happened
          </Link>
          {digest ? ", and we'll see the reference." : "."}
        </p>
      )}
    </div>
  );
}
