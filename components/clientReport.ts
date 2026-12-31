import { noteError } from "@/components/feedback/trail";

/**
 * Small reports from the browser to /api/client-report, counted on /admin/health: an error page
 * shown (app/error.tsx, app/global-error.tsx) and a page whose checks for news kept failing
 * (components/BookLive.tsx, components/AutoRefresh.tsx). Never a name or page content.
 */

/** The build the page's code files belong to (their ?dpl= value, as components/brand/codeGuard.ts reads it), or "". */
export function pageBuild(): string {
  for (const s of Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]"))) {
    const m = /[?&]dpl=([A-Za-z0-9]{1,64})(?:&|$)/.exec(s.src);
    if (m && /\/_next\/static\//.test(s.src)) return m[1];
  }
  return "";
}

/** Sends a report without holding up the page (it also goes out while the page is closing); nothing when the browser can't. */
export function sendClientReport(report: Record<string, unknown>): void {
  try {
    const body = JSON.stringify(report);
    if (navigator.sendBeacon?.("/api/client-report", new Blob([body], { type: "application/json" }))) return;
    void fetch("/api/client-report", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => undefined);
  } catch {}
}

/** Errors this tab already reported, so drawing an error page again never sends one twice. */
const reported = new WeakSet<object>();

/**
 * Reports an error page once per error (app/error.tsx, app/global-error.tsx): `report` is built only
 * the first time, and a non-object error (a thrown string) is reported each time it is shown. False
 * when this error was already reported.
 */
export function reportErrorOnce(error: unknown, report: () => Record<string, unknown>): boolean {
  if (error && typeof error === "object") {
    if (reported.has(error)) return false;
    reported.add(error);
  }
  noteError(error);
  try {
    sendClientReport(report());
  } catch {}
  return true;
}

/** How many asks in a row may fail before the page reports it, once per run of failures. */
export const REPORT_AFTER_FAILURES = 3;

/**
 * A page's checks for news failed REPORT_AFTER_FAILURES times in a row: "progress" (a book being
 * made) or "refresh" (a page waiting for its background work). `why` is the last failure: timeout,
 * network, http-503 and the like.
 */
export function reportAsksFailing(what: "progress" | "refresh", why: string): void {
  // A report never gets in the way of the checks themselves.
  try {
    const conn = (navigator as Navigator & { connection?: { effectiveType?: unknown } }).connection?.effectiveType;
    sendClientReport({
      kind: "poll",
      what,
      why: why.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 20) || "failed",
      asks: REPORT_AFTER_FAILURES,
      path: location.pathname.slice(0, 200),
      pageBuild: pageBuild(),
      ...(typeof conn === "string" ? { conn: conn.slice(0, 20) } : {}),
      ua: navigator.userAgent.slice(0, 250),
    });
  } catch {}
}

/** Why an ask failed, in one short word for a report. */
export function failureWord(err: unknown, timedOut: boolean): string {
  if (timedOut) return "timeout";
  if (err instanceof TypeError) return "network";
  const m = err instanceof Error ? /^http-\d{3}$/.exec(err.message) : null;
  return m ? m[0] : "failed";
}
