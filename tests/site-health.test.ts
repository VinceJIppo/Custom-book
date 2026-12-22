import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { DAY, HOUR } from "@/lib/rateLimit";
import { CODE_GUARD_SCRIPT } from "@/components/brand/codeGuard";
import { BOOT_KEEP_DAYS, REPORT_CAP, REPORT_KEEP_DAYS, latestReports, pruneSiteHealth, reportCounts, reportsSaved } from "@/lib/siteHealth/reports";
import { BOOTS_PER_HOUR, holdExitUntil, latestBoots, markStopped, markStoppedWithin, recordBoot, recordWebsiteStart, STOP_WAIT_MS } from "@/lib/siteHealth/boots";
import { bootLabel, deviceSummary, healedCount, likelyCause, shortWait, whatHappened } from "@/lib/siteHealth/describe";
import { serverBuild, shortBuild } from "@/lib/siteHealth/build";
import { deleteAccount, sweepDeletedAccount } from "@/lib/accounts/deleteAccount";
import { emailInHtml, makeUser, resetDb } from "./helpers";

// The pages and the report route read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Outside Next.js: "not found" throws as it does there.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
}));

import AdminHealth from "@/app/admin/health/page";
import AdminUsers from "@/app/admin/users/page";
import { POST } from "@/app/api/client-report/route";
import { register } from "@/instrumentation";

const ADMIN = "owner@storystar.test";
const PAGE_BUILD = "abc1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SERVER_BUILD = "def5678bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

/** House rules: no dashes, and headings start with a capital and have no comma. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  const headings = [...html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)].map((m) => m[1]);
  expect(headings.length).toBeGreaterThan(0);
  for (const heading of headings) {
    expect(heading).toMatch(/^[A-Z]/);
    expect(heading).not.toContain(",");
  }
}

/** A stored report, `ago` milliseconds old. */
async function report(data: { kind?: string; why?: string; path?: string; ago?: number; pageBuild?: string | null; tab?: string | null; serverBuild?: string | null; userId?: string | null; ua?: string; conn?: string | null; failed?: string[]; pending?: string[] }) {
  return db.clientReport.create({
    data: {
      kind: data.kind ?? "stuck",
      why: data.why ?? "failed",
      path: data.path ?? "/books/b1",
      ms: 26_000,
      hiddenMs: 0,
      readyState: "complete",
      pending: data.pending ?? [],
      failed: data.failed ?? [],
      conn: data.conn ?? null,
      pageBuild: data.pageBuild ?? null,
      tab: data.tab ?? null,
      serverBuild: data.serverBuild ?? null,
      userId: data.userId ?? null,
      ua: data.ua ?? IPHONE,
      createdAt: new Date(Date.now() - (data.ago ?? 0)),
    },
  });
}

/** A recorded start, `ago` milliseconds old. */
const boot = (proc: "web" | "worker", build: string, ago: number, stoppedAgo?: number) =>
  db.serverBoot.create({ data: { process: proc, build, instance: "srv-1", startedAt: new Date(Date.now() - ago), stoppedAt: stoppedAgo === undefined ? null : new Date(Date.now() - stoppedAgo) } });

