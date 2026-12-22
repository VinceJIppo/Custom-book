import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { claimNext } from "@/lib/jobs/queue";
import { claimFilter, createWorkerLoop, handBackJobs, LIGHT_JOBS, MEMORY_STOPS_PER_JOB, parseWorkerId, PRINT_RENDER_JOBS, reclaimEarlierWorkersJobs, runJob, workerIdFor } from "@/lib/jobs/runner";
import { handlers } from "@/lib/jobs/handlers";
import { PrintMemoryStopError } from "@/lib/jobs/handlers/export";
import type { JobHandler } from "@/lib/jobs/types";
import { resetConfigCache } from "@/lib/config";
import { closeLimitBytes, closePrintBrowsers, memoryLimitBytes, readContainerMemory, REMIND_MS, startMemoryWatch, STUCK_MS, trackPrintBrowser, type MemoryReading } from "@/lib/jobs/memoryWatch";
import { makeUser, resetDb } from "./helpers";

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out waiting");
    await sleep(5);
  }
}

describe("the worker's slots beside a print render", () => {
  let userId: string;
  const saved: Partial<Record<keyof typeof handlers, JobHandler>> = {};
  const patch = (type: keyof typeof handlers, fn: JobHandler) => {
    saved[type] ??= handlers[type];
    handlers[type] = fn;
  };
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
  });
  afterEach(() => {
    for (const [type, fn] of Object.entries(saved)) handlers[type as keyof typeof handlers] = fn!;
  });
  const succeeded = () => db.generationJob.count({ where: { status: "succeeded" } });

  it("take only light jobs while a print render runs, and pictures once it is done", async () => {
    expect(LIGHT_JOBS).not.toContain("page.illustrate");
    for (const kind of PRINT_RENDER_JOBS) expect(LIGHT_JOBS).not.toContain(kind);
    let printing = false;
    let release: () => void = () => {};
    const printDone = new Promise<void>((r) => (release = r));
    const beside: string[] = [];
    patch("book.export", async () => {
      printing = true;
      await printDone;
      printing = false;
      return {};
    });
    patch("book.outline", async () => {
      if (printing) beside.push("book.outline");
      return {};
    });
    patch("page.illustrate", async () => {
      if (printing) beside.push("page.illustrate");
      return {};
    });
    await enqueue("book.export", {}, { userId });
    await enqueue("page.illustrate", { pageId: "p1" }, { userId });
    await enqueue("book.outline", {}, { userId });
    await enqueue("page.illustrate", { pageId: "p2" }, { userId });
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 2, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await until(() => beside.length === 1);
    await sleep(150);
    // The words ran beside the render; both pictures waited for it.
    expect(beside).toEqual(["book.outline"]);
    expect(await db.generationJob.count({ where: { type: "page.illustrate", status: "queued" } })).toBe(2);
    release();
    await until(async () => (await succeeded()) === 4);
    stopping = true;
    loop.wake();
    await running;
    expect(beside).toEqual(["book.outline"]);
  });

  it("take no new job while paused, and start again at once when woken", async () => {
    patch("book.finalize", async () => ({}));
    let paused = true;
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 2, leaseSeconds: 60, stopping: () => stopping, paused: () => paused, idleMs: 5, idleMaxMs: 5000 });
    const running = loop.run();
    await enqueue("book.finalize", {}, { userId });
    await sleep(200);
    expect(await succeeded()).toBe(0);
    paused = false;
    const woke = Date.now();
    loop.wake();
    await until(async () => (await succeeded()) === 1);
    // Well inside the 5 second wait a paused slot would otherwise sit out.
    expect(Date.now() - woke).toBeLessThan(2000);
    stopping = true;
    loop.wake();
    await running;
  });

  it("take anything but a print render while print renders wait for memory", async () => {
    const ran: string[] = [];
    patch("book.export", async () => (ran.push("book.export"), {}));
    patch("page.illustrate", async () => (ran.push("page.illustrate"), {}));
    await enqueue("book.export", {}, { userId });
    await enqueue("page.illustrate", { pageId: "p1" }, { userId });
    let holdPrints = true;
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 2, leaseSeconds: 60, stopping: () => stopping, holdPrints: () => holdPrints, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await until(() => ran.length === 1);
    await sleep(100);
    expect(ran).toEqual(["page.illustrate"]);
    holdPrints = false;
    await until(() => ran.length === 2);
    stopping = true;
    loop.wake();
    await running;
  });

  it("take anything but a second render beside one when PRINT_RENDER_SIDE_JOBS is all", () => {
    try {
      expect(claimFilter(true, false)).toEqual({ only: LIGHT_JOBS });
      process.env.PRINT_RENDER_SIDE_JOBS = "all";
      resetConfigCache();
      expect(claimFilter(true, false)).toEqual({ skip: PRINT_RENDER_JOBS });
      expect(claimFilter(false, true)).toEqual({ skip: PRINT_RENDER_JOBS });
      expect(claimFilter(false, false)).toEqual({});
    } finally {
      delete process.env.PRINT_RENDER_SIDE_JOBS;
      resetConfigCache();
    }
  });

  it("with PRINT_RENDER_SIDE_JOBS all, draw pictures beside a print render, still never two renders", async () => {
    process.env.PRINT_RENDER_SIDE_JOBS = "all";
    resetConfigCache();
    try {
      let release: () => void = () => {};
      const printDone = new Promise<void>((r) => (release = r));
      const beside: string[] = [];
      let printing = 0;
      patch("book.export", async () => {
        printing++;
        if (printing > 1) beside.push("second render");
        await printDone;
        printing--;
        return {};
      });
      patch("page.illustrate", async () => {
        if (printing) beside.push("page.illustrate");
        return {};
      });
      await enqueue("book.export", {}, { userId });
      await enqueue("book.export", {}, { userId });
      await enqueue("page.illustrate", { pageId: "p1" }, { userId });
      let stopping = false;
      const loop = createWorkerLoop({ workerId: "w-test", concurrency: 2, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
      const running = loop.run();
      await until(() => beside.length === 1);
      await sleep(100);
      expect(beside).toEqual(["page.illustrate"]);
      release();
      await until(async () => (await succeeded()) === 3);
      stopping = true;
      loop.wake();
      await running;
      expect(beside).toEqual(["page.illustrate"]);
    } finally {
      delete process.env.PRINT_RENDER_SIDE_JOBS;
      resetConfigCache();
    }
  });
});

