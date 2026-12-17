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

import { ASK_LIMIT_MS, POLL_MS, QUIET_AFTER, QUIET_POLL_MS, pollProgress } from "@/components/BookLive";
import { REFRESH_MS, refreshWhileShown } from "@/components/AutoRefresh";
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

  it("gives up an ask that hasn't answered in 15 seconds, aborts its request and asks again as usual", async () => {
    expect(ASK_LIMIT_MS).toBe(15_000);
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
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(ask).toHaveBeenCalledTimes(2);
    // Switching away and back while an ask is stuck: it is given up on time, and the shown tab asks again.
    doc.setHidden(true);
    doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(ASK_LIMIT_MS + POLL_MS);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(at).toEqual([4000, 23000, 42000]);
    stop();
  });

  it("an ask that never settles at all (ignoring its signal) never stops the polling either", async () => {
    const doc = new FakeDocument();
    const ask = vi.fn(() => new Promise<boolean>(() => {}));
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // Five asks at the usual pace, then the slower one: each given up after 15 seconds.
    const quick = QUIET_AFTER * (POLL_MS + ASK_LIMIT_MS);
    expect(ask).toHaveBeenCalledTimes(QUIET_AFTER + Math.floor((10 * 60_000 - quick) / (QUIET_POLL_MS + ASK_LIMIT_MS)));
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

  it("a failed ask counts as nothing new and never stops the polling", async () => {
    const doc = new FakeDocument();
    const ask = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const stop = pollProgress(asDoc(doc), ask);
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(ask).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(QUIET_POLL_MS);
    expect(ask).toHaveBeenCalledTimes(6);
    stop();
  });
});

describe("page refreshes while background work runs", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("refreshes every 5 seconds by default, never while the last one is on its way or the tab is hidden", async () => {
    expect(REFRESH_MS).toBe(5000);
    const doc = new FakeDocument();
    let busy = false;
    const refresh = vi.fn();
    const stop = refreshWhileShown(asDoc(doc), REFRESH_MS, refresh, () => busy);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    busy = true;
    await vi.advanceTimersByTimeAsync(3 * REFRESH_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    busy = false;
    doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * REFRESH_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Shown again: one refresh at once, then the usual pace.
    doc.setHidden(false);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(refresh).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(10 * REFRESH_MS);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(doc.listening).toBe(0);
  });

  it("a tab shown again while a refresh is on its way waits for it", async () => {
    const doc = new FakeDocument();
    const refresh = vi.fn();
    const stop = refreshWhileShown(asDoc(doc), 10_000, refresh, () => true);
    doc.setHidden(true);
    doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).not.toHaveBeenCalled();
    stop();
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
});
