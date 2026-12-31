import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { drainQueue } from "@/lib/jobs/runner";
import { SITE_BUSY } from "@/lib/spending/lock";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { holdSiteLock, makeUser, resetDb } from "./helpers";

const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };

// withSiteLock (lib/spending/lock.ts) gives up after 10 s. These presses must then answer with
// SITE_BUSY, never throw to the error page, and must have started and charged nothing.
describe("a busy site answers with a message, not the error page", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    resetProviders({ image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    const child = await createChild(userId, { firstName: "Ava", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env.STORY_REVIEW = "false";
    resetConfigCache();
    resetProviders();
  });

  it("Make my book: nothing is made, and today's book count is untouched", async () => {
    const lock = await holdSiteLock();
    try {
      expect(await createAndStartBook(userId, { childId, themeId, options })).toEqual({ ok: false, message: SITE_BUSY });
    } finally {
      await lock.release();
    }
    expect(await db.book.count({ where: { userId } })).toBe(0);
    expect(await db.generationJob.count()).toBe(0);
    expect(await db.rateEvent.count({ where: { kind: "book.start", key: userId } })).toBe(0);
    // Once the site is free again, the same press works.
    expect((await createAndStartBook(userId, { childId, themeId, options })).ok).toBe(true);
  });

  it("approving the story: no pictures start, and the story waits to be approved again", async () => {
    process.env.STORY_REVIEW = "true";
    resetConfigCache();
    const made = await createAndStartBook(userId, { childId, themeId, options });
    if (!made.ok) throw new Error(made.message);
    await drainQueue();
    const jobs = await db.generationJob.count({ where: { bookId: made.bookId } });
    expect((await db.book.findUniqueOrThrow({ where: { id: made.bookId } })).status).toBe("story_review");
    const lock = await holdSiteLock();
    try {
      expect(await approveStory(userId, made.bookId)).toEqual({ ok: false, message: SITE_BUSY });
    } finally {
      await lock.release();
    }
    expect((await db.book.findUniqueOrThrow({ where: { id: made.bookId } })).status).toBe("story_review");
    expect(await db.generationJob.count({ where: { bookId: made.bookId } })).toBe(jobs);
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).moneyLockUntil).toBeNull();
    expect((await approveStory(userId, made.bookId)).ok).toBe(true);
  });
});