describe("a print render stopped to free memory", () => {
  let userId: string;
  const saved = handlers["book.export"];
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
    handlers["book.export"] = async () => {
      throw new PrintMemoryStopError();
    };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    handlers["book.export"] = saved;
    vi.restoreAllMocks();
  });

  it("waits for memory without using a try, a few times, then fails like any other try", async () => {
    expect(MEMORY_STOPS_PER_JOB).toBe(2);
    const exp = await enqueue("book.export", { exportId: "e1" }, { userId, maxAttempts: 2 });
    // Its last try: without this it would fail for good, and the book's print files would never be made.
    await db.generationJob.update({ where: { id: exp.id }, data: { attempts: 1 } });
    const runOnce = async () => {
      await db.generationJob.update({ where: { id: exp.id }, data: { runAfter: new Date(0) } });
      const job = await claimNext("w-test", 60);
      expect(job?.id).toBe(exp.id);
      await runJob(job!);
      return db.generationJob.findUniqueOrThrow({ where: { id: exp.id } });
    };
    for (let stop = 1; stop <= MEMORY_STOPS_PER_JOB; stop++) {
      const after = await runOnce();
      expect(after).toMatchObject({ status: "queued", attempts: 1, lockedBy: null, payload: { exportId: "e1", memoryStops: stop } });
      expect(after.runAfter.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    }
    const last = await runOnce();
    expect(last.status).toBe("failed");
    expect(last.error).toMatch(/Please press Make print files again later/);
  });
});

