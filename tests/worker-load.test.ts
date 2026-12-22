import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright";
import sharp from "sharp";
import { db } from "@/lib/db";
import { claimNext, enqueue } from "@/lib/jobs/queue";
import { createWorkerLoop, PRINT_RENDER_JOBS, runJob } from "@/lib/jobs/runner";
import { handlers } from "@/lib/jobs/handlers";
import type { JobHandler } from "@/lib/jobs/types";
import { PRINT_BROWSER_ARGS, PRINT_RENDER_LIMIT_MS, PrintTimeLimitError, withPrintBrowser } from "@/lib/print/render";
import { fillMissingScreenCopies } from "@/lib/images/screenBackfill";
import { forgetScreenCopies, screenKeyFor } from "@/lib/images/screen";
import { getStorage } from "@/lib/storage";
import { createChild } from "@/lib/children/service";
import { makeUser, resetDb } from "./helpers";

// A give-up path that a test can hold up (like a slow email), to see that claims never wait for it.
const giveUp = vi.hoisted(() => ({ hold: null as Promise<void> | null, calls: 0 }));
vi.mock("@/lib/orders/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/orders/service")>();
  return {
    ...real,
    submitGaveUp: async (...args: Parameters<typeof real.submitGaveUp>) => {
      if (!giveUp.hold) return real.submitGaveUp(...args);
      giveUp.calls++;
      await giveUp.hold;
    },
  };
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `check` is true (or fails the test after `ms`). */
async function until(check: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out waiting");
    await sleep(5);
  }
}

/** A stand-in for Playwright's browser: counts how many are open, and ends work in flight when closed, as the real one does. */
function fakeBrowsers() {
  const state = { open: 0, most: 0, launched: 0, closed: 0 };
  const launch = async () => {
    state.launched++;
    state.open++;
    state.most = Math.max(state.most, state.open);
    const closers: Array<() => void> = [];
    let isClosed = false;
    const browser = {
      close: async () => {
        if (isClosed) return;
        isClosed = true;
        state.open--;
        state.closed++;
        for (const c of closers) c();
      },
      /** Work that runs until the browser closes (then fails, like a page call on a closed browser). */
      busyUntilClosed: () =>
        new Promise<never>((_, reject) => closers.push(() => reject(new Error("Target page, context or browser has been closed")))),
    };
    return browser as unknown as Browser;
  };
  return { state, launch };
}
const busyUntilClosed = (b: Browser) => (b as unknown as { busyUntilClosed: () => Promise<never> }).busyUntilClosed();

describe("print renders", () => {
  it("start Chromium lean: one renderer, one raster thread, no GPU, no /dev/shm", () => {
    expect(PRINT_BROWSER_ARGS).toEqual(expect.arrayContaining(["--disable-dev-shm-usage", "--renderer-process-limit=1", "--num-raster-threads=1", "--disable-gpu"]));
    expect(PRINT_RENDER_LIMIT_MS).toBe(10 * 60_000);
  });

  it("run one at a time in a process, and every browser is closed, also after an error", async () => {
    const { state, launch } = fakeBrowsers();
    const render = (i: number) =>
      withPrintBrowser(
        async () => {
          await sleep(15);
          if (i === 1) throw new Error("bad page");
          return i;
        },
        { launch },
      );
    const results = await Promise.allSettled([0, 1, 2, 3].map(render));
    expect(state.most).toBe(1);
    expect(state.launched).toBe(4);
    expect(state.closed).toBe(4);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
    expect((results[1] as PromiseRejectedResult).reason.message).toBe("bad page");
  });

  it("a render past its time limit has its browser closed and fails, and the next render starts only after it", async () => {
    const { state, launch } = fakeBrowsers();
    const order: string[] = [];
    const stuck = withPrintBrowser(
      async (b) => {
        order.push("stuck started");
        try {
          return await busyUntilClosed(b);
        } finally {
          order.push("stuck ended");
        }
      },
      { launch, limitMs: 40 },
    );
    const next = withPrintBrowser(
      async () => {
        order.push("next started");
        return "ok";
      },
      { launch, limitMs: 1000 },
    );
    const err = await stuck.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrintTimeLimitError);
    expect((err as Error).message).toBe("Making the print files took more than 1 second, so it was stopped.");
    // Not permanent: the job tries again like after any other error.
    expect((err as { permanent?: boolean }).permanent).toBeFalsy();
    expect(await next).toBe("ok");
    expect(order).toEqual(["stuck started", "stuck ended", "next started"]);
    expect(state.most).toBe(1);
    expect(state.open).toBe(0);
    expect(new PrintTimeLimitError(PRINT_RENDER_LIMIT_MS).message).toBe("Making the print files took more than 10 minutes, so it was stopped.");
  });
});

