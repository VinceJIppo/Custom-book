/** The last read of the finished words mends single sentences and nothing else (LAST_READ, lib/books/lastRead.ts). */
import { describe, expect, it, vi } from "vitest";
import { mendSentences } from "@/lib/books/lastRead";
import type { ModelCallResult, ModelCaller } from "@/lib/providers/anthropic/client";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { DraftCheckpoint, StoryContext } from "@/lib/providers/story/types";
import { sampleChild, sampleOptions, superhero } from "./helpers";

vi.spyOn(console, "warn").mockImplementation(() => {});

const pages = [
  { pageNumber: 1, text: 'Nell fed the ducks. Then Zeke came too. "Snack," he said.' },
  { pageNumber: 2, text: "The snail was on the very top. It waited." },
];
const mend = (page: number, sentence: string, better: string) => ({ page, sentence, better, problem: "Who?" });
const never = () => false;

describe("mending single sentences", () => {
  it("changes only the sentence, and leaves one out when asked", () => {
    const r = mendSentences(pages, [mend(1, "Then Zeke came too.", "Then her cousin Zeke came too."), mend(2, "It waited.", "")], never);
    expect(r.pages.map((p) => p.text)).toEqual(['Nell fed the ducks. Then her cousin Zeke came too. "Snack," he said.', "The snail was on the very top."]);
    expect(r.done).toHaveLength(2);
  });

  it("leaves out what can't be put in just so, and keeps the rest", () => {
    const bad = [mend(1, "Zeke walked in.", "Her cousin Zeke walked in."), mend(3, "It waited.", "It sat."), mend(2, "The snail was on the very top. It waited.", ""), mend(2, "It waited.", "It waited and " + "waited and ".repeat(40)), mend(2, "It waited.", "And it")];
    expect(mendSentences(pages, bad, never)).toEqual({ pages, done: [] });
    const twice = [{ pageNumber: 1, text: "Up and over. Up and over." }];
    expect(mendSentences(twice, [mend(1, "Up and over.", "Up she went.")], never).done).toEqual([]);
  });

  it("leaves out a mend that breaks something the words kept", () => {
    const r = mendSentences(pages, [mend(1, "Nell fed the ducks.", "Nell fed the hens."), mend(2, "It waited.", "It sat.")], (_, after) => !after[0].text.includes("ducks"));
    expect(r.done.map((d) => d.page)).toEqual([2]);
    expect(r.pages[0]).toBe(pages[0]);
  });
});

const ctx: StoryContext = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, length: 12, voice: "classic" } };
const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
const words = { pages: Array.from({ length: 12 }, (_, i) => ({ pageNumber: i + 1, text: `The bell rang once. Draft page ${i + 1}.` })), dedication: "For Teddy.", backCoverBlurb: "A giggly tale about a quiet bell." };
const blind = { whatTheHeroWanted: "The bell.", whatWentWrong: "It went quiet.", whyItWentWrong: "not said", tries: [], howItWasSolved: "A joke.", howItEnded: "It rang.", confusing: [] };
const pass = { verdict: "pass", overall: "Good.", retellingMatch: 1, issues: [] };

function writer(steps: unknown[], over: { lastRead?: boolean } = { lastRead: true }) {
  const systems: string[] = [];
  const caller: ModelCaller = async ({ system }) => {
    systems.push(String(system));
    const next = steps.shift();
    if (!next || next instanceof Error) throw next ?? new Error("no more scripted replies");
    return { text: JSON.stringify(next), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 2000 } } as ModelCallResult;
  };
  const saved: DraftCheckpoint[] = [];
  return { provider: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller, ...over }), systems, saved, save: async (cp: DraftCheckpoint) => void saved.push(structuredClone(cp)) };
}

describe("the last read of a book", () => {
  it("mends what it finds, reads once more, and keeps what it did", async () => {
    const w = writer([words, blind, pass, { mends: [mend(4, "The bell rang once.", "The big bell rang once.")] }, { mends: [] }]);
    const r = await w.provider.writeManuscript(outline, ctx, { save: w.save });
    expect(w.systems).toHaveLength(5);
    expect(r.value.pages[3].text).toBe("The big bell rang once. Draft page 4.");
    expect(r.value.pages[4].text).toBe(words.pages[4].text);
    expect(r.value.editorNotes.map((n) => n.round)).toEqual(["draft", "last 1", "last 2"]);
    expect(w.saved.at(-1)?.stage).toBe("read");
  });

  it("reads at most twice, and a read that fails leaves the words as they were", async () => {
    const m = (page: number) => ({ mends: [mend(page, "The bell rang once.", "The big bell rang once.")] });
    const w = writer([words, blind, pass, m(1), m(2), m(3)]);
    await w.provider.writeManuscript(outline, ctx);
    expect(w.systems).toHaveLength(5);
    const broken = writer([words, blind, pass, new Error("busy")]);
    expect((await broken.provider.writeManuscript(outline, ctx)).value.pages).toEqual(words.pages);
  });

  it("is not paid for again after it is done, is done by a retry that stopped before it, and can be switched off", async () => {
    const done = { ...words, editorNotes: [], stage: "done" as const };
    const w = writer([{ mends: [] }]);
    await w.provider.writeManuscript(outline, ctx, { resume: done });
    expect(w.systems).toHaveLength(1);
    const read = writer([]);
    await read.provider.writeManuscript(outline, ctx, { resume: { ...done, stage: "read" } });
    expect(read.systems).toHaveLength(0);
    const off = writer([], { lastRead: false });
    await off.provider.writeManuscript(outline, ctx, { resume: done });
    expect(off.systems).toHaveLength(0);
  });
});