describe("a worker asked to stop", () => {
  let userId: string;
  const saved: Partial<Record<keyof typeof handlers, JobHandler>> = {};
  const patch = (type: keyof typeof handlers, fn: JobHandler) => {
    saved[type] ??= handlers[type];
    handlers[type] = fn;
  };
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
  });
  afterEach(() => {
    for (const [type, fn] of Object.entries(saved)) handlers[type as keyof typeof handlers] = fn!;
    vi.restoreAllMocks();
  });
  const row = (id: string) => db.generationJob.findUniqueOrThrow({ where: { id } });

  it("gives back a job still running, without using a try, and no other worker may start it before this one is gone", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let fail: (err: Error) => void = () => {};
    let started = 0;
    patch("book.finalize", async () => {
      started++;
      return new Promise<never>((_, reject) => (fail = reject));
    });
    const mine = await enqueue("book.finalize", {}, { userId, maxAttempts: 1 });
    const other = await enqueue("book.finalize", {}, { userId });
    await db.generationJob.update({ where: { id: other.id }, data: { status: "running", attempts: 1, lockedBy: "w-new", lockedUntil: new Date(Date.now() + 60_000) } });
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-old", concurrency: 1, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await until(() => started === 1);
    stopping = true;
    loop.wake();
    // Out of time: the job goes back in the queue, for a moment when this worker is surely gone.
    const before = Date.now();
    expect(await handBackJobs("w-old", 20_000)).toBe(1);
    const back = await row(mine.id);
    expect(back).toMatchObject({ status: "queued", attempts: 0, lockedBy: null, lockedUntil: null });
    expect(back.runAfter.getTime()).toBeGreaterThanOrEqual(before + 20_000);
    expect(await claimNext("w-new", 60)).toBeNull();
    // Its print browser closing (or anything else ending it here now) is not a failed try.
    fail(new Error("Target page, context or browser has been closed"));
    await running;
    expect(await row(mine.id)).toEqual(back);
    // Another worker's job is never touched.
    expect(await row(other.id)).toMatchObject({ status: "running", lockedBy: "w-new", attempts: 1 });
    // The new worker takes it when its time has come, as its first try.
    await db.generationJob.update({ where: { id: mine.id }, data: { runAfter: new Date() } });
    expect(await claimNext("w-new", 60)).toMatchObject({ id: mine.id, attempts: 1 });
  });

  it("counts the try of an order it gives back, so the next one asks the printer for it before sending it again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const held = { status: "running", attempts: 1, lockedBy: "w-old", lockedUntil: new Date(Date.now() + 60_000) };
    const order = await enqueue("order.submit", { orderId: "o1" }, { userId, maxAttempts: 5 });
    const picture = await enqueue("page.illustrate", {}, { userId });
    await db.generationJob.updateMany({ data: held });
    expect(await handBackJobs("w-old", 0)).toBe(2);
    expect(await row(order.id)).toMatchObject({ status: "queued", attempts: 1, lockedBy: null, lockedUntil: null });
    expect(await row(picture.id)).toMatchObject({ status: "queued", attempts: 0, lockedBy: null, lockedUntil: null });
    // submitOrder looks for the print job from its second try on.
    expect(await claimNext("w-new", 60, { only: ["order.submit"] })).toMatchObject({ id: order.id, attempts: 2 });
  });

  it("records a job that still finishes after it was given back as done, so nobody does it again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let finish: () => void = () => {};
    const done = new Promise<void>((r) => (finish = r));
    let started = false;
    patch("book.finalize", async () => {
      started = true;
      await done;
      return {};
    });
    const job = await enqueue("book.finalize", {}, { userId });
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-old", concurrency: 1, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await until(() => started);
    stopping = true;
    await handBackJobs("w-old", 20_000);
    finish();
    await running;
    expect((await row(job.id)).status).toBe("succeeded");
    expect(await handBackJobs("w-old", 20_000)).toBe(0);
  });

  it("puts a job it was just taking back in its place at once, and stops without waiting out an idle spell", async () => {
    let ran = 0;
    patch("book.finalize", async () => (ran++, {}));
    const job = await enqueue("book.finalize", {}, { userId });
    let stopping = false;
    // The signal comes while the claim is on its way to the database.
    const updateMany = db.generationJob.updateMany.bind(db.generationJob);
    const spy = vi.spyOn(db.generationJob, "updateMany").mockImplementation(((args: Parameters<typeof updateMany>[0]) => {
      if ((args.data as { status?: string }).status === "running") stopping = true;
      return updateMany(args);
    }) as unknown as typeof db.generationJob.updateMany);
    const loop = createWorkerLoop({ workerId: "w-old", concurrency: 2, leaseSeconds: 60, stopping: () => stopping, idleMs: 5000, idleMaxMs: 5000 });
    const asked = Date.now();
    await loop.run();
    spy.mockRestore();
    expect(Date.now() - asked).toBeLessThan(3000);
    expect(ran).toBe(0);
    expect(loop.running()).toBe(0);
    expect(await row(job.id)).toMatchObject({ status: "queued", attempts: 0, lockedBy: null, runAfter: job.runAfter });
    expect(await claimNext("w-new", 60)).toMatchObject({ id: job.id, attempts: 1 });
  });
});

