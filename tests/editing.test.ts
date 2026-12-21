import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import type { ModelCaller, ModelCallResult } from "@/lib/providers/anthropic/client";
import { getCredits } from "@/lib/credits";
import { resetConfigCache } from "@/lib/config";
import { createChild, createGrownUp } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { drainQueue } from "@/lib/jobs/runner";
import { acceptFlagged, changeLayout, listVersions, movePage, requestNewArt, restoreVersion, reviseTextWithAI, updatePageText } from "@/lib/books/pages";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import type { EditRequest, IllustrationRequest } from "@/lib/providers/image/types";
import { plateOf } from "@/lib/books/set";
import { makeUser, resetDb } from "./helpers";

const childInput = { firstName: "Ava", age: 6, pronouns: "she", favorites: { colors: [], animals: ["foxes"], foods: [], activities: ["painting"] }, friends: [] };
const options = { length: 12, readingLevel: "6-8", style: "paper-cutout", trimSize: "square-8.5", includePet: false, includeFriend: false };

describe("single-page editing", () => {
  let userId: string;
  let bookId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "dragon-knight")!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
    await drainQueue();
  });

  const storyPage = (n: number) => db.page.findFirstOrThrow({ where: { bookId, kind: "story", storyNumber: n } });

  it("edits text with history and restores it", async () => {
    const p = await storyPage(3);
    const before = p.text;
    expect(await updatePageText(userId, p.id, "A brand new line.")).toEqual({ ok: true });
    expect((await storyPage(3)).text).toBe("A brand new line.");
    const versions = await listVersions(userId, p.id);
    expect(versions).toHaveLength(1);
    await restoreVersion(userId, p.id, versions[0].id);
    expect((await storyPage(3)).text).toBe(before);
    expect(await updatePageText(userId, p.id, "   ")).toMatchObject({ ok: false });
    expect(await updatePageText(userId, p.id, "Spider-Man swings by")).toMatchObject({ ok: false });
  });

  it("saves the parent's own words exactly as typed, even a family word glued to a first name", async () => {
    // A book with Mom in it, so nothing on the typing path could have cleaned the name away.
    const mom = await createGrownUp(userId, { firstName: "Rita", relationship: "Mom", pronouns: "she" });
    if (!mom.ok) throw new Error("mom");
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "dragon-knight")!.id;
    const childId = (await db.book.findUniqueOrThrow({ where: { id: bookId } })).childId;
    const res = await createAndStartBook(userId, { childId, themeId, options: { ...options, cast: [{ profileId: mom.id }] } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const p = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 2 } });
    expect(await updatePageText(userId, p.id, "Mom Rita waved.")).toEqual({ ok: true });
    expect((await db.page.findUniqueOrThrow({ where: { id: p.id } })).text).toBe("Mom Rita waved.");
  });

  it("rewrites text with the story provider and records the cost", async () => {
    const p = await storyPage(2);
    const r = await reviseTextWithAI(userId, p.id, "make it shorter");
    expect(r.ok).toBe(true);
    expect((await storyPage(2)).text).toContain("Revised");
    expect(await db.generationJob.count({ where: { pageId: p.id, type: "page.revise" } })).toBe(1);
  });

  it("a one-page rewrite is given the pages on either side and the character guide", async () => {
    const spy = vi.spyOn(MockStoryProvider.prototype, "reviseText");
    try {
      const [p1, p2, p3] = [await storyPage(1), await storyPage(2), await storyPage(3)];
      expect((await reviseTextWithAI(userId, p2.id, "make it funnier")).ok).toBe(true);
      const around = spy.mock.calls[0][3];
      expect(around?.before).toBe(p1.text);
      expect(around?.after).toBe(p3.text);
      expect(around?.characters?.length).toBeGreaterThan(0);
      expect(around?.characters?.[0]).toEqual({ name: expect.any(String), species: expect.any(String) });
      // The first page has no page before it.
      expect((await reviseTextWithAI(userId, p1.id, "shorter")).ok).toBe(true);
      expect(spy.mock.calls[1][3]?.before).toBeNull();
      expect(spy.mock.calls[1][3]?.after).toBe((await storyPage(2)).text);
    } finally {
      spy.mockRestore();
    }
  });

  it("redraws or edits only one page, keeping the old picture in history", async () => {
    const p = await storyPage(5);
    const others = await db.page.findMany({ where: { bookId, kind: "story", NOT: { id: p.id } }, select: { id: true, imageKey: true } });
    const jobsBefore = await db.generationJob.count({ where: { bookId } });

    expect(await requestNewArt(userId, p.id, "edit", "make her smile")).toEqual({ ok: true });
    expect(await requestNewArt(userId, p.id, "redraw")).toMatchObject({ ok: false }); // already in progress
    expect(await drainQueue()).toBe(1);
    const edited = await storyPage(5);
    expect(edited.imageStatus).toBe("ready");
    expect(edited.imageKey).not.toBe(p.imageKey);
    expect(edited.version).toBe(2);

    expect(await requestNewArt(userId, p.id, "redraw", "at night")).toEqual({ ok: true });
    expect(await drainQueue()).toBe(1);
    expect(await db.generationJob.count({ where: { bookId } })).toBe(jobsBefore + 2);
    const after = await db.page.findMany({ where: { bookId, kind: "story", NOT: { id: p.id } }, select: { id: true, imageKey: true } });
    expect(after).toEqual(others);

    const versions = await listVersions(userId, p.id);
    const original = versions.find((v) => v.version === 1)!;
    await restoreVersion(userId, p.id, original.id);
    expect((await storyPage(5)).imageKey).toBe(p.imageKey);
    expect(await requestNewArt(userId, p.id, "edit")).toMatchObject({ ok: false }); // needs a note
  });

  it("swaps layout and reorders story pages", async () => {
    const p1 = await storyPage(1);
    const p2 = await storyPage(2);
    expect(await changeLayout(userId, p1.id, "imageTop", "top")).toEqual({ ok: true });
    expect((await db.page.findUniqueOrThrow({ where: { id: p1.id } })).textZone).toBe("bottom");
    expect(await changeLayout(userId, p1.id, "collage", "top")).toMatchObject({ ok: false });
    expect(await movePage(userId, p1.id, "down")).toEqual({ ok: true });
    expect((await db.page.findUniqueOrThrow({ where: { id: p1.id } })).storyNumber).toBe(2);
    expect((await db.page.findUniqueOrThrow({ where: { id: p2.id } })).storyNumber).toBe(1);
    expect(await movePage(userId, p2.id, "up")).toMatchObject({ ok: false });
  });

  it("lets the parent accept a flagged picture", async () => {
    const p = await storyPage(4);
    await db.page.update({ where: { id: p.id }, data: { imageStatus: "flagged" } });
    expect(await acceptFlagged(userId, p.id)).toEqual({ ok: true });
    expect((await storyPage(4)).imageStatus).toBe("ready");
  });

  describe("AI rewrites that fail", () => {
    /** A real story provider whose every answer is `reply`, at a known token count. */
    function claudeAnswering(reply: Partial<ModelCallResult>) {
      const calls: Array<{ effort?: string }> = [];
      const caller: ModelCaller = async ({ effort }) => {
        calls.push({ effort });
        return { text: "not json", stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 2000 }, ...reply };
      };
      resetProviders({ story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: false, caller }) });
      return calls;
    }
    const spentByUser = async () => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
    beforeEach(() => {
      process.env.CREDITS_ENABLED = "true";
      resetConfigCache();
    });
    afterEach(() => {
      process.env.CREDITS_ENABLED = "false";
      delete process.env.COST_CEILING_FACTOR;
      resetConfigCache();
      resetProviders();
    });

    it("charges a rewrite the AI service refuses and leaves the page as it was", async () => {
      const p = await storyPage(2);
      const before = (await getCredits(userId)).balanceUsd;
      claudeAnswering({ text: "", stopReason: "refusal" }); // 1,000 in and 2,000 out: $0.022
      const r = await reviseTextWithAI(userId, p.id, "make it shorter");
      expect(r).toEqual({ ok: false, message: "The AI service declined this request. Try different wording or a different theme." });
      const now = await storyPage(2);
      expect(now.text).toBe(p.text);
      expect(now.version).toBe(p.version);
      const rows = await db.generationJob.findMany({ where: { userId, type: "page.revise" } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ pageId: p.id, costUsd: 0.022, status: "succeeded" });
      expect((rows[0].payload as { failed?: string }).failed).toMatch(/declined/);
      expect(await spentByUser()).toBeCloseTo(0.022, 6);
      expect((await getCredits(userId)).balanceUsd).toBeCloseTo(before - 0.022, 6);
    });

    it("charges a rewrite that gives up after its tries, with every try's cost", async () => {
      const p = await storyPage(2);
      const calls = claudeAnswering({}); // invalid JSON each time, $0.022 each
      const r = await reviseTextWithAI(userId, p.id, "make it rhyme");
      expect(r).toEqual({ ok: false, message: "We couldn't rewrite this page just now. Try saying it differently." });
      // The parent waits for it, so two tries, not three (lib/visitorWait.ts).
      expect(calls).toHaveLength(2);
      const row = await db.generationJob.findFirstOrThrow({ where: { userId, type: "page.revise" } });
      expect(row.costUsd).toBeCloseTo(0.044, 6);
      expect(await spentByUser()).toBeCloseTo(0.044, 6);
    });

    it("charges a rewrite whose page was deleted while the AI wrote it", async () => {
      const p = await storyPage(2);
      vi.spyOn(MockStoryProvider.prototype, "reviseText").mockImplementation(async () => {
        await db.page.delete({ where: { id: p.id } });
        return { value: { text: "New words." }, usage: { provider: "anthropic", costUsd: 0.03 } };
      });
      const r = await reviseTextWithAI(userId, p.id, "make it shorter");
      expect(r).toEqual({ ok: false, message: "We couldn't save the new words just now. Please try again." });
      const row = await db.generationJob.findFirstOrThrow({ where: { userId, type: "page.revise" } });
      expect(row.costUsd).toBe(0.03);
      expect((row.payload as { failed?: string }).failed).toBeTruthy();
      expect(await spentByUser()).toBeCloseTo(0.03, 6);
    });

    it("a rewrite cut off at its full room still gets its one retry, then stops at its cost ceiling", async () => {
      const p = await storyPage(2);
      // Every answer runs out of room (8,000 tokens): $0.082 a try. The ceiling ($0.05 plus one full
      // try, $0.142) leaves room for the retry, and stops the third try.
      const calls = claudeAnswering({ stopReason: "max_tokens", usage: { input_tokens: 1000, output_tokens: 8000 } });
      const r = await reviseTextWithAI(userId, p.id, "make it rhyme");
      expect(r).toEqual({ ok: false, message: "This took much longer than usual, so we stopped it to keep costs down. Please try again with shorter or simpler wording." });
      expect(calls).toHaveLength(2);
      expect((await storyPage(2)).text).toBe(p.text);
      const row = await db.generationJob.findFirstOrThrow({ where: { userId, type: "page.revise" } });
      expect(row.costUsd).toBeCloseTo(2 * 0.082, 6);
      // A higher factor leaves room for more: the parent waits, so it stops after its two tries
      // (lib/visitorWait.ts), and with the ceiling not spent that isn't a final answer.
      process.env.COST_CEILING_FACTOR = "4";
      resetConfigCache();
      const more = claudeAnswering({ stopReason: "max_tokens", usage: { input_tokens: 1000, output_tokens: 8000 } });
      expect(await reviseTextWithAI(userId, p.id, "make it rhyme")).toEqual({ ok: false, message: "We couldn't rewrite this page just now. Try saying it differently." });
      expect(more).toHaveLength(2);
    });

    it("the usual retry still happens under the ceiling, and a cut-off answer is tried again thinking less", async () => {
      const p = await storyPage(2);
      const replies: ModelCallResult[] = [
        { text: "{\"text\":\"Half", stopReason: "max_tokens", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 8000 } },
        { text: JSON.stringify({ text: "Ava painted the fox." }), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 500 } },
      ];
      const efforts: Array<string | undefined> = [];
      const caller: ModelCaller = async ({ effort }) => {
        efforts.push(effort);
        return replies.shift()!;
      };
      resetProviders({ story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: false, caller }) });
      const r = await reviseTextWithAI(userId, p.id, "make it shorter");
      expect(r).toEqual({ ok: true, text: "Ava painted the fox." });
      expect(efforts).toEqual([undefined, "medium"]);
      // One rewrite, charged for both tries.
      expect(await db.generationJob.count({ where: { userId, type: "page.revise" } })).toBe(1);
      expect((await db.generationJob.findFirstOrThrow({ where: { userId, type: "page.revise" } })).costUsd).toBeCloseTo(0.082 + 0.007, 6);
    });
  });

  it("with a set picture: a redraw carries it and the parent's note wins; an edit keeps the place in words and sends no set picture", async () => {
    process.env.SET_PICTURE = "true";
    resetConfigCache();
    const draw = MockImageProvider.prototype.generateIllustration;
    const change = MockImageProvider.prototype.editIllustration;
    const reqs: IllustrationRequest[] = [];
    const edits: EditRequest[] = [];
    vi.spyOn(MockImageProvider.prototype, "generateIllustration").mockImplementation(async function (this: MockImageProvider, req) {
      reqs.push(req);
      return draw.call(this, req);
    });
    vi.spyOn(MockImageProvider.prototype, "editIllustration").mockImplementation(async function (this: MockImageProvider, input) {
      edits.push(input);
      return change.call(this, input);
    });
    try {
      const made = await db.book.findUniqueOrThrow({ where: { id: bookId } });
      const res = await createAndStartBook(userId, { childId: made.childId, themeId: made.themeId, options });
      if (!res.ok) throw new Error(res.message);
      await drainQueue();
      const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId } });
      expect(book.status).toBe("ready");
      expect(plateOf(book)).toMatchObject({ placeId: "main" });
      const p = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", storyNumber: 4 } });

      expect(await requestNewArt(userId, p.id, "redraw", "at night")).toEqual({ ok: true });
      await drainQueue();
      const redraw = reqs.at(-1)!;
      expect(redraw.label).toBe("Page 4");
      expect(redraw.set?.plate?.same).toBe(true);
      // The page has a plan, so the note wins over the plan too.
      expect(buildIllustrationPrompt(redraw)).toContain("Parent's note for this picture (follow it where it differs from the set picture, this page's plan or the descriptions above): at night");

      expect(await requestNewArt(userId, p.id, "edit", "make her smile")).toEqual({ ok: true });
      await drainQueue();
      expect(edits).toHaveLength(1);
      const theme = book.themeSnapshot as { setting: string };
      expect(edits[0].keep).toContain(theme.setting.slice(0, 60));
      expect(Object.keys(edits[0])).not.toContain("set");
      expect(edits[0].characterRef).toBeNull();
    } finally {
      vi.restoreAllMocks();
      process.env.SET_PICTURE = "false";
      resetConfigCache();
    }
  });

  it("other parents can't edit", async () => {
    const other = await makeUser("other@example.com");
    const p = await storyPage(1);
    expect(await updatePageText(other.id, p.id, "hi")).toMatchObject({ ok: false });
    expect(await requestNewArt(other.id, p.id, "redraw")).toMatchObject({ ok: false });
  });
});
