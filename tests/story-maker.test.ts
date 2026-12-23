import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GenerationJob, Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import type { StoryIdeasRequest, StoryPlanRequest } from "@/lib/providers/story/types";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { INPUT_TOKENS, MAX_TOKENS } from "@/lib/providers/anthropic/limits";
import { PermanentProviderError, RefusalError } from "@/lib/providers/types";
import { OUT_OF_REACH } from "@/lib/books/storyMerge";
import { chargeUsage } from "@/lib/credits";
import { heldUsd, jobCeilingUsd, jobEstimate } from "@/lib/credits/hold";
import { LOCK_BUSY } from "@/lib/credits/lock";
import { storyTryUsd } from "@/lib/cost/ceiling";
import { deleteAccount, sweepDeletedAccount } from "@/lib/accounts/deleteAccount";
import { deleteCustomTheme, duplicateTheme, getOwnTheme, saveCustomTheme } from "@/lib/customThemes";
import { AI_JOB_SET, stopAccountWork } from "@/lib/jobs/aiJobs";
import { handlers } from "@/lib/jobs/handlers";
import { storyDraftHandler } from "@/lib/jobs/handlers/storyDraft";
import { drainQueue, LIGHT_JOBS, reclaimAbandonedJobs } from "@/lib/jobs/runner";
import { IDEA_MAX, IDEA_MIN, MAX_CHANGES, MAX_IDEA_SETS, MAX_OUTLINES, NOTE_MAX, type StoryVersion } from "@/lib/schemas/storyMaker";
import { houseStories, type ThemeConfig } from "@/lib/schemas/theme";
import { askForChange, configHash, deleteStory, listStories, moreIdeas, planFromCard, saveStory, startStory, STORIES_ADMIN_ONLY, STORY_WORKING, storyForTheme, storyView, tryStoryAgain } from "@/lib/storyMaker";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { watchStamp } from "@/lib/watch/stamps";
import { makeUser, resetDb } from "./helpers";

// The Credits page reads the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));
import CreditsPage from "@/app/credits/page";

const ADMIN = "owner@storystar.test";
const IDEA = "A child finds a tiny door at the bottom of the garden";

/** The offline writer with a price, that keeps every request and can be told to fail or to wait. */
class Writer extends MockStoryProvider {
  ideas: StoryIdeasRequest[] = [];
  plans: StoryPlanRequest[] = [];
  fail: Error | null = null;
  /** Runs while a call is on its way. */
  during: (() => Promise<unknown>) | null = null;
  private async call<T>(costUsd: number, answer: () => Promise<{ value: T }>) {
    const during = this.during;
    this.during = null;
    await during?.();
    if (this.fail) throw Object.assign(this.fail, { usage: { provider: "fake", costUsd } });
    return { value: (await answer()).value, usage: { provider: "fake", costUsd } };
  }
  suggestStories(req: StoryIdeasRequest) {
    this.ideas.push(req);
    return this.call(0.05, () => super.suggestStories(req));
  }
  planStory(req: StoryPlanRequest) {
    this.plans.push(req);
    return this.call(0.13, () => super.planStory(req));
  }
  get calls() {
    return this.ideas.length + this.plans.length;
  }
}

let admin: User;
let parent: User;
let writer: Writer;
let checks: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
  writer = new Writer();
  resetProviders({ story: writer, moderation: new MockModerationProvider() });
  checks = vi.spyOn(MockModerationProvider.prototype, "check");
  await resetDb();
  await syncBuiltInThemes(true);
  admin = await makeUser(ADMIN);
  parent = await makeUser("parent@example.com");
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAILS;
  delete process.env.CREDITS_ENABLED;
  resetConfigCache();
  resetProviders();
  session.user = null;
});

const row = (id: string) => db.storyProject.findUniqueOrThrow({ where: { id } });
const jobs = () => db.generationJob.findMany({ where: { type: "story.draft" }, orderBy: { createdAt: "asc" } });
const jobOf = async (id: string) => db.generationJob.findUniqueOrThrow({ where: { id: (await row(id)).jobId! } });
const spent = async (userId: string) => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
const view = async (id: string) => (await storyView(admin.id, id))!;
const planOf = (v: StoryVersion | ThemeConfig) => ("theme" in v ? v.theme : v).starters![0].plan!;
const tick = () => new Promise((r) => setTimeout(r, 5));
/** The result of something that must have worked. */
async function ok<T extends { ok: boolean }>(res: Promise<T>): Promise<Extract<T, { ok: true }>> {
  const r = await res;
  if (!r.ok) throw new Error((r as { message?: string }).message ?? "refused");
  return r as Extract<T, { ok: true }>;
}
/** The words of something that must have been refused. */
async function refused(res: Promise<{ ok: boolean; message?: string }>): Promise<string> {
  const r = await res;
  expect(r.ok).toBe(false);
  expect(r.message).toBeTruthy();
  expect(r.message).not.toMatch(/[\u2013\u2014]/);
  return r.message!;
}
async function withIdeas(idea = IDEA) {
  const { projectId } = await ok(startStory(admin.id, { idea, voice: "big-hearted", feel: "cozy" }));
  await drainQueue();
  return projectId;
}
async function withOutline(idea = IDEA) {
  const id = await withIdeas(idea);
  await ok(planFromCard(admin.id, id, { set: 0, card: 0 }));
  await drainQueue();
  return id;
}
async function change(id: string, version: number, note: string) {
  await ok(askForChange(admin.id, id, { version, note }));
  await drainQueue();
}
async function withTheme(idea = IDEA) {
  const id = await withOutline(idea);
  const { themeId } = await ok(saveStory(admin.id, id, 0));
  return { id, themeId };
}
/** Runs `click` while the next word check is under way (so while its request holds the money lock), and gives what it answered. */
function whileChecking<T>(click: () => Promise<T>): Promise<T> {
  return new Promise((done, failed) => {
    checks.mockImplementationOnce((async () => {
      await click().then(done, failed);
      return { ok: true, categories: [] };
    }) as never);
  });
}
/** A hand edit in the theme editor. */
async function editByHand(themeId: string, edit: (c: ThemeConfig) => object) {
  await tick();
  const { config } = (await getOwnTheme(admin.id, themeId))!;
  await ok(saveCustomTheme(admin.id, themeId, { ...config, ...edit(config) }));
}
const withLine = (c: ThemeConfig, page: number, line: string) => ({ starters: [{ ...c.starters![0], plan: { ...planOf(c), pages: planOf(c).pages.map((l, i) => (i === page - 1 ? line : l)) } }] });

