import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { recordWorkerHeartbeat, warnIfWorkerStopped, workerStatus, oldestWaitingJob } from "@/lib/jobs/heartbeat";
import { GET } from "@/app/api/health/route";
import { register } from "@/instrumentation";
import { HOUR, DAY } from "@/lib/rateLimit";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const MINUTE = 60_000;

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

/** Moves the worker's check-ins back in time. */
const ageHeartbeats = (ms: number) => db.rateEvent.updateMany({ where: { kind: "worker.heartbeat" }, data: { createdAt: new Date(Date.now() - ms) } });
/** Moves the warning records (and their send claims) back in time. */
const ageWarnings = (ms: number) => db.rateEvent.updateMany({ where: { kind: "admin.alert" }, data: { createdAt: new Date(Date.now() - ms) } });
const warnings = () => db.rateEvent.count({ where: { kind: "admin.alert", key: { startsWith: "worker-stopped:" } } });

let email: RecordingEmail;
beforeEach(async () => {
  await resetDb();
  email = new RecordingEmail();
  resetProviders({ email });
  setEnv({ ADMIN_EMAILS: ADMIN });
});
afterEach(() => {
  setEnv({ ADMIN_EMAILS: undefined });
  resetProviders();
});

describe("the worker's check-in", () => {
  it("the worker counts as running only after a recent check-in", async () => {
    expect(await workerStatus()).toEqual({ lastSeen: null, ok: false });
    await recordWorkerHeartbeat();
    const now = await workerStatus();
    expect(now.ok).toBe(true);
    expect(now.lastSeen).toBeInstanceOf(Date);
    await ageHeartbeats(16 * MINUTE);
    expect((await workerStatus()).ok).toBe(false);
  });

  it("shows how long the oldest due job has waited", async () => {
    expect(await oldestWaitingJob()).toBeNull();
    const { id: userId } = await makeUser();
    const due = new Date(Date.now() - 3 * MINUTE);
    await db.generationJob.create({ data: { type: "page.illustrate", status: "queued", payload: {}, userId, runAfter: due } });
    await db.generationJob.create({ data: { type: "page.illustrate", status: "queued", payload: {}, userId, runAfter: new Date(Date.now() + HOUR) } });
    await db.generationJob.create({ data: { type: "page.illustrate", status: "running", payload: {}, userId, runAfter: new Date(Date.now() - HOUR) } });
    expect(await oldestWaitingJob()).toEqual(due);
  });
});

describe("warning the admins when the worker stops", () => {
  it("the website emails the admins once a day while the worker is stopped", async () => {
    await recordWorkerHeartbeat();
    await ageHeartbeats(2 * HOUR);
    expect(await warnIfWorkerStopped({ webUpMs: 20 * MINUTE })).toBe(true);
    const mail = email.to(ADMIN);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("[StoryStar] The background worker has stopped");
    expect(mail[0].text).toContain("/admin/health");
    expect(mail[0].text).toMatch(/last checked in at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    expect(mail[0].text).not.toMatch(/[\u2013\u2014]/);
    expect(await warnIfWorkerStopped({ webUpMs: 25 * MINUTE })).toBe(false);
    expect(email.to(ADMIN)).toHaveLength(1);
    // A day later, still stopped: one more.
    await ageWarnings(DAY + MINUTE);
    expect(await warnIfWorkerStopped({ webUpMs: DAY })).toBe(true);
    expect(email.to(ADMIN)).toHaveLength(2);
  });

  it("no warning just after the website starts or while the worker checks in", async () => {
    expect(await warnIfWorkerStopped({ webUpMs: 2 * MINUTE })).toBe(false);
    await recordWorkerHeartbeat();
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(false);
    expect(email.attempts).toHaveLength(0);
    expect(await warnings()).toBe(0);
  });

  it("warns when the worker has never checked in", async () => {
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(true);
    expect(email.to(ADMIN)[0].text).toContain("hasn't checked in at all");
  });

  it("a warning that fails to send is tried again", async () => {
    await recordWorkerHeartbeat();
    await ageHeartbeats(HOUR);
    email.failAll = true;
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(false);
    expect(await warnings()).toBe(0);
    email.failAll = false;
    // The website's next look, 5 minutes on.
    await db.rateEvent.updateMany({ where: { kind: "admin.alert", key: { startsWith: "sending:" } }, data: { createdAt: new Date(Date.now() - 5 * MINUTE) } });
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(true);
    expect(email.to(ADMIN)).toHaveLength(1);
    expect(email.to(ADMIN)[0].idempotencyKey).toBe(email.attempts[0].idempotencyKey);
    expect(await warnings()).toBe(1);
  });

  it("a new outage gets its own warning", async () => {
    await recordWorkerHeartbeat();
    await ageHeartbeats(HOUR);
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(true);
    // The worker comes back, then stops again the same day.
    await recordWorkerHeartbeat();
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(false);
    await db.rateEvent.updateMany({ where: { kind: "worker.heartbeat", createdAt: { gte: new Date(Date.now() - MINUTE) } }, data: { createdAt: new Date(Date.now() - 20 * MINUTE) } });
    expect(await warnIfWorkerStopped({ webUpMs: HOUR })).toBe(true);
    expect(email.to(ADMIN)).toHaveLength(2);
  });

  it("checks from several website processes at the same moment send one warning", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => warnIfWorkerStopped({ webUpMs: HOUR })));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(email.to(ADMIN)).toHaveLength(1);
  });
});

