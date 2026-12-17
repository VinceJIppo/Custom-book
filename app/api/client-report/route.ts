import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { errorMessage, log } from "@/lib/log";
import { getOptionalUser } from "@/lib/auth";
import { serverBuild } from "@/lib/siteHealth/build";
import { saveClientReport } from "@/lib/siteHealth/reports";

/**
 * Where a browser reports that a page's code didn't start (components/brand/codeGuard.ts): still
 * downloading, a file that failed, or files that arrived but never ran. Also when a page reloads
 * itself after a code file failed (kind "retry"), and when the whole page couldn't load and showed
 * app/global-error.tsx instead (kind "error": only the error's digest, the path and the page's
 * build, see ErrorReport). Each report goes to the server log and is saved
 * for /admin/health with the build of the page's code files and of this server, so a deploy
 * switchover, a restart of the website and a slow connection can be told apart. No names or page
 * content: the path, timings, short code file names, the browser and (when signed in) the account.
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
  ua: z.string().max(250),
});

/**
 * The whole page couldn't load (app/global-error.tsx). The digest is the number Next.js logs next to
 * the real error on the server (empty for an error in the browser). No account is looked up for it:
 * these come when the server is struggling, often with its database.
 */
const ErrorReport = z.object({
  kind: z.literal("error"),
  digest: z.string().regex(/^[A-Za-z0-9@_-]{0,64}$/).default(""),
  path: z.string().max(200),
  pageBuild: z.string().regex(/^[A-Za-z0-9]{0,64}$/).optional(),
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
  // Paths and file names only: anything else is dropped so the log line stays clean.
  const clean = (s: string) => s.replace(/[^\w/.\-]/g, "");
  if ((body as { kind?: unknown } | null)?.kind === "error") {
    if (over) return quiet();
    const e = ErrorReport.safeParse(body);
    if (!e.success) return quiet();
    const path = clean(e.data.path);
    log.warn("A page couldn't load and showed the error page", { digest: e.data.digest || undefined, path, pageBuild: e.data.pageBuild || undefined });
    // Saved for /admin/health, best effort: a database problem never changes the answer.
    try {
      await saveClientReport({ kind: "error", digest: e.data.digest, path, pageBuild: e.data.pageBuild || null, serverBuild: serverBuild() });
    } catch (err) {
      log.warn("Couldn't save a page's error report", { err: errorMessage(err) });
    }
    return quiet();
  }
  const parsed = Report.safeParse(body);
  if (!parsed.success) return quiet();
  const r = parsed.data;
  const followUp = r.kind !== "retry" && !!r.tab && takeFollowUp(r.tab, now);
  if (over && !followUp) return quiet();
  if (r.kind === "retry" && r.tab) rememberRetry(r.tab, now);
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
    browser: r.ua.replace(/[^\w ./;:()-]/g, ""),
  });
  // Saved for /admin/health, best effort: a database problem never changes the answer.
  try {
    const user = await getOptionalUser().catch(() => null);
    await saveClientReport({
      kind: r.kind === "retry" ? "retry" : "stuck",
      why: r.why,
      path: clean(r.path),
      ms: r.ms,
      hiddenMs: r.hiddenMs,
      readyState: clean(r.readyState),
      pending: r.pending.map(clean),
      failed: r.failed.map(clean),
      nav: r.nav ? clean(r.nav) : null,
      conn: r.conn ? clean(r.conn) : null,
      pageBuild: r.pageBuild || null,
      tab: r.tab || null,
      serverBuild: serverBuild(),
      userId: user?.id ?? null,
      ua: r.ua.replace(/[^\w ./;:()-]/g, ""),
    });
  } catch (err) {
    log.warn("Couldn't save a page's code report", { err: errorMessage(err) });
  }
  return quiet();
}