describe("the story maker is for admins only", () => {
  it("refuses anyone else before the money lock and before anything is read, checked or spent", async () => {
    // A story from a time this account was an admin: still not theirs to open.
    const old = await db.storyProject.create({ data: { userId: parent.id, idea: IDEA, voice: "big-hearted", feel: "cozy", themeId: "t" } });
    const theirs = await withIdeas();
    checks.mockClear();
    const calls = writer.calls;
    const lock = vi.spyOn(db.user, "updateMany");
    const reads = [vi.spyOn(db.storyProject, "findFirst"), vi.spyOn(db.storyProject, "findMany"), vi.spyOn(db.storyProject, "create")];
    for (const id of [old.id, theirs]) {
      expect(await startStory(parent.id, { idea: IDEA, voice: "big-hearted", feel: "cozy" })).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await moreIdeas(parent.id, id, "sillier")).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await planFromCard(parent.id, id, { set: 0, card: 0 })).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await askForChange(parent.id, id, { version: 0, note: "Add a goat" })).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await saveStory(parent.id, id, 0)).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await tryStoryAgain(parent.id, id)).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await deleteStory(parent.id, id)).toEqual({ ok: false, message: STORIES_ADMIN_ONLY });
      expect(await storyView(parent.id, id)).toBeNull();
    }
    expect(await listStories(parent.id)).toEqual([]);
    expect(await storyForTheme(parent.id, "t")).toBeNull();
    expect(lock).not.toHaveBeenCalled();
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(checks).not.toHaveBeenCalled();
    expect(writer.calls).toBe(calls);
    expect(await db.generationJob.count({ where: { userId: parent.id } })).toBe(0);
    expect(await db.storyProject.count()).toBe(2);
  });

  it("another admin's story is not found, and nothing of it changes", async () => {
    const { id, themeId } = await withTheme();
    process.env.ADMIN_EMAILS = `${ADMIN},second@storystar.test`;
    resetConfigCache();
    const second = await makeUser("second@storystar.test");
    const before = await row(id);
    expect(await storyView(second.id, id)).toBeNull();
    expect(await listStories(second.id)).toEqual([]);
    expect(await storyForTheme(second.id, themeId)).toBeNull();
    checks.mockClear();
    for (const res of [moreIdeas(second.id, id), planFromCard(second.id, id, { set: 0, card: 0 }), saveStory(second.id, id, 0), tryStoryAgain(second.id, id), deleteStory(second.id, id)]) await res.then((r) => expect(r.ok).toBe(false));
    expect(await refused(askForChange(second.id, id, { version: 0, note: "Add a goat" }))).toMatch(/couldn't find that story/);
    expect(checks).not.toHaveBeenCalled();
    expect(await row(id)).toEqual(before);
  });
});

describe("starting a story", () => {
  it("saves the idea and its job together, then shows three cards", async () => {
    const { projectId } = await ok(startStory(admin.id, { idea: `  ${IDEA}\r\nand a snail  `, voice: "quiet-wisdom", feel: "adventure" }));
    const [job] = await jobs();
    expect(await row(projectId)).toMatchObject({ jobId: job.id, savedJobId: null, voice: "quiet-wisdom", feel: "adventure", idea: `${IDEA}\nand a snail` });
    expect(job).toMatchObject({ status: "queued", userId: admin.id, payload: { step: "ideas", projectId, note: null } });
    expect(await view(projectId)).toMatchObject({ state: "working", step: "ideas", problem: null, ideaSets: [], ideaSetsLeft: MAX_IDEA_SETS, versions: [], theme: null, chosen: null, savedVersion: null });
    await drainQueue();
    const ready = await view(projectId);
    expect(ready).toMatchObject({ state: "ready", step: null, ideaSetsLeft: MAX_IDEA_SETS - 1, outlinesLeft: MAX_OUTLINES, changesLeft: MAX_CHANGES });
    expect(ready.ideaSets).toHaveLength(1);
    expect(ready.ideaSets[0].cards).toHaveLength(3);
    expect(writer.ideas).toHaveLength(1);
    expect(writer.ideas[0]).toMatchObject({ voice: "quiet-wisdom", feel: "adventure", note: null, shown: [] });
    expect(await row(projectId)).toMatchObject({ savedJobId: job.id });
    expect(await spent(admin.id)).toBeCloseTo(0.05, 6);
  });

  it("makes the free checks first: too short, too long, no voice, a protected name", async () => {
    const start = (over: object) => refused(startStory(admin.id, { idea: IDEA, voice: "big-hearted", feel: "cozy", ...over }));
    expect(await start({ idea: `   ${"a".repeat(IDEA_MIN - 1)}   ` })).toMatch(/a little more/);
    expect(await start({ idea: "a".repeat(IDEA_MAX + 1) })).toMatch(/1,000 characters/);
    expect(await start({ voice: "classic" })).toMatch(/voice/);
    expect(await start({ feel: "scary" })).toMatch(/feel/);
    expect(await start({ idea: "A day out with Spider-Man and his web" })).toMatch(/Spider-Man/);
    expect(checks).not.toHaveBeenCalled();
    // Then the paid one.
    expect(await start({ idea: "A pirate with a big gun and a boat" })).toMatch(/G-rated/);
    expect(checks).toHaveBeenCalledTimes(1);
    expect(await db.storyProject.count()).toBe(0);
    expect(await jobs()).toEqual([]);
    // The longest idea fits.
    await ok(startStory(admin.id, { idea: "a".repeat(IDEA_MAX), voice: "big-hearted", feel: "cozy" }));
  });

  it("two clicks at once, or one just after the other, make one story and one job", async () => {
    const input = { idea: IDEA, voice: "big-hearted", feel: "cozy" } as const;
    const second = whileChecking(() => startStory(admin.id, input));
    const first = await ok(startStory(admin.id, input));
    expect(await second).toEqual({ ok: false, message: LOCK_BUSY });
    // After the first one is saved: the story already on its way.
    for (const again of await Promise.all([startStory(admin.id, input), startStory(admin.id, input)])) expect(again.ok ? again.projectId : again.message).toBe(again.ok ? first.projectId : LOCK_BUSY);
    expect(await jobs()).toHaveLength(1);
    expect(checks).toHaveBeenCalledTimes(1);
    // Once it is done, the same idea may be started afresh.
    await drainQueue();
    expect((await ok(startStory(admin.id, input))).projectId).not.toBe(first.projectId);
  });
});

