/** The finished words are read once more, and the best draft is kept (FINAL_READ, lib/providers/anthropic/story.ts). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import type { ModelCallResult, ModelCaller } from "@/lib/providers/anthropic/client";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { DraftCheckpoint, StoryContext } from "@/lib/providers/story/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { getConfig, resetConfigCache } from "@/lib/config";
import { sampleChild, sampleOptions, superhero } from "./helpers";

vi.spyOn(console, "warn").mockImplementation(() => {});

const ctx: StoryContext = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, length: 12, voice: "classic" } };
const rhymes: StoryContext = { ...ctx, options: { ...ctx.options, voice: "rhyming-mischief", readingLevel: "4-6" } };
const outline = (await new MockStoryProvider().generateOutline(ctx)).value;

const words = (tag: string) => ({ pages: Array.from({ length: 12 }, (_, i) => ({ pageNumber: i + 1, text: `${tag} page ${i + 1}.` })), dedication: "For Teddy.", backCoverBlurb: "A giggly tale about a quiet bell." });
const fixed = (page: number, text: string) => ({ pages: [{ pageNumber: page, text }], dedication: "", backCoverBlurb: "" });
const blind = { whatTheHeroWanted: "The bell.", whatWentWrong: "It went quiet.", whyItWentWrong: "not said", tries: [], howItWasSolved: "A joke.", howItEnded: "It rang.", confusing: [] };
const major = (page: number, problem = `Hole on page ${page}.`) => ({ page, problem, fix: "Mend it.", severity: "major" });
const minor = (page: number) => ({ page, problem: `Clunky line on page ${page}.`, fix: "Smooth it.", severity: "minor" });
const says = (retellingMatch: number, ...issues: unknown[]) => ({ verdict: issues.length ? "revise" : "pass", overall: "Read.", retellingMatch, issues });

type Step = unknown | Error;
/** One answer for each call, in order; an Error is a call that fails. */
function writer(steps: Step[], opts: { finalRead?: boolean } = {}) {
  const prompts: string[] = [];
  const efforts: Array<string | undefined> = [];
  const caller: ModelCaller = async ({ content, effort }) => {
    prompts.push(String(content));
    efforts.push(effort);
    if (!steps.length) throw new Error("no more scripted replies");
    const next = steps.shift();
    if (next instanceof Error) throw next;
    return { text: JSON.stringify(next), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 2000 } } as ModelCallResult;
  };
  const saved: DraftCheckpoint[] = [];
  const save = async (cp: DraftCheckpoint) => void saved.push(structuredClone(cp));
  const provider = new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller, ...opts });
  return { provider, prompts, efforts, saved, save, left: steps };
}
const CALL = 0.022;

