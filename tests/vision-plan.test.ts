import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import type { ModelCaller, ModelCallResult } from "@/lib/providers/anthropic/client";
import { MAX_TOKENS } from "@/lib/providers/anthropic/limits";
import type { BookCheckInput, PageCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { Effort } from "@/lib/providers/anthropic/effort";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { flaggedNote } from "@/lib/books/flagged";
import { makeUser, resetDb } from "./helpers";

const img = { data: Buffer.from("x"), mimeType: "image/png", width: 1, height: 1 };
const opts = { model: "claude-sonnet-5-5", effort: "medium" as const, fallbacks: false };

function scripted(replies: Array<{ body: unknown; stopReason?: string }>) {
  const seen: Array<{ content: unknown; maxTokens: number; effort?: Effort }> = [];
  const caller: ModelCaller = async ({ content, maxTokens, effort }) => {
    seen.push({ content, maxTokens, effort });
    const r = replies.shift();
    if (!r) throw new Error("no more scripted replies");
    return { text: typeof r.body === "string" ? r.body : JSON.stringify(r.body), stopReason: r.stopReason ?? "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 2000, output_tokens: 300 } } satisfies ModelCallResult;
  };
  return { caller, seen };
}
const textOf = (content: unknown) => (content as Array<{ type: string; text?: string }>).filter((b) => b.type === "text").map((b) => b.text).join("\n");

const plan = ["Teddy: on the trail left of the round rock, facing right; rides his small green pedal bike.", "Dad: just left of Teddy, following him, facing right; walks, no bike.", "The small grey bird (flew off) is not in this picture."];
const pageInput: PageCheckInput = {
  page: img,
  sheet: null,
  bible: null,
  childName: "Teddy",
  pageText: "Teddy backs up a few steps.",
  mustShow: ["Teddy a few steps back from the rock"],
  continuity: "the land is red dirt",
  plan,
  changed: ['Teddy moved left, from "a" to "b".'],
  spotOrder: "In the narrow bend, from left to right: on the trail left of the round rock; on the strip.",
};
const answer = (planAnswers: unknown[]) => ({ likenessScore: 1, likenessIssues: [], storyScore: 0.95, missing: [], plan: planAnswers });

describe("the page check holds a picture to its plan", () => {
  it("numbers the plan and away lines, with what changed and the spots, and never says past means right", async () => {
    const { caller, seen } = scripted([{ body: answer([]) }]);
    await new AnthropicVisionProvider({ ...opts, caller }).checkPage(pageInput);
    const text = textOf(seen[0].content);
    expect(text).toContain(
      [
        "It must also stay consistent with: the land is red dirt",
        "This page's plan (made from the words of the whole book; left and right as seen in the picture):",
        `1. ${plan[0]}`,
        `2. ${plan[1]}`,
        `3. ${plan[2]}`,
        'Since the page before: Teddy moved left, from "a" to "b".',
        "In the narrow bend, from left to right: on the trail left of the round rock; on the strip.",
      ].join("\n"),
    );
    // The plan is answered line by line in 3; the story score is about what a parent would notice.
    expect(text).toContain("The plan lines are answered in 3, not here.");
    expect(text).toContain("Judge as a parent turning the pages would");
    expect(text).toContain('Someone a little off their exact spot, but on the right side of every landmark and facing the right way, is "yes".');
    expect(text).toContain('3. plan: one answer for each numbered plan line (none here: return an empty list). holds: "yes" when the picture shows it; "no" only when the picture clearly shows something different');
    expect(text).toContain('"hidden" when the framing leaves it out or you can\'t tell from what you have');
    expect(text).not.toMatch(/past means/i);
  });

  it("a clear no fails the check; hidden and a missing answer pass", async () => {
    const { caller } = scripted([
      { body: answer([{ line: 1, holds: "yes", seen: "left of the rock" }, { line: 2, holds: "no", seen: "Dad on a bike" }, { line: 3, holds: "hidden", seen: "" }]) },
      { body: answer([{ line: 1, holds: "hidden", seen: "framing cuts it" }]) },
    ]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const bad = (await v.checkPage(pageInput)).value;
    expect(bad.ok).toBe(false);
    expect(bad.plan).toEqual(["Dad: just left of Teddy, following him, facing right; walks, no bike (the picture shows: Dad on a bike)"]);
    const good = (await v.checkPage(pageInput)).value;
    expect(good).toMatchObject({ ok: true, plan: [] });
  });

  it("a page with no plan is checked exactly as before", async () => {
    const { caller, seen } = scripted([{ body: answer([]) }]);
    const { plan: _p, changed: _c, spotOrder: _s, ...noPlan } = pageInput;
    void _p;
    void _c;
    void _s;
    const r = await new AnthropicVisionProvider({ ...opts, caller }).checkPage(noPlan);
    expect(r.value).toEqual({ likeness: null, story: { score: 0.95, missing: [] }, ok: true });
    const text = textOf(seen[0].content);
    expect(text).not.toMatch(/This page's plan|differs from this page's plan/);
    expect(text).toContain("3. plan: this page has no plan, so return an empty list.");
  });
});

describe("the whole-book check call", () => {
  const book: BookCheckInput = {
    childName: "Teddy",
    world: "red dirt under a blue sky",
    characters: ["Dad is a grown-up man on every page: brown hair."],
    setPictures: [{ image: img, placeName: "the narrow bend" }],
    pages: [1, 2].map((n) => ({ page: n, image: img, text: `Words of page ${n}.`, place: "the narrow bend", spotOrder: "In the narrow bend, from left to right: left; right.", plan: [`Teddy: left, page ${n}.`], flagged: n === 2 ? ["Story: a missing hat"] : [] })),
  };
  const breaks = { breaks: [{ page: 2, subject: "Teddy", kind: "where", seen: "right of the rock", expected: "left of the rock", basis: "plan", fix: "Put Teddy left of the rock.", sure: 0.9 }], planGaps: ["the bike's color"] };

  it("sends the set picture, then each page's words and plan before its picture, and thinks hard in 24,000 tokens", async () => {
    const { caller, seen } = scripted([{ body: breaks }]);
    const r = await new AnthropicVisionProvider({ ...opts, caller }).checkBook(book);
    expect(r.value).toEqual(breaks);
    expect(seen[0]).toMatchObject({ maxTokens: MAX_TOKENS.bookCheck, effort: "high" });
    expect(MAX_TOKENS.bookCheck).toBe(24_000);
    const blocks = seen[0].content as Array<{ type: string; text?: string }>;
    expect(blocks.map((b) => b.type)).toEqual(["text", "image", "text", "text", "image", "text", "image", "text"]);
    expect(blocks[0].text).toMatch(/^These are the story pages of one children's picture book, in reading order/);
    expect(blocks[2].text).toBe("The image above is the set picture of the narrow bend: the map of that place, drawn with nobody in it.");
    expect(blocks[3].text).toBe('Page 1, at the narrow bend (In the narrow bend, from left to right: left; right.). Words: "Words of page 1.". Plan: (1) Teddy: left, page 1.');
    expect(blocks[5].text).toContain("Its own check noted: Story: a missing hat");
    expect(blocks[7].text).toMatch(/^Look at every page in order/);
    expect(textOf(blocks)).not.toMatch(/past means/i);
  });

  it("a cut-off answer is tried again thinking less, so it answers", async () => {
    const { caller, seen } = scripted([{ body: "{", stopReason: "max_tokens" }, { body: breaks }]);
    const r = await new AnthropicVisionProvider({ ...opts, caller }).checkBook(book);
    expect(r.value.breaks).toHaveLength(1);
    expect(seen.map((s) => s.effort)).toEqual(["high", "medium"]);
  });
});

describe("a broken plan line on a drawn page", () => {
  let userId: string;
  const ENV = { PICTURE_CHECK: process.env.PICTURE_CHECK };
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
  });
  afterEach(() => {
    process.env.PICTURE_CHECK = ENV.PICTURE_CHECK;
    resetConfigCache();
    resetProviders();
  });

  it("is redrawn once with the plan as a correction, then noted as Plan on the page", async () => {
    const reqs: IllustrationRequest[] = [];
    class Png extends MockImageProvider {
      override async generateIllustration(req: IllustrationRequest) {
        reqs.push(req);
        return { value: { data: await sharp({ create: { width: 64, height: 64, channels: 3, background: "#aa6633" } }).png().toBuffer(), mimeType: "image/png", width: 64, height: 64 }, usage: { provider: "mock", costUsd: 0.05 } };
      }
    }
    const inputs: PageCheckInput[] = [];
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      async checkPhoto() {
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } };
      },
      async checkPage(input) {
        inputs.push(input);
        // Page 2's first plan line is always broken.
        const broken = input.plan?.length && input.pageText === page2 ? [`${input.plan[0].replace(/\.$/, "")} (the picture shows: Teddy on the right)`] : [];
        return { value: { likeness: null, story: { score: 1, missing: [] }, plan: broken, ok: !broken.length }, usage: { provider: "fake", costUsd: 0 } };
      },
    };
    let page2 = "";
    resetProviders({ image: new Png(), vision, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const child = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    // Run the words first, so page 2's words are known before its picture is checked.
    for (let i = 0; i < 5 && !(await db.page.count({ where: { bookId: res.bookId, kind: "story" } })); i++) await drainQueue({ maxJobs: 1 });
    page2 = (await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 2 } })).text;
    await drainQueue();
    // The check got the plan, its "not in this picture" lines and the spot order.
    const first = inputs.find((i) => i.pageText === page2)!;
    expect(first.plan).toEqual(["Teddy: on the left side of the main place, facing right.", "The sky and light: the story's usual daytime light."]);
    expect(first.spotOrder).toBe("In the main place, from left to right: on the left side of the main place; on the right side of the main place.");
    // One redraw (PICTURE_CHECK=redraw in tests) told to follow the plan, then flagged with a Plan note.
    const draws = reqs.filter((r) => r.label === "Page 2");
    expect(draws).toHaveLength(2);
    expect(draws[1].note).toBe("Important corrections: The picture must follow this page's plan: Teddy: on the left side of the main place, facing right (the picture shows: Teddy on the right).");
    const page = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 2 } });
    expect(page.imageStatus).toBe("flagged");
    expect(page.qaIssues).toEqual(["Plan: Teddy: on the left side of the main place, facing right (the picture shows: Teddy on the right)"]);
  });
});

