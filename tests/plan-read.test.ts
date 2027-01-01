/** The picture plan is read once against the words before anything is painted (PLAN_READ, readPlan in lib/providers/anthropic/story.ts). */
import { describe, expect, it } from "vitest";
import { resetConfigCache, getConfig } from "@/lib/config";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import type { Scene } from "@/lib/schemas/story";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { sampleChild } from "./helpers";

const theme = loadBuiltInThemeFiles().find((t) => t.id === "red-rock-loop")!;
const ctx: StoryContext = { child: sampleChild, theme, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } };
const SET = {
  world: "wide red hills under a pale sky",
  places: [{ id: "trail", name: "the trail", indoor: false, layout: "a red dirt trail seen from the side, from the gate to the tree", spots: [] }],
  props: [],
  platePlace: "trail",
  states: [{ subject: "the lantern", aspect: "state", steps: [{ page: 1, spot: "", facing: "", value: "lit", because: "" }] }],
};

/** One book's plan, with what each later call answers ("fail" throws after being paid for). */
async function plan(answers: unknown[], over: Partial<StoryContext> = {}, planRead = true) {
  const mock = new MockStoryProvider();
  const outline = (await mock.generateOutline(ctx)).value;
  const made = (await mock.generatePages(outline, ctx)).value;
  const pages = made.pages.map((p) => ({ pageNumber: p.pageNumber, scene: { ...p.scene, place: "trail" }, layout: "fullBleed", textZone: "top" }));
  const art = { set: SET, storySummary: "A long ride on a red trail.", coverScene: made.coverScene, props: [], pages };
  const calls: Array<Parameters<ModelCaller>[0]> = [];
  const caller: ModelCaller = async (args) => {
    calls.push(args);
    const answer = calls.length === 1 ? art : answers[calls.length - 2];
    return { text: answer === "fail" ? "not json" : JSON.stringify(answer), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 10_000, output_tokens: 2_000 } };
  };
  const res = await new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller, planRead }).directArt(outline, made.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })), { ...ctx, ...over });
  const text = (i: number) => JSON.stringify(calls[i].content);
  return { calls, text, value: res.value, cost: res.usage.costUsd, before: art, scene: (n: number) => res.value.pages.find((p) => p.pageNumber === n)!.scene };
}
const fits = (page: number) => ({ page, moment: "A ride.", fits: true, problem: "", fix: "" });
const problem = (page: number) => ({ page, moment: "A ride.", fits: false, problem: "The lantern is dark in the words and lit in the plan.", fix: "Plan the lantern dark." });
const mend = (scene: Scene, action: string) => ({ ...scene, action, plan: undefined });

describe("the read of the picture plan", () => {
  it("is one cheap call when nothing is wrong, and the plan stays as it was", async () => {
    const r = await plan([{ pictures: [fits(1), fits(2)] }]);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1].effort).toBe("medium");
    expect(r.text(1)).toContain("Page 12");
    expect(r.text(1)).toContain("Is it one single moment of its own page's words");
    const without = await plan([], {}, false);
    expect(without.calls).toHaveLength(1);
    expect(r.value).toEqual(without.value);
    expect(r.cost - without.cost).toBeCloseTo(0.04, 5);
  });

  it("mends only the pages it named, and the states behind them, once", async () => {
    const mock = await plan([], {}, false);
    const scene = mock.scene(3);
    const r = await plan([
      { pictures: [fits(1), problem(3), problem(0), problem(40)] },
      {
        scenes: [{ page: 3, scene: mend(scene, "Teddy lifts the dark lantern") }, { page: 0, scene: mend(mock.value.coverScene, "Teddy waves from the gate") }, { page: 5, scene: mend(scene, "nobody asked") }],
        states: [{ subject: "The lantern", aspect: "state", steps: [{ page: 1, spot: "", facing: "", value: "dark", because: "" }] }, { subject: "a hat", aspect: "count", steps: [{ page: 1, spot: "", facing: "", value: "9", because: "" }] }],
      },
    ]);
    expect(r.calls).toHaveLength(3);
    expect(r.text(2)).toContain("- Page 3: The lantern is dark in the words");
    expect(r.text(2)).toContain("- The cover: ");
    expect(r.text(2)).not.toContain("Page 40");
    expect(r.scene(3)).toMatchObject({ action: "Teddy lifts the dark lantern", place: "trail" });
    expect(r.value.coverScene.action).toBe("Teddy waves from the gate");
    expect(r.scene(5)).toEqual(mock.scene(5));
    expect(r.value.set!.states.map((t) => t.steps[0].value)).toEqual(["dark"]);
    // Read and mended: two calls of 10,000 tokens in and 2,000 out.
    expect(r.cost - mock.cost).toBeLessThan(0.1);
  });

  it("never fails the book: a read or a mend that goes wrong leaves the plan, and is still paid for", async () => {
    const plain = await plan([], {}, false);
    const noRead = await plan(["fail"]);
    expect(noRead.calls).toHaveLength(2);
    expect(noRead.value).toEqual(plain.value);
    expect(noRead.cost - plain.cost).toBeCloseTo(0.04, 5);
    const noMend = await plan([{ pictures: [problem(3)] }, "fail"]);
    expect(noMend.calls).toHaveLength(3);
    expect(noMend.value).toEqual(plain.value);
    expect(noMend.cost - plain.cost).toBeCloseTo(0.08, 5);
    // A mend that breaks what code checks (a state that offers a choice) keeps the plan too.
    const worse = await plan([{ pictures: [problem(3)] }, { scenes: [], states: [{ ...SET.states[0], steps: [{ page: 1, spot: "", facing: "", value: "lit or dark", because: "" }] }] }]);
    expect(worse.value).toEqual(plain.value);
  });

  it("leaves pictures the parent has seen alone", async () => {
    const mock = await plan([], {}, false);
    const painted = { cover: true, pages: [1, 2] };
    const r = await plan([{ pictures: [problem(0), problem(1)] }], { painted });
    expect(r.calls).toHaveLength(2);
    expect(r.text(1)).toContain("Page 1 (painted already: never name it)");
    expect(r.text(1)).not.toContain("The cover (page 0)");
    expect(r.scene(1)).toEqual(mock.scene(1));
  });

  it("is on unless PLAN_READ turns it off", () => {
    const was = process.env.PLAN_READ;
    delete process.env.PLAN_READ;
    resetConfigCache();
    expect(getConfig().PLAN_READ).toBe(true);
    process.env.PLAN_READ = "false";
    resetConfigCache();
    expect(getConfig().PLAN_READ).toBe(false);
    if (was === undefined) delete process.env.PLAN_READ;
    else process.env.PLAN_READ = was;
    resetConfigCache();
  });
});
