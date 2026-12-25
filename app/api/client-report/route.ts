import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { errorMessage, log } from "@/lib/log";
import { getOptionalUser } from "@/lib/auth";
import { hideGiftKey } from "@/lib/books/giftLink";
import { serverBuild } from "@/lib/siteHealth/build";
import { saveClientReportSoon } from "@/lib/siteHealth/reports";
import { errorLine, packDetails, tidyError } from "@/components/brand/codeReport";

/** An error in the browser: what it said and where (components/brand/codeReport.ts), cleaned again here. */
const CAUGHT = z.object({ what: z.string().max(500), at: z.string().max(100) });
const caught = (e: z.infer<typeof CAUGHT>) => ({ what: tidyError(e.what), at: tidyError(e.at, 60) });

/**
 * Where a browser reports that a page's code didn't start (components/brand/codeGuard.ts): still
 * downloading, a file that failed, or files that arrived but never ran. Also when a page reloads
 * itself after a code file failed (kind "retry"), when the whole page couldn't load and showed
 * app/global-error.tsx instead (kind "error": only the error's digest, the path and the page's
 * build, see ErrorReport), when a page showed app/error.tsx (kind "page-error", see
 * PageErrorReport) and when a page's checks for news failed several times in a row (kind "poll",
 * see PollReport). Each report goes to the server log first, and is saved for /admin/health once
 * the answer has gone out (a busy database never holds up the browser), with the build of the
 * page's code files and of this server, so a deploy switchover, a restart of the website and a
 * slow connection can be told apart. No names or page content: the path, timings, short code file
 * names, the first JavaScript errors and what the page looked like (components/brand/codeReport.ts), the
 * browser and (when signed in, for the code reports) the account.
 * Open to every visitor (signed-out pages have the guard too), so it takes small bodies and at most
 * 30 a minute, plus one note from each tab whose reload it took just before (see `retried`).
 */
const Report = z.object({
  // "code-stuck" is what pages built before "retry" existed still send: the same as "stuck".
  kind: z.enum(["stuck", "retry", "code-stuck"]).default("stuck"),
  why: z.enum(["slow", "failed", "not-running"]),
  path: z.string().max(200),
  ms: z.number().int().min(0).max(86_400_000),
  hiddenMs: z.number().int().min(0).max(86_400_000),
  readyState: z.string().max(20),
  pending: z.array(z.string().max(120)).max(10),
  failed: z.array(z.string().max(120)).max(10),
  nav: z.string().max(30).optional(),
  conn: z.string().max(20).optional(),
  // The build the page's code files belong to (their ?dpl= value), or empty.
  pageBuild: z.string().regex(/^[A-Za-z0-9]{0,64}$/).optional(),
  // The tab's retry marker while it is set (a reload's time and a random part), or empty: ties a
  // note to the reload before it in the same tab.
  tab: z.string().regex(/^[A-Za-z0-9-]{0,40}$/).optional(),
  // What helps to find the cause (components/brand/codeReport.ts). Pages built earlier send none, and
  // anything odd in them never costs the report itself.
  errors: z.array(CAUGHT).max(3).default([]).catch([]),
  marks: z.array(z.string().regex(/^[\w.:~-]{1,80}$/)).max(20).default([]).catch([]),
  ua: z.string().max(250),
});

/**
 * The whole page couldn't load (app/global-error.tsx). The digest is the number Next.js logs next to
 * the real error on the server. It is empty for an error in the browser, whose own words then come
 * instead. No account is looked up for it: these come when the server is struggling, often with its
 * database.
 */
const DIGEST = z.string().regex(/^[A-Za-z0-9@_-]{0,64}$/).default("");
const PAGE_BUILD = z.string().regex(/^[A-Za-z0-9]{0,64}$/).optional();

const ErrorReport = z.object({
  kind: z.literal("error"),
  digest: DIGEST,
  path: z.string().max(200),
  pageBuild: PAGE_BUILD,
  error: CAUGHT.optional().catch(undefined),
});

/**
 * A page showed app/error.tsx inside the header: which of its pages (a real error, no answer in time,
 * a dropped connection or a page from before an update), the digest when the server sent one, the
 * path and the page's build. No account is looked up for it, as for ErrorReport.
 */
const PageErrorReport = z.object({
  kind: z.literal("page-error"),
  sort: z.enum(["error", "no-answer", "offline", "stale"]),
  digest: DIGEST,
  path: z.string().max(200),
  pageBuild: PAGE_BUILD,
  error: CAUGHT.optional().catch(undefined),
});

/**
 * A page's checks for news failed several times in a row (components/clientReport.ts
 * reportAsksFailing): a book's progress or a page's background work, the last reason in a word
 * ("timeout", "network", "http-503"), the path, the page's build, the connection and the browser.
 */
const PollReport = z.object({
  kind: z.literal("poll"),
  what: z.enum(["progress", "refresh"]),
  why: z.string().regex(/^[a-z0-9-]{1,20}$/),
  asks: z.number().int().min(1).max(1000).optional(),
  path: z.string().max(200),
  pageBuild: PAGE_BUILD,
  conn: z.string().max(20).optional(),
  ua: z.string().max(250),
});

const MAX_BODY = 4_000;
const PER_MINUTE = 30;
let windowStart = 0;
let count = 0;

/**
 * Tabs whose retry report was taken in the last 10 minutes. A note from one of them comes in even
 * past the limit, once: in a deploy's rush of reports a reload that didn't help is still counted as
 * such. At most 1000 are kept, the oldest dropped first.
 */
const retried = new Map<string, number>();
const RETRIED_MS = 10 * 60_000;
const RETRIED_MAX = 1000;

