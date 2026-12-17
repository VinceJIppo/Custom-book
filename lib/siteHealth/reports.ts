/**
 * Browsers' reports that a page's code didn't start (components/brand/codeGuard.ts, through
 * app/api/client-report), kept so /admin/health can say for each one whether a deploy, a restart
 * of the website or a slow connection was behind it. Also the pages that couldn't load at all and
 * showed app/global-error.tsx (kind "error"). The worker keeps 30 days of reports (at most the
 * newest 5000) and 90 days of starts (pruneSiteHealth, from its 5-minute guard timer).
 */
import { db } from "../db";
import { DAY } from "../rateLimit";
import { healedCount, likelyCause, RESTART_WINDOW_MS, type ReportKind, type ReportWhy } from "./describe";

export const REPORT_KEEP_DAYS = 30;
export const REPORT_CAP = 5000;
export const BOOT_KEEP_DAYS = 90;

export type ClientReportInput = {
  kind: Exclude<ReportKind, "error">;
  why: ReportWhy;
  path: string;
  ms: number;
  hiddenMs: number;
  readyState: string;
  pending: string[];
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
 * Next.js logs next to the real error, empty for an error in the browser), the path and the builds.
 */
export type ErrorReportInput = {
  kind: "error";
  digest: string;
  path: string;
  pageBuild?: string | null;
  serverBuild: string | null;
};

/**
 * Saves a report. An error report has no columns of its own: its digest is kept in `why` (which
 * says why for the other kinds), and the timings, files and browser are left empty.
 */
export async function saveClientReport(r: ClientReportInput | ErrorReportInput) {
  if (r.kind === "error") {
    await db.clientReport.create({
      data: { kind: "error", why: r.digest.slice(0, 64), path: r.path, ms: 0, hiddenMs: 0, readyState: "", pageBuild: r.pageBuild || null, serverBuild: r.serverBuild || null, userId: null, ua: "" },
    });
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

/** Removes reports older than 30 days or beyond the newest 5000, and starts older than 90 days. */
export async function pruneSiteHealth(now = new Date()) {
  await db.clientReport.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - REPORT_KEEP_DAYS * DAY) } } });
  const [first] = await db.clientReport.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: REPORT_CAP, take: 1, select: { createdAt: true } });
  // Everything from the first report past the cap back (a report sharing its exact moment goes too).
  if (first) await db.clientReport.deleteMany({ where: { createdAt: { lte: first.createdAt } } });
  await db.serverBoot.deleteMany({ where: { startedAt: { lt: new Date(now.getTime() - BOOT_KEEP_DAYS * DAY) } } });
}

export type ReportCounts = { notes: number; reloads: number; healed: number; errors: number };

/** Notes shown, pages that healed themselves with a reload and pages that couldn't load, in the last 24 hours and 7 days. */
export async function reportCounts(now = new Date()): Promise<{ day: ReportCounts; week: ReportCounts }> {
  const rows = await db.clientReport.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY) } }, select: { kind: true, tab: true, createdAt: true } });
  const count = (since: number): ReportCounts => {
    const inside = rows.filter((r) => r.createdAt.getTime() >= since);
    return { notes: inside.filter((r) => r.kind === "stuck").length, reloads: inside.filter((r) => r.kind === "retry").length, healed: healedCount(inside), errors: inside.filter((r) => r.kind === "error").length };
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
  /** A page that couldn't load (kind "error"): the server error's digest, or null (an error in the browser). */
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
    digest: r.kind === "error" ? r.why || null : null,
    pending: names(r.pending),
    failed: names(r.failed),
  }));
}
