import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bookletOf, ensurePrintFiles } from "@/lib/books/export";
import { makePrintPackets, QUIET_MS, RETRY_MS, SETTLED_MS } from "@/lib/books/printPackets";
import { createAndStartBook } from "@/lib/books/service";
import { createChild } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { HOUSE_STYLE, HOUSE_THEME_ID } from "@/lib/schemas/theme";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

const OWNER = "owner@storystar.test";
const setAuto = (on: boolean, admins = OWNER) => {
  process.env.AUTO_PRINT_FILES = String(on);
  if (admins) process.env.ADMIN_EMAILS = admins;
  else delete process.env.ADMIN_EMAILS;
  resetConfigCache();
};

/** A finished book with no print files, last changed long enough ago. */
async function finishedBook(userId: string, firstName: string) {
  const themeId = (await listThemesForUser(userId)).find((t) => t.slug === HOUSE_THEME_ID)!.id;
  const child = await createChild(userId, { firstName, age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
  if (!child.ok) throw new Error("child");
  const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: "lumas-glow", voice: "quiet-wisdom" } });
  if (!res.ok) throw new Error(res.message);
  await drainQueue();
  await settle(res.bookId);
  return res.bookId;
}
async function settle(bookId: string, ago = SETTLED_MS + 60_000) {
  const updatedAt = new Date(Date.now() - ago);
  await db.page.updateMany({ where: { bookId }, data: { updatedAt } });
  await db.book.update({ where: { id: bookId }, data: { updatedAt } });
  await db.generationJob.updateMany({ where: { bookId, status: "succeeded" }, data: { finishedAt: updatedAt } });
}

const PRINTOUT = { fileKey: "f", sheets: 8, widthIn: 8, heightIn: 8 };
const BOOKLET = { ...PRINTOUT, home: { large: PRINTOUT, small: PRINTOUT } };
/** What the worker's jobs leave behind, without drawing anything. */
async function pretendWorker(opts: { preflightOk?: boolean; fail?: boolean } = {}) {
  for (const job of await db.generationJob.findMany({ where: { status: "queued" } })) {
    const id = (job.payload as { exportId: string }).exportId;
    if (job.type === "book.export") await db.bookExport.update({ where: { id }, data: opts.fail ? { status: "failed", error: "Storage was away" } : { status: "ready", preflightOk: opts.preflightOk ?? true } });
    if (job.type === "export.booklet") await db.bookExport.update({ where: { id }, data: { bookletStatus: "ready", booklet: BOOKLET } });
    await db.generationJob.update({ where: { id: job.id }, data: { status: opts.fail ? "failed" : "succeeded" } });
  }
}
const started = () => db.generationJob.findMany({ where: { type: { in: ["book.export", "export.booklet"] } }, orderBy: { createdAt: "asc" }, select: { type: true, bookId: true, status: true } });

