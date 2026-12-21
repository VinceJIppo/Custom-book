import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import sharp from "sharp";
import { fillMissingScreenCopies, MAX_WALKS, ROWS_PER_QUERY, SCREEN_COPIES_STATE, screenCopiesDone } from "@/lib/images/screenBackfill";
import { forgetScreenCopies, screenKeyFor } from "@/lib/images/screen";
import { getStorage } from "@/lib/storage";
import { makeUser, resetDb } from "./helpers";

/** A book with `pages` pictured pages, a cover, a character drawing and a few earlier page versions. */
async function library(pages: number) {
  const user = await makeUser();
  const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
  const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: user.id } });
  // Offline (SVG) pictures: the pass reads past them without touching storage, so only its walk is measured.
  const book = await db.book.create({ data: { userId: user.id, childId: child.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: {}, status: "ready", coverImageKey: "covers/c.svg" } });
  await db.page.createMany({ data: Array.from({ length: pages }, (_, i) => ({ bookId: book.id, index: i, kind: "story", layout: "full", imageKey: `pages/p${i}.svg` })) });
  await db.characterSheet.create({ data: { childId: child.id, style: "crayon", status: "approved", imageKeys: ["sheets/s.svg"] } });
  const first = await db.page.findFirstOrThrow({ where: { bookId: book.id } });
  for (let v = 1; v <= 3; v++) await db.pageVersion.create({ data: { pageId: first.id, version: v, text: "", layout: "full", textZone: "bottom", imageKey: `pages/v${v}.svg` } });
  return book;
}

function spyOnWalk() {
  return { page: vi.spyOn(db.page, "findMany"), book: vi.spyOn(db.book, "findMany"), characterSheet: vi.spyOn(db.characterSheet, "findMany"), pageVersion: vi.spyOn(db.pageVersion, "findMany") };
}
type Spies = ReturnType<typeof spyOnWalk>;
const argsOf = (spy: Spies[keyof Spies]) => spy.mock.calls.map((c) => c[0] as { where: { id?: { gt: string } }; orderBy: unknown; take: number; skip?: number });