describe("taking back an earlier worker's jobs after a restart", () => {
  let userId: string;
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
  });

  it("puts the host name and process in the worker's id", () => {
    const id = workerIdFor("srv-d1abc-7f9xk", 4321);
    expect(id).toMatch(/^worker-srv-d1abc-7f9xk-4321-[0-9a-f]{6}$/);
    expect(parseWorkerId(id)).toEqual({ host: "srv-d1abc-7f9xk", pid: 4321 });
    expect(workerIdFor("we!rd host_name", 7)).toMatch(/^worker-werdhostname-7-[0-9a-f]{6}$/);
    // A long container name keeps its end, where what tells containers apart is.
    const long = "srv-" + "a".repeat(56);
    expect(parseWorkerId(workerIdFor(`${long}-old1`, 7))!.host).not.toBe(parseWorkerId(workerIdFor(`${long}-new2`, 7))!.host);
    expect(parseWorkerId(workerIdFor(`${long}-new2`, 7))!.host.endsWith("-new2")).toBe(true);
    // Ids from before host names, and scripts' own, are not workers on any host.
    expect(parseWorkerId("worker-123-abcdef")).toBeNull();
    expect(parseWorkerId("inline-1a2b3c4d")).toBeNull();
  });

  /** A job some worker is running, with a lease that still has minutes left. */
  async function heldBy(lockedBy: string, attempts = 1) {
    const job = await enqueue("book.finalize", {}, { userId, maxAttempts: 3 });
    await db.generationJob.update({ where: { id: job.id }, data: { status: "running", attempts, lockedBy, lockedUntil: new Date(Date.now() + 5 * 60_000) } });
    return job.id;
  }
  const statusOf = async (id: string) => (await db.generationJob.findUniqueOrThrow({ where: { id } })).status;

  it("only from a stopped worker on the same host, never another host's, a live one's or its own", async () => {
    const me = workerIdFor("host-a", 500);
    const dead = await heldBy(workerIdFor("host-a", 400));
    const lastTry = await heldBy(workerIdFor("host-a", 400), 3);
    // A new container counts its processes from the start again: this worker may have the earlier one's id.
    const samePid = await heldBy(workerIdFor("host-a", 500));
    const otherHost = await heldBy(workerIdFor("host-b", 400));
    const alive = await heldBy(workerIdFor("host-a", 401));
    const mine = await heldBy(me);
    const older = await heldBy("worker-400-abcdef");
    const r = await reclaimEarlierWorkersJobs(me, { running: (pid) => pid === 401, settleMs: 50 });
    expect({ requeued: r.requeued, failed: r.failed }).toEqual({ requeued: 1, failed: 1 });
    expect(await statusOf(dead)).toBe("queued");
    expect(await statusOf(lastTry)).toBe("failed");
    // Its own process id: taken back only once its lease shows nobody renews it.
    expect(await statusOf(samePid)).toBe("running");
    expect(await r.later).toEqual({ requeued: 1, failed: 0 });
    expect(await statusOf(samePid)).toBe("queued");
    for (const id of [otherHost, alive, mine, older]) expect(await statusOf(id)).toBe("running");
  });

  it("never from a live worker that only shares this one's host name and process id", async () => {
    // Another container whose name came out the same, its worker with the same process id, still running.
    const other = workerIdFor("host-a", 500);
    const live = await heldBy(other);
    const stopped = await heldBy(other);
    const r = await reclaimEarlierWorkersJobs(workerIdFor("host-a", 500), { settleMs: 300 });
    expect(r.requeued).toBe(0);
    // Its heartbeat renews the lease of the job it is running meanwhile.
    await sleep(100);
    await db.generationJob.update({ where: { id: live }, data: { lockedUntil: new Date(Date.now() + 5 * 60_000) } });
    expect(await r.later).toEqual({ requeued: 1, failed: 0 });
    expect(await statusOf(live)).toBe("running");
    expect(await statusOf(stopped)).toBe("queued");
  });

  it("asks this machine whether the earlier worker's process is still there", async () => {
    const me = workerIdFor();
    const gone = await heldBy(workerIdFor(os.hostname(), 2 ** 22 + 12345));
    const parent = await heldBy(workerIdFor(os.hostname(), process.ppid));
    await reclaimEarlierWorkersJobs(me);
    expect(await statusOf(gone)).toBe("queued");
    expect(await statusOf(parent)).toBe("running");
  });
});

