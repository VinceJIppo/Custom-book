"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

/** True for a message that asks for the page to be reloaded ("Please reload the page to start again."). */
export function asksForReload(text: string | null | undefined): boolean {
  return /\breload\b/i.test(text ?? "");
}

/**
 * The small "Refresh" button beside a message that asks for a fresh page: StoryStar on a phone's home
 * screen has no reload button or address bar of its own. `how`:
 * - "data" (the default) asks the server for this page again and keeps what is on the screen
 *   (router.refresh), for news the server has, like a drawing that has finished;
 * - "page" loads the whole page again (location.reload), for a page whose own state is out of date,
 *   like a photo sort that has ended.
 * Secondary style, so it is never the page's one persimmon button.
 */
export function RefreshButton({ how = "data", className = "", testId = "refresh" }: { how?: "data" | "page"; className?: string; testId?: string }) {
  const look = `ss-btn ss-btn--secondary ss-btn--sm ${className}`.trim();
  return how === "page" ? <ReloadPage className={look} testId={testId} /> : <RefreshData className={look} testId={testId} />;
}

/** The whole page again. No router needed, so it also renders on its own (in tests). */
function ReloadPage({ className, testId }: { className: string; testId: string }) {
  return (
    <button type="button" onClick={() => window.location.reload()} className={className} data-testid={testId}>
      Refresh
    </button>
  );
}

/** This page's server parts again, keeping what is on the screen. */
function RefreshData({ className, testId }: { className: string; testId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button type="button" disabled={pending} onClick={() => startTransition(() => router.refresh())} className={className} data-testid={testId}>
      {pending ? "Refreshing..." : "Refresh"}
    </button>
  );
}
