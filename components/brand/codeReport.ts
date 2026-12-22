/**
 * The part of a "page's code didn't start" report that helps to find the cause: what the page's guard
 * (components/brand/codeGuard.ts) caught and saw. app/api/client-report cleans it with tidyError, logs it
 * and keeps it with the report; app/admin/health/page.tsx shows it in plain words. No page content and
 * nothing about a person: error messages lose email addresses, quoted text and everything after a "?"
 * in an address, and end after 120 characters, in the browser and again on the server.
 */

/** A JavaScript error or a failed promise: what it said, and where (code file, line and column, or ""). */
export type CaughtError = { what: string; at: string };

export type CodeDetails = {
  errors: CaughtError[];
  /** Short words for what the page looked like, see markWords. */
  marks: string[];
  /** The builds of the page and of the server that took the report, or "". */
  pageBuild: string;
  serverBuild: string;
};

export const MAX_ERROR_CHARS = 120;

/**
 * The same clean-up as the guard's own (its tidy function), for whatever a browser may send. Quoted text
 * goes from the first double quote to the last, since what is quoted can hold quotes itself (Chrome quotes
 * the JSON it couldn't read, names and all), or to the end when the last quote was never closed.
 */
export function tidyError(text: string, max = MAX_ERROR_CHARS): string {
  return text
    .replace(/[^\s@"'()<>]+@[^\s@"'()<>]+/g, "[email]")
    .replace(/^([^"]*)"(?:[^"]*"[^"]*")*[^"]*$/, "$1[text]")
    .replace(/"[^]*"/, "[text]")
    .replace(/\?[^\s'()]+/g, "")
    .replace(/\\/g, "/")
    .replace(/[^ -~]/g, " ")
    .slice(0, max);
}

/** An error React handed to an error page, as the guard would have noted it. Undefined for one from the server: its digest names it in the server's log. */
export function caughtError(error: unknown): CaughtError | undefined {
  const e = error as { name?: unknown; message?: unknown; stack?: unknown; digest?: unknown } | null | undefined;
  if (e && typeof e === "object" && e.digest) return undefined;
  const what = e && typeof e === "object" && e.message ? `${String(e.name || "Error")}: ${String(e.message)}` : String(error);
  const at = /https?:[^\s()]*?([^\s()/?#]*)(?:[?#][^\s():]*)?:(\d+):(\d+)/.exec(e && typeof e === "object" ? String(e.stack ?? "") : "");
  return { what: tidyError(what), at: at ? tidyError(`${at[1] || "page"}:${at[2]}:${at[3]}`, 60) : "" };
}

/** An error in one line: "TypeError: x is undefined (3pgigcbl50bqy.js:1:2345)". */
export const errorLine = (e: CaughtError) => (e.at ? `${e.what} (${e.at})` : e.what);

const PREFIX = "details:";

/**
 * A report's row has no column for the details, so they go in front of its list of code files that
 * failed, as one entry (as the error page reports keep their few words in `why`, lib/siteHealth/reports.ts).
 * unpackDetails takes the two apart again.
 */
export function packDetails(d: CodeDetails, failed: string[]): string[] {
  return d.errors.length || d.marks.length ? [PREFIX + JSON.stringify(d), ...failed.slice(0, 9)] : failed;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** A row's details (null for a report without them) and its code files that failed. */
export function unpackDetails(failed: string[]): { details: CodeDetails | null; files: string[] } {
  const packed = failed.find((f) => f.startsWith(PREFIX));
  const files = failed.filter((f) => !f.startsWith(PREFIX));
  if (!packed) return { details: null, files };
  try {
    const d = JSON.parse(packed.slice(PREFIX.length)) as Partial<Record<keyof CodeDetails, unknown>>;
    const errors = (Array.isArray(d.errors) ? d.errors : []).map((e: { what?: unknown; at?: unknown } | null) => ({ what: String(e?.what ?? ""), at: String(e?.at ?? "") }));
    return { details: { errors, marks: strings(d.marks), pageBuild: String(d.pageBuild ?? ""), serverBuild: String(d.serverBuild ?? "") }, files };
  } catch {
    return { details: null, files };
  }
}

const WORDS: Record<string, string> = {
  "start:none": "None of the page's code had started",
  "start:next": "The start-up code ran, but React never started",
  "start:react": "React started, but never took over the page",
  "start:drawn": "React had taken over the page",
  "next-error": "Next.js's own error page was showing",
  "global-error": "Our \"This page couldn't load\" page was showing",
  "error-page": "The error page inside the site was showing",
  "ran-before": "The page's code had run, and then something replaced the page",
  "no-theme": "The page had lost its theme mark, so something redrew or replaced it",
  "no-lang": "The page had lost its language mark, so something replaced it",
  "cf:email": "Cloudflare had hidden email addresses in the page",
  "cf:rocket": "Cloudflare's Rocket Loader had changed the page's scripts",
};

/** One mark in plain words. A word this version doesn't know (from a page of another build) is shown as it came. */
export function markWords(mark: string): string {
  if (WORDS[mark]) return WORDS[mark];
  const [name, a = "", b = ""] = mark.split(":");
  if (name === "page-data") return a === "0" ? "None of the page's data had arrived" : `The page's data came in ${a} part${a === "1" ? "" : "s"}`;
  if (name === "cf" && a === "script") return `Cloudflare had added a script (${b})`;
  if (name === "mixed") return `The page's data asks for ${a} code file${a === "1" ? "" : "s"} by another address than the page loaded ${a === "1" ? "it" : "them"} from (${b})`;
  return mark;
}

/** The cause, when the marks alone name it. */
export function markCause(marks: string[]): string | null {
  if (marks.some((m) => m.startsWith("mixed:"))) return "The build and the server disagree about this deploy's id, so the page waits for code it already has. Check that the Dockerfile still passes RENDER_GIT_COMMIT to the build";
  if (marks.some((m) => m === "next-error" || m === "global-error" || m === "error-page")) return "A JavaScript error on the page";
  return null;
}