beforeEach(async () => {
  await resetDb();
  session.user = null;
  resetProviders({ email: new MockEmailProvider() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setEnv({ ADMIN_EMAILS: undefined, RENDER_GIT_COMMIT: undefined, RENDER_INSTANCE_ID: undefined });
  resetProviders();
});

describe("browsers' reports are saved for /admin/health", () => {
  // The route allows 30 reports a minute; each test starts in a fresh minute.
  let clock = Date.now();
  beforeEach(() => {
    clock += 61_000;
    vi.useFakeTimers({ toFake: ["Date"], now: clock });
  });
  // Each report is saved once the answer is out (lib/siteHealth/reports.ts saveClientReportSoon): wait for it.
  const post = async (r: NextRequest) => {
    const res = await POST(r);
    await reportsSaved();
    return res;
  };
  const req = (body: unknown) => new NextRequest("http://localhost/api/client-report", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } });
  const sample = { kind: "stuck", why: "failed", path: "/books/b1/pages/p1", ms: 26000, hiddenMs: 2000, readyState: "complete", pending: ["/_next/static/chunks/slow.js"], failed: ["/_next/static/chunks/app.js"], nav: "navigate", conn: "3g", pageBuild: PAGE_BUILD, ua: IPHONE };

  it("stores a valid report with the page's build, the server's build and the account", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    setEnv({ RENDER_GIT_COMMIT: SERVER_BUILD });
    const parent = await makeUser("parent@example.com");
    session.user = parent;
    const res = await post(req({ ...sample, path: "/books/b1/pages/p1<script>" }));
    expect(res.status).toBe(204);
    const rows = await db.clientReport.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "stuck", why: "failed", path: "/books/b1/pages/p1script", ms: 26000, hiddenMs: 2000, readyState: "complete", nav: "navigate", conn: "3g", pageBuild: PAGE_BUILD, serverBuild: SERVER_BUILD, userId: parent.id });
    expect(rows[0].pending).toEqual(["/_next/static/chunks/slow.js"]);
    expect(rows[0].failed).toEqual(["/_next/static/chunks/app.js"]);
    expect(rows[0].ua).toContain("iPhone");
    expect(rows[0].tab).toBeNull();
  });

  it("stores the tab's retry marker, and refuses a malformed one", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    for (const tab of ["1734170000000-k3j9x2ab", "", "bad tab", "a".repeat(41)]) expect((await post(req({ ...sample, tab }))).status).toBe(204);
    expect((await db.clientReport.findMany()).map((r) => r.tab).sort()).toEqual(["1734170000000-k3j9x2ab", null]);
  });

  it("past the limit, still takes one note from each tab whose reload it took", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    // A's page reloads itself, then the rush of a deploy fills the minute.
    await post(req({ ...sample, kind: "retry", tab: "1734170000000-visitora" }));
    for (let i = 0; i < 29; i++) await post(req({ ...sample, kind: "retry", tab: `1734170000000-other${i}` }));
    expect(await db.clientReport.count()).toBe(30);
    // A's reloaded page shows the note: it comes in. Another one from A, a note from a tab that
    // never reloaded, and a further retry don't.
    await post(req({ ...sample, tab: "1734170000000-visitora" }));
    await post(req({ ...sample, tab: "1734170000000-visitora" }));
    await post(req({ ...sample, tab: "1734170000000-strangers" }));
    await post(req(sample));
    await post(req({ ...sample, kind: "retry", tab: "1734170000000-visitorb" }));
    const notes = await db.clientReport.findMany({ where: { kind: "stuck" } });
    expect(notes.map((r) => r.tab)).toEqual(["1734170000000-visitora"]);
    expect(await db.clientReport.count()).toBe(31);
    expect((await reportCounts()).day).toMatchObject({ reloads: 30, healed: 29 });
  });

  it("takes retry reports, older pages' code-stuck reports and reports without a kind", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const { kind: _kind, pageBuild: _build, ...bare } = sample;
    for (const body of [{ ...sample, kind: "retry" }, { ...sample, kind: "code-stuck" }, bare, { ...sample, pageBuild: "" }]) {
      expect((await post(req(body))).status).toBe(204);
    }
    const rows = await db.clientReport.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.kind).sort()).toEqual(["retry", "stuck", "stuck", "stuck"]);
    // Signed out and outside a Render deploy: no account and no builds.
    expect(rows.every((r) => r.userId === null && r.serverBuild === null)).toBe(true);
    expect(rows.filter((r) => r.pageBuild === null)).toHaveLength(2);
  });

  it("refuses anything that isn't a small, well-formed report, including a bad pageBuild", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const bad = ["", "not json", { ...sample, kind: "other" }, { ...sample, why: "bored" }, { ...sample, ua: "x".repeat(5000) }, { ...sample, pageBuild: "abc-123" }, { ...sample, pageBuild: "a".repeat(65) }, { ...sample, pageBuild: 12 }];
    for (const body of bad) expect((await post(req(body))).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
    expect(await db.clientReport.count()).toBe(0);
  });

  it("keeps the rate limit: at most 30 reports a minute are logged or stored", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    for (let i = 0; i < 31; i++) expect((await post(req(sample))).status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(30);
    expect(await db.clientReport.count()).toBe(30);
    // A minute later, reports are taken again.
    vi.setSystemTime(clock + 61_000);
    clock += 61_000;
    await post(req(sample));
    expect(await db.clientReport.count()).toBe(31);
  });

  it("still answers, and still logs, when the database fails", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    vi.spyOn(db.clientReport, "create").mockRejectedValueOnce(new Error("database gone"));
    const res = await post(req(sample));
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledWith("A page's code didn't start in the browser", expect.objectContaining({ why: "failed", connection: "3g" }));
    expect(warn).toHaveBeenCalledWith("Couldn't save a page's code report", expect.objectContaining({ err: "database gone" }));
  });

  it("stores a page that couldn't load at all: only its digest, path and builds, never the account", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    setEnv({ RENDER_GIT_COMMIT: SERVER_BUILD });
    session.user = await makeUser("parent@example.com");
    const res = await post(req({ kind: "error", digest: "2283764829", path: "/books/b1<script>", pageBuild: PAGE_BUILD, ua: IPHONE, extra: "dropped" }));
    expect(res.status).toBe(204);
    const rows = await db.clientReport.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "error", why: "2283764829", path: "/books/b1script", ms: 0, hiddenMs: 0, readyState: "", pageBuild: PAGE_BUILD, serverBuild: SERVER_BUILD, userId: null, ua: "", tab: null, nav: null, conn: null });
    expect(warn).toHaveBeenCalledWith("A page couldn't load and showed the error page", { digest: "2283764829", path: "/books/b1script", pageBuild: PAGE_BUILD });
    // An error in the browser has no digest; an old page may send no build.
    expect((await post(req({ kind: "error", path: "/" }))).status).toBe(204);
    expect((await db.clientReport.findFirstOrThrow({ where: { path: "/" } })).why).toBe("");
  });

  it("refuses a malformed error report, and counts error reports toward the limit", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    for (const body of [{ kind: "error", digest: "12 34", path: "/" }, { kind: "error", digest: "a".repeat(65), path: "/" }, { kind: "error", digest: "1", path: "x".repeat(201) }, { kind: "error", digest: "1" }, { kind: "error", digest: "1", path: "/", pageBuild: "abc-123" }]) {
      expect((await post(req(body))).status).toBe(204);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(await db.clientReport.count()).toBe(0);
    // In a fresh minute: 30 are taken, the 31st isn't.
    clock += 61_000;
    vi.setSystemTime(clock);
    for (let i = 0; i < 31; i++) await post(req({ kind: "error", digest: String(i), path: "/" }));
    expect(await db.clientReport.count()).toBe(30);
  });

  it("an error report still answers when the database fails", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    vi.spyOn(db.clientReport, "create").mockRejectedValueOnce(new Error("database gone"));
    expect((await post(req({ kind: "error", digest: "77", path: "/" }))).status).toBe(204);
    expect(warn).toHaveBeenCalledWith("Couldn't save a page's error report", expect.objectContaining({ err: "database gone" }));
  });

  it("stores a page that showed the error page: which one, its digest when the server sent one, the path and builds, never the account", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    setEnv({ RENDER_GIT_COMMIT: SERVER_BUILD });
    session.user = await makeUser("parent@example.com");
    expect((await post(req({ kind: "page-error", sort: "no-answer", digest: "", path: "/books/b1<x>", pageBuild: PAGE_BUILD }))).status).toBe(204);
    expect((await post(req({ kind: "page-error", sort: "error", digest: "2283764829", path: "/cart" }))).status).toBe(204);
    const rows = await db.clientReport.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.kind, r.why, r.path, r.userId, r.ua])).toEqual([
      ["page-error", "no-answer", "/books/b1x", null, ""],
      ["page-error", "error:2283764829", "/cart", null, ""],
    ]);
    expect(rows[0]).toMatchObject({ pageBuild: PAGE_BUILD, serverBuild: SERVER_BUILD, ms: 0, hiddenMs: 0 });
    expect(warn).toHaveBeenCalledWith("A page showed the error page", { sort: "no-answer", digest: undefined, path: "/books/b1x", pageBuild: PAGE_BUILD });
    // Anything else is refused.
    for (const body of [{ kind: "page-error", sort: "bored", path: "/" }, { kind: "page-error", sort: "error", digest: "1 2", path: "/" }, { kind: "page-error", sort: "error", path: "x".repeat(201) }]) expect((await post(req(body))).status).toBe(204);
    expect(await db.clientReport.count()).toBe(2);
  });

  it("stores a page whose checks for news kept failing: what it checked, the last reason, the connection and the browser", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    session.user = await makeUser("parent@example.com");
    const body = { kind: "poll", what: "progress", why: "timeout", asks: 3, path: "/books/b1", pageBuild: PAGE_BUILD, conn: "3g", ua: ANDROID };
    expect((await post(req(body))).status).toBe(204);
    const [row] = await db.clientReport.findMany();
    expect(row).toMatchObject({ kind: "poll", why: "progress:timeout", path: "/books/b1", conn: "3g", pageBuild: PAGE_BUILD, userId: null });
    expect(row.ua).toContain("Android");
    expect(warn).toHaveBeenCalledWith("A page's checks for news kept failing", expect.objectContaining({ what: "progress", why: "timeout", asks: 3, path: "/books/b1", connection: "3g" }));
    for (const bad of [{ ...body, what: "everything" }, { ...body, why: "no answer!" }, { ...body, why: "" }, { ...body, ua: "x".repeat(251) }]) expect((await post(req(bad))).status).toBe(204);
    expect(await db.clientReport.count()).toBe(1);
  });

  it("logs first and answers without waiting for the database, which saves the report afterwards", async () => {
    const order: string[] = [];
    vi.spyOn(log, "warn").mockImplementation((msg: string) => void order.push(`log: ${msg}`));
    let finish: () => void = () => {};
    const create = db.clientReport.create.bind(db.clientReport);
    vi.spyOn(db.clientReport, "create").mockImplementation(((args: Parameters<typeof create>[0]) => {
      order.push("save");
      // A database that takes its time: the answer has already gone.
      return new Promise((resolve) => (finish = () => resolve(create(args)))) as ReturnType<typeof create>;
    }) as unknown as typeof db.clientReport.create);
    for (const body of [sample, { kind: "error", digest: "1", path: "/" }, { kind: "page-error", sort: "no-answer", path: "/" }, { kind: "poll", what: "refresh", why: "http-503", path: "/cart", ua: IPHONE }]) {
      order.length = 0;
      const answered = await Promise.race([POST(req(body)).then((r) => r.status), new Promise((r) => setTimeout(() => r("waited"), 1000))]);
      expect(answered, JSON.stringify(body)).toBe(204);
      expect(order[0]).toMatch(/^log: /);
      await vi.waitFor(() => expect(order).toContain("save"));
      expect(await db.clientReport.count()).toBeLessThan(4);
      finish();
      await reportsSaved();
    }
    expect(await db.clientReport.count()).toBe(4);
  });

  it("the page code guard sends its build, and a retry report before reloading itself", () => {
    expect(() => new Function(CODE_GUARD_SCRIPT)).not.toThrow();
    expect(CODE_GUARD_SCRIPT).toContain("pageBuild:build()");
    expect(CODE_GUARD_SCRIPT).toContain("dpl=");
    expect(CODE_GUARD_SCRIPT).toContain('send("stuck",why)');
    // The retry report goes out first, then the page reloads (the reload rules are unchanged). The
    // page going away sends no "stuck" report after it.
    expect(CODE_GUARD_SCRIPT).toContain('var last=parseInt(sessionStorage.getItem(k)||"0",10)||0;if(Date.now()-last>30000){sessionStorage.setItem(k,Date.now()+"-"+Math.random().toString(36).slice(2,10));reported=true;send("retry","failed");location.reload();return}');
    // Every report carries the tab's retry marker while it is set, so a note is tied to its own reload.
    expect(CODE_GUARD_SCRIPT).toContain("tab:tab()");
    expect(CODE_GUARD_SCRIPT).toContain("function report(why){if(reported)return;reported=true;");
  });
});

