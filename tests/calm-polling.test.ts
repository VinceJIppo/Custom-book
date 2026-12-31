import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

// The status route reads the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getOptionalUser: async () => session.user, getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { ASK_LIMIT_MS, FAILURE_BACKOFF_MS, POLL_MS, QUIET_AFTER, QUIET_POLL_MS, pollProgress } from "@/components/BookLive";
import { ASK_TIMEOUT_MS, BACKOFF_MS, REFRESH_MS, WATCH_LIMIT_MS, watchWork, type WatchOptions, type WorkAnswer } from "@/components/AutoRefresh";
import { REPORT_AFTER_FAILURES } from "@/components/clientReport";
import { AWAITING_PAYMENT_MS } from "@/lib/watch/stamps";
import { STATUS_BUDGET_MS, TRY_LATER_SECONDS } from "@/lib/watch/tryLater";
import { log } from "@/lib/log";
import { GET } from "@/app/api/books/[id]/status/route";

/** A stand-in for the browser's document: hidden or shown, with its visibilitychange listeners. */
class FakeDocument {
  hidden = false;
  private listeners = new Set<() => void>();
  addEventListener(_type: string, fn: () => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_type: string, fn: () => void) {
    this.listeners.delete(fn);
  }
  setHidden(hidden: boolean) {
    this.hidden = hidden;
    for (const fn of this.listeners) fn();
  }
  get listening() {
    return this.listeners.size;
  }
}
const asDoc = (d: FakeDocument) => d as unknown as Document;