describe("the automatic redraw after a broken plan line", () => {
  const ENV = { PICTURE_CHECK: process.env.PICTURE_CHECK };
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
  });
  afterEach(() => {
    process.env.PICTURE_CHECK = ENV.PICTURE_CHECK;
    resetConfigCache();
    resetProviders();
  });

  it("keeps a redraw that passes, even when it scores a little lower than the first picture that broke the plan", async () => {
    const userId = (await makeUser()).id;
    let n = 0;
    class Png extends MockImageProvider {
      override async generateIllustration(req: IllustrationRequest) {
        const shade = req.label === "Page 2" ? 40 + 60 * n++ : 200;
        return { value: { data: await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: shade, g: 90, b: 60 } } }).png().toBuffer(), mimeType: "image/png", width: 64, height: 64 }, usage: { provider: "mock", costUsd: 0.05 } };
      }
    }
    let page2 = "";
    let page2Checks = 0;
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      async checkPhoto() {
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } };
      },
      async checkPage(input) {
        if (input.pageText !== page2 || !input.plan?.length) return { value: { likeness: null, story: { score: 1, missing: [] }, plan: [], ok: true }, usage: { provider: "fake", costUsd: 0 } };
        // The first picture matches the words perfectly but puts Teddy on the wrong side; the redraw follows the plan.
        const first = page2Checks++ === 0;
        return { value: { likeness: null, story: { score: first ? 1 : 0.85, missing: [] }, plan: first ? ["Teddy: on the left side (the picture shows: Teddy on the right)"] : [], ok: !first }, usage: { provider: "fake", costUsd: 0 } };
      },
    };
    resetProviders({ image: new Png(), vision, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const child = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    for (let i = 0; i < 5 && !(await db.page.count({ where: { bookId: res.bookId, kind: "story" } })); i++) await drainQueue({ maxJobs: 1 });
    page2 = (await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 2 } })).text;
    await drainQueue();
    expect(page2Checks).toBe(2);
    const page = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 2 } });
    // The redraw (which follows the plan) is the page's picture, not the first one that broke it.
    expect(page).toMatchObject({ imageStatus: "ready", qaScore: 0.85 });
    expect(page.qaIssues).toEqual([]);
  });
});

