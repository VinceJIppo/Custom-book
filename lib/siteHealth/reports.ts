/**
 * Browsers' reports that a page's code didn't start (components/brand/codeGuard.ts, through
 * app/api/client-report), kept so /admin/health can say for each one whether a deploy, a restart
 * of the website or a slow connection was behind it. Also the pages that couldn't load at all and
 * showed app/global-error.tsx (kind "error"), the pages that showed app/error.tsx (kind
 * "page-error") and the pages whose checks for news kept failing (kind "poll"). The worker keeps
 * 30 days of reports (at most the newest 5000) and 90 days of starts (pruneSiteHealth, from its
 * 5-minute guard timer).
 */
import { db } from "../db";
import { DAY } from "../rateLimit";
import { afterAnswer } from "../afterAnswer";
import { packDetails, type CaughtError } from "../../components/brand/codeReport";
import { healedCount, likelyCause, RESTART_WINDOW_MS, whyParts, type ReportKind, type ReportWhy } from "./describe";

export const REPORT_KEEP_DAYS = 30;
export const REPORT_CAP = 5000;
export const BOOT_KEEP_DAYS = 90;

export type ClientReportInput = {
  kind: "stuck" | "retry";
  why: ReportWhy;
  path: string;
  ms: number;
  hiddenMs: number;
  readyState: string;
  pending: string[];
  /** Code files that failed, after what the page's guard caught and saw, if anything (packDetails in components/brand/codeReport.ts). */
  failed: string[];
  nav?: string | null;
  conn?: string | null;
  pageBuild?: string | null;
  /** The tab's retry marker (components/brand/codeGuard.ts), or null. */
  tab?: string | null;
  serverBuild: string | null;
  userId: string | null;
  ua: string;
};

/**
 * A page that couldn't load at all (app/global-error.tsx): only the error's digest (the number
 * Next.js logs next to the real error, empty for an error in the browser, which says what it said
 * instead, cleaned with tidyError), the path and the builds.
 */
export type ErrorReportInput = {
  kind: "error";
  digest: string;
  error?: CaughtError;
  path: string;
  pageBuild?: string | null;
  serverBuild: string | null;
};

/** Which of app/error.tsx's pages showed (see its isNoAnswer, isConnectionError and isStalePage). */
export type PageErrorSort = "error" | "no-answer" | "offline" | "stale";

/** A page showed app/error.tsx inside the header: which kind, the server error's digest (often empty) or what a browser error said, the path and the builds. */
export type PageErrorReportInput = {
  kind: "page-error";
  sort: PageErrorSort;
  digest: string;
  error?: CaughtError;
  path: string;
  pageBuild?: string | null;
  serverBuild: string | null;
};

/** A page's checks for news failed several times in a row: what was checked (a book's progress, or a page's work) and the last reason. */
export type PollReportInput = {
  kind: "poll";
  what: "progress" | "refresh";
  why: string;
  path: string;
  pageBuild?: string | null;
  conn?: string | null;
  serverBuild: string | null;
  ua: string;
};

export type AnyReportInput = ClientReportInput | ErrorReportInput | PageErrorReportInput | PollReportInput;

/**
 * Saves a report. The error, page-error and poll reports have no columns of their own: their few
 * words go in `why` (which says why for the other kinds: the digest; which error page, with the
 * digest after a colon; what was checked and why it failed, as "progress:timeout"), and the timings
 * and files are left empty, but for what a browser error said (packDetails). None of them names the
 * account: they come when the server is struggling, often with its database.
 */
export async function saveClientReport(r: AnyReportInput) {
  const bare = { ms: 0, hiddenMs: 0, readyState: "", pageBuild: r.pageBuild || null, serverBuild: r.serverBuild || null, userId: null };
  const said = (error?: CaughtError) => packDetails({ errors: error ? [error] : [], marks: [], pageBuild: r.pageBuild || "", serverBuild: r.serverBuild || "" }, []);
  if (r.kind === "error") {
    await db.clientReport.create({ data: { ...bare, kind: "error", why: r.digest.slice(0, 64), path: r.path, failed: said(r.error), ua: "" } });
    return;
  }
  if (r.kind === "page-error") {
    await db.clientReport.create({ data: { ...bare, kind: "page-error", why: r.digest ? `${r.sort}:${r.digest.slice(0, 64)}` : r.sort, path: r.path, failed: said(r.error), ua: "" } });
    return;
  }
  if (r.kind === "poll") {
    await db.clientReport.create({ data: { ...bare, kind: "poll", why: `${r.what}:${r.why.slice(0, 20)}`, path: r.path, conn: r.conn || null, ua: r.ua } });
    return;
  }
  await db.clientReport.create({
    data: {
      kind: r.kind,
      why: r.why,
      path: r.path,
      ms: r.ms,
      hiddenMs: r.hiddenMs,
      readyState: r.readyState,
      pending: r.pending.slice(0, 10),
      failed: r.failed.slice(0, 10),
      nav: r.nav || null,
      conn: r.conn || null,
      pageBuild: r.pageBuild || null,
      tab: r.tab || null,
      serverBuild: r.serverBuild || null,
      userId: r.userId,
      ua: r.ua,
    },
  });
}

