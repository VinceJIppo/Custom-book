import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { enqueueMany } from "@/lib/jobs/queue";
import { emptyOldJobs, emptyOldJobsIfDue, JOB_KEEP_DAYS, PRUNE_HOUR_UTC, resetJobCleanupDay } from "@/lib/jobs/housekeeping";
import { queuePictures } from "@/lib/books/pictures";
import { makeUser, resetDb } from "./helpers";

const DAY = 86_400_000;

describe("old finished jobs", () => {
  let userId: string;
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
    resetJobCleanupDay();
  });
  afterEach(() => vi.restoreAllMocks());

  /** A job last changed `daysAgo` days ago. */
  const job = (status: string, daysAgo: number, extra: { type?: string; costUsd?: number } = {}) =>
    db.generationJob.create({
      data: { type: extra.type ?? "page.edit", status, userId, costUsd: extra.costUsd ?? 0.04, payload: { instruction: "make her hair red" }, result: { key: "k" }, usage: { imageCalls: 1 }, updatedAt: new Date(Date.now() - daysAgo * DAY) },
    });

  it("keep their kind, state, cost and dates after 90 days, and lose what they carried", async () => {
    expect(JOB_KEEP_DAYS).toBe(90);
    const old = await job("succeeded", 91, { type: "book.outline", costUsd: 0.31 });
    const cancelled = await job("cancelled", 120);
    const failed = await job("failed", 200);
    const recent = await job("succeeded", 30);
    const waiting = await job("queued", 100);
    expect(await emptyOldJobs({ restMs: 0 })).toBe(2);
    const rows = new Map((await db.generationJob.findMany()).map((j) => [j.id, j]));
    for (const id of [old.id, cancelled.id]) expect(rows.get(id)).toMatchObject({ payload: {}, result: null, usage: null });
    expect(rows.get(old.id)).toMatchObject({ type: "book.outline", status: "succeeded", costUsd: 0.31, createdAt: old.createdAt });
    // "Try again" uses a failed job's details, and jobs still to run need theirs.
    for (const id of [failed.id, recent.id, waiting.id]) expect(rows.get(id)).toMatchObject({ payload: { instruction: "make her hair red" }, result: { key: "k" }, usage: { imageCalls: 1 } });
    // Nothing is left to empty, so a second run changes nothing.
    expect(await emptyOldJobs({ restMs: 0 })).toBe(0);
  });

  it("keep a cover redraw's mark, so the next ready email doesn't count that book as the account's first", async () => {
    const redrawn = await db.generationJob.create({ data: { type: "book.cover", status: "succeeded", userId, payload: { note: "brighter", redraw: true }, result: { key: "c" }, updatedAt: new Date(Date.now() - 100 * DAY) } });
    const first = await db.generationJob.create({ data: { type: "book.cover", status: "succeeded", userId, payload: { note: "" }, result: { key: "c" }, updatedAt: new Date(Date.now() - 100 * DAY) } });
    expect(await emptyOldJobs({ restMs: 0 })).toBe(2);
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: redrawn.id } })).toMatchObject({ payload: { redraw: true }, result: null, usage: null });
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ payload: {}, result: null });
    // What it kept is all it carries, so it isn't emptied again every day.
    const reads = vi.spyOn(db.generationJob, "updateMany");
    expect(await emptyOldJobs({ restMs: 0 })).toBe(0);
    expect(reads).not.toHaveBeenCalled();
  });

  it("go a batch at a time by id, with a rest between, and stop at the day's last batch", async () => {
    for (let i = 0; i < 7; i++) await job("succeeded", 100);
    const reads = vi.spyOn(db.generationJob, "findMany");
    expect(await emptyOldJobs({ batch: 3, restMs: 0, maxBatches: 2 })).toBe(6);
    expect(reads).toHaveBeenCalledTimes(2);
    const second = reads.mock.calls[1][0] as { where: { id?: { gt: string } }; orderBy: unknown; take: number; skip?: number };
    expect(second.where.id?.gt).toBeTruthy();
    expect(second.orderBy).toEqual({ id: "asc" });
    expect(second.skip).toBeUndefined();
    // The next day's run finishes the rest.
    expect(await emptyOldJobs({ batch: 3, restMs: 0 })).toBe(1);
  });

  it("run once a day, at the quiet hour", async () => {
    const run = vi.fn(async () => 0);
    const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 11, day, hour, minute));
    expect(emptyOldJobsIfDue(at(21, PRUNE_HOUR_UTC - 1, 55), run)).toBeNull();
    expect(emptyOldJobsIfDue(at(21, PRUNE_HOUR_UTC, 2), run)).not.toBeNull();
    expect(emptyOldJobsIfDue(at(21, PRUNE_HOUR_UTC, 7), run)).toBeNull();
    expect(emptyOldJobsIfDue(at(21, PRUNE_HOUR_UTC + 1, 2), run)).toBeNull();
    expect(emptyOldJobsIfDue(at(22, PRUNE_HOUR_UTC, 4), run)).not.toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("queueing a book's pictures", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(() => vi.restoreAllMocks());

  it("adds every picture job in one insert, in page order with the cover last", async () => {
    const user = await makeUser();
    const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: user.id } });
    const book = await db.book.create({ data: { userId: user.id, childId: child.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: {}, status: "generating" } });
    for (let i = 0; i < 20; i++) await db.page.create({ data: { bookId: book.id, index: 3 + i, storyNumber: i + 1, kind: "story", layout: "full", imageStatus: "pending" } });
    const pages = await db.page.findMany({ where: { bookId: book.id }, orderBy: { index: "asc" }, select: { id: true } });
    // Page 4 already has its picture on the way: it isn't queued twice.
    await db.generationJob.create({ data: { type: "page.illustrate", status: "running", userId: user.id, bookId: book.id, pageId: pages[3].id, payload: { pageId: pages[3].id } } });
    const one = vi.spyOn(db.generationJob, "create");
    const many = vi.spyOn(db.generationJob, "createMany");
    expect(await queuePictures(book)).toEqual({ pages: 20, mode: "now" });
    expect(one).not.toHaveBeenCalled();
    expect(many).toHaveBeenCalledTimes(1);
    const queued = await db.generationJob.findMany({ where: { bookId: book.id, status: "queued" }, orderBy: [{ runAfter: "asc" }, { createdAt: "asc" }] });
    expect(queued.map((j) => j.pageId)).toEqual([...pages.filter((_, i) => i !== 3).map((p) => p.id), null]);
    expect(queued.at(-1)).toMatchObject({ type: "book.cover", payload: {} });
    expect(queued[0]).toMatchObject({ type: "page.illustrate", payload: { pageId: pages[0].id }, maxAttempts: 3, attempts: 0, userId: user.id });
  });

  it("enqueueMany adds nothing for an empty list", async () => {
    expect(await enqueueMany([])).toBe(0);
  });
});