function rememberRetry(tab: string, now: number) {
  retried.delete(tab);
  retried.set(tab, now);
  for (const [t, at] of retried) {
    if (retried.size <= RETRIED_MAX && now - at <= RETRIED_MS) break;
    retried.delete(t);
  }
}

function takeFollowUp(tab: string, now: number): boolean {
  const at = retried.get(tab);
  retried.delete(tab);
  return at !== undefined && now - at <= RETRIED_MS;
}

const quiet = () => new NextResponse(null, { status: 204 });

export async function POST(req: NextRequest) {
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    count = 0;
  }
  const over = ++count > PER_MINUTE;
  if (over && !retried.size) return quiet();
  // A report is a few hundred bytes: anything announced as bigger is never read.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return quiet();
  const text = await req.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return quiet();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return quiet();
  }
  // Paths and file names only: anything else is dropped so the log line stays clean, and so is a gift link's key.
  const clean = (s: string) => hideGiftKey(s.replace(/[^\w/.\-]/g, ""));
  const browser = (ua: string) => ua.replace(/[^\w ./;:()-]/g, "");
  const kind = (body as { kind?: unknown } | null)?.kind;
  if (kind === "error") {
    if (over) return quiet();
    const e = ErrorReport.safeParse(body);
    if (!e.success) return quiet();
    const path = clean(e.data.path);
    const error = e.data.error && caught(e.data.error);
    log.warn("A page couldn't load and showed the error page", { digest: e.data.digest || undefined, path, pageBuild: e.data.pageBuild || undefined, error: error && errorLine(error) });
    // Saved for /admin/health, best effort: a database problem never changes the answer.
    saveClientReportSoon(
      () => ({ kind: "error", digest: e.data.digest, error, path, pageBuild: e.data.pageBuild || null, serverBuild: serverBuild() }),
      (err) => log.warn("Couldn't save a page's error report", { err: errorMessage(err) }),
    );
    return quiet();
  }
  if (kind === "page-error") {
    if (over) return quiet();
    const e = PageErrorReport.safeParse(body);
    if (!e.success) return quiet();
    const path = clean(e.data.path);
    const error = e.data.error && caught(e.data.error);
    log.warn("A page showed the error page", { sort: e.data.sort, digest: e.data.digest || undefined, path, pageBuild: e.data.pageBuild || undefined, error: error && errorLine(error) });
    saveClientReportSoon(
      () => ({ kind: "page-error", sort: e.data.sort, digest: e.data.digest, error, path, pageBuild: e.data.pageBuild || null, serverBuild: serverBuild() }),
      (err) => log.warn("Couldn't save a page's error report", { err: errorMessage(err) }),
    );
    return quiet();
  }
  if (kind === "poll") {
    if (over) return quiet();
    const p = PollReport.safeParse(body);
    if (!p.success) return quiet();
    const path = clean(p.data.path);
    log.warn("A page's checks for news kept failing", { what: p.data.what, why: p.data.why, asks: p.data.asks, path, pageBuild: p.data.pageBuild || undefined, connection: p.data.conn ? clean(p.data.conn) : undefined, browser: browser(p.data.ua) });
    saveClientReportSoon(
      () => ({ kind: "poll", what: p.data.what, why: p.data.why, path, pageBuild: p.data.pageBuild || null, conn: p.data.conn ? clean(p.data.conn) : null, serverBuild: serverBuild(), ua: browser(p.data.ua) }),
      (err) => log.warn("Couldn't save a page's checks report", { err: errorMessage(err) }),
    );
    return quiet();
  }
  const parsed = Report.safeParse(body);
  if (!parsed.success) return quiet();
  const r = parsed.data;
  const followUp = r.kind !== "retry" && !!r.tab && takeFollowUp(r.tab, now);
  if (over && !followUp) return quiet();
  if (r.kind === "retry" && r.tab) rememberRetry(r.tab, now);
  const details = { errors: r.errors.map(caught), marks: r.marks, pageBuild: r.pageBuild ?? "", serverBuild: serverBuild() ?? "" };
  log.warn("A page's code didn't start in the browser", {
    why: r.why,
    path: clean(r.path),
    seconds: Math.round(r.ms / 1000),
    hiddenSeconds: Math.round(r.hiddenMs / 1000),
    readyState: clean(r.readyState),
    pending: r.pending.map(clean),
    failed: r.failed.map(clean),
    nav: r.nav ? clean(r.nav) : undefined,
    connection: r.conn ? clean(r.conn) : undefined,
    errors: details.errors.length ? details.errors.map(errorLine) : undefined,
    marks: details.marks.length ? details.marks : undefined,
    pageBuild: details.pageBuild || undefined,
    serverBuild: details.serverBuild || undefined,
    browser: browser(r.ua),
  });
  // Saved for /admin/health once the answer is out, with the account (its lookup waits too).
  saveClientReportSoon(
    async () => {
      const user = await getOptionalUser().catch(() => null);
      return {
        kind: r.kind === "retry" ? "retry" : "stuck",
        why: r.why,
        path: clean(r.path),
        ms: r.ms,
        hiddenMs: r.hiddenMs,
        readyState: clean(r.readyState),
        pending: r.pending.map(clean),
        failed: packDetails(details, r.failed.map(clean)),
        nav: r.nav ? clean(r.nav) : null,
        conn: r.conn ? clean(r.conn) : null,
        pageBuild: r.pageBuild || null,
        tab: r.tab || null,
        serverBuild: serverBuild(),
        userId: user?.id ?? null,
        ua: browser(r.ua),
      };
    },
    (err) => log.warn("Couldn't save a page's code report", { err: errorMessage(err) }),
  );
  return quiet();
}