describe("each step has its limit, held before anything is paid", () => {
  it("three sets of ideas, each unlike the ones before, and no fourth", async () => {
    const id = await withIdeas();
    await ok(moreIdeas(admin.id, id, "  more adventurous "));
    await drainQueue();
    await ok(moreIdeas(admin.id, id));
    await drainQueue();
    const v = await view(id);
    expect(v.ideaSets.map((s) => s.note)).toEqual([null, "more adventurous", null]);
    expect(v.ideaSetsLeft).toBe(0);
    const titles = v.ideaSets.flatMap((s) => s.cards.map((c) => c.title));
    expect(new Set(titles).size).toBe(9);
    // The writer saw every card shown so far.
    expect(writer.ideas.map((r) => r.shown.length)).toEqual([0, 3, 6]);
    checks.mockClear();
    expect(await refused(moreIdeas(admin.id, id, "sillier"))).toMatch(/all 3 sets of ideas/);
    expect(checks).not.toHaveBeenCalled();
    expect(await jobs()).toHaveLength(MAX_IDEA_SETS);
  });

  it("three first outlines, from the stored cards only, and no fourth", async () => {
    const id = await withIdeas();
    for (const pick of [{ set: 1, card: 0 }, { set: 0, card: 3 }, { set: 0, card: 0.5 }, { set: -1, card: 0 }, { set: "length" as unknown as number, card: 0 }]) expect(await refused(planFromCard(admin.id, id, pick))).toMatch(/couldn't find that idea/);
    for (let card = 0; card < MAX_OUTLINES; card++) {
      // Anything else the browser sends along is dropped.
      await ok(planFromCard(admin.id, id, { set: 0, card, title: "Mine" } as { set: number; card: number }));
      await drainQueue();
    }
    const v = await view(id);
    const cards = v.ideaSets[0].cards;
    expect(v.versions.map((x) => x.kind)).toEqual(["outline", "outline", "outline"]);
    expect(v.versions.map((x) => x.theme.starters![0].title)).toEqual(cards.map((c) => c.title));
    expect(v).toMatchObject({ outlinesLeft: 0, chosen: { set: 0, card: 2 }, state: "ready" });
    expect(writer.plans.map((p) => p.card)).toEqual(cards);
    expect((await jobs()).at(-1)!.payload).toEqual({ step: "outline", projectId: id, set: 0, card: 2 });
    expect(await refused(planFromCard(admin.id, id, { set: 0, card: 0 }))).toMatch(/all 3 outlines/);
    expect(writer.plans).toHaveLength(MAX_OUTLINES);
    expect(await jobs()).toHaveLength(1 + MAX_OUTLINES);
  });

  it("three changes, no fourth, and three more once the story is saved", async () => {
    const id = await withOutline();
    for (let i = 0; i < MAX_CHANGES; i++) await change(id, i, `On page ${i + 2} add a goat`);
    expect(await view(id)).toMatchObject({ changesLeft: 0, state: "ready" });
    checks.mockClear();
    expect(await refused(askForChange(admin.id, id, { version: 3, note: "One more" }))).toMatch(/all 3 changes/);
    expect(checks).not.toHaveBeenCalled();
    expect(writer.plans).toHaveLength(1 + MAX_CHANGES);
    await ok(saveStory(admin.id, id, 3));
    expect((await view(id)).changesLeft).toBe(MAX_CHANGES);
    await change(id, 3, "One more");
    expect((await view(id)).changesLeft).toBe(MAX_CHANGES - 1);
  });

  it("a note is 1 to 600 characters, and a refused one uses nothing and starts nothing", async () => {
    const id = await withOutline();
    const before = await row(id);
    checks.mockClear();
    const ask = (note: string, version = 0) => refused(askForChange(admin.id, id, { version, note }));
    expect(await ask("  \r\n ")).toMatch(/what you'd like to change/);
    expect(await ask("a".repeat(NOTE_MAX + 1))).toMatch(/600 characters/);
    expect(await refused(moreIdeas(admin.id, id, "a".repeat(NOTE_MAX + 1)))).toMatch(/600 characters/);
    expect(await ask("Put Batman in it")).toMatch(/can't use/);
    expect(await refused(moreIdeas(admin.id, id, "Like Paw Patrol please"))).toMatch(/can't use/);
    for (const version of [1, -1, 0.5]) expect(await ask("Add a goat", version)).toMatch(/couldn't find that version/);
    expect(checks).not.toHaveBeenCalled();
    expect(await ask("The hen has a gun")).toMatch(/G-rated/);
    expect(await refused(moreIdeas(admin.id, id, "with a gun"))).toMatch(/G-rated/);
    expect(checks).toHaveBeenCalledTimes(2);
    expect(await row(id)).toEqual(before);
    expect(await jobs()).toHaveLength(2);
    // Line breaks count once, as the box counts them.
    await ok(askForChange(admin.id, id, { version: 0, note: `${"a\r\n".repeat(NOTE_MAX / 2 - 1)}ab` }));
  });
});

describe("one step at a time", () => {
  it("two clicks at once make one job, and nothing else starts until it is done", async () => {
    const id = await withOutline();
    checks.mockClear();
    const second = whileChecking(() => askForChange(admin.id, id, { version: 0, note: "Add a goat" }));
    await ok(askForChange(admin.id, id, { version: 0, note: "Add a goat" }));
    expect(await second).toEqual({ ok: false, message: LOCK_BUSY });
    // The lock is free again now: the story's own job says no, queued or running, before any check.
    const job = await jobOf(id);
    for (const status of ["queued", "running"]) {
      await db.generationJob.update({ where: { id: job.id }, data: { status, lockedUntil: new Date(Date.now() + 60_000) } });
      const v = await view(id);
      expect(v).toMatchObject({ state: "working", step: "change" });
      expect(await refused(askForChange(admin.id, id, { version: 0, note: "Add a duck" }))).toBe(STORY_WORKING);
      expect(await refused(moreIdeas(admin.id, id, "sillier"))).toBe(STORY_WORKING);
      expect(await refused(planFromCard(admin.id, id, { set: 0, card: 1 }))).toBe(STORY_WORKING);
      expect(await refused(saveStory(admin.id, id, 0))).toBe(STORY_WORKING);
      expect(await refused(tryStoryAgain(admin.id, id))).toBe(STORY_WORKING);
    }
    expect(checks).toHaveBeenCalledTimes(1);
    expect(await jobs()).toHaveLength(3);
    await db.generationJob.update({ where: { id: job.id }, data: { status: "queued" } });
    await drainQueue();
    expect((await view(id)).versions).toHaveLength(2);
  });

  it("a story deleted while the note is checked leaves no job behind", async () => {
    const id = await withOutline();
    void whileChecking(() => db.storyProject.delete({ where: { id } }));
    expect(await refused(askForChange(admin.id, id, { version: 0, note: "Add a goat" }))).toMatch(/changed in the meantime/);
    expect(await jobs()).toHaveLength(2);
  });

  it("nor does one that changed: an answer that came late stays, and the save is undone", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen."));
    const late = [(await view(id)).versions[0], { ...(await view(id)).versions[0], kind: "change", note: "Late" }] as unknown as Prisma.InputJsonValue;
    void whileChecking(() => db.storyProject.update({ where: { id }, data: { versions: late } }));
    const theme = await getOwnTheme(admin.id, themeId);
    expect(await refused(askForChange(admin.id, id, { version: 0, note: "Add a goat" }))).toMatch(/changed in the meantime/);
    expect((await view(id)).versions.map((v) => v.kind)).toEqual(["outline", "change", "saved"]);
    expect(await jobs()).toHaveLength(2);
    void whileChecking(() => db.storyProject.update({ where: { id }, data: { versions: [] } }));
    expect(await refused(saveStory(admin.id, id, 0))).toMatch(/changed in the meantime/);
    expect(await getOwnTheme(admin.id, themeId)).toEqual(theme);
    expect(readVersionsOf(await row(id))).toEqual([]);
  });
});

describe("an answer is stored once", () => {
  it("a job that runs again after storing its answer asks nothing of the writer", async () => {
    const id = await withOutline();
    await ok(askForChange(admin.id, id, { version: 0, note: "On page 9 add a goat" }));
    await drainQueue();
    const job = await jobOf(id);
    const calls = writer.calls;
    const before = await row(id);
    expect(await storyDraftHandler(job)).toEqual({ result: { step: "change", stored: false } });
    // The worker stopped before it could say the job was done: the queue runs it again.
    await db.generationJob.update({ where: { id: job.id }, data: { status: "running", lockedUntil: new Date(0) } });
    await drainQueue();
    expect(writer.calls).toBe(calls);
    expect(await row(id)).toEqual(before);
    expect(await jobOf(id)).toMatchObject({ status: "succeeded" });
  });

  it("two copies of one job at the same moment store one version and use one change", async () => {
    const id = await withOutline();
    await ok(askForChange(admin.id, id, { version: 0, note: "On page 9 add a goat" }));
    const job = await jobOf(id);
    const [a, b] = await Promise.all([storyDraftHandler(job), storyDraftHandler(job)]);
    expect([a, b].map((r) => (r.result as { stored: boolean }).stored).sort()).toEqual([false, true]);
    // Both calls were made, so both are owed.
    expect([a.usage?.costUsd, b.usage?.costUsd]).toEqual([0.13, 0.13]);
    expect(await row(id)).toMatchObject({ changesUsed: 1, savedJobId: job.id });
    expect((await view(id)).versions).toHaveLength(2);
  });

  it("a story deleted, or moved on, while the writer was busy: the call is charged and nothing is stored", async () => {
    const gone = await withOutline();
    const paid = await spent(admin.id);
    writer.during = () => db.storyProject.delete({ where: { id: gone } });
    await change(gone, 0, "Add a goat");
    expect((await jobs()).at(-1)).toMatchObject({ status: "succeeded", costUsd: 0.13, result: { step: "change", stored: false } });
    expect(await spent(admin.id)).toBeCloseTo(paid + 0.13, 6);
    // A late answer to an older job: the story has another job now.
    const id = await withOutline("A child finds a second door behind the shed");
    writer.during = () => db.storyProject.update({ where: { id }, data: { jobId: "newer" } });
    await change(id, 0, "Add a goat");
    expect(await row(id)).toMatchObject({ changesUsed: 0, jobId: "newer" });
    expect(readVersionsOf(await row(id))).toHaveLength(1);
    // And an older job that hasn't started yet doesn't ask the writer at all.
    const calls = writer.calls;
    const old = (await jobs()).at(-1)!;
    expect((await storyDraftHandler(old)).usage).toBeUndefined();
    expect(writer.calls).toBe(calls);
  });

  it("keeps what was saved while it was being written", async () => {
    const { id, themeId } = await withTheme();
    await ok(askForChange(admin.id, id, { version: 0, note: "On page 9 add a goat" }));
    const job = await jobOf(id);
    // Its worker was given up on, so the story could be used again, but it was only slow.
    writer.during = async () => {
      await db.generationJob.update({ where: { id: job.id }, data: { status: "failed" } });
      await editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen."));
      await ok(saveStory(admin.id, id, 0));
    };
    expect((await storyDraftHandler(job)).result).toEqual({ step: "change", stored: true });
    expect((await view(id)).versions.map((v) => v.kind)).toEqual(["outline", "saved", "change"]);
  });
});
const readVersionsOf = (p: { versions: Prisma.JsonValue }) => p.versions as unknown[];

describe("when a step fails", () => {
  it("nothing is used up, the page says so in plain words, and Try again asks for the same thing", async () => {
    const id = await withOutline();
    writer.fail = new RefusalError("The AI service declined this request: secret detail");
    await change(id, 0, "On page 9 add a goat");
    const failed = await view(id);
    expect(failed).toMatchObject({ state: "failed", step: "change", changesLeft: MAX_CHANGES });
    expect(failed.problem).toMatch(/couldn't make that change/);
    expect(failed.problem).toMatch(/different words/);
    expect(failed.problem).not.toMatch(/secret|AI service|[\u2013\u2014]/);
    expect(failed.versions).toHaveLength(1);
    expect((await listStories(admin.id))[0]).toMatchObject({ state: "failed", step: "change" });
    // The failed call is still charged.
    expect(await spent(admin.id)).toBeCloseTo(0.05 + 0.13 + 0.13, 6);
    writer.fail = null;
    checks.mockClear();
    await ok(tryStoryAgain(admin.id, id));
    expect(await view(id)).toMatchObject({ state: "working", step: "change", problem: null });
    await drainQueue();
    expect(checks).not.toHaveBeenCalled();
    expect(writer.plans.at(-1)!.change!.note).toBe("On page 9 add a goat");
    const v = await view(id);
    expect(v).toMatchObject({ state: "ready", changesLeft: MAX_CHANGES - 1 });
    expect(v.versions.at(-1)).toMatchObject({ kind: "change", note: "On page 9 add a goat", changedPages: [9] });
    expect(await jobs()).toHaveLength(3);
    expect(await refused(tryStoryAgain(admin.id, id))).toMatch(/nothing to try again/);
  });

  it("a failed set of ideas or outline uses none either, and something else can be asked for instead", async () => {
    writer.fail = new RefusalError();
    const { projectId: id } = await ok(startStory(admin.id, { idea: IDEA, voice: "big-hearted", feel: "cozy" }));
    await drainQueue();
    expect(await view(id)).toMatchObject({ state: "failed", step: "ideas", ideaSetsLeft: MAX_IDEA_SETS });
    writer.fail = null;
    await ok(moreIdeas(admin.id, id, "sillier"));
    await drainQueue();
    writer.fail = new RefusalError();
    await ok(planFromCard(admin.id, id, { set: 0, card: 1 }));
    await drainQueue();
    expect(await view(id)).toMatchObject({ state: "failed", step: "outline", outlinesLeft: MAX_OUTLINES, chosen: null, versions: [] });
    writer.fail = null;
    await ok(planFromCard(admin.id, id, { set: 0, card: 0 }));
    await drainQueue();
    expect(await view(id)).toMatchObject({ state: "ready", outlinesLeft: MAX_OUTLINES - 1, chosen: { set: 0, card: 0 } });
  });

  it("an answer that isn't a proper outline is never stored, and is still charged", async () => {
    const id = await withOutline();
    const paid = await spent(admin.id);
    vi.spyOn(writer, "planStory").mockResolvedValue({ value: { theme: { name: "?" } as ThemeConfig, changed: "x", changedPages: [], changedSamples: [], alsoChanged: [], check: [] }, usage: { provider: "fake", costUsd: 0.11 } });
    await change(id, 0, "Add a goat");
    expect(await jobOf(id)).toMatchObject({ status: "queued", attempts: 1, costUsd: 0.11 });
    expect(await spent(admin.id)).toBeCloseTo(paid + 0.11, 6);
    expect(readVersionsOf(await row(id))).toHaveLength(1);
  });

  it("a job whose worker keeps stopping leaves the story usable", async () => {
    const id = await withOutline();
    await ok(askForChange(admin.id, id, { version: 0, note: "Add a goat" }));
    await db.generationJob.update({ where: { id: (await jobOf(id)).id }, data: { status: "running", attempts: 3, lockedUntil: new Date(0) } });
    expect(await reclaimAbandonedJobs()).toMatchObject({ failed: 1 });
    const v = await view(id);
    expect(v).toMatchObject({ state: "failed", step: "change", changesLeft: MAX_CHANGES });
    expect(v.problem).not.toMatch(/worker|memory/);
    await ok(tryStoryAgain(admin.id, id));
    await drainQueue();
    expect((await view(id)).versions).toHaveLength(2);
  });

  it("a job that is gone, or failed after its answer was stored, leaves the story ready", async () => {
    const id = await withOutline();
    const job = await jobOf(id);
    await db.generationJob.update({ where: { id: job.id }, data: { status: "failed" } });
    expect(await view(id)).toMatchObject({ state: "ready", problem: null });
    await db.generationJob.delete({ where: { id: job.id } });
    expect(await view(id)).toMatchObject({ state: "ready", step: null });
    await change(id, 0, "Add a goat");
    expect((await view(id)).versions).toHaveLength(2);
  });
});

describe("changes to an outline", () => {
  it("make a new version, touch no other line, and pass on the notes before", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 9 make the hen a goat");
    await change(id, 1, "On page 12 add a puddle");
    // An earlier version can be opened again, and is changed as it was.
    await change(id, 1, "On page 3 add a hat");
    const { versions } = await view(id);
    expect(versions.map((v) => v.kind)).toEqual(["outline", "change", "change", "change"]);
    const [first, goat, puddle, hat] = versions.map((v) => planOf(v).pages);
    const differs = (a: string[], b: string[]) => b.flatMap((l, i) => (l === a[i] ? [] : [i + 1]));
    expect(differs(first, goat)).toEqual([9]);
    expect(differs(goat, puddle)).toEqual([12]);
    expect(differs(goat, hat)).toEqual([3]);
    // Nothing but the plan moved, and the versions before are as they were.
    const rest = ({ theme }: StoryVersion) => ({ ...theme, starters: theme.starters!.map((s) => ({ ...s, plan: { ...s.plan!, pages: [] } })) });
    for (const v of versions) expect(rest(v)).toEqual(rest(versions[0]));
    expect(writer.plans.map((p) => p.change?.earlierNotes)).toEqual([undefined, [], ["On page 9 make the hen a goat"], ["On page 9 make the hen a goat"]]);
    expect(writer.plans[3].change!.current).toEqual(versions[1].theme);
    expect(versions[1]).toMatchObject({ note: "On page 9 make the hen a goat", changedPages: [9] });
  });

  it("work from the card the version came from, and not with another card's notes", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 9 make the hen a goat");
    await ok(planFromCard(admin.id, id, { set: 0, card: 1 }));
    await drainQueue();
    const [a, b] = (await view(id)).ideaSets[0].cards;
    await change(id, 2, "Add a duck");
    expect(writer.plans.at(-1)).toMatchObject({ card: b, change: { earlierNotes: [] } });
    await change(id, 1, "Add a hat");
    expect(writer.plans.at(-1)).toMatchObject({ card: a, change: { earlierNotes: ["On page 9 make the hen a goat"] } });
  });

  it("the writer knows what every other story uses, and not this story's own words", async () => {
    const house = houseStories((await listThemesForUser(admin.id)).filter((t) => t.isBuiltIn));
    const moon = house.find((s) => s.starter.title === "Telling the Moon")!;
    const { themeId: other } = await withTheme("Another idea about a very late parade");
    const otherTheme = (await getOwnTheme(admin.id, other))!.config;
    // One that was never saved counts too.
    const unsaved = await withIdeas("An idea about a slow train up a hill");
    await ok(planFromCard(admin.id, unsaved, { set: 0, card: 0 }));
    await drainQueue();
    const { id, themeId } = await withTheme();
    const mine = (await getOwnTheme(admin.id, themeId))!.config;
    const titles = [otherTheme, (await view(unsaved)).versions[0].theme].map((t) => t.starters![0].title);
    const last = writer.plans.at(-1)!;
    expect(last.used.titles).toEqual(expect.arrayContaining([moon.starter.title, ...titles]));
    expect(last.used.traits).toEqual(expect.arrayContaining([moon.starter.trait, otherTheme.starters![0].trait]));
    expect(last.used.characters).toEqual(expect.arrayContaining(otherTheme.supportingCast.map((c) => c.name)));
    expect(new Set(last.used.titles).size).toBe(last.used.titles.length);
    // Its own saved theme isn't another story, even when another card is written.
    await ok(planFromCard(admin.id, id, { set: 0, card: 1 }));
    await drainQueue();
    expect(writer.plans.at(-1)!.used).toEqual(last.used);
    // A copy the admin made of the saved theme doesn't stand in the way of a change either.
    await ok(duplicateTheme(admin.id, themeId));
    await change(id, 0, "Add a goat");
    const { used } = writer.plans.at(-1)!;
    expect(used.titles).not.toContain(mine.starters![0].title);
    expect(used.traits).not.toContain(mine.starters![0].trait);
    expect(used.characters).not.toContain(mine.supportingCast[0].name);
    expect(used.titles).toContain(moon.starter.title);
  });
});

describe("saving a story", () => {
  it("makes the admin's own theme from exactly what was approved, and updates it after that", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 9 make the hen a goat");
    checks.mockClear();
    const { themeId } = await ok(saveStory(admin.id, id, 1));
    expect(checks).toHaveBeenCalled();
    const [first, second] = (await view(id)).versions;
    const saved = (await getOwnTheme(admin.id, themeId))!;
    expect(saved).toMatchObject({ ownerId: admin.id, isBuiltIn: false, name: second.theme.starters![0].title, slug: saved.config.id });
    expect(saved.config).toEqual({ ...second.theme, id: saved.slug, name: saved.name });
    expect(saved.config.starters![0].id).toBe(second.theme.starters![0].id);
    expect(await row(id)).toMatchObject({ themeId, savedVersion: 1, changesUsed: 0, savedHash: configHash(saved.config) });
    expect(await view(id)).toMatchObject({ theme: { id: themeId, name: saved.name }, savedVersion: 1, changesLeft: MAX_CHANGES });
    expect((await view(id)).versions).toHaveLength(2);
    expect(await storyForTheme(admin.id, themeId)).toMatchObject({ projectId: id });
    // Again, from the first outline: the same theme.
    expect((await ok(saveStory(admin.id, id, 0))).themeId).toBe(themeId);
    expect(planOf((await getOwnTheme(admin.id, themeId))!.config).pages).toEqual(planOf(first).pages);
    expect(await db.theme.count({ where: { ownerId: admin.id } })).toBe(1);
    expect(await view(id)).toMatchObject({ savedVersion: 0 });
    expect((await view(id)).versions).toHaveLength(2);
    for (const version of [2, -1, 0.5, Number.NaN]) expect(await refused(saveStory(admin.id, id, version))).toMatch(/couldn't find that version/);
  });

  it("a second story with the same title gets a short name of its own", async () => {
    const one = await withTheme();
    // The offline writer has a fixed set of cards; the first story is no longer in its way.
    await db.storyProject.delete({ where: { id: one.id } });
    const rows = await getOwnTheme(admin.id, one.themeId);
    await db.theme.update({ where: { id: one.themeId }, data: { config: { ...rows!.config, name: "Kept", starters: [] } as unknown as Prisma.InputJsonValue, name: "Kept" } });
    const two = await withTheme();
    const saved = (await getOwnTheme(admin.id, two.themeId))!;
    expect(saved.slug).toBe(`${rows!.slug}-2`);
    expect(saved.config.id).toBe(saved.slug);
    expect(saved.config.starters![0].id).toBe(rows!.slug);
  });

  it("words that are refused are never saved, and nothing is lost", async () => {
    const id = await withOutline();
    const before = await row(id);
    checks.mockResolvedValueOnce({ ok: false, message: "Please rephrase.", categories: ["x"] } as never);
    expect(await refused(saveStory(admin.id, id, 0))).toBe("Please rephrase.");
    expect(await db.theme.count({ where: { ownerId: admin.id } })).toBe(0);
    expect(await row(id)).toEqual(before);
    // The same once it is saved: the theme stays as the admin left it.
    const { themeId } = await ok(saveStory(admin.id, id, 0));
    await editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen."));
    const [story, theme] = [await row(id), await getOwnTheme(admin.id, themeId)];
    checks.mockResolvedValueOnce({ ok: false, message: "Please rephrase.", categories: ["x"] } as never);
    expect(await refused(saveStory(admin.id, id, 0))).toBe("Please rephrase.");
    expect(await getOwnTheme(admin.id, themeId)).toEqual(theme);
    expect(await row(id)).toEqual(story);
  });

  it("a saved theme that was deleted is made anew", async () => {
    const { id, themeId } = await withTheme();
    await ok(deleteCustomTheme(admin.id, themeId) as Promise<{ ok: true }>);
    const v = await view(id);
    expect(v).toMatchObject({ theme: null, state: "ready" });
    expect(v.versions).toHaveLength(1);
    expect((await listStories(admin.id))[0].themeId).toBeNull();
    const again = await ok(saveStory(admin.id, id, 0));
    expect(again.themeId).not.toBe(themeId);
    expect((await view(id)).theme?.id).toBe(again.themeId);
    expect(await db.theme.count({ where: { ownerId: admin.id } })).toBe(1);
  });

  it("no parent ever sees it, and neither does the parents' list an admin opens", async () => {
    const { themeId } = await withTheme();
    for (const user of [admin, parent]) {
      const themes = await listThemesForUser(user.id);
      expect(themes.some((t) => t.id === themeId)).toBe(user === admin);
      for (const hero of [{}, { newborn: true }, { pet: true }, { grandparent: true }]) expect(houseStories(themes, hero).some((s) => s.theme.id === themeId)).toBe(false);
    }
  });
});

describe("hand edits are never lost", () => {
  it("show as one more version, without anything being written", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, (c) => ({ ...withLine(c, 6, "The child feeds the hen."), pitch: "A pitch the admin wrote by hand." }));
    const before = await row(id);
    const v = await view(id);
    expect(v.versions.map((x) => x.kind)).toEqual(["outline", "saved"]);
    expect(v.versions[1]).toMatchObject({ note: null, changedPages: [6], changedSamples: [], theme: { pitch: "A pitch the admin wrote by hand." } });
    expect(v.versions[1].theme).toEqual((await getOwnTheme(admin.id, themeId))!.config);
    expect(v.savedVersion).toBe(0);
    expect(await row(id)).toEqual(before);
    // Put back as it was: no hand edit to show.
    await editByHand(themeId, () => ({ ...v.versions[0].theme }));
    expect((await view(id)).versions).toHaveLength(1);
  });

  it("the order the database keeps the fields in is not an edit", async () => {
    const { id, themeId } = await withTheme();
    const turned = (x: unknown): unknown => (Array.isArray(x) ? x.map(turned) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).reverse().map(([k, y]) => [k, turned(y)])) : x);
    const { config } = await db.theme.findUniqueOrThrow({ where: { id: themeId } });
    expect(JSON.stringify(turned(config))).not.toBe(JSON.stringify(config));
    await db.theme.update({ where: { id: themeId }, data: { config: turned(config) as Prisma.InputJsonValue } });
    expect((await view(id)).versions).toHaveLength(1);
    expect(configHash({ a: [1, 2] })).not.toBe(configHash({ a: [2, 1] }));
  });

  it("a change starts from them: page 6 keeps the hand edit when page 9 is changed and saved", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen."));
    const shown = (await view(id)).versions.length - 1;
    await ok(askForChange(admin.id, id, { version: shown, note: "On page 9 add a goat" }));
    // Stored with the job, under the number the page showed, and shown once.
    expect(readVersionsOf(await row(id))).toHaveLength(2);
    const working = await view(id);
    expect(working).toMatchObject({ state: "working", savedVersion: 1 });
    expect(working.versions.map((v) => v.kind)).toEqual(["outline", "saved"]);
    await drainQueue();
    const { versions } = await view(id);
    expect(versions.map((v) => v.kind)).toEqual(["outline", "saved", "change"]);
    expect((await ok(saveStory(admin.id, id, 2))).themeId).toBe(themeId);
    const plan = planOf((await getOwnTheme(admin.id, themeId))!.config);
    expect(plan.pages[5]).toBe("The child feeds the hen.");
    expect(plan.pages[8]).toMatch(/goat/);
    expect((await view(id)).versions).toHaveLength(3);
    // A second hand edit is a version of its own.
    await editByHand(themeId, (c) => withLine(c, 7, "The hen says thank you."));
    expect((await view(id)).versions.map((v) => v.kind)).toEqual(["outline", "saved", "change", "saved"]);
    expect((await view(id)).versions[3].changedPages).toEqual([7]);
  });

  it("a refused note stores nothing, and a change to another version keeps them too", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen."));
    const before = await row(id);
    await refused(askForChange(admin.id, id, { version: 0, note: "with a gun" }));
    expect(await row(id)).toEqual(before);
    await change(id, 0, "On page 9 add a goat");
    const { versions } = await view(id);
    expect(versions.map((v) => v.kind)).toEqual(["outline", "saved", "change"]);
    expect(planOf(versions[1]).pages[5]).toBe("The child feeds the hen.");
    expect(planOf(versions[2]).pages[5]).toBe(planOf(versions[0]).pages[5]);
  });

  it("saving an older version over them keeps them in the list", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen."));
    await ok(saveStory(admin.id, id, 0));
    const v = await view(id);
    expect(v).toMatchObject({ savedVersion: 0 });
    expect(v.versions.map((x) => x.kind)).toEqual(["outline", "saved"]);
    expect(planOf(v.versions[1]).pages[5]).toBe("The child feeds the hen.");
    expect(planOf((await getOwnTheme(admin.id, themeId))!.config).pages).toEqual(planOf(v.versions[0]).pages);
    // And they can be put back.
    await ok(saveStory(admin.id, id, 1));
    expect(planOf((await getOwnTheme(admin.id, themeId))!.config).pages[5]).toBe("The child feeds the hen.");
    expect(await view(id)).toMatchObject({ savedVersion: 1 });
    expect((await view(id)).versions).toHaveLength(2);
  });

  it("an edit saved in another window during the word check is not written over", async () => {
    const { id, themeId } = await withTheme();
    const before = await row(id);
    void whileChecking(() => editByHand(themeId, (c) => withLine(c, 6, "The child feeds the hen.")));
    expect(await refused(saveStory(admin.id, id, 0))).toMatch(/changed in the meantime/);
    expect(planOf((await getOwnTheme(admin.id, themeId))!.config).pages[5]).toBe("The child feeds the hen.");
    expect(await row(id)).toEqual(before);
    expect((await view(id)).versions).toHaveLength(2);
  });

  it("a name the admin gave the theme stays, and otherwise it follows the story's title", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, () => ({ name: "Test copy for Theo" }));
    await change(id, 1, "On page 9 add a goat");
    await ok(saveStory(admin.id, id, 2));
    expect((await getOwnTheme(admin.id, themeId))!.name).toBe("Test copy for Theo");
    // A new title and no name of its own: the name is the title.
    const second = await withTheme("Another idea about a very late parade");
    await editByHand(second.themeId, (c) => ({ starters: [{ ...c.starters![0], title: "The Parade That Waited" }] }));
    await ok(saveStory(admin.id, second.id, 1));
    expect(await getOwnTheme(admin.id, second.themeId)).toMatchObject({ name: "The Parade That Waited", config: { name: "The Parade That Waited" } });
  });

  it("a theme that can't be read, or has no single story, breaks nothing", async () => {
    const { id, themeId } = await withTheme();
    const good = (await getOwnTheme(admin.id, themeId))!.config;
    const put = (config: object) => db.theme.update({ where: { id: themeId }, data: { config: config as Prisma.InputJsonValue } });
    // No story, two stories, or no page plan: kept as a version, but there is nothing to change page by page.
    const s = good.starters![0];
    const why: Array<[object[], RegExp]> = [[[], /no story in it/], [[s, { ...s, id: "two" }], /more than one story/], [[{ ...s, plan: undefined }], /no page plan/]];
    for (const [starters, reason] of why) {
      await put(JSON.parse(JSON.stringify({ ...good, starters })));
      const v = await view(id);
      expect(v.versions.at(-1)).toMatchObject({ kind: "saved", changedPages: [], changedSamples: [] });
      checks.mockClear();
      expect(await refused(askForChange(admin.id, id, { version: v.versions.length - 1, note: "Add a goat" }))).toMatch(reason);
      expect(checks).not.toHaveBeenCalled();
      expect(await listStories(admin.id)).toHaveLength(1);
      // Saved as it stands, and under the name it had.
      await ok(saveStory(admin.id, id, v.versions.length - 1));
      expect((await getOwnTheme(admin.id, themeId))!.name).toBe(good.name);
      expect((await listStories(admin.id))[0].title).toBeTruthy();
    }
    // One that no longer parses at all.
    await put({ name: 7 });
    const stored = readVersionsOf(await row(id)).length;
    expect((await view(id)).versions).toHaveLength(stored);
    await change(id, 0, "On page 9 add a goat");
    await ok(saveStory(admin.id, id, stored));
    expect(planOf((await getOwnTheme(admin.id, themeId))!.config).pages[8]).toMatch(/goat/);
  });

  it("a story whose stored versions can't be read is refused, not overwritten", async () => {
    const id = await withOutline();
    await db.storyProject.update({ where: { id }, data: { versions: [{ kind: "outline" }] } });
    expect(await view(id)).toMatchObject({ versions: [], changesLeft: 0, outlinesLeft: 0, ideaSetsLeft: 0 });
    expect(await refused(planFromCard(admin.id, id, { set: 0, card: 1 }))).toMatch(/can't be opened any more/);
    expect((await listStories(admin.id))[0].title).toBe(IDEA);
    expect(await deleteStory(admin.id, id)).toEqual({ ok: true });
  });
});

