import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { backoffMs, claimNext, complete, enqueue, fail, reclaimExpired, retryJob } from "@/lib/jobs/queue";
import { drainQueue, reclaimAbandonedJobs } from "@/lib/jobs/runner";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { explainFailure } from "@/lib/books/progress";
import { jobCeilingUsd } from "@/lib/spending/hold";
import { AI_JOB_SET } from "@/lib/jobs/aiJobs";
import { handlers } from "@/lib/jobs/handlers";
import { setHandler } from "@/lib/jobs/handlers/illustrate";
import { tokenCostUsd } from "@/lib/cost/prices";
import { INPUT_TOKENS, MAX_TOKENS } from "@/lib/providers/anthropic/limits";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { makeUser, resetDb } from "./helpers";

describe("job queue", () => {
  let userId: string;
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
  });

  it("claims in order and never hands the same job to two workers", async () => {
    await enqueue("book.outline", { n: 1 }, { userId });
    await enqueue("book.outline", { n: 2 }, { userId });
    const [a, b, c] = await Promise.all([claimNext("w1", 60), claimNext("w2", 60), claimNext("w3", 60)]);
    const ids = [a, b, c].filter(Boolean).map((j) => j!.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect([a, b, c].filter(Boolean).every((j) => j!.status === "running" && j!.attempts === 1)).toBe(true);
  });

  it("retries with backoff, then fails for good", async () => {
    await enqueue("book.outline", {}, { userId, maxAttempts: 2 });
    let job = (await claimNext("w", 60))!;
    expect(await fail(job, new Error("flaky"))).toBe(true);
    let row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("queued");
    expect(row.runAfter.getTime()).toBeGreaterThan(Date.now());
    expect(await claimNext("w", 60)).toBeNull(); // not runnable until backoff passes
    await db.generationJob.update({ where: { id: job.id }, data: { runAfter: new Date(0) } });
    job = (await claimNext("w", 60))!;
    expect(await fail(job, new Error("still flaky"))).toBe(false);
    row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("failed");
    expect(row.error).toBe("still flaky");
  });

  it("does not retry permanent errors", async () => {
    await enqueue("book.outline", {}, { userId, maxAttempts: 5 });
    const job = (await claimNext("w", 60))!;
    expect(await fail(job, new Error("refused"), { permanent: true })).toBe(false);
  });

  it("records cost on completion", async () => {
    await enqueue("book.outline", {}, { userId });
    const job = (await claimNext("w", 60))!;
    await complete(job, { ok: true }, { provider: "anthropic", costUsd: 0.0123 });
    const row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: "succeeded", provider: "anthropic", costUsd: 0.0123 });
  });

  it("reclaims jobs whose worker died", async () => {
    await enqueue("book.outline", {}, { userId });
    const job = (await claimNext("w", 60))!;
    await db.generationJob.update({ where: { id: job.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect(await reclaimExpired()).toBe(1);
    expect((await claimNext("w2", 60))?.id).toBe(job.id);
  });

  it("a job whose worker died on every try fails for good instead of looping forever", async () => {
    await enqueue("book.outline", {}, { userId, maxAttempts: 2 });
    await enqueue("book.outline", {}, { userId, maxAttempts: 2 });
    const first = (await claimNext("w", 60))!;
    const second = (await claimNext("w", 60))!;
    // The first has used both tries; the second still has one left.
    await db.generationJob.update({ where: { id: first.id }, data: { attempts: 2, lockedUntil: new Date(Date.now() - 1000) } });
    await db.generationJob.update({ where: { id: second.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect(await reclaimAbandonedJobs()).toEqual({ requeued: 1, failed: 1 });
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: "failed", lockedBy: null });
    expect((await db.generationJob.findUniqueOrThrow({ where: { id: first.id } })).error).toMatch(/worker stopped/);
    expect((await db.generationJob.findUniqueOrThrow({ where: { id: second.id } })).status).toBe("queued");
    // Nothing is left to pick up a third time.
    expect((await claimNext("w2", 60))?.id).toBe(second.id);
    expect(await claimNext("w3", 60)).toBeNull();
  });

  it("the set picture is a registered job that spends money on AI, so every AI gate applies to it", () => {
    expect(handlers["book.set"]).toBe(setHandler);
    expect(AI_JOB_SET.has("book.set")).toBe(true);
  });

  it("backoff grows and is capped", () => {
    expect(backoffMs(1)).toBe(2000);
    expect(backoffMs(2)).toBe(4000);
    expect(backoffMs(20)).toBe(120_000);
  });
});

describe("what a story job costs when it fails", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
  const spent = async () => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
  const outlineJob = async (bookId: string) => db.generationJob.findFirstOrThrow({ where: { bookId, type: "book.outline" } });
  /** Lets a job waiting out its backoff run now, then runs the queue. */
  async function runAgain() {
    await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(0) } });
    await drainQueue();
  }
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const child = await createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
  });
  afterEach(() => resetProviders());

  async function startBook() {
    const res = await createAndStartBook(userId, { childId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    return res.bookId;
  }

  it("charges the outline when the setup step fails, and the retry doesn't plan it again", async () => {
    const story = new MockStoryProvider();
    const plan = story.generateOutline.bind(story);
    const setup = story.planSetup.bind(story);
    let outlines = 0;
    let setups = 0;
    story.generateOutline = async (ctx) => {
      outlines++;
      return { ...(await plan(ctx)), usage: { provider: "anthropic", costUsd: 0.2 } };
    };
    story.planSetup = async (outline, ctx) => {
      if (++setups === 1) throw Object.assign(new Error("setup failed after 3 attempts"), { usage: { provider: "anthropic", costUsd: 0.1 } });
      return setup(outline, ctx);
    };
    resetProviders({ story });
    const bookId = await startBook();
    await drainQueue();
    const failed = await outlineJob(bookId);
    expect(failed.status).toBe("queued"); // waiting to try again
    expect(failed.costUsd).toBeCloseTo(0.3, 6);
    expect(await spent()).toBeCloseTo(0.3, 6);
    await runAgain();
    expect(outlines).toBe(1);
    expect(setups).toBe(2);
    expect((await outlineJob(bookId)).status).toBe("succeeded");
    expect(await spent()).toBeCloseTo(0.3, 6);
  });

  /** A real story provider whose every answer is cut off at 48,000 output tokens ($0.482 a try). */
  function alwaysCutOff() {
    let calls = 0;
    const caller: ModelCaller = async () => {
      calls++;
      return { text: "{\"title\":", stopReason: "max_tokens", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 48_000 } };
    };
    resetProviders({ story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: false, caller }) });
    return () => calls;
  }

  it("a story step that keeps running long stops at its cost ceiling, is charged, and isn't tried again", async () => {
    const calls = alwaysCutOff();
    const bookId = await startBook();
    // First try of the job: three cut-off answers ($1.446), under the $2 ceiling, so it will try again.
    await drainQueue();
    expect(calls()).toBe(3);
    expect((await outlineJob(bookId)).status).toBe("queued");
    // Second try: its ceiling counts the first, so it stops after two more answers.
    await runAgain();
    expect(calls()).toBe(5);
    const job = await outlineJob(bookId);
    expect(job).toMatchObject({ status: "failed", attempts: 2 });
    expect(job.costUsd).toBeCloseTo(5 * 0.482, 6);
    expect(job.error).toMatch(/longer than usual/);
    expect(explainFailure(job.error!)).toMatch(/COST_CEILING_FACTOR/);
    expect(await spent()).toBeCloseTo(5 * 0.482, 6);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("failed");
    await runAgain();
    expect(calls()).toBe(5);
  });

  it("a job's ceiling counts its earlier tries, and Try again starts a fresh one", async () => {
    const calls = alwaysCutOff();
    const bookId = await startBook();
    const job = await outlineJob(bookId);
    // Earlier tries already spent more than the $2 ceiling: this try stops before any call.
    await db.generationJob.update({ where: { id: job.id }, data: { costUsd: 2.5 } });
    await drainQueue();
    expect(calls()).toBe(0);
    expect(await outlineJob(bookId)).toMatchObject({ status: "failed", costUsd: 2.5 });
    expect((await retryJob(job.id, userId)).count).toBe(1);
    await drainQueue();
    expect(calls()).toBe(3);
  });

  it("after Try again, a paid failure that may be tried again still leaves the next try a fresh ceiling", async () => {
    const calls = alwaysCutOff();
    const bookId = await startBook();
    const job = await outlineJob(bookId);
    await db.generationJob.update({ where: { id: job.id }, data: { costUsd: 2.5 } });
    await drainQueue();
    expect(calls()).toBe(0);
    expect((await retryJob(job.id, userId)).count).toBe(1);
    // The first try after Try again: three cut-off answers ($1.446), then it waits to try again.
    await drainQueue();
    expect(calls()).toBe(3);
    const waiting = await outlineJob(bookId);
    expect(waiting.status).toBe("queued");
    expect((waiting.usage as { earlierCostUsd?: number }).earlierCostUsd).toBe(2.5);
    // The next automatic try counts only what was spent since Try again, so it still runs.
    await runAgain();
    expect(calls()).toBe(5);
    const done = await outlineJob(bookId);
    expect(done).toMatchObject({ status: "failed", attempts: 2 });
    expect(done.costUsd).toBeCloseTo(2.5 + 5 * 0.482, 6);
    expect((done.usage as { earlierCostUsd?: number }).earlierCostUsd).toBe(2.5);
  });

  it("the ceiling scales with the book: longer and rhyming books get more room", async () => {
    const book = (o: object) => db.book.create({ data: { userId, childId, themeId, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: o } });
    resetProviders({ story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: false, caller: async () => { throw new Error("not used"); } }) });
    const short = await jobCeilingUsd({ type: "book.pages", bookId: (await book({ length: 12, readingLevel: "4-6", voice: "classic" })).id });
    const long = await jobCeilingUsd({ type: "book.pages", bookId: (await book({ length: 24, readingLevel: "4-6", voice: "classic" })).id });
    expect(short).toBe(2); // the $1 job figure, times 2
    expect(long!).toBeGreaterThan(short!);
    expect(await jobCeilingUsd({ type: "book.outline", bookId: null })).toBe(2);
    expect(await jobCeilingUsd({ type: "page.illustrate", bookId: null })).toBeNull();
    // A book that's gone is priced as a new book of the default length.
    expect(await jobCeilingUsd({ type: "book.pages", bookId: "gone" })).toBe(await jobCeilingUsd({ type: "book.pages", bookId: (await book({ length: DEFAULT_STORY_LENGTH })).id }));
    // The picture plans grow with the book too.
    const artShort = await jobCeilingUsd({ type: "book.artdirect", bookId: (await book({ length: 12, readingLevel: "4-6", voice: "classic" })).id });
    const artLong = await jobCeilingUsd({ type: "book.artdirect", bookId: (await book({ length: 32, readingLevel: "4-6", voice: "classic" })).id });
    expect(artLong!).toBeGreaterThan(artShort!);
  });

  it("every ceiling leaves room for one full try of its largest call at the real limits, so a cut-off answer is tried again", async () => {
    const sonnet = (out: number, input: number) => tokenCostUsd("claude-sonnet-5-5", { inputTokens: input, outputTokens: out });
    const book = (o: object) => db.book.create({ data: { userId, childId, themeId, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: o } });
    resetProviders({ story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: false, caller: async () => { throw new Error("not used"); } }) });
    const short = (await book({ length: 12, readingLevel: "4-6", voice: "classic" })).id;
    const long = (await book({ length: 32, readingLevel: "4-6", voice: "classic" })).id;
    // One try cut off at its full room, with its real input: the ceiling is above it, so the retry runs.
    const cases: Array<[string, string | null, number, number]> = [
      ["book.outline", null, MAX_TOKENS.outline, 3000],
      ["book.pages", short, MAX_TOKENS.manuscript, 15_000],
      ["book.pages", long, MAX_TOKENS.artDirection, 15_000],
      ["book.artdirect", short, MAX_TOKENS.artDirection, 12_000],
      ["book.artdirect", long, MAX_TOKENS.artDirection, 15_000],
      ["character.bible", null, MAX_TOKENS.describeCharacter, 3000],
    ];
    for (const [type, bookId, out, input] of cases) {
      const cap = (await jobCeilingUsd({ type, bookId }))!;
      expect(cap, type).toBeGreaterThan(sonnet(out, input));
    }
    // The picture plans: $0.25 plus one full try (64,000 out and 16,000 in), not just twice $0.25.
    expect(await jobCeilingUsd({ type: "book.artdirect", bookId: short })).toBeCloseTo(0.25 + sonnet(MAX_TOKENS.artDirection, INPUT_TOKENS.artDirection), 6);
  });
});
