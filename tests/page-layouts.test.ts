import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { changeLayout } from "@/lib/books/pages";
import { drainQueue } from "@/lib/jobs/runner";
import { pageArtArgs, prepareIllustration } from "@/lib/jobs/handlers/illustrate";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { getTrim, illustrationTargetPx } from "@/lib/print/geometry";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { makeUser, resetDb } from "./helpers";

const childInput = { firstName: "Charlie", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] };
const square = getTrim("square-8.5");

describe("page layouts and the pictures drawn for them", () => {
  let userId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
  });

  /** A finished book from the offline (mock) story provider, whose plans vary layouts and add a spread. */
  async function makeBook(style: string, slug: string) {
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === slug)!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style, trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    return res.bookId;
  }
  const storyPage = (bookId: string, n: number) => db.page.findFirstOrThrow({ where: { bookId, kind: "story", storyNumber: n }, include: { book: true } });
  const requestFor = async (bookId: string, n: number) => (await prepareIllustration(await pageArtArgs(await storyPage(bookId, n)))).request();

  it("a vignette book gets one layout on every page, whichever story provider planned it", async () => {
    const bookId = await makeBook("gentle-ink-wash", "quiet-meadow");
    const pages = await db.page.findMany({ where: { bookId, kind: "story" } });
    expect(pages).toHaveLength(12);
    expect(pages.every((p) => p.layout === "fullBleed" && p.textZone === "top")).toBe(true);
  }, 60_000);

  it("vignette pictures are drawn at the shape that fits under the words, with no room cleared for text", async () => {
    const bookId = await makeBook("painted-whimsy", "dragon-knight");
    const req = await requestFor(bookId, 1);
    expect(req.layout).toBe("fullBleed");
    expect(req.aspect).toBe(illustrationTargetPx("imageTop", square).aspect);
    const prompt = buildIllustrationPrompt(req);
    expect(prompt).toMatch(/small, airy vignette/);
    expect(prompt).not.toMatch(/Keep the (top|bottom) third/);
  }, 60_000);

  it("classic imageTop pages reserve no text room, and a spread keeps faces off the fold", async () => {
    const bookId = await makeBook("crayon", "dragon-knight");
    // The offline plans cycle layouts: story page 2 is an imageTop page.
    expect((await storyPage(bookId, 2)).layout).toBe("imageTop");
    const top = await requestFor(bookId, 2);
    expect(top.textZone).toBeNull();
    expect(top.aspect).toBe(illustrationTargetPx("imageTop", square).aspect);
    expect(buildIllustrationPrompt(top)).not.toMatch(/bottom third/);

    const p3 = await storyPage(bookId, 3);
    expect(await changeLayout(userId, p3.id, "spread", "left")).toEqual({ ok: true });
    const spread = await requestFor(bookId, 3);
    expect(spread.layout).toBe("spread");
    expect(spread.aspect).toBe(illustrationTargetPx("spread", square).aspect);
    expect(buildIllustrationPrompt(spread)).toMatch(/fold down the middle: keep every face and the main action well to one side of the center line/);
  }, 60_000);

  it("a parent can't choose a spread in a vignette book", async () => {
    const bookId = await makeBook("painted-whimsy", "dragon-knight");
    const p = await storyPage(bookId, 3);
    expect(await changeLayout(userId, p.id, "spread", "left")).toEqual({ ok: false, message: "This look shows one picture per page." });
    expect(await changeLayout(userId, p.id, "imageTop", "bottom")).toEqual({ ok: true });
  }, 60_000);
});