describe("the last reading", () => {
  it("does nothing more when the words passed, or only their wording was polished", async () => {
    const passed = writer([words("Draft"), blind, says(1)]);
    await passed.provider.writeManuscript(outline, ctx);
    const polished = writer([words("Draft"), blind, says(1, minor(3)), fixed(3, "Smooth.")]);
    const res = await polished.provider.writeManuscript(outline, ctx);
    expect([passed.prompts.length, polished.prompts.length]).toEqual([3, 4]);
    expect(res.value.wordsNote).toBeUndefined();
    const again = writer([words("Draft"), blind, says(0.5, major(4)), words("Second"), blind, says(1)]);
    await again.provider.writeManuscript(outline, ctx);
    expect(again.prompts).toHaveLength(6); // the rewrite itself was read, and nothing changed since
  });

  it("reads the words again after a patch for serious problems, and stops when they pass", async () => {
    const w = writer([words("Draft"), blind, says(0.5, major(4)), words("Second"), blind, says(0.8, major(7)), fixed(7, "Mended seven."), blind, says(0.95, minor(2))]);
    const res = await w.provider.writeManuscript(outline, ctx, { save: w.save });
    expect(w.prompts).toHaveLength(9);
    expect(w.prompts[7]).toContain("Mended seven.");
    expect(res.value.pages[6].text).toBe("Mended seven.");
    expect(res.value.editorNotes.map((n) => n.round)).toEqual(["draft", "rewrite", "final"]);
    expect(res.value.wordsNote).toBeUndefined();
    expect(w.saved.at(-1)).toMatchObject({ stage: "done" });
  });

  it("keeps the best draft, not the latest: a last patch that made it worse is dropped", async () => {
    const w = writer([words("Draft"), blind, says(0.5, major(4), major(5)), words("Second"), blind, says(0.8, major(7)), fixed(7, "Worse seven."), blind, says(0.6, major(7), major(8)), fixed(7, "Mended seven.")]);
    const res = await w.provider.writeManuscript(outline, ctx);
    // The last rewrite starts from the second draft and its own one problem.
    expect(w.prompts[9]).toContain("Second page 7.");
    expect(w.prompts[9]).not.toContain("Worse seven.");
    expect(w.prompts[9]).not.toContain("Hole on page 8.");
    expect(w.prompts[9]).toContain("The editor found these problems:");
    expect(w.efforts[9]).toBe("medium");
    expect(res.value.pages[6].text).toBe("Mended seven.");
    expect(res.value.pages[7].text).toBe("Second page 8.");
    expect(res.value.wordsNote).toEqual(["Page 7: Hole on page 7. (Changed since, and not read again.)"]);
    expect(w.left).toEqual([]);
  });

  it("a full rewrite that came out worse than the first draft is dropped, and the first draft is mended", async () => {
    const w = writer([words("Draft"), blind, says(0.7, major(4)), words("Second"), blind, says(0.7, major(7), major(8)), fixed(4, "Mended four."), blind, says(1)]);
    const res = await w.provider.writeManuscript(outline, ctx);
    expect(w.prompts[6]).toContain("Draft page 4.");
    expect(w.prompts[6]).toContain("Hole on page 4.");
    expect(res.value.pages.map((p) => p.text).slice(2, 5)).toEqual(["Draft page 3.", "Mended four.", "Draft page 5."]);
  });

  it("with as many serious problems, the better retelling wins, then fewer problems, then the later draft", async () => {
    const pick = async (second: unknown, last: unknown) => {
      const w = writer([words("Draft"), blind, says(0.1, major(1), major(2), major(3)), words("Second"), blind, second, fixed(7, "Later."), blind, last, fixed(12, "End.")]);
      return (await w.provider.writeManuscript(outline, ctx)).value.pages[6].text;
    };
    expect(await pick(says(0.9, major(7)), says(0.8, major(8)))).toBe("Second page 7.");
    expect(await pick(says(0.8, major(7), minor(1)), says(0.8, major(8)))).toBe("Later.");
    expect(await pick(says(0.8, major(7)), says(0.8, major(8), minor(1)))).toBe("Second page 7.");
    expect(await pick(says(0.8, major(7)), says(0.8, major(8)))).toBe("Later.");
  });

  it("says which problems the last rewrite left as they were, and drops a rewrite that plain code finds worse", async () => {
    const start = () => [words("Draft"), blind, says(0.5, major(4), major(5), major(6)), words("Second"), blind, says(0.8, major(7), major(8), major(9)), fixed(7, "Mended."), blind, says(0.9, major(8), major(9))];
    const some = await writer([...start(), fixed(8, "Mended eight.")]).provider.writeManuscript(outline, ctx);
    expect(some.value.wordsNote).toEqual(["Page 8: Hole on page 8. (Changed since, and not read again.)", "Page 9: Hole on page 9."]);
    const worse = await writer([...start(), fixed(8, "Pip put on a helmet.")]).provider.writeManuscript({ ...outline, setups: [], continuity: [], characters: [] }, { ...ctx, appearance: undefined });
    expect(worse.value.pages[7].text).toBe("Second page 8.");
    expect(worse.value.wordsNote).toEqual(["Page 8: Hole on page 8.", "Page 9: Hole on page 9."]);
  });

  it("never fails the book: when the last reading or the last rewrite fails, the words stay and what they cost is counted", async () => {
    const start = () => [words("Draft"), blind, says(0.5, major(4)), words("Second"), blind, says(0.8, major(7)), fixed(7, "Mended seven.")];
    const unread = writer([...start(), blind, new Error("529 overloaded")]);
    const res = await unread.provider.writeManuscript(outline, ctx, { save: unread.save });
    expect(res.value.pages[6].text).toBe("Mended seven.");
    expect(res.usage.costUsd).toBeCloseTo(8 * CALL, 6);
    expect(res.value.wordsNote).toEqual(["Page 7: Hole on page 7. (Changed since, and not read again.)"]);
    const bad = { nothing: true };
    const unfixed = await writer([...start(), blind, says(0.9, major(8)), bad, bad, bad]).provider.writeManuscript(outline, ctx);
    expect(unfixed.value.pages[6].text).toBe("Mended seven.");
    expect(unfixed.usage.costUsd).toBeCloseTo(12 * CALL, 6);
    expect(unfixed.value.wordsNote).toEqual(["Page 8: Hole on page 8."]);
  });

  it("still stops for good when the book was deleted meanwhile", async () => {
    const w = writer([words("Draft"), blind, says(0.5, major(4)), words("Second"), blind, says(0.8, major(7)), fixed(7, "Mended."), blind, says(1)]);
    const save = async (cp: DraftCheckpoint) => {
      if (cp.editorNotes.some((n) => n.round === "final")) throw new PermanentProviderError("Book no longer exists");
    };
    await expect(w.provider.writeManuscript(outline, ctx, { save })).rejects.toThrow("Book no longer exists");
  });

  it("rhyming books: the verse is read again after a serious patch, and only judged verse is kept, never its prose", async () => {
    const verse = words("Verse");
    const w = writer([words("Prose"), blind, says(1), verse, blind, says(0.8, major(7)), fixed(7, "Worse verse."), blind, says(0.5, major(7), major(8)), fixed(7, "Better verse.")]);
    const res = await w.provider.writeManuscript(outline, rhymes, { save: w.save });
    expect(res.value.pages.map((p) => p.text).slice(5, 8)).toEqual(["Verse page 6.", "Better verse.", "Verse page 8."]);
    expect(w.saved.map((s) => s.stage)).toEqual(["written", "written", "polished", "versified", "versified", "verseEdited", "verseEdited", "done"]);
  });

  it("a book bought after its first pages were read keeps those words, whichever draft wins", async () => {
    const opening = { title: "T", plan: "p", characters: [], world: "", places: [], promises: [], coverScene: {}, pages: [1, 2].map((pageNumber) => ({ pageNumber, text: `Seen ${pageNumber}.`, summary: "s", scene: { characters: [], continuity: "" } })) } as unknown as NonNullable<StoryContext["opening"]>;
    const w = writer([words("Draft"), blind, says(0.5, major(1), major(4)), words("Second"), blind, says(0.5, major(2), major(7)), fixed(7, "Worse."), blind, says(0.4, major(1), major(7), major(8)), fixed(1, "Changed one.")]);
    const res = await w.provider.writeManuscript(outline, { ...ctx, opening });
    expect(res.value.pages.slice(0, 2).map((p) => p.text)).toEqual(["Seen 1.", "Seen 2."]);
    expect(res.value.editorNotes.flatMap((n) => n.issues).some((i) => i.page === 1 || i.page === 2)).toBe(false);
  });

  it("switched off, the last patch is the end of it, as before", async () => {
    const w = writer([words("Draft"), blind, says(0.7, major(4)), words("Second"), blind, says(0.7, major(7), major(8)), fixed(7, "Mended seven.")], { finalRead: false });
    const res = await w.provider.writeManuscript(outline, ctx, { save: w.save });
    expect(res.value.pages[6].text).toBe("Mended seven.");
    expect(res.value.wordsNote).toBeUndefined();
    expect(w.saved.every((s) => !s.drafts)).toBe(true);
  });
});

