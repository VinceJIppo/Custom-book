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
  it("changes only the sentence, never leaves a page with too little, and never touches an approved line", () => {
    const r = mendSentences(pages, [mend(1, "Then Zeke came too.", "Then her cousin Zeke came too."), mend(2, "It waited.", ""), mend(2, "The snail was on the very top.", "The snail was on the post.")], never, ["The snail was on the very top."]);
    expect(r.pages.map((p) => p.text)).toEqual(['Nell fed the ducks. Then her cousin Zeke came too. "Snack," he said.', pages[1].text]);
    expect(r.done).toHaveLength(1);
  });

  it("leaves out what can't be put in just so, and keeps the rest", () => {
    const bad = [mend(1, "Zeke walked in.", "Her cousin Zeke walked in."), mend(3, "It waited.", "It sat."), mend(2, "It waited.", "It waited and " + "waited and ".repeat(40)), mend(2, "It waited.", "And it")];
    expect(mendSentences(pages, bad, never)).toEqual({ pages, done: [] });
    const twice = [{ pageNumber: 1, text: "Up and over. Up and over." }];
    expect(mendSentences(twice, [mend(1, "Up and over.", "Up she went.")], never).done).toEqual([]);
  });

  it("never leaves half a quotation behind", () => {
    // Run 20 of the story tests: the sentence opened a quotation that the next one closed.
    const said = [{ pageNumber: 1, text: '"Luma lights them," said Clementine. "She is our firefly. She touches each one." Nia looked up.' }];
    expect(mendSentences(said, [mend(1, '"She is our firefly.', "")], never).done).toEqual([]);
  });

  it("never leaves half a mended sentence said twice", () => {
    // Run 22: one sentence became two, and the second look turned the second of them back into the whole.
    const sock = [{ pageNumber: 5, text: "A gray sock lay under the sofa too. The magnet did not pick it up, because a sock is not iron. The sock stayed where it was." }];
    const whole = "The magnet did not pick it up, because a sock is not iron.";
    const split = mendSentences(sock, [mend(5, whole, "The magnet did not pick it up. A sock is not iron.")], never);
    expect(split.done).toHaveLength(1);
    expect(mendSentences(split.pages, [mend(5, "A sock is not iron.", whole)], never)).toEqual({ pages: split.pages, done: [] });
    // A refrain the page already had does not stop another mend.
    const song = [{ pageNumber: 1, text: "Round and round and round they go. Round and round and round they go. It was wet." }];
    expect(mendSentences(song, [mend(1, "It was wet.", "The grass was wet.")], never).done).toHaveLength(1);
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
  const asked: string[] = [];
  const caller: ModelCaller = async ({ system, content }) => {
    systems.push(String(system));
    asked.push(String(content));
    const next = steps.shift();
    if (!next || next instanceof Error) throw next ?? new Error("no more scripted replies");
    return { text: JSON.stringify(next), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 2000 } } as ModelCallResult;
  };
  const saved: DraftCheckpoint[] = [];
  return { provider: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller, ...over }), systems, asked, saved, save: async (cp: DraftCheckpoint) => void saved.push(structuredClone(cp)) };
}

const stop = (page: number, sentence = "The bell rang once.") => ({ page, sentence, kind: "stumbles", why: "Which bell?" });
const small = (page: number, clear = false) => ({ page, sentence: "The bell rang once.", word: "bell", means: "the school bell", clear });
const better = (page: number, text = "The big bell rang once.", sentence = "The bell rang once.") => ({ page, sentence, better: text, cut: false });

describe("the last read of a book", () => {
  it("mends the sentences a reader stopped at, and keeps what it did", async () => {
    const w = writer([words, blind, pass, { words: [small(4), small(8), small(7, true)] }, { sentences: [stop(4), stop(6), stop(9, "Nobody wrote this."), { ...stop(2), kind: "fine" }] }, { mends: [better(4), better(6, ""), better(7), { ...better(8, ""), cut: true }] }, { sentences: [{ page: 4, sentence: "Draft page 4.", says: "the page", fits: true, better: "Never.", cut: false }, { page: 5, sentence: "Draft page 5.", says: "", fits: false, better: "Not a mended page.", cut: false }] }]);
    const r = await w.provider.writeManuscript(outline, ctx, { save: w.save });
    expect(w.systems).toHaveLength(7);
    // Only what a reader stopped at is ever touched, and an empty answer cuts nothing. Page 8 would be left with one sentence.
    expect(r.value.pages.flatMap((p, i) => (p.text === words.pages[i].text ? [] : [p]))).toEqual([{ pageNumber: 4, text: "The big bell rang once. Draft page 4." }]);
    expect(r.value.editorNotes.at(-1)).toMatchObject({ round: "last", issues: [{ page: 4, fix: "The big bell rang once." }, { page: 6, fix: "Left as it was." }, { page: 8, fix: "Left as it was." }] });
    expect(w.saved.at(-1)?.stage).toBe("read");
  });

  it("hears a mended page once more, and puts right what the mend left beside it", async () => {
    const w = writer([words, blind, pass, { words: [] }, { sentences: [stop(4)] }, { mends: [better(4)] }, { sentences: [{ page: 4, sentence: "Draft page 4.", says: "the same again", fits: false, better: "It rang on page 4.", cut: false }] }]);
    const r = await w.provider.writeManuscript(outline, ctx);
    expect(r.value.pages[3].text).toBe("The big bell rang once. It rang on page 4.");
    expect(w.asked[6]).toContain(["Page 4 as it was: The bell rang once. Draft page 4.", "Page 4 now: The big bell rang once."].join("\n"));
    expect(r.value.editorNotes.at(-1)!.issues).toHaveLength(2);
  });

  it("never shows the reader the plan, and asks for nothing more when nobody stopped", async () => {
    const w = writer([words, blind, pass, { words: [] }, { sentences: [] }]);
    const r = await w.provider.writeManuscript(outline, ctx);
    expect(w.systems).toHaveLength(5);
    expect(w.asked[3]).toContain("Draft page 12.");
    expect(w.asked[3]).not.toContain(outline.pages[0].beat);
    expect(outline.pages[0].beat.length).toBeGreaterThan(3);
    expect(r.value.editorNotes.map((n) => n.round)).toEqual(["draft"]);
  });

  it("leaves the words as they were when a step fails", async () => {
    for (const steps of [[new Error("busy"), new Error("busy")], [{ words: [small(2)] }, new Error("busy"), new Error("busy")]]) {
      const w = writer([words, blind, pass, ...steps]);
      expect((await w.provider.writeManuscript(outline, ctx)).value.pages).toEqual(words.pages);
    }
  });

  it("is not paid for again after it is done, is done by a retry that stopped before it, and can be switched off", async () => {
    const done = { ...words, editorNotes: [], stage: "done" as const };
    const w = writer([{ words: [] }, { sentences: [] }]);
    await w.provider.writeManuscript(outline, ctx, { resume: done });
    expect(w.systems).toHaveLength(2);
    const read = writer([]);
    await read.provider.writeManuscript(outline, ctx, { resume: { ...done, stage: "read" } });
    expect(read.systems).toHaveLength(0);
    const off = writer([], { lastRead: false });
    await off.provider.writeManuscript(outline, ctx, { resume: done });
    expect(off.systems).toHaveLength(0);
  });
});