describe("the worker's job slots", () => {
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
    giveUp.hold = null;
  });

  const succeeded = () => db.generationJob.count({ where: { status: "succeeded" } });

  it("run print renders one at a time, while the other slots keep running light jobs", async () => {
    expect(PRINT_RENDER_JOBS).toEqual(["book.export"]);
    let exporting = 0;
    let mostExports = 0;
    let othersBesideExport = 0;
    patch("book.export", async () => {
      exporting++;
      mostExports = Math.max(mostExports, exporting);
      await sleep(80);
      exporting--;
      return {};
    });
    patch("book.finalize", async () => {
      if (exporting) othersBesideExport++;
      await sleep(10);
      return {};
    });
    for (let i = 0; i < 3; i++) await enqueue("book.export", { n: i }, { userId });
    for (let i = 0; i < 4; i++) await enqueue("book.finalize", { n: i }, { userId });
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 3, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await until(async () => (await succeeded()) === 7);
    stopping = true;
    loop.wake();
    await running;
    expect(mostExports).toBe(1);
    expect(othersBesideExport).toBeGreaterThan(0);
    expect(loop.running()).toBe(0);
  });

  it("an idle slot looks for work less and less often, and at the normal rate again once a job is found", async () => {
    let seenWhileRunning = -1;
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 1, leaseSeconds: 60, stopping: () => stopping, idleMs: 10, idleMaxMs: 80 });
    patch("book.finalize", async () => {
      seenWhileRunning = loop.idleMs();
      return {};
    });
    const running = loop.run();
    await until(() => loop.idleMs() === 80);
    await sleep(100);
    expect(loop.idleMs()).toBe(80); // never past the longest wait
    const queuedAt = Date.now();
    await enqueue("book.finalize", {}, { userId });
    await until(async () => (await succeeded()) === 1);
    expect(Date.now() - queuedAt).toBeLessThan(1000); // well inside the 5 seconds an idle worker could otherwise wait
    expect(seenWhileRunning).toBe(10);
    stopping = true;
    loop.wake();
    await running;
  });

  it("a stopping worker doesn't sit out a long idle wait", async () => {
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 2, leaseSeconds: 60, stopping: () => stopping, idleMs: 5000, idleMaxMs: 5000 });
    const running = loop.run();
    await sleep(50);
    const t = Date.now();
    stopping = true;
    loop.wake();
    await running;
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("a slow clean-up after an abandoned job never holds up the slots' claims, and the worker waits for it before it exits", async () => {
    let release: () => void = () => {};
    giveUp.hold = new Promise<void>((r) => (release = r));
    giveUp.calls = 0;
    // An order job whose worker died on its last try: its clean-up (submitGaveUp) is held up.
    const abandoned = await enqueue("order.submit", { orderId: "o-abandoned" }, { userId, maxAttempts: 2 });
    await db.generationJob.update({ where: { id: abandoned.id }, data: { status: "running", attempts: 2, lockedBy: "gone", lockedUntil: new Date(Date.now() - 60_000) } });
    patch("book.finalize", async () => ({}));
    for (let i = 0; i < 3; i++) await enqueue("book.finalize", { n: i }, { userId });
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 3, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await until(async () => (await succeeded()) === 3);
    expect(giveUp.calls).toBe(1);
    expect((await db.generationJob.findUniqueOrThrow({ where: { id: abandoned.id } })).status).toBe("failed");
    stopping = true;
    loop.wake();
    let ended = false;
    void running.then(() => (ended = true));
    await sleep(100);
    expect(ended).toBe(false);
    release();
    await running;
    expect(ended).toBe(true);
    // Once a look has started, the next waits 30 seconds: the slots never started a second one.
    expect(giveUp.calls).toBe(1);
  });

  it("a job put back in the queue by the look for abandoned jobs is picked up at once, not after an idle wait", async () => {
    patch("book.finalize", async () => ({}));
    const job = await enqueue("book.finalize", {}, { userId, maxAttempts: 3 });
    await db.generationJob.update({ where: { id: job.id }, data: { status: "running", attempts: 1, lockedBy: "gone", lockedUntil: new Date(Date.now() - 60_000) } });
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-test", concurrency: 1, leaseSeconds: 60, stopping: () => stopping, idleMs: 5000, idleMaxMs: 5000 });
    const started = Date.now();
    const running = loop.run();
    await until(async () => (await succeeded()) === 1, 4000);
    expect(Date.now() - started).toBeLessThan(2000);
    stopping = true;
    loop.wake();
    await running;
  });

  it("claims can leave print renders in the queue", async () => {
    const exp = await enqueue("book.export", {}, { userId });
    const other = await enqueue("book.finalize", {}, { userId });
    expect((await claimNext("w", 60, { skip: PRINT_RENDER_JOBS }))?.id).toBe(other.id);
    expect(await claimNext("w", 60, { skip: PRINT_RENDER_JOBS })).toBeNull();
    expect((await claimNext("w", 60))?.id).toBe(exp.id);
  });

  it("a print render stopped by its time limit goes back in the queue to try again", async () => {
    patch("book.export", async () => {
      throw new PrintTimeLimitError(PRINT_RENDER_LIMIT_MS);
    });
    await enqueue("book.export", { exportId: "x" }, { userId, maxAttempts: 2 });
    const job = (await claimNext("w", 60))!;
    await runJob(job);
    const row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("queued");
    expect(row.error).toBe("Making the print files took more than 10 minutes, so it was stopped.");
  });
});

