/**
 * Plain words for /admin/health: what a browser's report says happened, its likely cause, the
 * device and browser it came from, and whether a start of the website or worker was a deploy or a
 * restart. No database here (lib/siteHealth/reports.ts and boots.ts read the rows).
 * Kinds: "stuck" (the "didn't finish loading" note showed), "retry" (the page reloaded itself) and
 * "error" (the whole page couldn't load: app/global-error.tsx, with the server error's digest in `why`).
 */
import { SLOW_CODE_MS } from "../../components/brand/codeGuard";
import { shortBuild } from "./build";

export type ReportKind = "stuck" | "retry" | "error";
export type ReportWhy = "failed" | "not-running" | "slow";

/** How soon after a start of the website a report counts as caused by it. */
export const RESTART_WINDOW_MS = 3 * 60_000;

const WHY: Record<ReportWhy, string> = {
  failed: "A code file didn't load",
  "not-running": "The code arrived but didn't start",
  slow: `The code was still downloading after ${SLOW_CODE_MS / 1000} seconds`,
};

/** What happened, in plain words. For kind "error", `why` is the server error's digest (empty for an error in the browser). */
export function whatHappened(kind: string, why: string): string {
  if (kind === "retry") return "A code file didn't load, so the page reloaded itself";
  if (kind === "error") return why ? `The page couldn't load (server error ${why})` : "The page couldn't load (an error in the browser)";
  return WHY[why as ReportWhy] ?? "The page's code didn't start";
}

/** "38 seconds", "2 minutes and 30 seconds", "14 minutes" or "3 hours". */
export function shortWait(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 120) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.floor(s / 60);
  if (m < 10 && s % 60) return `${m} minutes and ${s % 60} seconds`;
  if (m < 120) return `${Math.round(s / 60)} minutes`;
  return `${Math.round(s / 3600)} hours`;
}

/**
 * The likely cause of a report, or null when nothing points anywhere (often a slow or patchy
 * connection). A page whose code files belong to another build than the server's was caught in a
 * deploy; a report soon after the website started was caught in its restart (or the deploy's start).
 */
export function likelyCause(r: { createdAt: Date; pageBuild: string | null; serverBuild: string | null }, websiteStarts: Date[]): string | null {
  if (r.pageBuild && r.serverBuild && r.pageBuild !== r.serverBuild) {
    return `During a deploy: the page came from build ${shortBuild(r.pageBuild)} while the server was on ${shortBuild(r.serverBuild)}`;
  }
  const at = r.createdAt.getTime();
  const since = websiteStarts.map((d) => at - d.getTime()).filter((ms) => ms >= 0 && ms <= RESTART_WINDOW_MS);
  if (since.length) return `${shortWait(Math.min(...since))} after the website started`;
  return null;
}

/** The device and browser in short words, like "iPhone Safari", "Android Chrome" or "Windows Edge". */
export function deviceSummary(ua: string): string {
  const device = /iPhone|iPod/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /CrOS/.test(ua)
          ? "Chromebook"
          : /Macintosh|Mac OS X/.test(ua)
            ? "Mac"
            : /Windows/.test(ua)
              ? "Windows"
              : /Linux/.test(ua)
                ? "Linux"
                : "";
  const apple = device === "iPhone" || device === "iPad";
  // Apps that open links in their own browser come first: they name Safari or Chrome too.
  const browser = /FBAN|FBAV|FB_IAB/.test(ua)
    ? "Facebook app"
    : /Instagram/.test(ua)
      ? "Instagram app"
      : /GSA\//.test(ua)
        ? "Google app"
        : /EdgiOS|EdgA\/|Edg\//.test(ua)
          ? "Edge"
          : /SamsungBrowser/.test(ua)
            ? "Samsung Internet"
            : /OPR\/|OPiOS|Opera/.test(ua)
              ? "Opera"
              : /FxiOS|Firefox\//.test(ua)
                ? "Firefox"
                : /CriOS|Chrome\/|Chromium/.test(ua)
                  ? "Chrome"
                  : /Safari\//.test(ua) || apple
                    ? "Safari"
                    : "";
  return [device, browser].filter(Boolean).join(" ") || "Unknown browser";
}

/**
 * How many pages healed themselves: reloads ("retry") with no note ("stuck") from the same tab
 * after. Both carry the tab's retry marker (components/brand/codeGuard.ts), which the reload sets
 * and which is cleared once the code runs, so a note with the same tab means that reload didn't
 * help. Other visitors on the same page with the same browser never count. A reload without a tab
 * can't be matched, so it counts as healed.
 */
export function healedCount(reports: Array<{ kind: string; tab: string | null }>): number {
  const notes = new Set(reports.filter((r) => r.kind === "stuck" && r.tab).map((r) => r.tab));
  return reports.filter((r) => r.kind === "retry" && !(r.tab && notes.has(r.tab))).length;
}

export type BootLabel = "Deploy" | "Restart";

/** A start is a Deploy when it is the first start of that build for its process, a Restart otherwise. */
export function bootLabel(startedAt: Date, firstStartOfBuild: Date | undefined): BootLabel {
  return !firstStartOfBuild || startedAt.getTime() <= firstStartOfBuild.getTime() ? "Deploy" : "Restart";
}