describe("clean-up", () => {
  it("removes reports older than 30 days and starts older than 90 days", async () => {
    await report({ path: "/old", ago: (REPORT_KEEP_DAYS + 1) * DAY });
    await report({ path: "/recent", ago: (REPORT_KEEP_DAYS - 1) * DAY });
    await boot("web", "a", (BOOT_KEEP_DAYS + 1) * DAY);
    await boot("web", "b", (BOOT_KEEP_DAYS - 1) * DAY);
    await pruneSiteHealth();
    expect((await db.clientReport.findMany()).map((r) => r.path)).toEqual(["/recent"]);
    expect((await db.serverBoot.findMany()).map((b) => b.build)).toEqual(["b"]);
  });

  it("keeps at most the newest 5000 reports", async () => {
    const now = Date.now();
    const rows = Array.from({ length: REPORT_CAP + 3 }, (_, i) => ({ kind: "stuck", why: "slow", path: `/p${i}`, ms: 1, hiddenMs: 0, readyState: "complete", ua: "x", createdAt: new Date(now - i * 1000) }));
    await db.clientReport.createMany({ data: rows });
    await pruneSiteHealth();
    expect(await db.clientReport.count()).toBe(REPORT_CAP);
    const left = new Set((await db.clientReport.findMany({ select: { path: true } })).map((r) => r.path));
    expect(left.has("/p0")).toBe(true);
    expect(left.has(`/p${REPORT_CAP - 1}`)).toBe(true);
    expect(left.has(`/p${REPORT_CAP}`)).toBe(false);
    expect(left.has(`/p${REPORT_CAP + 2}`)).toBe(false);
  });

  it("resetDb clears the site health tables", async () => {
    await report({});
    await boot("worker", "a", 0);
    await resetDb();
    expect(await db.clientReport.count()).toBe(0);
    expect(await db.serverBoot.count()).toBe(0);
  });
});