describe("print files and a booklet for every finished book of an admin", () => {
  let userId: string;
  beforeEach(async () => {
    resetProviders();
    setAuto(false);
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser(OWNER)).id;
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    process.env.AUTO_PRINT_FILES = "false";
    resetConfigCache();
  });

  it("makes both for a book that has neither, with real files, and then has nothing left to do", async () => {
    const bookId = await finishedBook(userId, "Isla");
    setAuto(true);
    const pass = await makePrintPackets({ sleep: async () => void (await drainQueue()) });
    expect(pass).toMatchObject({ books: 1, ready: 1, problems: [], waiting: 0, done: true });
    const files = await ensurePrintFiles(userId, bookId);
    if (files.state !== "ready") throw new Error("no files");
    const booklet = await bookletOf(await db.bookExport.findUniqueOrThrow({ where: { id: files.exportId } }));
    if (booklet.state !== "ready") throw new Error("no booklet");
    for (const f of [booklet, booklet.home!.large, booklet.home!.small]) expect(await getStorage().exists(f.fileKey)).toBe(true);
    // One of each: the booklet followed its files on its own.
    expect((await started()).map((j) => j.type)).toEqual(["book.export", "export.booklet"]);

    expect(await makePrintPackets({ sleep: async () => void (await drainQueue()) })).toMatchObject({ ready: 1, started: 0, done: true });
    expect(await started()).toHaveLength(2);
  }, 120_000);

  it("adds the booklet to files made before booklets existed, and makes both again when the book has changed", async () => {
    const bookId = await finishedBook(userId, "Isla");
    await ensurePrintFiles(userId, bookId);
    await pretendWorker();
    setAuto(true);
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, started: 1 });
    expect((await started()).map((j) => j.type)).toEqual(["book.export", "export.booklet"]);

    // One made when the cover and the inside were two files, or before there were files for home, gets what it lacks from the same print files, once.
    for (const old of [{ coverKey: "c", insideKey: "i", insideSheets: 7, widthIn: 8, heightIn: 8 }, PRINTOUT]) {
      await db.bookExport.updateMany({ where: { bookId }, data: { booklet: old } });
      expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, started: 1 });
      expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, started: 0 });
    }
    expect((await started()).map((j) => j.type)).toEqual(["book.export", "export.booklet", "export.booklet", "export.booklet"]);

    await db.book.update({ where: { id: bookId }, data: { version: { increment: 1 } } });
    // Just changed: it may still be being edited.
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 0, started: 0, waiting: 1 });
    await settle(bookId);
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, waiting: 0 });
    expect((await started()).map((j) => j.type)).toEqual(["book.export", "export.booklet", "export.booklet", "export.booklet", "book.export", "export.booklet"]);
  }, 60_000);

  it("tries files for home that failed again later, not every hour", async () => {
    const bookId = await finishedBook(userId, "Isla");
    await ensurePrintFiles(userId, bookId);
    await pretendWorker();
    await db.bookExport.updateMany({ where: { bookId }, data: { bookletStatus: "ready", booklet: { ...PRINTOUT, homeError: "Storage was away" } } });
    setAuto(true);
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 0, started: 0, problems: [{ bookId, message: "Storage was away" }] });
    await db.bookExport.updateMany({ where: { bookId }, data: { updatedAt: new Date(Date.now() - RETRY_MS - 1000) } });
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, started: 1, problems: [] });
  }, 60_000);

  it("works through one book at a time, and only when no other job waits or runs", async () => {
    const [first, second] = [await finishedBook(userId, "Isla"), await finishedBook(userId, "Theo")];
    const parent = await makeUser("parent@storystar.test");
    const other = await db.generationJob.create({ data: { type: "page.illustrate", status: "queued", payload: {}, userId: parent.id } });
    // An order's next check, due later, holds nothing up.
    await db.generationJob.create({ data: { type: "order.status", status: "queued", payload: {}, userId, runAfter: new Date(Date.now() + 3600_000) } });
    setAuto(true);
    let looks = 0;
    let most = 0;
    const pass = await makePrintPackets({
      sleep: async () => {
        const waiting = await db.generationJob.count({ where: { status: "queued", type: { in: ["book.export", "export.booklet"] } } });
        most = Math.max(most, waiting);
        // Someone else's picture waits, then is drawn: nothing starts until it is done.
        if (++looks === 1) {
          expect(await started()).toEqual([]);
          await db.generationJob.update({ where: { id: other.id }, data: { status: "running" } });
        } else if (looks === 2) {
          expect(await started()).toEqual([]);
          await db.generationJob.update({ where: { id: other.id }, data: { status: "succeeded", finishedAt: new Date() } });
        } else if (looks <= 5) {
          // They look at it, and may want another: a render must not start in between.
          expect(await started()).toEqual([]);
          if (looks === 5) await db.generationJob.update({ where: { id: other.id }, data: { finishedAt: new Date(Date.now() - QUIET_MS - 1000) } });
        } else for (const j of await db.generationJob.findMany({ where: { status: "queued", type: { in: ["book.export", "export.booklet"] } } })) {
          const id = (j.payload as { exportId: string }).exportId;
          await db.bookExport.update({ where: { id }, data: j.type === "book.export" ? { status: "ready", preflightOk: true } : { bookletStatus: "ready", booklet: BOOKLET } });
          await db.generationJob.update({ where: { id: j.id }, data: { status: "succeeded" } });
        }
      },
    });
    expect(pass).toMatchObject({ books: 2, ready: 2, done: true });
    expect(most).toBe(1);
    // Newest book first, each finished before the next.
    expect((await started()).map((j) => j.bookId)).toEqual([second, second, first, first]);
  }, 60_000);

  it("leaves other people's books alone, and does nothing when switched off or without an admin", async () => {
    const parent = await makeUser("parent@storystar.test");
    await finishedBook(parent.id, "Isla");
    setAuto(true);
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ books: 0, started: 0, done: true });
    setAuto(false, "parent@storystar.test");
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toBeNull();
    setAuto(true, "");
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toBeNull();
    expect(await started()).toEqual([]);
  }, 60_000);

  it("says which book needs a person, doesn't try for ever, and goes on with the next", async () => {
    const [older, newer] = [await finishedBook(userId, "Isla"), await finishedBook(userId, "Theo")];
    setAuto(true);
    // The newer book's files fail each time; the older one's are fine.
    const sleep = async () => {
      const job = await db.generationJob.findFirst({ where: { status: "queued" } });
      if (job) await pretendWorker({ fail: job.bookId === newer });
    };
    expect(await makePrintPackets({ sleep })).toMatchObject({ books: 2, ready: 1, problems: [{ bookId: newer, message: "Storage was away" }], done: true });
    expect((await started()).filter((j) => j.bookId === newer)).toHaveLength(1);
    expect(await makePrintPackets({ sleep })).toMatchObject({ started: 0, ready: 1, problems: [{ bookId: newer }] });
    expect((await started()).filter((j) => j.bookId === newer)).toHaveLength(1);

    // Files that don't pass the print checks are not made again either.
    await db.bookExport.updateMany({ where: { bookId: older }, data: { preflightOk: false } });
    expect(await makePrintPackets({ sleep })).toMatchObject({ started: 0, ready: 0 });
  }, 60_000);

  it("an outage ends the pass after two books, and every book gets its files once it is over", async () => {
    const books = [await finishedBook(userId, "Isla"), await finishedBook(userId, "Theo"), await finishedBook(userId, "Noa")];
    setAuto(true);
    expect(await makePrintPackets({ sleep: () => pretendWorker({ fail: true }) })).toMatchObject({ books: 3, ready: 0, started: 2, done: false });
    // The oldest book still has all its tries. The order page still has one of its two for the others.
    expect((await started()).map((j) => j.bookId)).toEqual([books[2], books[1]]);
    expect((await ensurePrintFiles(userId, books[2])).state).toBe("making");
    await pretendWorker({ fail: true });

    // An hour later the outage is over: the book not tried yet is made, the others wait for their next try.
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, problems: [{ bookId: books[2] }, { bookId: books[1] }], done: true });
    await db.bookExport.updateMany({ where: { status: "failed" }, data: { createdAt: new Date(Date.now() - RETRY_MS - 1000) } });
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 3, problems: [], done: true });
  }, 60_000);

  it("makes the booklet, but not the same files again, when the printer's check turned them down", async () => {
    const bookId = await finishedBook(userId, "Isla");
    await ensurePrintFiles(userId, bookId);
    await pretendWorker();
    await db.bookExport.updateMany({ where: { bookId }, data: { validationStatus: "failed" } });
    setAuto(true);
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ ready: 1, problems: [] });
    expect((await started()).map((j) => j.type)).toEqual(["book.export", "export.booklet"]);
    // The order page still makes fresh ones rather than offer files the printer refused.
    expect((await ensurePrintFiles(userId, bookId)).state).toBe("making");
  }, 60_000);

  it("tries a failed booklet again later, and never makes good files again because a later try at them failed", async () => {
    const bookId = await finishedBook(userId, "Isla");
    await ensurePrintFiles(userId, bookId);
    await pretendWorker();
    const good = await db.bookExport.findFirstOrThrow({ where: { bookId } });
    await db.bookExport.update({ where: { id: good.id }, data: { bookletStatus: "failed", booklet: { error: "Storage was away" } } });
    await db.bookExport.create({ data: { bookId, userId, productId: good.productId, provider: good.provider, sku: good.sku, contentKey: good.contentKey, status: "failed", error: "No answer" } });
    setAuto(true);
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ started: 0, problems: [{ bookId, message: "Storage was away" }] });
    await db.bookExport.update({ where: { id: good.id }, data: { updatedAt: new Date(Date.now() - RETRY_MS - 1000) } });
    expect(await makePrintPackets({ sleep: () => pretendWorker() })).toMatchObject({ started: 1, ready: 1, problems: [] });
    expect((await started()).map((j) => j.type)).toEqual(["book.export", "export.booklet"]);
    expect(await bookletOf(await db.bookExport.findUniqueOrThrow({ where: { id: good.id } }))).toMatchObject({ state: "ready" });
  }, 60_000);

  it("stops when the worker stops, and waits while the machine is busy", async () => {
    await finishedBook(userId, "Isla");
    setAuto(true);
    let polls = 0;
    expect(await makePrintPackets({ busy: () => true, stopping: () => polls >= 3, sleep: async () => void polls++ })).toMatchObject({ started: 0, done: false });
    expect(polls).toBe(3);
    expect(await started()).toEqual([]);
  }, 60_000);
});