describe("what the page editor says about a flagged picture", () => {
  it("a Plan or Continuity note says the picture may not fit the pages around it, never the likeness line", () => {
    const n = flaggedNote(["Plan: Teddy: left of the rock (the picture shows: right of it)", "Continuity: Dad: rides a bike; should be: walks, no bike"]);
    expect(n.headline).toBe("This picture may not fit the pages around it.");
    // Read after "It should show:", what is right comes first and what the picture shows in brackets, for both kinds.
    expect(n.fit).toEqual(["Teddy: left of the rock (the picture shows: right of it)", "Dad: walks, no bike (the picture shows: rides a bike)"]);
    expect(n.likeness).toEqual([]);
    expect(n.headline).not.toMatch(/character sheet/);
  });

  it("keeps the words and the likeness in their own groups", () => {
    expect(flaggedNote(["Story: the hat on his head"]).headline).toBe("This picture may not match the words on the page.");
    expect(flaggedNote(["Likeness: hair is blond"])).toEqual({ headline: "The hero may not look quite like the character sheet here.", people: [], story: [], fit: [], likeness: ["hair is blond"] });
    expect(flaggedNote(["Story: the hat", "Likeness: hair"]).headline).toBe("This picture may not match the words, and the hero may not look quite like the character sheet.");
    expect(flaggedNote(["Story: the hat", "Plan: Teddy: left"]).headline).toBe("This picture may not match the words or fit the pages around it.");
    expect(flaggedNote(["Likeness: hair", "Continuity: Dad: bike"]).headline).toBe("This picture may not fit the pages around it, and the hero may not look quite like the character sheet.");
    expect(flaggedNote(["Plan: Teddy: left"]).headline).toBe("This picture may not fit the pages around it.");
    // All three: none is left out of the headline.
    expect(flaggedNote(["Story: the hat", "Plan: Teddy: left", "Likeness: hair"]).headline).toBe("This picture may not match the words or fit the pages around it, and the hero may not look quite like the character sheet.");
    // A note in another shape is shown as it is.
    expect(flaggedNote(["Continuity: Dad: bike"]).fit).toEqual(["Dad: bike"]);
  });
});