describe("the list, deleting and watching", () => {
  it("lists only this admin's stories, latest first, at most 50, with clean titles", async () => {
    await db.storyProject.createMany({ data: Array.from({ length: 51 }, (_, i) => ({ userId: admin.id, idea: `idea ${i}, with a comma`, voice: "big-hearted", feel: "cozy", updatedAt: new Date(Date.now() - 1000 * (60 - i)) })) });
    await db.storyProject.create({ data: { userId: parent.id, idea: "Not theirs", voice: "big-hearted", feel: "cozy" } });
    const { id, themeId } = await withTheme();
    const long = await ok(startStory(admin.id, { idea: "one morning the postman, who is very tall, brings a parcel that is humming a song", voice: "big-hearted", feel: "cozy" }));
    const list = await listStories(admin.id);
    expect(list).toHaveLength(50);
    expect(list[0]).toMatchObject({ id: long.projectId, state: "working", step: "ideas", themeId: null, title: "One morning the postman who is very tall brings a parcel..." });
    expect(list[1]).toMatchObject({ id, state: "ready", step: null, themeId, title: (await view(id)).versions[0].theme.starters![0].title });
    expect(list[2].title).toBe("Idea 50 with a comma");
    expect(list.some((s) => s.title === "Not theirs")).toBe(false);
  });

  it("deleting calls off a waiting step, waits for a running one, and leaves the saved theme", async () => {
    const { id, themeId } = await withTheme();
    await ok(askForChange(admin.id, id, { version: 0, note: "Add a goat" }));
    const job = await jobOf(id);
    await db.generationJob.update({ where: { id: job.id }, data: { status: "running", lockedUntil: new Date(Date.now() + 60_000) } });
    expect(await refused(deleteStory(admin.id, id) as Promise<{ ok: boolean; message?: string }>)).toMatch(/working on this story/);
    expect(await jobOf(id)).toMatchObject({ status: "running" });
    await db.generationJob.update({ where: { id: job.id }, data: { status: "queued" } });
    const calls = writer.calls;
    expect(await deleteStory(admin.id, id)).toEqual({ ok: true });
    expect(await db.generationJob.findUnique({ where: { id: job.id } })).toMatchObject({ status: "cancelled" });
    await drainQueue();
    expect(writer.calls).toBe(calls);
    expect(await db.storyProject.count()).toBe(0);
    expect(await getOwnTheme(admin.id, themeId)).not.toBeNull();
    expect(await storyForTheme(admin.id, themeId)).toBeNull();
    expect((await deleteStory(admin.id, id)).ok).toBe(false);
  });

  it("a page can watch its own story: busy while its job is live, and the stamp moves with it", async () => {
    const { projectId: id } = await ok(startStory(admin.id, { idea: IDEA, voice: "big-hearted", feel: "cozy" }));
    const ask = (userId = admin.id) => watchStamp(userId, { kind: "story", id });
    const queued = (await ask())!;
    expect(queued.busy).toBe(true);
    expect(await ask()).toEqual(queued);
    await db.generationJob.updateMany({ where: { type: "story.draft" }, data: { status: "running" } });
    const running = (await ask())!;
    expect(running.busy).toBe(true);
    await db.generationJob.updateMany({ where: { type: "story.draft" }, data: { status: "queued" } });
    await drainQueue();
    const done = (await ask())!;
    expect(done.busy).toBe(false);
    expect(new Set([queued.stamp, running.stamp, done.stamp]).size).toBe(3);
    expect(await ask(parent.id)).toBeNull();
    expect(await watchStamp(parent.id, { kind: "story", id }, { admin: true })).toBeNull();
    // A job row that is gone is not work under way.
    await db.generationJob.deleteMany();
    expect((await ask())!.busy).toBe(false);
  });
});