describe("a retry never pays twice", () => {
  const all = () => [words("Draft"), blind, says(0.5, major(4), major(5)), words("Second"), blind, says(0.8, major(7)), fixed(7, "Worse seven."), blind, says(0.6, major(7), major(8)), fixed(7, "Mended seven.")];
  const verse = () => [words("Prose"), blind, says(0.5, major(4)), words("Prose two"), blind, says(1), words("Verse"), blind, says(0.8, major(7)), fixed(7, "Worse verse."), blind, says(0.5, major(7), major(8)), fixed(7, "Better verse.")];
  /** How many calls each saved draft had behind it. */
  async function whole(c: StoryContext, steps: () => unknown[]) {
    const w = writer(steps());
    const at: number[] = [];
    const res = await w.provider.writeManuscript(outline, c, { save: async (cp) => (at.push(w.prompts.length), w.save(cp)) });
    return { res, at, saved: w.saved, calls: w.prompts.length };
  }

  it.each([["prose", ctx, all], ["verse", rhymes, verse]] as const)("from every saved draft on, %s ends the same and only the steps still missing are paid", async (_, c, steps) => {
    const full = await whole(c, steps);
    expect(full.saved.length).toBeGreaterThan(6);
    for (const [i, resume] of full.saved.entries()) {
      const rest = writer(steps().slice(full.at[i]));
      const res = await rest.provider.writeManuscript(outline, c, { resume: JSON.parse(JSON.stringify(resume)) });
      expect(rest.prompts.length, `${i} ${resume.stage}`).toBe(full.calls - full.at[i]);
      expect(res.value, `${i} ${resume.stage}`).toEqual(full.res.value);
    }
  });

  it("drafts saved before this step existed carry on: no drafts in them, and only the report that was saved", async () => {
    const old = (stage: DraftCheckpoint["stage"], ...editorNotes: unknown[]) => ({ stage, ...words("Old"), editorNotes }) as DraftCheckpoint;
    const note = (round: string, report: object) => ({ ...report, round });
    // Changed after serious problems and never read: read now.
    const polished = writer([blind, says(1)]);
    await polished.provider.writeManuscript(outline, ctx, { resume: old("polished", note("draft", says(0.5, major(4))), note("rewrite", says(0.8, major(7)))) });
    expect(polished.prompts).toHaveLength(2);
    // Only polished: done.
    const light = writer([]);
    await light.provider.writeManuscript(outline, ctx, { resume: old("polished", note("draft", says(1, minor(4)))) });
    // Rewritten, or its older name: read as the second draft.
    for (const stage of ["rewritten", "reviewed"] as const) {
      const w = writer([blind, says(1)]);
      expect((await w.provider.writeManuscript(outline, ctx, { resume: old(stage, note("draft", says(0.5, major(4)))) })).value.pages[3].text).toBe("Old page 4.");
    }
    const sung = writer([blind, says(1)]);
    await sung.provider.writeManuscript(outline, rhymes, { resume: old("versified", note("draft", says(1))) });
    const done = writer([]);
    await done.provider.writeManuscript(outline, ctx, { resume: old("done", note("draft", says(0.5, major(4)))) });
    expect([sung.left, done.prompts, light.prompts]).toEqual([[], [], []]);
  });
});

describe("the switch", () => {
  beforeEach(() => resetConfigCache());
  it("is on unless FINAL_READ says otherwise", () => {
    expect(getConfig().FINAL_READ).toBe(true);
    process.env.FINAL_READ = "false";
    resetConfigCache();
    expect(getConfig().FINAL_READ).toBe(false);
    delete process.env.FINAL_READ;
    resetConfigCache();
  });
});