describe("the memory watch", () => {
  const dirs: string[] = [];
  const cgroup = (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgroup-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    return dir;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("reads the container's memory less the file cache the kernel can drop, from cgroup v2 or v1, or nothing", () => {
    // Active file cache can be dropped too; shared memory (Chromium's) counts as file cache but can't.
    const v2 = cgroup({ "memory.current": `${1900 * MB}\n`, "memory.max": `${2048 * MB}\n`, "memory.stat": `anon ${1500 * MB}\nfile ${350 * MB}\nfile_mapped ${40 * MB}\nshmem ${50 * MB}\ninactive_file ${200 * MB}\nactive_file ${150 * MB}\n` });
    expect(readContainerMemory(v2)).toEqual({ usedBytes: 1600 * MB, maxBytes: 2048 * MB, source: "cgroup v2" });
    expect(readContainerMemory(cgroup({ "memory.current": "1000\n", "memory.max": "max\n" }))).toEqual({ usedBytes: 1000, maxBytes: null, source: "cgroup v2" });
    const v1 = cgroup({ "memory/memory.usage_in_bytes": `${800 * MB}`, "memory/memory.limit_in_bytes": "9223372036854771712", "memory/memory.stat": `cache ${999 * MB}\ntotal_cache ${150 * MB}\ntotal_shmem ${50 * MB}\n` });
    expect(readContainerMemory(v1)).toEqual({ usedBytes: 700 * MB, maxBytes: null, source: "cgroup v1" });
    expect(readContainerMemory(cgroup({}))).toBeNull();
  });

  it("stays under 85% of the container's limit, or WORKER_MEMORY_LIMIT_MB, and does nothing without either", () => {
    const r: MemoryReading = { usedBytes: 0, maxBytes: 2000 * MB, source: "cgroup v2" };
    expect(memoryLimitBytes(r)).toBe(Math.floor(2000 * MB * 0.85));
    expect(memoryLimitBytes(r, 1500)).toBe(1500 * MB);
    expect(memoryLimitBytes(r, 0)).toBeNull();
    expect(memoryLimitBytes({ ...r, maxBytes: null })).toBeNull();
    expect(memoryLimitBytes({ ...r, maxBytes: null }, 1700)).toBe(1700 * MB);
    expect(memoryLimitBytes(null, 1700)).toBeNull();
    expect(startMemoryWatch({ read: () => null, running: () => 0, onHigh: vi.fn(), onLow: vi.fn(), onStuck: vi.fn() })).toBeNull();
    expect(startMemoryWatch({ read: () => ({ ...r, maxBytes: null }), running: () => 0, onHigh: vi.fn(), onLow: vi.fn(), onStuck: vi.fn() })).toBeNull();
  });

  /** A watch over readings the test sets, on a 2000 MB container (its limit is 1700 MB). */
  function watch(opts: { running?: () => number; ownMb?: number | (() => number) } = {}) {
    let usedMb = 1000;
    const calls = { high: 0, low: 0, stuck: 0, critical: 0 };
    const own = opts.ownMb;
    const w = startMemoryWatch({
      read: () => ({ usedBytes: usedMb * MB, maxBytes: 2000 * MB, source: "cgroup v2" }),
      running: opts.running ?? (() => 0),
      ownBytes: () => (typeof own === "function" ? own() : (own ?? 100)) * MB,
      onHigh: () => calls.high++,
      onCritical: () => calls.critical++,
      onLow: () => calls.low++,
      onStuck: () => calls.stuck++,
      everyMs: 3600_000,
    })!;
    return { w, calls, set: (mb: number) => (usedMb = mb) };
  }

  it("goes high above the limit (once an episode, logged once) and low again only well under it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { w, calls, set } = watch();
    expect(w.limitBytes).toBe(Math.floor(2000 * MB * 0.85));
    await w.check();
    expect(w.high()).toBe(false);
    set(1750);
    await w.check();
    set(1800);
    await w.check();
    expect(w.high()).toBe(true);
    expect(calls.high).toBe(1);
    // Just under the limit is not enough: it waits until memory is well under it.
    set(1600);
    await w.check();
    expect(w.high()).toBe(true);
    set(1500);
    await w.check();
    expect(w.high()).toBe(false);
    expect(calls.low).toBe(1);
    set(1900);
    await w.check();
    expect(calls.high).toBe(2);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("Memory is running low"))).toHaveLength(2);
    w.stop();
  });

  it("starts high when the worker starts short of memory, before any job could be taken", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const onHigh = vi.fn();
    const w = startMemoryWatch({ read: () => ({ usedBytes: 1900 * MB, maxBytes: 2000 * MB, source: "cgroup v2" }), running: () => 0, onHigh, onLow: vi.fn(), onStuck: vi.fn(), everyMs: 3600_000 })!;
    expect(w.high()).toBe(true);
    expect(onHigh).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it("restarts the worker when memory stays high with no job running and the worker holds much of it, once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { w, calls, set } = watch({ ownMb: 600 });
    set(1800);
    const t0 = 1_000_000;
    await w.check(t0);
    await w.check(t0 + 1000);
    await w.check(t0 + STUCK_MS - 1000);
    expect(calls.stuck).toBe(0);
    await w.check(t0 + STUCK_MS + 1000);
    expect(calls.stuck).toBe(1);
    await w.check(t0 + 2 * STUCK_MS + 1000);
    expect(calls.stuck).toBe(1);
    w.stop();
  });

  it("leaves a print render running above its limit, and closes the browser only near the container's own limit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { w, calls, set } = watch({ running: () => 1 });
    expect(closeLimitBytes({ usedBytes: 0, maxBytes: 2000 * MB, source: "cgroup v2" }, w.limitBytes)).toBe(Math.floor(2000 * MB * 0.95));
    // A render peaking at 1.8 GB of 2 GB: no new job, but it carries on.
    set(1800);
    await w.check(0);
    expect(w.high()).toBe(true);
    expect(calls.critical).toBe(0);
    set(1950);
    await w.check(1000);
    await w.check(2000);
    expect(calls.critical).toBe(1);
    // Ready again for the next episode once memory is back under the limit.
    set(1600);
    await w.check(3000);
    set(1960);
    await w.check(4000);
    expect(calls.critical).toBe(2);
    w.stop();
  });

  it("takes jobs again, but no print render, when memory stays high and little of it is the worker's", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    let ownMb = 150;
    const { w, calls, set } = watch({ ownMb: () => ownMb });
    // The website (or the kernel) holds the memory: an idle worker's wait frees nothing.
    set(1800);
    await w.check(0);
    expect(w.high()).toBe(true);
    // Nothing running from here.
    await w.check(1000);
    await w.check(STUCK_MS);
    expect(w.high()).toBe(true);
    await w.check(STUCK_MS + 1000);
    expect(w.high()).toBe(false);
    expect(w.holdPrints()).toBe(true);
    expect(calls.low).toBe(1);
    expect(calls.stuck).toBe(0);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("little of it is the worker's"))).toHaveLength(1);
    // It doesn't go back and forth while memory stays where it is, over a whole day.
    for (let t = STUCK_MS + 6000; t < 24 * 3600_000; t += 5 * 60_000) await w.check(t);
    expect(w.high()).toBe(false);
    expect(w.holdPrints()).toBe(true);
    expect(calls.high).toBe(1);
    // A line in the log every 10 minutes while print files wait.
    expect(REMIND_MS).toBe(10 * 60_000);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("print files still wait")).length).toBeGreaterThan(100);
    // Once memory falls, print files are made again.
    set(1500);
    await w.check(24 * 3600_000);
    expect(w.holdPrints()).toBe(false);
    expect(calls.low).toBe(2);
    w.stop();

    // If the worker itself grows to hold much of it, it stops taking jobs again.
    const again = watch({ ownMb: () => ownMb });
    again.set(1800);
    await again.w.check(0);
    await again.w.check(1000);
    await again.w.check(STUCK_MS + 1000);
    expect(again.w.holdPrints()).toBe(true);
    ownMb = 500;
    await again.w.check(STUCK_MS + 6000);
    expect(again.w.high()).toBe(true);
    expect(again.w.holdPrints()).toBe(false);
    expect(again.calls.high).toBe(2);
    again.w.stop();
  });

  it("never restarts the worker while a job runs, or when the memory is not the worker's", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    let jobs = 1;
    const busy = watch({ ownMb: 600, running: () => jobs });
    busy.set(1800);
    await busy.w.check(0);
    await busy.w.check(STUCK_MS + 1000);
    expect(busy.calls.stuck).toBe(0);
    // Its idle time starts when the last job ends.
    jobs = 0;
    await busy.w.check(STUCK_MS + 2000);
    await busy.w.check(2 * STUCK_MS);
    expect(busy.calls.stuck).toBe(0);
    await busy.w.check(2 * STUCK_MS + 3000);
    expect(busy.calls.stuck).toBe(1);
    // A fresh worker holds little: a restart would not help (it takes jobs again instead, above).
    const small = watch({ ownMb: 150 });
    small.set(1800);
    await small.w.check(0);
    await small.w.check(1000);
    await small.w.check(10 * STUCK_MS);
    expect(small.calls.stuck).toBe(0);
    expect(small.w.holdPrints()).toBe(true);
    busy.w.stop();
    small.w.stop();
  });

  it("closes the print browsers it was told about, and says so to the render", async () => {
    const browser = { close: vi.fn(async () => undefined) };
    const tracked = trackPrintBrowser(browser);
    expect(tracked.closedForMemory()).toBe(false);
    expect(await closePrintBrowsers()).toBe(1);
    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(tracked.closedForMemory()).toBe(true);
    tracked.done();
    expect(await closePrintBrowsers()).toBe(0);
  });
});