describe("the screen copy catch-up's walk", () => {
  beforeEach(async () => {
    await resetDb();
    forgetScreenCopies();
  });
  afterEach(() => vi.restoreAllMocks());

  it("goes through every table by id from the last id it saw, never by offset, and once done never walks again", async () => {
    const n = ROWS_PER_QUERY * 2 + 50;
    await library(n);
    const ids = (await db.page.findMany({ where: { imageKey: { not: null } }, select: { id: true }, orderBy: { id: "asc" } })).map((p) => p.id);
    const spies = spyOnWalk();
    expect(await fillMissingScreenCopies({ restMs: 0 })).toEqual({ made: 0, looked: 0, done: true });

    const pages = argsOf(spies.page);
    expect(pages).toHaveLength(3);
    for (const a of pages) {
      expect(a.skip).toBeUndefined();
      expect(a.orderBy).toEqual({ id: "asc" });
      expect(a.take).toBe(ROWS_PER_QUERY);
    }
    expect(pages.map((a) => a.where.id?.gt)).toEqual([undefined, ids[ROWS_PER_QUERY - 1], ids[2 * ROWS_PER_QUERY - 1]]);
    for (const spy of [spies.book, spies.characterSheet, spies.pageVersion]) {
      expect(argsOf(spy).length).toBeGreaterThan(0);
      for (const a of argsOf(spy)) {
        expect(a.skip).toBeUndefined();
        expect(a.orderBy).toEqual({ id: "asc" });
      }
    }
    expect(JSON.parse((await db.siteState.findUniqueOrThrow({ where: { key: SCREEN_COPIES_STATE } })).value)).toEqual({ done: true });
    expect(await screenCopiesDone()).toBe(true);

    // Every later start only reads that it has finished.
    for (const spy of Object.values(spies)) spy.mockClear();
    expect(await fillMissingScreenCopies({ restMs: 0 })).toEqual({ made: 0, looked: 0, done: true });
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });

  it("carries on from where it stopped after a restart", async () => {
    await library(ROWS_PER_QUERY + 30);
    const ids = (await db.page.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((p) => p.id);
    const spies = spyOnWalk();
    // The worker stops while the second batch of pages is being read.
    const stopped = await fillMissingScreenCopies({ restMs: 0, stopping: () => spies.page.mock.calls.length >= 2 });
    expect(stopped.done).toBe(false);
    expect(await screenCopiesDone()).toBe(false);
    expect(JSON.parse((await db.siteState.findUniqueOrThrow({ where: { key: SCREEN_COPIES_STATE } })).value)).toEqual({ done: false, table: "page", after: ids[ROWS_PER_QUERY - 1], walks: 0, failed: 0 });

    spies.page.mockClear();
    expect((await fillMissingScreenCopies({ restMs: 0 })).done).toBe(true);
    // The next start begins after the last batch it finished, not at the first page.
    expect(argsOf(spies.page)[0].where.id?.gt).toBe(ids[ROWS_PER_QUERY - 1]);
    expect(argsOf(spies.page)).toHaveLength(1);
  });

  it("runs once on a new install, over nothing, and records that it has finished", async () => {
    const spies = spyOnWalk();
    expect(await screenCopiesDone()).toBe(false);
    expect(await fillMissingScreenCopies()).toEqual({ made: 0, looked: 0, done: true });
    expect(spies.page).toHaveBeenCalledTimes(1);
    expect(await screenCopiesDone()).toBe(true);
  });

  it("isn't done after a walk in which a copy couldn't be made, so that picture still gets one", async () => {
    const book = await library(2);
    const key = `users/u/pages/real-${book.id}.png`;
    const storage = getStorage();
    await storage.put(key, await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 90, g: 140, b: 200 } } }).png().toBuffer(), "image/png");
    const page = await db.page.findFirstOrThrow({ where: { bookId: book.id } });
    await db.page.update({ where: { id: page.id }, data: { imageKey: key } });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const get = vi.spyOn(storage, "get").mockRejectedValueOnce(new Error("Storage timed out"));
    expect(await fillMissingScreenCopies({ restMs: 0 })).toEqual({ made: 0, looked: 1, done: false });
    expect(await screenCopiesDone()).toBe(false);
    expect(JSON.parse((await db.siteState.findUniqueOrThrow({ where: { key: SCREEN_COPIES_STATE } })).value)).toEqual({ done: false, table: "page", after: null, walks: 1, failed: 0 });
    // The next walk (the worker's hour later) makes it, then the pass is done.
    forgetScreenCopies();
    expect(await fillMissingScreenCopies({ restMs: 0 })).toEqual({ made: 1, looked: 1, done: true });
    expect(await storage.exists(screenKeyFor(key))).toBe(true);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("counts itself done after its last walk even if a copy keeps failing", async () => {
    const book = await library(1);
    const key = `users/u/pages/broken-${book.id}.png`;
    await getStorage().put(key, Buffer.from("not a picture"), "image/png");
    await db.page.updateMany({ where: { bookId: book.id }, data: { imageKey: key } });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const results = [];
    for (let i = 0; i < MAX_WALKS; i++) {
      forgetScreenCopies();
      results.push((await fillMissingScreenCopies({ restMs: 0 })).done);
    }
    expect(MAX_WALKS).toBe(3);
    expect(results).toEqual([false, false, true]);
    expect(await screenCopiesDone()).toBe(true);
  });

  it("starts again from the beginning if its saved place can't be read", async () => {
    await library(3);
    await db.siteState.create({ data: { key: SCREEN_COPIES_STATE, value: "not json" } });
    const spies = spyOnWalk();
    expect((await fillMissingScreenCopies({ restMs: 0 })).done).toBe(true);
    expect(argsOf(spies.page)[0].where.id).toBeUndefined();
  });
});