describe("the book page's progress polling", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("asks every 4 seconds, the next only once the last answer is in", async () => {
    const doc = new FakeDocument();
    let answer: (changed: boolean) => void = () => {};
    const ask = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(ask).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledTimes(1);
    // A slow answer (inside the time limit): nothing more goes out while it is on its way.
    await vi.advanceTimersByTimeAsync(ASK_LIMIT_MS - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    answer(true);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(ask).toHaveBeenCalledTimes(2);
    stop();
    answer(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(doc.listening).toBe(0);
  });

  it("slows to every 10 seconds after 5 answers with nothing new, and speeds up again on news", async () => {
    const doc = new FakeDocument();
    const news: boolean[] = [false, false, false, false, false, false, true, false];
    const at: number[] = [];
    const start = Date.now();
    const stop = pollProgress(asDoc(doc), async () => {
      at.push(Date.now() - start);
      return news.shift() ?? false;
    });
    await vi.advanceTimersByTimeAsync(5 * POLL_MS + 2 * QUIET_POLL_MS + POLL_MS);
    stop();
    // Five quick asks; after the fifth answer with nothing new, 10 seconds; news brings back 4.
    expect(QUIET_AFTER).toBe(5);
    expect(at).toEqual([4000, 8000, 12000, 16000, 20000, 30000, 40000, 44000]);
  });

  it("asks nothing while the tab is hidden, and asks at once when it is shown again", async () => {
    const doc = new FakeDocument();
    const ask = vi.fn(async () => true);
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(ask).toHaveBeenCalledTimes(1);
    doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ask).toHaveBeenCalledTimes(1);
    doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(ask).toHaveBeenCalledTimes(3);
    stop();
  });

  it("gives up an ask that hasn't answered in 9 seconds, aborts its request, and waits longer each time (8, 16, then 30 seconds)", async () => {
    expect(ASK_LIMIT_MS).toBe(9000);
    expect(FAILURE_BACKOFF_MS).toEqual([8000, 16_000, 30_000]);
    const doc = new FakeDocument();
    const signals: AbortSignal[] = [];
    const at: number[] = [];
    const start = Date.now();
    // Like fetch on a dead connection: no answer and no error, until its signal aborts it.
    const ask = vi.fn(
      (signal: AbortSignal) =>
        new Promise<boolean>((_, reject) => {
          signals.push(signal);
          at.push(Date.now() - start);
          signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
        }),
    );
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(POLL_MS + ASK_LIMIT_MS - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(124_000 - 13_000);
    // 4 s, then each given up after 9 s and followed by 8, 16, 30 and 30 seconds of quiet.
    expect(at).toEqual([4000, 21_000, 46_000, 85_000, 124_000]);
    stop();
  });

  it("switching away and back while an ask is stuck: it is given up on time, and the shown tab asks again after the backoff", async () => {
    const doc = new FakeDocument();
    const at: number[] = [];
    const start = Date.now();
    const ask = vi.fn(
      (signal: AbortSignal) =>
        new Promise<boolean>((_, reject) => {
          at.push(Date.now() - start);
          signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
        }),
    );
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(POLL_MS + 1000);
    doc.setHidden(true);
    doc.setHidden(false);
    // Still one ask on its way: showing the tab again sends no second one.
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ASK_LIMIT_MS + FAILURE_BACKOFF_MS[0]);
    expect(at).toEqual([4000, 21_000]);
    stop();
  });

  it("the ask limit stays below the server's own budget, so the server stops the work for an ask nobody waits for", () => {
    expect(ASK_LIMIT_MS).toBeLessThan(STATUS_BUDGET_MS);
  });

  it("an ask that never settles at all (ignoring its signal) never stops the polling either, and a hidden tab asks nothing", async () => {
    const doc = new FakeDocument();
    const ask = vi.fn(() => new Promise<boolean>(() => {}));
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // 4 s to the first, then each given up after 9 s and followed by 8, 16, then 30 seconds.
    let t = POLL_MS;
    let n = 0;
    while (t <= 10 * 60_000) {
      n++;
      t += ASK_LIMIT_MS + FAILURE_BACKOFF_MS[Math.min(n, FAILURE_BACKOFF_MS.length) - 1];
    }
    expect(ask).toHaveBeenCalledTimes(n);
    doc.setHidden(true);
    const asked = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ask).toHaveBeenCalledTimes(asked);
    doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(asked + 1);
    stop();
  });

  it("stopping aborts the ask on its way and uses no answer after that", async () => {
    const doc = new FakeDocument();
    let signal: AbortSignal | undefined;
    let answer: (changed: boolean) => void = () => {};
    const ask = vi.fn((s: AbortSignal) => {
      signal = s;
      return new Promise<boolean>((r) => (answer = r));
    });
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(signal?.aborted).toBe(false);
    stop();
    expect(signal?.aborted).toBe(true);
    answer(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(doc.listening).toBe(0);
  });

  it("a failed ask (a busy server's 503, a network blip) backs off 8, 16, then 30 seconds, and a good answer brings back the usual pace", async () => {
    const doc = new FakeDocument();
    const at: number[] = [];
    const start = Date.now();
    let fails = 4;
    const ask = vi.fn(async () => {
      at.push(Date.now() - start);
      if (fails-- > 0) throw new Error("http-503");
      return true;
    });
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(96_000);
    expect(at).toEqual([4000, 12_000, 28_000, 58_000, 88_000, 92_000, 96_000]);
    stop();
  });

  it("says so once when 3 asks in a row fail (with the last reason), and again only after a good answer and 3 more", async () => {
    expect(REPORT_AFTER_FAILURES).toBe(3);
    const doc = new FakeDocument();
    const failing = vi.fn();
    const answers: Array<"ok" | "timeout" | "503" | "net"> = ["503", "net", "503", "503", "503", "ok", "net", "net", "503"];
    const ask = vi.fn(async (signal: AbortSignal) => {
      const next = answers.shift() ?? "ok";
      if (next === "503") throw new Error("http-503");
      if (next === "net") throw new TypeError("Failed to fetch");
      return !signal.aborted;
    });
    const stop = pollProgress(asDoc(doc), ask, failing);
    await vi.advanceTimersByTimeAsync(4000 + 8000 + 16_000);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(failing).toHaveBeenLastCalledWith("http-503");
    // Further failures in the same run say nothing more.
    await vi.advanceTimersByTimeAsync(2 * 30_000);
    expect(failing).toHaveBeenCalledTimes(1);
    // A good answer, then 3 more failures: once more.
    await vi.advanceTimersByTimeAsync(30_000 + 4000 + 8000 + 16_000);
    expect(failing).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("pages waiting for their background work (components/AutoRefresh.tsx)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A watcher whose asks answer from a script: an answer, "fail" (throws), or "hang" (never answers). */
  function watcher(script: Array<WorkAnswer | "fail" | "hang">, opts: Partial<WatchOptions> = {}) {
    const doc = new FakeDocument();
    const at: number[] = [];
    const start = Date.now();
    const changed = vi.fn();
    const gaveUp = vi.fn();
    const failing = vi.fn();
    const ask = vi.fn(async (signal: AbortSignal) => {
      at.push(Date.now() - start);
      const next = script.length > 1 ? script.shift()! : script[0];
      if (next === "fail") throw new Error("http-503");
      if (next === "hang") return new Promise<WorkAnswer>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      return next;
    });
    const stop = watchWork(asDoc(doc), { everyMs: REFRESH_MS, limitMs: WATCH_LIMIT_MS, ask, changed, gaveUp, failing, ...opts });
    return { doc, at, ask, changed, gaveUp, failing, stop };
  }
  const busy = (stamp: string): WorkAnswer => ({ busy: true, stamp });
  const done = (stamp: string): WorkAnswer => ({ busy: false, stamp });

  it("asks every 5 seconds and re-renders the page only when the answer's stamp changed", async () => {
    expect(REFRESH_MS).toBe(5000);
    const w = watcher([busy("a"), busy("a"), busy("a"), busy("b"), busy("b"), done("c")]);
    await vi.advanceTimersByTimeAsync(3 * REFRESH_MS);
    expect(w.ask).toHaveBeenCalledTimes(3);
    expect(w.changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(w.changed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(w.changed).toHaveBeenCalledTimes(2);
    expect(w.at).toEqual([5000, 10_000, 15_000, 20_000, 25_000, 30_000]);
    w.stop();
  });

  it("the first answer re-renders only when the work is no longer busy: it finished while the page loaded", async () => {
    const still = watcher([busy("a")]);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(still.changed).not.toHaveBeenCalled();
    still.stop();
    const finished = watcher([done("z")]);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(finished.changed).toHaveBeenCalledTimes(1);
    // Nothing new after that: no more re-renders.
    await vi.advanceTimersByTimeAsync(5 * REFRESH_MS);
    expect(finished.changed).toHaveBeenCalledTimes(1);
    finished.stop();
  });

  it("a failed or slow ask never re-renders the page: it backs off 5, 10, 20, 40, then 60 seconds, and an answer brings back the usual pace", async () => {
    expect(BACKOFF_MS).toEqual([5000, 10_000, 20_000, 40_000, 60_000]);
    expect(ASK_TIMEOUT_MS).toBe(8000);
    const w = watcher([busy("a"), "fail", "hang", "fail", "fail", "fail", "fail", busy("a"), busy("a")]);
    await vi.advanceTimersByTimeAsync(218_000);
    expect(w.changed).not.toHaveBeenCalled();
    // 5 s; a failure waits 5 s; a hang is given up after 8 s and waits 10 s; then 20, 40, 60, 60; an answer, then 5 s again.
    expect(w.at).toEqual([5000, 10_000, 15_000, 33_000, 53_000, 93_000, 153_000, 213_000, 218_000]);
    w.stop();
  });

  it("a page with a slower pace never asks sooner than that, even after a failure", async () => {
    const w = watcher(["fail", "fail", busy("a")], { everyMs: 10_000 });
    await vi.advanceTimersByTimeAsync(10_000 + 10_000 + 10_000);
    expect(w.at).toEqual([10_000, 20_000, 30_000]);
    w.stop();
  });

  it("says so once when 3 asks in a row fail, with the last reason", async () => {
    const w = watcher(["fail", "fail", "hang", "fail", busy("a"), "fail", "fail", "fail"]);
    await vi.advanceTimersByTimeAsync(5000 + 5000 + 10_000 + ASK_TIMEOUT_MS);
    expect(w.failing).toHaveBeenCalledTimes(1);
    expect(w.failing).toHaveBeenLastCalledWith("timeout");
    await vi.advanceTimersByTimeAsync(20_000 + 40_000 + 5000 + 5000 + 10_000);
    expect(w.failing).toHaveBeenCalledTimes(2);
    expect(w.failing).toHaveBeenLastCalledWith("http-503");
    w.stop();
  });

  it("stops after 30 minutes of shown time with nothing new, and says so; time in a hidden tab doesn't count", async () => {
    expect(WATCH_LIMIT_MS).toBe(30 * 60_000);
    const w = watcher([busy("a")]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    w.doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(w.gaveUp).not.toHaveBeenCalled();
    w.doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(20 * 60_000 - REFRESH_MS);
    expect(w.gaveUp).not.toHaveBeenCalled();
    const asked = w.ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(w.gaveUp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(w.ask.mock.calls.length).toBeLessThanOrEqual(asked + 1);
    expect(w.doc.listening).toBe(0);
  });

  it("news starts the 30 minutes again", async () => {
    const script: WorkAnswer[] = [];
    for (let i = 0; i < 25 * 12; i++) script.push(busy("a"));
    script.push(busy("b"));
    const w = watcher(script);
    await vi.advanceTimersByTimeAsync(25 * 60_000 + REFRESH_MS);
    expect(w.changed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(25 * 60_000);
    expect(w.gaveUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + REFRESH_MS);
    expect(w.gaveUp).toHaveBeenCalledTimes(1);
  });

  it("an order left waiting for its payment stops asking after 5 minutes", async () => {
    expect(AWAITING_PAYMENT_MS).toBe(5 * 60_000);
    const w = watcher([busy("o")], { everyMs: 10_000, limitMs: AWAITING_PAYMENT_MS });
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10_000);
    expect(w.gaveUp).toHaveBeenCalledTimes(1);
    expect(w.ask.mock.calls.length).toBeLessThanOrEqual(30);
    const asked = w.ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(w.ask).toHaveBeenCalledTimes(asked);
  });

  it("Check again asks at once and carries on from the last answer, so work done meanwhile re-renders the page", async () => {
    const same = watcher([busy("a")], { since: "a", now: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(same.ask).toHaveBeenCalledTimes(1);
    expect(same.changed).not.toHaveBeenCalled();
    same.stop();
    const moved = watcher([busy("b")], { since: "a", now: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(moved.changed).toHaveBeenCalledTimes(1);
    moved.stop();
  });

  it("asks nothing while the tab is hidden, asks at once when it is shown again, and stopping aborts the ask on its way", async () => {
    const w = watcher([busy("a"), busy("a"), "hang"]);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    w.doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(w.ask).toHaveBeenCalledTimes(1);
    w.doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.ask).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(w.ask).toHaveBeenCalledTimes(3);
    const signal = w.ask.mock.calls[2][0];
    w.stop();
    expect(signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.ask).toHaveBeenCalledTimes(3);
    expect(w.changed).not.toHaveBeenCalled();
    expect(w.doc.listening).toBe(0);
  });
});

describe("the book status route", () => {
  const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: [], foods: [], activities: ["biking"] }, friends: [] };
  const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
  let parent: User;
  let bookId: string;

  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    resetConfigCache();
    resetProviders();
    parent = await makeUser("parent@example.com");
    const themeId = (await listThemesForUser(parent.id)).find((t) => t.slug === "red-rock-loop")!.id;
    const child = await createChild(parent.id, childInput);
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(parent.id, { childId: child.id, themeId, options });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
    await drainQueue();
    session.user = parent;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    session.user = null;
  });

  const status = async (since?: string, id = bookId) => {
    const res = await GET(new Request(`http://localhost/api/books/${id}/status${since ? `?since=${encodeURIComponent(since)}` : ""}`), { params: Promise.resolve({ id }) });
    return { code: res.status, cache: res.headers.get("Cache-Control"), body: (await res.json()) as Record<string, unknown> };
  };

  it("sends the page view only when something changed since the browser's stamp", async () => {
    const first = await status();
    expect(first.code).toBe(200);
    expect(first.cache).toBe("no-store");
    expect(first.body).toMatchObject({ status: expect.any(String), progress: { percent: expect.any(Number) }, stamp: expect.any(String) });
    expect((first.body.view as { pages: unknown[] }).pages.length).toBeGreaterThan(0);
    // Nothing changed: the small answer, without the view (the browser keeps the one it has).
    const quiet = await status(first.body.stamp as string);
    expect(quiet.body).not.toHaveProperty("view");
    expect(quiet.body.stamp).toBe(first.body.stamp);
    expect(quiet.body).toMatchObject({ status: first.body.status, title: first.body.title, progress: first.body.progress });
    // A page changes (a new picture, new words): the view comes again, with a new stamp.
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
    await new Promise((r) => setTimeout(r, 5));
    await db.page.update({ where: { id: page.id }, data: { text: `${page.text} Again.` } });
    const changed = await status(first.body.stamp as string);
    expect(changed.body.view).toBeTruthy();
    expect(changed.body.stamp).not.toBe(first.body.stamp);
    // An unknown or old stamp always gets the view.
    expect((await status("something-old")).body.view).toBeTruthy();
  });

  it("a cover painted before the book was bought is done in the quiet answers too", async () => {
    await db.generationJob.deleteMany({ where: { bookId, type: "book.cover" } });
    const cover = (b: Record<string, unknown>) => (b.progress as { steps: Array<{ id: string; state: string }> }).steps.find((s) => s.id === "cover")?.state;
    const first = await status();
    const quiet = await status(first.body.stamp as string);
    expect(quiet.body).not.toHaveProperty("view");
    expect([cover(first.body), cover(quiet.body)]).toEqual(["done", "done"]);
  });

  it("sends fresh picture links again before the old ones can expire", async () => {
    const t0 = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: t0 });
    const first = await status();
    // Within half a link's lifetime (300 seconds by default) the stamp holds...
    const stamps = new Set<string>();
    for (let s = 0; s <= 300; s += 30) {
      vi.setSystemTime(t0 + s * 1000);
      stamps.add((await status(first.body.stamp as string)).body.stamp as string);
    }
    // ...and moves on at most once every 150 seconds, bringing the view with it.
    expect(stamps.size).toBeGreaterThan(1);
    expect(stamps.size).toBeLessThanOrEqual(3);
    vi.setSystemTime(t0 + 151_000);
    const later = await status(first.body.stamp as string);
    expect(later.body.stamp).not.toBe(first.body.stamp);
    expect(later.body.view).toBeTruthy();
  });

  it("answers 401 signed out and 404 for someone else's book", async () => {
    session.user = null;
    expect((await status()).code).toBe(401);
    session.user = await makeUser("other@example.com");
    expect((await status()).code).toBe(404);
  });

  it("a quiet ask reads only the book's own fields, its pages' ids and picture states, and the jobs: never the whole book twice", async () => {
    const first = await status();
    const findFirst = vi.spyOn(db.book, "findFirst");
    const findUnique = vi.spyOn(db.book, "findUnique");
    const pages = vi.spyOn(db.page, "findMany");
    const jobs = vi.spyOn(db.generationJob, "findMany");
    const quiet = await status(first.body.stamp as string);
    expect(quiet.code).toBe(200);
    expect(quiet.body).not.toHaveProperty("view");
    // One lean read (a select, no page words or scenes), and the progress takes the outline from it.
    expect(findFirst).toHaveBeenCalledTimes(1);
    const lean = findFirst.mock.calls[0][0] as { select?: { pages?: { select?: Record<string, boolean> } }; include?: unknown };
    expect(lean.include).toBeUndefined();
    expect(Object.keys(lean.select?.pages?.select ?? {}).sort()).toEqual(["id", "imageStatus", "kind", "updatedAt"]);
    expect(findUnique).not.toHaveBeenCalled();
    expect(pages).not.toHaveBeenCalled();
    expect(jobs).toHaveBeenCalledTimes(1);
    // The same progress as the full read gives.
    expect(quiet.body.progress).toEqual(first.body.progress);
    findFirst.mockClear();
    // A changed book: the lean read, then the whole book once, for the view.
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
    await new Promise((r) => setTimeout(r, 5));
    await db.page.update({ where: { id: page.id }, data: { text: `${page.text} Again.` } });
    const changed = await status(first.body.stamp as string);
    expect(changed.body.view).toBeTruthy();
    expect(findFirst).toHaveBeenCalledTimes(2);
    expect((findFirst.mock.calls[1][0] as { include?: unknown }).include).toBeTruthy();
    expect(findUnique).not.toHaveBeenCalled();
    expect(pages).not.toHaveBeenCalled();
    // The stamp it sent matches the book it read: asking with it again is quiet.
    expect((await status(changed.body.stamp as string)).body).not.toHaveProperty("view");
  });

  it("answers 503 with Retry-After (never a 500) when the database is slow to give a connection, unreachable or out of time", async () => {
    for (const err of [
      Object.assign(new Error("Timed out fetching a new connection from the connection pool."), { code: "P2024" }),
      Object.assign(new Error("Can't reach database server"), { errorCode: "P1001" }),
      Object.assign(new Error("Server has closed the connection."), { code: "P1017" }),
      Object.assign(new Error("Transaction API error: Unable to start a transaction in the given time."), { code: "P2028" }),
    ]) {
      vi.spyOn(db.book, "findFirst").mockRejectedValueOnce(err);
      const res = await GET(new Request(`http://localhost/api/books/${bookId}/status`), { params: Promise.resolve({ id: bookId }) });
      expect(res.status, err.message).toBe(503);
      expect(res.headers.get("Retry-After")).toBe(String(TRY_LATER_SECONDS));
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
    // A real bug still fails loudly.
    vi.spyOn(db.book, "findFirst").mockRejectedValueOnce(new Error("Unknown argument `colour`"));
    await expect(GET(new Request(`http://localhost/api/books/${bookId}/status`), { params: Promise.resolve({ id: bookId }) })).rejects.toThrow("Unknown argument");
  });

  it("stops between stages once past its time budget or once the browser has left, instead of finishing for nobody", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const realFind = db.book.findFirst.bind(db.book);
    // A slow lean read: the budget is spent by the time it answers, so nothing else is read.
    const t0 = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: t0 });
    vi.spyOn(db.book, "findFirst").mockImplementationOnce(((args: Parameters<typeof realFind>[0]) => {
      vi.setSystemTime(t0 + STATUS_BUDGET_MS + 1);
      return realFind(args);
    }) as unknown as typeof db.book.findFirst);
    const jobs = vi.spyOn(db.generationJob, "findMany");
    const late = await GET(new Request(`http://localhost/api/books/${bookId}/status`), { params: Promise.resolve({ id: bookId }) });
    expect(late.status).toBe(503);
    expect(late.headers.get("Retry-After")).toBe(String(TRY_LATER_SECONDS));
    expect(jobs).not.toHaveBeenCalled();
    vi.useRealTimers();
    // The browser gave up (its request aborted) while the book was read: nothing more is done.
    const left = new AbortController();
    vi.spyOn(db.book, "findFirst").mockImplementationOnce(((args: Parameters<typeof realFind>[0]) => {
      left.abort();
      return realFind(args);
    }) as unknown as typeof db.book.findFirst);
    const gone = await GET(new Request(`http://localhost/api/books/${bookId}/status`, { signal: left.signal }), { params: Promise.resolve({ id: bookId }) });
    expect(gone.status).toBe(503);
    expect(jobs).not.toHaveBeenCalled();
    // In time and still wanted: the usual answer.
    expect((await status()).code).toBe(200);
  });
});