describe("starts and stops of the website and the worker", () => {
  it("records a start with its build and instance, and its clean stop", async () => {
    setEnv({ RENDER_GIT_COMMIT: SERVER_BUILD, RENDER_INSTANCE_ID: "srv-abc-123" });
    const id = await recordBoot("worker");
    expect(id).toBeTruthy();
    const row = await db.serverBoot.findUniqueOrThrow({ where: { id: id! } });
    expect(row).toMatchObject({ process: "worker", build: SERVER_BUILD, instance: "srv-abc-123", stoppedAt: null });
    await markStoppedWithin(Promise.resolve(id));
    expect((await db.serverBoot.findUniqueOrThrow({ where: { id: id! } })).stoppedAt).toBeInstanceOf(Date);
    // Without a Render build it's "local".
    setEnv({ RENDER_GIT_COMMIT: undefined });
    const local = await recordBoot("web");
    expect((await db.serverBoot.findUniqueOrThrow({ where: { id: local! } })).build).toBe("local");
  });

  it("a database error never stops a start, and a stop note never waits more than its limit", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    vi.spyOn(db.serverBoot, "create").mockRejectedValueOnce(new Error("database gone"));
    expect(await recordBoot("web")).toBeNull();
    expect(warn).toHaveBeenCalledWith("Couldn't record the start", expect.objectContaining({ process: "web" }));
    const started = Date.now();
    await markStoppedWithin(new Promise<string | null>(() => {}), 50);
    expect(Date.now() - started).toBeLessThan(1000);
    await expect(markStoppedWithin(Promise.reject(new Error("gone")), 50)).resolves.toBeUndefined();
  });

  it("records at most 30 starts of one process and build an hour (a crash loop restarts every 5 seconds)", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    for (let i = 0; i < BOOTS_PER_HOUR; i++) await boot("worker", "a", i * 60_000);
    setEnv({ RENDER_GIT_COMMIT: "a" });
    expect(await recordBoot("worker")).toBeNull();
    expect(await recordBoot("web")).toBeTruthy();
    expect(await db.serverBoot.count({ where: { process: "worker" } })).toBe(BOOTS_PER_HOUR);
  });

  it("always records the first start of a new build, even right after another build's crash loop", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    // Build a's worker crashed on every start, 50 minutes ago.
    for (let i = 0; i < BOOTS_PER_HOUR; i++) await boot("worker", "a", 50 * 60_000 - i * 5000);
    // The fix, build b, goes out 20 minutes later: its deploy is recorded.
    setEnv({ RENDER_GIT_COMMIT: "b" });
    const deploy = await recordBoot("worker", new Date(Date.now() - 30 * 60_000));
    expect(deploy).toBeTruthy();
    // Hours later b's worker runs out of memory and is started again: a Restart after an unclean
    // stop, not a Deploy.
    const restart = await recordBoot("worker", new Date(Date.now() + 3 * HOUR));
    const rows = await latestBoots();
    expect(rows.find((r) => r.id === deploy)).toMatchObject({ build: "b", label: "Deploy" });
    expect(rows.find((r) => r.id === restart)).toMatchObject({ build: "b", label: "Restart", afterUncleanStop: true });
  });

  it("the website records its start once per process and notes its stop on SIGTERM", async () => {
    const g = globalThis as { __storystarWebBoot?: Promise<string | null> };
    delete g.__storystarWebBoot;
    const before = new Set(process.listeners("SIGTERM"));
    const realExit = process.exit;
    // Next.js's own handler stands in here, so the signal isn't raised again on the test process.
    const nextHandler = () => {};
    process.on("SIGTERM", nextHandler);
    try {
      const first = recordWebsiteStart();
      expect(recordWebsiteStart()).toBe(first);
      const id = await first;
      expect(await db.serverBoot.count({ where: { process: "web" } })).toBe(1);
      const ours = process.listeners("SIGTERM").filter((l) => !before.has(l) && l !== nextHandler);
      expect(ours).toHaveLength(1);
      (ours[0] as () => void)();
      await vi.waitFor(async () => expect((await db.serverBoot.findUniqueOrThrow({ where: { id: id! } })).stoppedAt).toBeInstanceOf(Date));
      // Its handlers are gone once used, and Next.js's stays.
      expect(process.listeners("SIGTERM")).toContain(nextHandler);
      expect(process.listeners("SIGTERM").filter((l) => !before.has(l) && l !== nextHandler)).toHaveLength(0);
    } finally {
      // Held until Next.js calls it, which nothing does here.
      process.exit = realExit;
      process.off("SIGTERM", nextHandler);
      for (const l of process.listeners("SIGINT").filter((l) => !before.has(l))) process.off("SIGINT", l as () => void);
      delete g.__storystarWebBoot;
    }
  });

  it("on SIGTERM, Next.js's process.exit waits for the stop note, at most a second, and closes the database", async () => {
    const g = globalThis as { __storystarWebBoot?: Promise<string | null> };
    delete g.__storystarWebBoot;
    const before = new Set(process.listeners("SIGTERM"));
    const sigint = new Set(process.listeners("SIGINT"));
    // The note takes a while to write (a database on another host).
    const updateMany = db.serverBoot.updateMany.bind(db.serverBoot);
    let written = false;
    vi.spyOn(db.serverBoot, "updateMany").mockImplementation((async (args: Parameters<typeof updateMany>[0]) => {
      await new Promise((r) => setTimeout(r, 300));
      const out = await updateMany(args);
      written = true;
      return out;
    }) as unknown as typeof db.serverBoot.updateMany);
    let closed: { written: boolean } | null = null;
    vi.spyOn(db, "$disconnect").mockImplementation((async () => {
      closed = { written };
    }) as unknown as typeof db.$disconnect);
    const exits: Array<{ code: unknown; written: boolean; at: number }> = [];
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exits.push({ code, written, at: Date.now() });
    }) as typeof process.exit);
    // Next.js's own handler, added before instrumentation runs, exits at once (an idle server).
    const nextHandler = () => process.exit(143);
    process.on("SIGTERM", nextHandler);
    try {
      const id = await recordWebsiteStart();
      // The signal reaches each handler in order, as process.emit would.
      const handlers = process.listeners("SIGTERM").filter((l) => !before.has(l));
      expect(handlers.indexOf(nextHandler)).toBe(handlers.length - 1);
      const signalled = Date.now();
      for (const h of handlers) (h as (s: string) => void)("SIGTERM");
      expect(exits).toEqual([]);
      await vi.waitFor(() => expect(exits).toHaveLength(1), { timeout: 3000 });
      // It exited as Next.js asked, once the stop was written, within the second.
      expect(exits[0]).toMatchObject({ code: 143, written: true });
      expect(exits[0].at - signalled).toBeLessThan(STOP_WAIT_MS + 200);
      // The database connections were closed after the note was written, not cut off by the exit.
      expect(closed).toEqual({ written: true });
      expect((await db.serverBoot.findUniqueOrThrow({ where: { id: id! } })).stoppedAt).toBeInstanceOf(Date);
      // process.exit is itself again.
      expect(process.exit).toBe(exit);
    } finally {
      process.off("SIGTERM", nextHandler);
      for (const l of process.listeners("SIGTERM").filter((l) => !before.has(l))) process.off("SIGTERM", l as () => void);
      for (const l of process.listeners("SIGINT").filter((l) => !sigint.has(l))) process.off("SIGINT", l as () => void);
      delete g.__storystarWebBoot;
    }
  });

  it("an exit held for a stop note that never comes goes ahead after the limit, once", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as typeof process.exit);
    const started = Date.now();
    holdExitUntil(new Promise<void>(() => {}), 100);
    process.exit(130);
    process.exit(1);
    expect(exit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(exit).toHaveBeenCalledWith(130);
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(process.exit).toBe(exit);
    await new Promise((r) => setTimeout(r, 150));
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("an exit asked for long after the note still closes the database first, and never waits long for it", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as typeof process.exit);
    const last = vi.fn(() => new Promise<void>(() => {}));
    holdExitUntil(Promise.resolve(), 100, last);
    // The website answers its last requests meanwhile.
    await new Promise((r) => setTimeout(r, 150));
    expect(last).not.toHaveBeenCalled();
    const asked = Date.now();
    process.exit(143);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(143), { timeout: 2000 });
    expect(last).toHaveBeenCalledTimes(1);
    expect(Date.now() - asked).toBeLessThan(1000);
  });

  it("instrumentation records the website's start (not while building)", async () => {
    const g = globalThis as { __storystarWebBoot?: Promise<string | null> };
    delete g.__storystarWebBoot;
    const sigterm = new Set(process.listeners("SIGTERM"));
    const sigint = new Set(process.listeners("SIGINT"));
    try {
      setEnv({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-build" });
      await register();
      expect(g.__storystarWebBoot).toBeUndefined();
      setEnv({ NEXT_PHASE: undefined });
      await register();
      await g.__storystarWebBoot;
      expect(await db.serverBoot.count({ where: { process: "web" } })).toBe(1);
    } finally {
      for (const l of process.listeners("SIGTERM").filter((l) => !sigterm.has(l))) process.off("SIGTERM", l as () => void);
      for (const l of process.listeners("SIGINT").filter((l) => !sigint.has(l))) process.off("SIGINT", l as () => void);
      setEnv({ NEXT_RUNTIME: undefined });
      delete g.__storystarWebBoot;
    }
  });

  it("labels each start Deploy (first of its build) or Restart, with clean stops", async () => {
    const MIN = 60_000;
    await boot("web", "build-a", 300 * MIN, 200 * MIN); // Deploy of a, stopped cleanly by the next deploy
    await boot("worker", "build-a", 299 * MIN, 200 * MIN);
    await boot("web", "build-b", 201 * MIN); // Deploy of b, never stopped (crashed)
    await boot("worker", "build-b", 201 * MIN - 1000, 10 * MIN);
    await boot("web", "build-b", 100 * MIN); // Restart after a crash
    await boot("worker", "build-b", 10 * MIN - 1000); // Restart after a clean stop
    const rows = await latestBoots();
    expect(rows.map((b) => `${b.process} ${b.build} ${b.label}${b.stoppedAt ? " stopped" : ""}${b.afterUncleanStop ? " crash" : ""}`)).toEqual([
      "worker build-b Restart",
      "web build-b Restart crash",
      "worker build-b Deploy stopped",
      "web build-b Deploy",
      "worker build-a Deploy stopped",
      "web build-a Deploy stopped",
    ]);
    expect(bootLabel(new Date(5), new Date(5))).toBe("Deploy");
    expect(bootLabel(new Date(6), new Date(5))).toBe("Restart");
    expect(bootLabel(new Date(6), undefined)).toBe("Deploy");
    await markStopped(rows[0].id);
    expect((await latestBoots())[0].stoppedAt).toBeInstanceOf(Date);
  });

  it("calls only a second start in the same container a crash, never a new container's start beside or after the old one's", async () => {
    const MIN = 60_000;
    const at = (proc: string, instance: string | null, ago: number, stopped = false) =>
      db.serverBoot.create({ data: { process: proc, build: "b", instance, startedAt: new Date(Date.now() - ago), stoppedAt: stopped ? new Date() : null } });
    await at("worker", "srv-old", 90 * MIN); // the deploy; its worker is still finishing a job
    const settings = await at("worker", "srv-new", 30 * MIN); // a settings change: same build, a new container
    const crash = await at("worker", "srv-new", 20 * MIN, true); // ran out of memory there
    const asked = await at("worker", "srv-new", 10 * MIN);
    await at("web", null, 9 * MIN);
    const unknown = await at("web", null, 8 * MIN); // no container name: nothing to go by
    const rows = await latestBoots();
    const flag = (r: { id: string }) => rows.find((b) => b.id === r.id)!;
    expect(flag(settings)).toMatchObject({ label: "Restart", afterUncleanStop: false });
    expect(flag(crash)).toMatchObject({ label: "Restart", afterUncleanStop: true });
    expect(flag(asked)).toMatchObject({ label: "Restart", afterUncleanStop: false });
    expect(flag(unknown)).toMatchObject({ label: "Restart", afterUncleanStop: false });
  });
});