describe("the health check", () => {
  const health = async (path = "/api/health") => {
    const res = await GET(new Request(`http://localhost${path}`));
    return { status: res.status, body: await res.json(), cache: res.headers.get("Cache-Control") };
  };

  const TOKEN = "health-token-for-tests-0123456789";
  afterEach(() => setEnv({ HEALTH_TOKEN: undefined }));

  it("stays 200 for the host and tells the public nothing about the worker", async () => {
    expect(await health()).toEqual({ status: 200, body: { ok: true }, cache: "no-store" });
    await recordWorkerHeartbeat();
    expect(await health()).toEqual({ status: 200, body: { ok: true }, cache: "no-store" });
  });

  it("reports the worker only to a monitor with HEALTH_TOKEN, with 503 while it is late", async () => {
    // No HEALTH_TOKEN set: nobody gets the worker status, whatever token they send.
    expect(await health("/api/health?worker=1")).toMatchObject({ status: 403, body: { ok: false } });
    expect(await health("/api/health?worker=1&token=")).toMatchObject({ status: 403, body: { ok: false } });
    setEnv({ HEALTH_TOKEN: TOKEN });
    expect(await health("/api/health?worker=1")).toMatchObject({ status: 403, body: { ok: false } });
    expect(await health(`/api/health?worker=1&token=${TOKEN}x`)).toMatchObject({ status: 403, body: { ok: false } });
    expect(await health(`/api/health?worker=1&token=${TOKEN}`)).toEqual({ status: 503, body: { ok: true, worker: "late" }, cache: "no-store" });
    await recordWorkerHeartbeat();
    expect(await health(`/api/health?worker=1&token=${TOKEN}`)).toEqual({ status: 200, body: { ok: true, worker: "ok" }, cache: "no-store" });
    // A token alone, without worker=1, is the plain host check.
    expect(await health(`/api/health?token=${TOKEN}`)).toEqual({ status: 200, body: { ok: true }, cache: "no-store" });
  });

  it("answers the host from the website alone: a slow or failing database never fails it", async () => {
    const count = vi.spyOn(db.user, "count").mockRejectedValue(new Error("Timed out fetching a new connection from the connection pool"));
    try {
      expect(await health()).toEqual({ status: 200, body: { ok: true }, cache: "no-store" });
      expect(count).not.toHaveBeenCalled();
      // A database that never answers doesn't hold the host's check either.
      count.mockImplementation(() => new Promise(() => {}) as never);
      const answered = await Promise.race([health(), new Promise((r) => setTimeout(() => r("timed out"), 1000))]);
      expect(answered).toEqual({ status: 200, body: { ok: true }, cache: "no-store" });
    } finally {
      count.mockRestore();
    }
  });

  it("the monitor's address still checks the database, after the token", async () => {
    const count = vi.spyOn(db.user, "count").mockRejectedValue(new Error("Can't reach database server"));
    try {
      // Without the token nothing is checked.
      expect(await health("/api/health?worker=1")).toMatchObject({ status: 403, body: { ok: false } });
      expect(count).not.toHaveBeenCalled();
      setEnv({ HEALTH_TOKEN: TOKEN });
      await recordWorkerHeartbeat();
      expect(await health(`/api/health?worker=1&token=${TOKEN}`)).toEqual({ status: 503, body: { ok: false }, cache: "no-store" });
      expect(count).toHaveBeenCalledTimes(1);
    } finally {
      count.mockRestore();
    }
  });
});

describe("the website's watch on the worker", () => {
  const g = globalThis as { __storystarWorkerWatch?: boolean };
  const env = { NEXT_RUNTIME: process.env.NEXT_RUNTIME, NODE_ENV: process.env.NODE_ENV };
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    delete g.__storystarWorkerWatch;
    setEnv(env);
  });

  it("runs only in production", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    setEnv({ NEXT_RUNTIME: "nodejs", NODE_ENV: "development" });
    await register();
    expect(g.__storystarWorkerWatch).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    setEnv({ NODE_ENV: "production" });
    await register();
    expect(g.__storystarWorkerWatch).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    // Once per process.
    await register();
    expect(vi.getTimerCount()).toBe(1);
  });
});