/** Reports on their way to the database (saveClientReportSoon). */
const saving = new Set<Promise<void>>();

/**
 * Saves a report once the browser has its answer (lib/afterAnswer.ts), so a busy database never
 * holds up the answer. `make` builds the report then (a lookup of the account, say); a failure is
 * passed to `failed`, never thrown.
 */
export function saveClientReportSoon(make: () => Promise<AnyReportInput> | AnyReportInput, failed: (err: unknown) => void): void {
  afterAnswer(() => {
    const p: Promise<void> = (async () => saveClientReport(await make()))()
      .catch(failed)
      .finally(() => saving.delete(p));
    saving.add(p);
    return p;
  });
}

/** Resolves once every report saveClientReportSoon started is saved or has failed. */
export async function reportsSaved(): Promise<void> {
  while (saving.size) await Promise.allSettled([...saving]);
}

/** Removes reports older than 30 days or beyond the newest 5000, and starts older than 90 days. */
export async function pruneSiteHealth(now = new Date()) {
  await db.clientReport.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - REPORT_KEEP_DAYS * DAY) } } });
  const [first] = await db.clientReport.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: REPORT_CAP, take: 1, select: { createdAt: true } });
  // Everything from the first report past the cap back (a report sharing its exact moment goes too).
  if (first) await db.clientReport.deleteMany({ where: { createdAt: { lte: first.createdAt } } });
  await db.serverBoot.deleteMany({ where: { startedAt: { lt: new Date(now.getTime() - BOOT_KEEP_DAYS * DAY) } } });
}

export type ReportCounts = { notes: number; reloads: number; healed: number; errors: number; pageErrors: number; pollFails: number };

/**
 * Notes shown, pages that healed themselves with a reload, pages that couldn't load, pages that
 * showed the error page and pages whose checks for news kept failing, in the last 24 hours and 7 days.
 */
export async function reportCounts(now = new Date()): Promise<{ day: ReportCounts; week: ReportCounts }> {
  const rows = await db.clientReport.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY) } }, select: { kind: true, tab: true, createdAt: true } });
  const count = (since: number): ReportCounts => {
    const inside = rows.filter((r) => r.createdAt.getTime() >= since);
    const of = (kind: ReportKind) => inside.filter((r) => r.kind === kind).length;
    return { notes: of("stuck"), reloads: of("retry"), healed: healedCount(inside), errors: of("error"), pageErrors: of("page-error"), pollFails: of("poll") };
  };
  return { day: count(now.getTime() - DAY), week: count(now.getTime() - 7 * DAY) };
}

export type ReportView = {
  id: string;
  createdAt: Date;
  kind: string;
  why: string;
  path: string;
  ms: number;
  hiddenMs: number;
  conn: string | null;
  ua: string;
  email: string | null;
  cause: string | null;
  /** A page that couldn't load (kind "error") or showed the error page (kind "page-error"): the server error's digest, or null. */
  digest: string | null;
  pending: string[];
  failed: string[];
};

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 10) : []);

/** The newest reports, with the account's email and the likely cause of each. */
export async function latestReports(limit = 50): Promise<ReportView[]> {
  const rows = await db.clientReport.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit });
  if (!rows.length) return [];
  const oldest = rows[rows.length - 1].createdAt;
  const newest = rows[0].createdAt;
  const [starts, users] = await Promise.all([
    db.serverBoot.findMany({ where: { process: "web", startedAt: { gte: new Date(oldest.getTime() - RESTART_WINDOW_MS), lte: newest } }, select: { startedAt: true } }),
    db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId).filter((id): id is string => !!id))] } }, select: { id: true, email: true } }),
  ]);
  const email = new Map(users.map((u) => [u.id, u.email]));
  const startedAt = starts.map((s) => s.startedAt);
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    kind: r.kind,
    why: r.why,
    path: r.path,
    ms: r.ms,
    hiddenMs: r.hiddenMs,
    conn: r.conn,
    ua: r.ua,
    email: r.userId ? (email.get(r.userId) ?? null) : null,
    cause: likelyCause(r, startedAt),
    digest: r.kind === "error" ? r.why || null : r.kind === "page-error" ? whyParts(r.why)[1] || null : null,
    pending: names(r.pending),
    failed: names(r.failed),
  }));
}