describe("the lists every kind of job must be in", () => {
  it("has an estimate, a cost ceiling with room for one full try, and the holds and stops of paid work", async () => {
    expect(jobEstimate("story.draft")).toBe(0.17);
    resetProviders({ story: new AnthropicStoryProvider({ model: "none", effort: "high", fallbacks: false, caller: async () => { throw new Error("not used"); } }) });
    const oneTry = storyTryUsd(MAX_TOKENS.planStory, INPUT_TOKENS.planStory);
    const cap = await jobCeilingUsd({ type: "story.draft", bookId: null });
    expect(cap).toBeCloseTo(Math.max(0.17 * 2, 0.17 + oneTry), 6);
    expect(cap!).toBeGreaterThan(storyTryUsd(MAX_TOKENS.suggestStories, INPUT_TOKENS.suggestStories));
    expect([MAX_TOKENS.planStory, INPUT_TOKENS.planStory, MAX_TOKENS.suggestStories, INPUT_TOKENS.suggestStories]).toEqual([32_000, 15_000, 8_000, 6_000]);
    expect(AI_JOB_SET.has("story.draft")).toBe(true);
    // It waits on the writer and nothing else, so it may run beside a print render.
    expect(LIGHT_JOBS).toContain("story.draft");
    expect(handlers["story.draft"]).toBe(storyDraftHandler);
  });

  it("holds its cost while it waits, and stops with the account's other paid work", async () => {
    const { projectId } = await ok(startStory(admin.id, { idea: IDEA, voice: "big-hearted", feel: "cozy" }));
    expect(await heldUsd(admin.id)).toBeCloseTo(0.17, 6);
    await stopAccountWork(admin.id, "This account was blocked.");
    const v = await view(projectId);
    expect(v).toMatchObject({ state: "failed", step: "ideas" });
    expect(v.problem).not.toMatch(/blocked/);
    await drainQueue();
    expect(writer.calls).toBe(0);
  });

  it("has a name in plain words on the Credits page", async () => {
    process.env.CREDITS_ENABLED = "true";
    resetConfigCache();
    session.user = admin;
    await chargeUsage(admin.id, 0.13, { note: "story.draft" });
    await chargeUsage(admin.id, 0.13, { note: "story.draft (failed try)" });
    const html = renderToStaticMarkup(await CreditsPage({ searchParams: Promise.resolve({}) }));
    expect(html.match(/Planning a new story/g)).toHaveLength(2);
    expect(html).not.toContain("story.draft");
  });

  it("goes with the account, and the later sweep takes one saved after that", async () => {
    await withTheme();
    await db.storyProject.create({ data: { userId: parent.id, idea: "Someone else's", voice: "big-hearted", feel: "cozy" } });
    // A step still running while the account goes: it is charged, and brings nothing back.
    const { projectId } = await ok(startStory(admin.id, { idea: "An idea about a slow train", voice: "big-hearted", feel: "cozy" }));
    const job: GenerationJob = await jobOf(projectId);
    writer.during = async () => {
      expect((await deleteAccount(admin.id)).ok).toBe(true);
    };
    expect(await storyDraftHandler(job)).toMatchObject({ usage: { costUsd: 0.05 }, result: { stored: false } });
    expect(await db.storyProject.count({ where: { userId: admin.id } })).toBe(0);
    await db.storyProject.create({ data: { userId: admin.id, idea: "Late", voice: "big-hearted", feel: "cozy" } });
    const sweep = await db.generationJob.findFirstOrThrow({ where: { userId: admin.id, type: "account.sweep" } });
    await sweepDeletedAccount(admin.id, sweep.id);
    expect(await db.storyProject.findMany({ select: { userId: true } })).toEqual([{ userId: parent.id }]);
  });
});

describe("a change that can never be made", () => {
  it("is explained instead of offered again as if it might work", async () => {
    const started = await startStory(admin.id, { idea: "A tiny door in the garden wall that hums", voice: "big-hearted", feel: "cozy" });
    if (!started.ok) throw new Error(started.message);
    await drainQueue();
    await planFromCard(admin.id, started.projectId, { set: 0, card: 0 });
    await drainQueue();
    resetProviders({ story: Object.assign(new MockStoryProvider(), { planStory: async () => { throw new PermanentProviderError(OUT_OF_REACH); } }) });
    expect(await askForChange(admin.id, started.projectId, { version: 0, note: "Make it rhyme" })).toMatchObject({ ok: true });
    await drainQueue();
    const view = (await storyView(admin.id, started.projectId))!;
    expect(view).toMatchObject({ state: "failed", step: "change", changesLeft: 3 });
    expect(view.problem).toContain(OUT_OF_REACH);
    expect(view.problem).not.toMatch(/try again/i);
  });
});
