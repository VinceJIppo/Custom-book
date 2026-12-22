"use client";

import "./globals.css";
import { useEffect } from "react";
import { Star, StarSymbol } from "@/components/brand/Star";
import { preferredTheme, THEME_SCRIPT } from "@/components/brand/theme";
import { pageBuild, reportErrorOnce } from "@/components/clientReport";
import { CODE_ERRORS_KEY } from "@/components/brand/codeKeys";
import { caughtError, type CaughtError } from "@/components/brand/codeReport";

/**
 * Shown in place of the whole page when even the root layout (header and footer) couldn't be built,
 * instead of Next.js's bare "This page couldn't load". It replaces app/layout.tsx, so it brings its
 * own <html> and <body>, the brand styles (globals.css, which loads the tokens and fonts) and the
 * theme script. A server error carries a digest, the number Next.js writes next to the real error
 * in the server log. Once shown, a small report goes to /api/client-report: kind "error" with the
 * digest, the path and the page's build (and for an error in the browser what it said, cleaned as in
 * components/brand/codeReport.ts), nothing else, so /admin/health counts these too.
 */
export default function GlobalError({ error, reset, retry }: { error: unknown; reset?: () => void; retry?: () => void }) {
  const digest = error && typeof error === "object" && "digest" in error && typeof error.digest === "string" ? error.digest : "";
  // React redraws <html> without the theme the head script set: set the same choice again.
  useEffect(() => {
    try {
      const root = document.documentElement;
      if (!root.hasAttribute("data-theme")) root.setAttribute("data-theme", preferredTheme());
    } catch {}
  }, []);
  useEffect(() => {
    reportErrorOnce(error, () => {
      const caught = caughtError(error);
      // The page's guard (components/brand/codeGuard.ts) may still report what became of the page: give it the reason.
      if (caught) (window as unknown as Record<string, CaughtError[] | undefined>)[CODE_ERRORS_KEY]?.unshift(caught);
      return { kind: "error", digest: digest.slice(0, 64), path: location.pathname.slice(0, 200), pageBuild: pageBuild(), error: caught };
    });
  }, [error, digest]);
  // retry (Next.js 16) fetches the page again before drawing it; reset only draws it again.
  const tryAgain = retry ?? reset;
  return (
    // data-theme is set by the script before first paint, as in app/layout.tsx.
    <html lang="en" suppressHydrationWarning>
      <head>
        <title>StoryStar</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* As in app/layout.tsx: the reference below is a long number, and not a phone number. */}
        <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="flex min-h-screen flex-col bg-paper font-sans text-ink antialiased">
        <StarSymbol />
        <main className="mx-auto flex w-full max-w-6xl flex-1 items-center px-5 py-8 sm:px-10 sm:py-12">
          <div className="ss-card mx-auto w-full max-w-md space-y-4 p-6 text-center sm:p-8" data-testid="global-error">
            <div className="flex items-end justify-center gap-2" aria-hidden="true">
              <Star className="h-4 w-4 rotate-[-18deg] text-delft" />
              <Star className="h-7 w-7 rotate-[8deg] text-buttercup" />
              <Star className="h-4 w-4 rotate-[24deg] text-persimmon" />
            </div>
            <h1 className="heading">This page couldn&apos;t load</h1>
            <p className="text-ink-muted">
              {digest ? "Something went wrong on our side." : "Something went wrong while showing it."} Your books and photos are safe. Please try again; if it keeps happening, wait a few minutes.
            </p>
            <div className="flex flex-col items-center gap-3">
              <button type="button" onClick={() => (tryAgain ? tryAgain() : window.location.reload())} className="ss-btn ss-btn--primary" data-testid="global-error-retry">
                Try again
              </button>
              {/* A plain link on purpose: the home page loads afresh, whatever state the app's router is in. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/" className="ss-link body-s inline-flex min-h-11 items-center">
                Go to the home page
              </a>
            </div>
            {digest && <p className="break-words text-xs text-ink-muted">Reference: {digest}</p>}
          </div>
        </main>
      </body>
    </html>
  );
}