describe("the screen copy catch-up", () => {
  const storage = getStorage();
  /** Character drawings with no screen copy yet. */
  async function picturesWithoutCopies(n: number) {
    await resetDb();
    forgetScreenCopies();
    const user = await makeUser();
    const child = await createChild(user.id, { firstName: "Ava", age: 6, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#8ab" } }).png().toBuffer();
    const keys: string[] = [];
    for (let i = 0; i < n; i++) {
      const key = `users/${user.id}/children/${child.id}/sheets/s${Date.now()}-${i}.png`;
      await storage.put(key, png, "image/png");
      keys.push(key);
    }
    await db.characterSheet.create({ data: { childId: child.id, style: "watercolor-storybook", status: "draft", imageKeys: keys } });
    return keys;
  }
  const copies = async (keys: string[]) => (await Promise.all(keys.map((k) => storage.exists(screenKeyFor(k))))).filter(Boolean).length;

  it("waits while a job is running", async () => {
    const keys = await picturesWithoutCopies(3);
    let busy = true;
    const pass = fillMissingScreenCopies({ busy: () => busy, restMs: 10 });
    await sleep(150);
    expect(await copies(keys)).toBe(0);
    busy = false;
    expect(await pass).toEqual({ made: 3, looked: 3, done: true });
    expect(await copies(keys)).toBe(3);
  });

  it("makes its copies in small batches with a rest after each", async () => {
    const keys = await picturesWithoutCopies(5);
    const started = Date.now();
    const pass = fillMissingScreenCopies({ batch: 2, restMs: 600 });
    // The first batch, then a rest.
    await until(async () => (await copies(keys)) === 2);
    await sleep(100);
    expect(await copies(keys)).toBe(2);
    expect((await pass).made).toBe(5);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2 * 600);
  });

  it("stops at once when the worker stops, also while waiting", async () => {
    await picturesWithoutCopies(2);
    let stopping = false;
    const pass = fillMissingScreenCopies({ busy: () => true, stopping: () => stopping, restMs: 20 });
    await sleep(60);
    stopping = true;
    // Not done: the next start carries on.
    expect(await pass).toEqual({ made: 0, looked: 0, done: false });
  });
});
