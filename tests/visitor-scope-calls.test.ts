import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { drainQueue } from "@/lib/jobs/runner";
import { reviseTextWithAI } from "@/lib/books/pages";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import type { VisionProvider } from "@/lib/providers/vision/types";
import type { ModerationProvider } from "@/lib/providers/moderation/types";
import { checkPhotoBytes, forgetPhotoReads } from "@/lib/characters/service";
import { moderate } from "@/lib/safety/moderate";
import { VISITOR_CALL, visitorCallLimits } from "@/lib/visitorWait";
import { makeUser, resetDb } from "./helpers";

const childInput = { firstName: "Ava", age: 6, pronouns: "she", favorites: { colors: [], animals: ["foxes"], foods: [], activities: ["painting"] }, friends: [] };
const options = { length: 12, readingLevel: "6-8", style: "paper-cutout", trimSize: "square-8.5", includePet: false, includeFriend: false };

beforeEach(async () => {
  await resetDb();
  forgetPhotoReads();
});
afterEach(() => {
  resetProviders();
  vi.restoreAllMocks();
});

describe("which AI calls get the visitor time limits", () => {
  it("a photo check and a word check do: the parent waits on both", async () => {
    const user = await makeUser();
    const seen: Record<string, unknown> = {};
    const vision = {
      name: "fake",
      model: "fake",
      async checkPhoto() {
        seen.photo = visitorCallLimits();
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
      },
    } as unknown as VisionProvider;
    const moderation: ModerationProvider = {
      name: "anthropic",
      async check() {
        seen.words = visitorCallLimits();
        return { ok: true, categories: [], usage: { provider: "anthropic", costUsd: 0.001 } };
      },
    };
    resetProviders({ vision, moderation });
    const photo = await sharp({ create: { width: 800, height: 800, channels: 3, background: "#c0a080" } }).jpeg().toBuffer();
    expect(await checkPhotoBytes(user.id, photo, "child", {})).toMatchObject({ ok: true });
    expect(await moderate("Our puppy loves the beach", { userId: user.id })).toMatchObject({ ok: true });
    expect(seen).toEqual({ photo: VISITOR_CALL, words: VISITOR_CALL });
  });

  it("a page rewrite does; writing the story in the background doesn't", async () => {
    await syncBuiltInThemes(true);
    const userId = (await makeUser()).id;
    const seen: Record<string, unknown> = {};
    const outline = MockStoryProvider.prototype.generateOutline;
    vi.spyOn(MockStoryProvider.prototype, "generateOutline").mockImplementation(async function (this: MockStoryProvider, ...args) {
      seen.outline = visitorCallLimits() ?? "none";
      return outline.apply(this, args);
    });
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "dragon-knight")!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    expect(seen.outline).toBe("none");
    vi.spyOn(MockStoryProvider.prototype, "reviseText").mockImplementation(async () => {
      seen.rewrite = visitorCallLimits();
      return { value: { text: "Ava painted a fox." }, usage: { provider: "mock", costUsd: 0 } };
    });
    const page = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 1 } });
    expect(await reviseTextWithAI(userId, page.id, "make it shorter")).toMatchObject({ ok: true });
    expect(seen.rewrite).toBe(VISITOR_CALL);
  });
});