describe("plain words", () => {
  it("summarizes the device and browser", () => {
    expect(deviceSummary(IPHONE)).toBe("iPhone Safari");
    expect(deviceSummary(ANDROID)).toBe("Android Chrome");
    expect(deviceSummary("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe("Mac Chrome");
    expect(deviceSummary("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15")).toBe("Mac Safari");
    expect(deviceSummary("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("Windows Edge");
    expect(deviceSummary("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Windows Firefox");
    expect(deviceSummary("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1")).toBe("iPhone Chrome");
    expect(deviceSummary("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0]")).toBe("iPad Facebook app");
    expect(deviceSummary("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36")).toBe("Android Samsung Internet");
    expect(deviceSummary("")).toBe("Unknown browser");
  });

  it("says what happened", () => {
    expect(whatHappened("stuck", "failed")).toBe("A code file didn't load");
    expect(whatHappened("stuck", "not-running")).toBe("The code arrived but didn't start");
    expect(whatHappened("stuck", "slow")).toBe("The code was still downloading after 90 seconds");
    expect(whatHappened("retry", "failed")).toBe("A code file didn't load, so the page reloaded itself");
    expect(whatHappened("error", "ABC123")).toBe("The page couldn't load (server error ABC123)");
    expect(whatHappened("error", "")).toBe("The page couldn't load (an error in the browser)");
    expect(whatHappened("page-error", "error:2283764829")).toBe("The page showed the error page (server error 2283764829)");
    expect(whatHappened("page-error", "error")).toBe("The page showed the error page (an error in the browser)");
    expect(whatHappened("page-error", "no-answer")).toBe('No answer came in time, so the page showed "We didn\'t get an answer in time" (often a restart or a slow moment)');
    expect(whatHappened("page-error", "offline")).toBe('The connection dropped, so the page showed "We couldn\'t reach StoryStar"');
    expect(whatHappened("page-error", "stale")).toBe('The page was from before an update, so it showed "StoryStar was just updated"');
    expect(whatHappened("poll", "progress:timeout")).toBe("A book's progress checks failed 3 times in a row: no answer within the time limit");
    expect(whatHappened("poll", "refresh:http-503")).toBe("A page's checks for news failed 3 times in a row: the server was busy");
    expect(whatHappened("poll", "refresh:http-502")).toBe("A page's checks for news failed 3 times in a row: the server answered 502");
    expect(whatHappened("poll", "refresh:network")).toBe("A page's checks for news failed 3 times in a row: the connection failed");
  });

  it("names a deploy or a restart of the website as the likely cause, and nothing otherwise", () => {
    const at = new Date("2026-12-14T10:00:00Z");
    const ago = (ms: number) => new Date(at.getTime() - ms);
    expect(likelyCause({ createdAt: at, pageBuild: PAGE_BUILD, serverBuild: SERVER_BUILD }, [])).toBe("During a deploy: the page came from build abc1234 while the server was on def5678");
    // The same build on both sides: a start 38 seconds before is the likely cause.
    expect(likelyCause({ createdAt: at, pageBuild: SERVER_BUILD, serverBuild: SERVER_BUILD }, [ago(38_000), ago(DAY)])).toBe("38 seconds after the website started");
    expect(likelyCause({ createdAt: at, pageBuild: null, serverBuild: null }, [ago(150_000)])).toBe("2 minutes and 30 seconds after the website started");
    // A start more than 3 minutes before, or after the report, isn't.
    expect(likelyCause({ createdAt: at, pageBuild: null, serverBuild: null }, [ago(4 * 60_000), new Date(at.getTime() + 1000)])).toBeNull();
    expect(likelyCause({ createdAt: at, pageBuild: PAGE_BUILD, serverBuild: null }, [])).toBeNull();
    expect(shortWait(1000)).toBe("1 second");
    expect(shortWait(119_000)).toBe("119 seconds");
    expect(shortWait(150_000)).toBe("2 minutes and 30 seconds");
    expect(shortWait(180_000)).toBe("3 minutes");
    expect(shortWait(14 * 60_000 + 20_000)).toBe("14 minutes");
    expect(shortWait(3 * HOUR)).toBe("3 hours");
    expect(shortBuild(SERVER_BUILD)).toBe("def5678");
    expect(shortBuild("local")).toBe("local");
    expect(serverBuild()).toBeNull();
  });

  it("counts a reload as healed unless a note from the same tab follows", () => {
    expect(
      healedCount([
        // A's reload worked; B, on the same page with the same browser, got a note: A still healed.
        { kind: "retry", tab: "1-visitora" },
        { kind: "stuck", tab: "2-visitorb" },
        // C's reload didn't help, however long its note took (a tab in the background).
        { kind: "retry", tab: "3-visitorc" },
        { kind: "stuck", tab: "3-visitorc" },
        // A reload with no tab can't be matched; a note with no tab matches nothing.
        { kind: "retry", tab: null },
        { kind: "stuck", tab: null },
      ]),
    ).toBe(2);
  });

  it("counts reloads on /admin/health by tab, not by page and browser", async () => {
    // Visitor A (iPhone Safari on /) reloads and it works; two minutes later visitor B, with the
    // same browser on the same page, gets a note.
    await report({ kind: "retry", path: "/", ua: IPHONE, tab: "1734170000000-visitora", ago: 3 * 60_000 });
    await report({ kind: "stuck", why: "not-running", path: "/", ua: IPHONE, tab: null, ago: 60_000 });
    // Visitor C's reload didn't help: its note came 20 minutes later.
    await report({ kind: "retry", path: "/", ua: IPHONE, tab: "1734170000000-visitorc", ago: 30 * 60_000 });
    await report({ kind: "stuck", why: "slow", path: "/", ua: IPHONE, tab: "1734170000000-visitorc", ago: 10 * 60_000 });
    expect((await reportCounts()).day).toEqual({ notes: 2, reloads: 2, healed: 1, errors: 0, pageErrors: 0, pollFails: 0 });
  });
});

describe("the site health page", () => {
  it("shows this server, the reports with their likely cause, and the starts, to an admin", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, RENDER_GIT_COMMIT: SERVER_BUILD });
    session.user = await makeUser(ADMIN);
    const parent = await makeUser("parent@example.com");
    await boot("web", PAGE_BUILD, 3 * DAY, 2 * HOUR);
    await boot("web", SERVER_BUILD, 2 * HOUR);
    await boot("worker", SERVER_BUILD, 2 * HOUR - 1000);
    await boot("web", SERVER_BUILD, 10 * 60_000 + 38_000);
    await report({ path: "/books/deploy", pageBuild: PAGE_BUILD, serverBuild: SERVER_BUILD, userId: parent.id, failed: ["/_next/static/chunks/app-1.js", "/_next/static/chunks/main-2.js"], conn: "3g", ago: 2 * HOUR - 60_000 });
    await report({ path: "/books/restart", why: "not-running", pageBuild: SERVER_BUILD, serverBuild: SERVER_BUILD, ua: ANDROID, ago: 10 * 60_000 });
    await report({ path: "/books/slow", why: "slow", pending: ["/_next/static/chunks/big.js"], ago: 2 * DAY });
    await report({ kind: "retry", path: "/books/healed", ago: 30 * 60_000 });
    // A page that couldn't load at all (app/global-error.tsx): no browser, only its digest.
    await report({ kind: "error", why: "2283764829", path: "/books/error", ua: "", ago: 5 * 60_000 });
    await report({ kind: "error", why: "", path: "/books/browser-error", ua: "", ago: 3 * DAY });
    // A page that showed the error page because no answer came, and a book page whose progress checks kept failing.
    await report({ kind: "page-error", why: "no-answer", path: "/books/no-answer", ua: "", ago: 4 * 60_000 });
    await report({ kind: "poll", why: "progress:timeout", path: "/books/poll", ua: ANDROID, ago: 2 * DAY });
    const html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expectHouseRules(html);
    // The checks that were there before are still there.
    expect(html).toContain("System check");
    expect(html).toContain("Background worker");
    // This server.
    expect(html).toContain("This server");
    expect(html).toContain("def5678");
    expect(html).toMatch(/\d+ MB in all \(RSS\)/);
    // Counts: 2 notes in the last 24 hours, 3 in 7 days; one page healed itself; one page couldn't
    // load in the last 24 hours, two in 7 days; one showed the error page; one book's checks kept
    // failing, two days ago.
    expect(html).toContain("Pages that didn&#x27;t finish loading");
    const counts = [...html.matchAll(/<span class="text-2xl tabular-nums">(\d+)<\/span>/g)].map((m) => Number(m[1]));
    expect(counts).toEqual([2, 1, 1, 1, 0, 3, 1, 2, 1, 1]);
    expect(html).toContain("couldn&#x27;t load at all");
    expect(html).toContain("showed the error page");
    expect(html).toContain("kept failing to check for news");
    expect(html).toContain("No answer came in time, so the page showed &quot;We didn&#x27;t get an answer in time&quot;");
    expect(html).toContain("A book&#x27;s progress checks failed 3 times in a row: no answer within the time limit");
    // Cloudflare's own error pages never reach the website: the page says where to look.
    expect(html).toMatch(/data-testid="health-cloudflare">[^<]*520, 521, 522, 523 or 524[^<]*only show in Cloudflare&#x27;s dashboard/);
    expect(html).toContain("The page couldn&#x27;t load (server error 2283764829)");
    expect(html).toContain("The page couldn&#x27;t load (an error in the browser)");
    const errorItem = /<li [^>]*data-testid="health-report">(?:(?!<\/li>).)*\/books\/error<(?:(?!<\/li>).)*<\/li>/s.exec(html)?.[0] ?? "";
    expect(errorItem).toContain("server error 2283764829");
    expect(errorItem).not.toContain("Unknown browser");
    expect(errorItem).not.toContain("the note showed after");
    // Each report in plain words, newest first.
    expect(html.indexOf("/books/error")).toBeLessThan(html.indexOf("/books/restart"));
    expect(html.indexOf("/books/restart")).toBeLessThan(html.indexOf("/books/healed"));
    expect(html.indexOf("/books/healed")).toBeLessThan(html.indexOf("/books/deploy"));
    expect(html).toContain("A code file didn&#x27;t load");
    expect(html).toContain("The code arrived but didn&#x27;t start");
    expect(html).toContain("The code was still downloading after 90 seconds");
    expect(html).toContain("A code file didn&#x27;t load, so the page reloaded itself");
    expect(html).toContain("During a deploy: the page came from build abc1234 while the server was on def5678");
    expect(html).toContain("38 seconds after the website started");
    expect(html).toContain(`iPhone Safari · 3g connection · ${emailInHtml("parent@example.com")}`);
    expect(html).toContain("Android Chrome");
    expect(html).toContain("Code files (2)");
    expect(html).toContain("/_next/static/chunks/main-2.js");
    expect(html).toMatch(/<time datetime="[^"]+"[^>]*>[^<]+ UTC<\/time>/i);
    // Starts and deploys.
    expect(html).toContain("Website starts and deploys");
    const boots = [...html.matchAll(/<li [^>]*data-testid="health-boot">(.*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    expect(boots).toHaveLength(4);
    expect(boots[0]).toMatch(/^Restart Website .* Build def5678 The start before it never stopped cleanly/);
    expect(boots[1]).toMatch(/^Deploy Worker .* Build def5678$/);
    expect(boots[2]).toMatch(/^Deploy Website .* Build def5678$/);
    expect(boots[3]).toMatch(/^Deploy Website .* Build abc1234 Stopped cleanly$/);
    expect(html).toContain("A Restart with no clean stop before it usually means the process crashed or ran out of memory.");
    // One persimmon primary at most (the move button only shows with misplaced R2 files).
    expect(html.match(/ss-btn--primary/g) ?? []).toHaveLength(0);
  });

  it("says so when there's nothing yet, and is not found for anyone who isn't an admin", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN });
    session.user = await makeUser(ADMIN);
    const html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("No reports in the last 30 days.");
    expect(html).toContain("No starts recorded yet.");
    expect(html).toContain("local (not a Render deploy)");
    session.user = await makeUser("parent@example.com");
    await expect(AdminHealth({ searchParams: Promise.resolve({}) })).rejects.toThrow("not found");
  });

  it("is linked from the customers page, next to the other admin pages", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN });
    session.user = await makeUser(ADMIN);
    const html = renderToStaticMarkup(await AdminUsers({ searchParams: Promise.resolve({}) }));
    expect(html).toMatch(/<a [^>]*href="\/admin\/health"[^>]*>Site health<\/a>/);
  });

  it("gives an error report's digest, and none for the other kinds", async () => {
    await report({ kind: "error", why: "2283764829", path: "/e1", ago: 1000 });
    await report({ kind: "error", why: "", path: "/e2", ago: 2000 });
    await report({ kind: "stuck", why: "slow", path: "/s1", ago: 3000 });
    expect((await latestReports()).map((r) => [r.path, r.digest])).toEqual([
      ["/e1", "2283764829"],
      ["/e2", null],
      ["/s1", null],
    ]);
    await report({ kind: "page-error", why: "error:77aa", path: "/p1", ago: 4000 });
    await report({ kind: "page-error", why: "no-answer", path: "/p2", ago: 5000 });
    expect((await latestReports()).slice(3).map((r) => [r.path, r.digest])).toEqual([
      ["/p1", "77aa"],
      ["/p2", null],
    ]);
    expect((await reportCounts()).day).toEqual({ notes: 1, reloads: 0, healed: 0, errors: 2, pageErrors: 2, pollFails: 0 });
  });

  it("lists the newest 50 reports with the account's email", async () => {
    const parent = await makeUser("parent@example.com");
    for (let i = 0; i < 55; i++) await report({ path: `/p${i}`, ago: i * 1000, userId: i === 0 ? parent.id : null });
    const rows = await latestReports();
    expect(rows).toHaveLength(50);
    expect(rows[0]).toMatchObject({ path: "/p0", email: "parent@example.com" });
    expect(rows[1].email).toBeNull();
    expect((await reportCounts()).day).toEqual({ notes: 55, reloads: 0, healed: 0, errors: 0, pageErrors: 0, pollFails: 0 });
  });
});

describe("deleting an account", () => {
  it("keeps the account's reports but no longer linked to it, in the delete and in the later sweep", async () => {
    const parent = await makeUser("parent@example.com");
    const other = await makeUser("other@example.com");
    await report({ userId: parent.id });
    await report({ userId: other.id });
    const res = await deleteAccount(parent.id);
    expect(res.ok).toBe(true);
    expect(await db.clientReport.count()).toBe(2);
    expect(await db.clientReport.count({ where: { userId: parent.id } })).toBe(0);
    expect(await db.clientReport.count({ where: { userId: other.id } })).toBe(1);
    // A report that arrived while the delete ran is unlinked by the sweep.
    await report({ userId: parent.id });
    const sweep = await db.generationJob.findFirstOrThrow({ where: { userId: parent.id, type: "account.sweep" } });
    await sweepDeletedAccount(parent.id, sweep.id);
    expect(await db.clientReport.count({ where: { userId: parent.id } })).toBe(0);
    expect(await db.clientReport.count()).toBe(3);
  });
});
