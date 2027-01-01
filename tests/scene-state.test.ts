import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPlans, carriedOn, coverPlan, firstOption, freshScene, normalizeStates, offersChoice, planPages, refersTo, stateProblems, stepAt, type PlanNames } from "@/lib/books/state";
import { MAX_STATE_TRACKS, RawSetSheetSchema, SetSheetSchema, StateTrackSchema, type Scene, type SetSheet, type StateStep, type StateTrack } from "@/lib/schemas/story";
import { log } from "@/lib/log";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { movePage, updatePageText } from "@/lib/books/pages";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

/* The red-rock-loop test book (the owner's real run), trimmed to what the plan needs. */
const WORDS: Record<number, string> = {
  1: "Every Saturday afternoon, Theo walks the low stone wall to the gatepost. Arms out, slow steps, eyes on the gatepost. Dad stands close, and little Oliver, who is three, walks on the grass with his arms out too.",
  2: "A spring rain fell in the night, so the red dirt at the end of the lane is dark and smells fresh. Dad buckles Theo's green helmet, lifts Oliver into the carrier on his back, and hangs the water bag on his shoulder. \"Ready for the Lookout!\" says Theo, on his little green bike.",
  3: "Theo rides up and over the little bumps, one, two, three. Dad walks right behind him with Oliver on his back. At the narrowest bend, Theo stops with one foot down. A big round rock fills nearly the whole trail.",
  4: "\"We can walk the bike past it,\" says Dad. \"I want to ride it,\" says Theo. Dad nods and waits.",
  5: "So Theo pedals at the rock. But the rock is as tall as his handlebars. The front wheel stops against it, slow and soft.",
  6: "\"Rock,\" says Oliver, pointing. Then Theo sees the thin strip of smooth dirt beside the rock.",
  7: "Theo rolls toward the strip, but his eyes stay on the rock, so the wheel goes straight back to the rock.",
  8: "Theo sits very still. Dad holds out the water, and Theo takes a slow sip.",
  9: "Then a small gray bird with a white chest lands on a branch of the twisty tree. Theo looks up at it, away from the rock.",
  10: "\"On the wall, I look where I want to go,\" Theo thinks. The tree is past the rock, right where he wants to go.",
  11: "Theo backs up a few steps and takes a slow breath. He puts his eyes on the twisty tree. Dad waits. Oliver holds very still.",
  12: "The wheel rolls along the smooth strip, with the flowers soft beside it. The big rock passes beside his handlebars. Then the rock is behind him.",
  13: "Theo stops just past the tree, one foot down, grinning. \"You did it!\" calls Dad. He walks past the rock on the strip, with Oliver on his back, and Oliver claps. The little gray bird flaps off at the clap.",
  14: "Past the twisty tree, the trail opens up wide again. Theo rolls up and over the little bumps. Ahead, the flat rock Lookout glows in the sun.",
  15: "Theo stops at the Lookout and rests his green bike beside him. He drinks some water, and Dad sits down next to him. \"Big,\" says Oliver.",
  16: "At home, the evening light is soft on the low stone wall. Theo walks it again, arms out. Oliver copies him on the grass, and Dad stands near.",
};
const manuscript = Object.entries(WORDS).map(([n, text]) => ({ pageNumber: Number(n), text }));
const PLACE: Record<number, string> = { 1: "home-wall", 2: "trail-start", 14: "", 15: "lookout", 16: "home-wall" };
const family = ["Theo (a five-year-old boy)", "Dad (a dad in his thirties)", "Oliver (a three-year-old boy, Theo's little brother)"];
const scene = (n: number, over: Partial<Scene> = {}): Scene => ({
  action: n === 9 || n === 13 ? "Theo on his bike looks up at the little bird on the twisty tree" : `Theo on page ${n}`,
  characters: n === 9 || n === 13 ? [...family, "the bird (a small gray bird with a white chest)"] : family,
  setting: "the red trail",
  mood: "calm",
  framing: "from the side",
  mustShow: [],
  continuity: "",
  place: PLACE[n] ?? "narrow-bend",
  ...over,
});
const step = (page: number, value: string, more: Partial<StateStep> = {}): StateStep => ({ page, spot: "", facing: "", value, because: "", ...more });
const at = (page: number, spot: string, value = "", facing: StateStep["facing"] = "", because = "") => step(page, value, { spot, facing, because });

const names: PlanNames = { hero: ["Theo", "Theodore"], people: ["Theo", "Theodore", "Dad", "Oliver"], things: ["the round rock"] };

function redRock(): SetSheet {
  return {
    world: "smooth rust-red dirt with little bumps under a clear blue sky",
    places: [
      { id: "home-wall", name: "the low stone wall at home", indoor: false, layout: "a low grey stone wall running to a gatepost, seen from the side", spots: [] },
      { id: "trail-start", name: "the end of the lane", indoor: false, layout: "the lane ends and the red trail starts, seen from the side", spots: [] },
      {
        id: "narrow-bend",
        name: "the narrowest bend",
        indoor: false,
        layout: "seen from the side and a little above, the trail runs from left to right across the lower half",
        spots: [
          { id: "bend-before-rock", at: "on the trail left of the round rock" },
          { id: "bend-at-rock", at: "on the thin smooth strip in front of the round rock" },
          { id: "bend-past-rock", at: "on the trail right of the round rock, by the twisty tree" },
          { id: "bend-past-tree", at: "on the trail right of the twisty tree, where it starts to widen" },
        ],
      },
      { id: "lookout", name: "the Lookout", indoor: false, layout: "a wide flat red rock high above the valley", spots: [] },
    ],
    props: [{ name: "the round rock", look: "a smooth round red-brown rock as tall as Theo's handlebars", place: "narrow-bend", fromPage: 3, untilPage: 0 }],
    platePlace: "narrow-bend",
    states: [
      {
        subject: "Theo",
        aspect: "where",
        steps: [
          at(1, "home-wall", "", "", "walks the low stone wall"),
          at(2, "trail-start", "", "", "the end of the lane"),
          at(3, "bend-before-rock", "", "right", "At the narrowest bend, Theo stops"),
          at(11, "bend-before-rock", "a few steps back", "right", "backs up a few steps"),
          at(12, "bend-at-rock", "", "right", "rolls along the smooth strip"),
          at(13, "bend-past-tree", "", "right", "stops just past the tree"),
          at(14, "", "on the wider trail past the twisty tree", "right", "the trail opens up wide again"),
          at(15, "lookout", "", "", "stops at the Lookout"),
          at(16, "home-wall", "", "", "Theo walks it again"),
        ],
      },
      {
        subject: "Theo",
        aspect: "moves",
        steps: [
          step(1, "walks along the top of the low stone wall, arms out"),
          step(2, "rides his small green pedal bike", { because: "on his little green bike" }),
          step(15, "sits on the rock, his green bike resting beside him", { because: "rests his green bike beside him" }),
          step(16, "walks along the top of the low stone wall, arms out", { because: "walks it again, arms out" }),
        ],
      },
      {
        subject: "Theo",
        aspect: "wears",
        steps: [
          step(1, "wears his usual outfit from the character sheet"),
          step(2, "wears his usual outfit from the character sheet and his buckled green helmet", { because: "Dad buckles Theo's green helmet" }),
          step(16, "wears his usual outfit from the character sheet", { because: "At home" }),
        ],
      },
      {
        subject: "Dad",
        aspect: "where",
        steps: [
          at(1, "home-wall", "standing close by the wall", "", "Dad stands close"),
          at(2, "trail-start", "", "", "the end of the lane"),
          at(3, "bend-before-rock", "just left of Theo, following him", "right", "Dad walks right behind him"),
          at(13, "bend-at-rock", "just left of Theo, following him", "right", "He walks past the rock on the strip"),
          at(14, "", "on the wider trail, just left of Theo, following him", "right", "the trail opens up wide again"),
          at(15, "lookout", "sitting next to Theo", "", "Dad sits down next to him"),
          at(16, "home-wall", "standing near the wall", "", "Dad stands near"),
        ],
      },
      { subject: "Dad", aspect: "moves", steps: [step(1, "walks, no bike")] },
      { subject: "Dad", aspect: "holds", steps: [step(2, "carries the water bag on one shoulder", { because: "hangs the water bag on his shoulder" })] },
      {
        subject: "Oliver",
        aspect: "moves",
        steps: [
          step(1, "walks on the grass with his arms out"),
          step(2, "rides in the back carrier on Dad's back", { because: "lifts Oliver into the carrier on his back" }),
          step(16, "walks on the grass with his arms out, copying Theo", { because: "Oliver copies him on the grass" }),
        ],
      },
      {
        subject: "the small grey bird",
        aspect: "where",
        steps: [
          at(9, "narrow-bend", "on a branch of the twisty tree", "", "lands on a branch of the twisty tree"),
          at(13, "narrow-bend", "flapping up off its branch on the twisty tree", "", "flaps off at the clap"),
          at(14, "away", "flew off", "", "the trail opens up wide again"),
        ],
      },
      { subject: "the sky", aspect: "sky", steps: [step(1, "warm afternoon after night rain, clear blue sky"), step(16, "soft evening light", { because: "the evening light is soft" })] },
    ],
  };
}

const cover: Scene = { action: "Theo rides his bike with Dad and Oliver behind", characters: family, setting: "the red trail", mood: "joyful", framing: "wide", mustShow: [], continuity: "", place: "" };
const pages = (over: Record<number, Partial<Scene>> = {}) => Array.from({ length: 16 }, (_, i) => ({ pageNumber: i + 1, text: WORDS[i + 1], scene: scene(i + 1, over[i + 1]) }));
const plan = (set = redRock(), over: Record<number, Partial<Scene>> = {}) => {
  const out = planPages(normalizeStates(set, 16, manuscript, names), pages(over), cover, names);
  return { ...out, page: (n: number) => out.pages[n - 1].scene };
};
const lineFor = (s: Scene, who: string) => s.plan!.lines.find((l) => l.startsWith(`${who}:`));

describe("a state holds from its step until the next one", () => {
  it("stepAt is the last step on or before the page, and nothing before the first", () => {
    const t: StateTrack = { subject: "Oliver", aspect: "moves", steps: [step(2, "in the carrier"), step(9, "on the ground")] };
    expect(stepAt(t, 1)).toBeNull();
    expect(stepAt(t, 2)?.value).toBe("in the carrier");
    expect(stepAt(t, 8)?.value).toBe("in the carrier");
    expect(stepAt(t, 9)?.value).toBe("on the ground");
    expect(stepAt(t, 30)?.value).toBe("on the ground");
  });

  it("30 steps survive, and a track past the limit is cut with a warning", () => {
    const thirty = Array.from({ length: 30 }, (_, i) => step(i + 1, `on spot ${i + 1}`));
    expect(StateTrackSchema.parse({ subject: "Theo", aspect: "holds", steps: thirty }).steps).toHaveLength(30);
    const words = Array.from({ length: 30 }, (_, i) => ({ pageNumber: i + 1, text: `Theo and the hen number ${i + 1}.` }));
    // A whole family (a grandparent's book with ten grandkids) needs room for 32 tracks.
    expect(MAX_STATE_TRACKS).toBe(32);
    const over = MAX_STATE_TRACKS + 1;
    const tracks = Array.from({ length: over }, (_, i) => ({ subject: i === 0 ? "Theo" : `Hen ${i}`, aspect: "holds" as const, steps: i === 0 ? thirty : [step(1, "an egg")] }));
    const raw = RawSetSheetSchema.parse({ world: "a farm with red barns", places: [], props: [], platePlace: "", states: tracks });
    expect(raw.states).toHaveLength(over);
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const hens: PlanNames = { hero: ["Theo"], people: ["Theo", ...Array.from({ length: over - 1 }, (_, i) => `Hen ${i + 1}`)], things: [] };
    const out = normalizeStates(raw, 30, words, hens);
    expect(out.states).toHaveLength(MAX_STATE_TRACKS);
    expect(out.states[0].steps).toHaveLength(30);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${over} tracks`), expect.anything());
    warn.mockRestore();
    // A stored set keeps at most MAX_STATE_TRACKS tracks too.
    expect(SetSheetSchema.parse({ world: "a farm with red barns", states: tracks }).states).toHaveLength(MAX_STATE_TRACKS);
  });
});

describe("each page's plan, worked out once in code", () => {
  it("Oliver rides in the carrier on every page from 2 to 15, and Dad never has a bike", () => {
    const p = plan();
    const oliver = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => lineFor(p.page(n), "Oliver"));
    expect(new Set(oliver)).toEqual(new Set(["Oliver: rides in the back carrier on Dad's back."]));
    expect(lineFor(p.page(1), "Oliver")).toBe("Oliver: walks on the grass with his arms out.");
    for (let n = 1; n <= 16; n++) expect(lineFor(p.page(n), "Dad")).toContain("walks, no bike");
  });

  it("Theo stays left of the rock while he backs up, rides the strip, then is right of the tree", () => {
    const p = plan();
    expect(lineFor(p.page(10), "Theo")).toBe("Theo: on the trail left of the round rock, facing right; rides his small green pedal bike; wears his usual outfit from the character sheet and his buckled green helmet.");
    expect(lineFor(p.page(11), "Theo")).toContain("on the trail left of the round rock, a few steps back, facing right");
    expect(lineFor(p.page(12), "Theo")).toContain("on the thin smooth strip in front of the round rock, facing right");
    expect(lineFor(p.page(13), "Theo")).toContain("on the trail right of the twisty tree, where it starts to widen, facing right");
    expect(p.page(13).plan!.changed).toContain('Theo moved right, from "on the thin smooth strip in front of the round rock" to "on the trail right of the twisty tree, where it starts to widen".');
    expect(p.page(13).plan!.changed).toContain('Dad moved right, from "on the trail left of the round rock" to "on the thin smooth strip in front of the round rock".');
    // Backing up a few steps is not heading back: still facing right, and never "moved left".
    expect(p.page(11).plan!.changed.join(" ")).not.toMatch(/moved left|turned/);
    // The hero comes first, the sky last.
    expect(p.page(13).plan!.lines[0]).toMatch(/^Theo: /);
    expect(p.page(13).plan!.lines.at(-1)).toBe("The sky and light: warm afternoon after night rain, clear blue sky.");
    expect(p.page(16).plan!.lines.at(-1)).toBe("The sky and light: soft evening light.");
  });

  it("the bird is in the picture on the bend's pages 9 to 13 only, then is not in it", () => {
    const p = plan();
    const withBird = p.pages.filter((pg) => lineFor(pg.scene, "The small grey bird")).map((pg) => pg.pageNumber);
    expect(withBird).toEqual([9, 10, 11, 12, 13]);
    expect(lineFor(p.page(9), "The small grey bird")).toBe("The small grey bird: at the narrowest bend, on a branch of the twisty tree.");
    // It was there on page 13, so page 14 says it is gone; page 15 doesn't mention it at all.
    expect(p.page(14).plan!.away).toEqual(["the small grey bird (flew off)"]);
    expect(p.page(14).plan!.changed).toContain("The small grey bird has left the picture (flew off).");
    expect(p.page(15).plan!.away).toEqual([]);
  });

  it("somebody whose where says they are out of this picture is not in it, even when the scene lists them", () => {
    const set = redRock();
    set.states = set.states.map((t) => (t.subject === "Dad" && t.aspect === "where" ? { ...t, steps: [...t.steps.filter((s) => s.page < 15), step(15, "home at the window, out of this picture")] } : t));
    const p = plan(set);
    expect(lineFor(p.page(13), "Dad")).toBeTruthy();
    expect(lineFor(p.page(15), "Dad")).toBeFalsy();
    expect(p.page(15).characters.join(" ")).not.toMatch(/Dad/);
  });

  it("a carried one is drawn with the carrier, and is added to a scene that forgot them", () => {
    const p = plan(redRock(), { 5: { characters: [family[0], family[1]] } });
    expect(lineFor(p.page(5), "Oliver")).toBe("Oliver: rides in the back carrier on Dad's back.");
    expect(p.page(5).characters).toEqual([family[0], family[1], "Oliver"]);
    // Dad is at his spot in the bend whether or not the scene lists him, so Oliver comes too.
    const unlisted = plan(redRock(), { 5: { characters: [family[0]] } });
    expect(lineFor(unlisted.page(5), "Oliver")).toBe("Oliver: rides in the back carrier on Dad's back.");
    expect(unlisted.page(5).characters).toEqual([family[0], "Dad", "Oliver"]);
    // With no where for Dad and a scene without him, there is nobody to carry Oliver.
    const set = redRock();
    set.states = set.states.filter((t) => !(t.subject === "Dad" && t.aspect === "where"));
    const alone = plan(set, { 5: { characters: [family[0]] } });
    expect(lineFor(alone.page(5), "Dad")).toBeUndefined();
    expect(lineFor(alone.page(5), "Oliver")).toBeUndefined();
  });

  it("someone away is removed from the scene's characters", () => {
    const p = plan(redRock(), { 15: { characters: [...family, "the bird (a small gray bird)"] } });
    expect(p.page(15).characters).toEqual(family);
    expect(p.page(15).plan!.away).toEqual(["the small grey bird (flew off)"]);
  });

  it("a where value naming Theo never pulls Dad into Theo's close-up", () => {
    const set = redRock();
    set.states = set.states.map((t) => (t.subject === "Dad" && t.aspect === "where" ? { ...t, steps: [at(1, "", "right behind Theo")] } : t));
    const p = plan(set, { 14: { characters: [family[0]], action: "a close-up of Theo grinning" } });
    expect(lineFor(p.page(14), "Dad")).toBeUndefined();
    expect(p.page(14).characters).toEqual([family[0]]);
  });

  it("a where left over from another place never drops a character the scene lists", () => {
    const set = redRock();
    // The art director forgot Dad's steps after the bend: page 15 (the Lookout) still lists him.
    set.states = set.states.map((t) => (t.subject === "Dad" && t.aspect === "where" ? { ...t, steps: t.steps.filter((s) => s.page <= 13) } : t));
    const p = plan(set);
    expect(lineFor(p.page(15), "Dad")).toBe("Dad: walks, no bike; carries the water bag on one shoulder.");
    // A scene that doesn't list him there leaves him out.
    const q = plan(set, { 15: { characters: [family[0], family[2]] } });
    expect(lineFor(q.page(15), "Dad")).toBeUndefined();
  });

  it("an unknown subject is dropped, so nobody invents a hiker", () => {
    const set = redRock();
    set.states.push({ subject: "the hiker", aspect: "where", steps: [at(3, "narrow-bend", "on the far bank")] });
    const p = plan(set);
    expect(p.pages.some((pg) => pg.scene.plan!.lines.some((l) => /hiker/.test(l)))).toBe(false);
    expect(normalizeStates(set, 16, manuscript, names).states.some((t) => t.subject === "the hiker")).toBe(false);
  });

  it("the cover gets how everyone travels, holds and dresses on most pages, and no where", () => {
    const c = coverPlan(normalizeStates(redRock(), 16, manuscript, names), cover, manuscript.map((m) => m.pageNumber), names);
    expect(c.lines).toEqual([
      "Theo: rides his small green pedal bike; wears his usual outfit from the character sheet and his buckled green helmet.",
      "Dad: walks, no bike; carries the water bag on one shoulder.",
      "Oliver: rides in the back carrier on Dad's back.",
    ]);
    expect(c.lines.join(" ")).not.toMatch(/left of|right of|facing|sky/);
    expect(c.away).toEqual([]);
    expect(c.changed).toEqual([]);
    expect(plan().coverScene.plan).toEqual(c);
  });
});

describe("a return trip faces left and meets things in the reverse order", () => {
  const woods: SetSheet = {
    world: "misty green woods with mossy ground",
    places: [
      {
        id: "woods",
        name: "the misty woods",
        indoor: false,
        layout: "seen from the side, the path runs from the back gate on the left to the old stone wall on the right",
        spots: [
          { id: "gate", at: "by the back gate" },
          { id: "stream", at: "at the stream by the footbridge" },
          { id: "log", at: "by the mossy log" },
          { id: "pine", at: "under the tall pine" },
          { id: "wall", at: "at the old stone wall" },
        ],
      },
    ],
    props: [],
    platePlace: "woods",
    states: [
      {
        subject: "Mia",
        aspect: "where",
        steps: [
          at(1, "gate", "", "right"),
          at(2, "stream", "", "right"),
          at(3, "log", "", "right"),
          at(4, "pine", "", "right"),
          at(5, "wall", "", "right"),
          at(6, "wall", "", "left"),
          at(7, "pine", "", "left"),
          at(8, "log", "", "left"),
          at(9, "stream", "", "left"),
          at(10, "gate", "", "left"),
        ],
      },
      { subject: "the sky", aspect: "sky", steps: [step(1, "soft grey morning"), step(5, "thick white fog")] },
    ],
  };
  const mia: PlanNames = { hero: ["Mia"], people: ["Mia"], things: [] };
  const words = Array.from({ length: 10 }, (_, i) => ({ pageNumber: i + 1, text: `Mia walks on, page ${i + 1}.` }));
  const run = () => planPages(normalizeStates(woods, 10, words, mia), words.map((w) => ({ ...w, scene: { ...scene(w.pageNumber), characters: ["Mia"], place: "woods" } })), cover, mia).pages.map((p) => p.scene.plan!);

  it("turns round at the wall, then walks left past the pine, the log and the stream to the gate", () => {
    const p = run();
    expect(p[5].changed).toEqual(["Mia turned to face left."]);
    expect(p[6].changed).toEqual(['Mia moved left, from "at the old stone wall" to "under the tall pine".']);
    expect(p[6].lines[0]).toBe("Mia: under the tall pine, facing left.");
    expect(p.slice(6).map((x) => x.lines[0])).toEqual([
      "Mia: under the tall pine, facing left.",
      "Mia: by the mossy log, facing left.",
      "Mia: at the stream by the footbridge, facing left.",
      "Mia: by the back gate, facing left.",
    ]);
    expect(p[1].changed).toEqual(['Mia moved right, from "by the back gate" to "at the stream by the footbridge".']);
    // The fog holds from the stone wall on.
    expect(p.slice(4).every((x) => x.lines.at(-1) === "The sky and light: thick white fog.")).toBe(true);
    expect(p[4].changed).toContain("The sky and light now: thick white fog (before: soft grey morning).");
  });
});

describe("problems only the art director can settle (one more try)", () => {
  const withProblems = (): SetSheet => {
    const set = redRock();
    set.states = [
      ...set.states.filter((t) => t.subject !== "Dad" && t.subject !== "Oliver"),
      { subject: "Oliver", aspect: "moves", steps: [step(2, "rides in the carrier on Dad's back", { because: "lifts Oliver into the carrier" }), step(15, "in the carrier or beside", { because: "says Oliver" })] },
      { subject: "Theo", aspect: "wears", steps: [step(1, "wears his usual outfit, no hat or glasses")] },
      { subject: "Theo", aspect: "holds", steps: [step(1, "nothing"), step(8, "the water bottle", { because: "purple elephants" })] },
      { subject: "the small grey bird", aspect: "state", steps: [step(9, "perched")] },
      { subject: "the hiker", aspect: "where", steps: [at(3, "bend-middle", "")] },
    ];
    return set;
  };

  it("flags choices, unknown spots, a mover with no where, presence conflicts and an unrelated cause", () => {
    const set = withProblems();
    const scenes = pages({ 6: { action: "Theo looks at the strip or the tree" }, 14: { characters: [...family, "the bird"] }, 16: { characters: [...family, "the bird"] } }).map((p) => ({ pageNumber: p.pageNumber, scene: p.scene }));
    const problems = stateProblems(set, scenes, manuscript, names);
    expect(problems).toContain('Page 15: "Oliver in the carrier or beside" offers a choice: pick one.');
    expect(problems).toContain('Page 6: "Theo looks at the strip or the tree" offers a choice: pick one.');
    expect(problems.join(" ")).not.toMatch(/no hat or glasses/);
    expect(problems).toContain('the hiker\'s where on page 3 names "bend-middle", which is not one of your spot or place ids (home-wall, trail-start, narrow-bend, bend-before-rock, bend-at-rock, bend-past-rock, bend-past-tree, lookout).');
    expect(problems).toContain("Dad is on 11 pages in the narrowest bend but has no where: give their spot and facing on each page where they move.");
    expect(problems).toContain('Page 14 lists the small grey bird in characters, but their where says "away" from page 14.');
    expect(problems.some((p) => p.startsWith('Theo\'s holds changes on page 8, but its because ("purple elephants") shares no words with page 8'))).toBe(true);
    expect(problems.length).toBeLessThanOrEqual(8);
  });

  it("flags someone listed in one place while their where puts them in another", () => {
    const set = redRock();
    set.states = set.states.map((t) => (t.subject === "Dad" && t.aspect === "where" ? { ...t, steps: t.steps.filter((s) => s.page <= 13) } : t));
    const problems = stateProblems(set, pages().map((p) => ({ pageNumber: p.pageNumber, scene: p.scene })), manuscript, names);
    expect(problems).toContain("Page 15 happens in the Lookout and lists Dad, but their where puts them in the narrowest bend from page 13: give their where on the page they move.");
  });

  it("never asks again for an unknown subject or a missing sky: code settles those", () => {
    const set = redRock();
    set.states = [...set.states.filter((t) => t.aspect !== "sky"), { subject: "the hiker", aspect: "holds", steps: [step(1, "a map")] }];
    expect(stateProblems(set, pages().map((p) => ({ pageNumber: p.pageNumber, scene: p.scene })), manuscript, names)).toEqual([]);
    // The good plan has nothing to ask.
    expect(stateProblems(redRock(), pages().map((p) => ({ pageNumber: p.pageNumber, scene: p.scene })), manuscript, names)).toEqual([]);
  });
});

describe("cleaning the plan", () => {
  it("a value that offers a choice keeps its first option; a list of what is not there is not a choice", () => {
    expect(firstOption("in the carrier or beside")).toBe("in the carrier");
    expect(firstOption("maybe walking")).toBe("walking");
    expect(firstOption("either in the carrier or beside Dad")).toBe("in the carrier");
    expect(firstOption("rides the bike/scooter")).toBe("rides the bike");
    expect(offersChoice("wears his usual outfit, no hat or glasses")).toBe(false);
    expect(offersChoice("never on the bank or the flowers")).toBe(false);
    expect(offersChoice("in the carrier or beside")).toBe(true);
    const set = redRock();
    set.states.push({ subject: "Oliver", aspect: "holds", steps: [step(15, "his cup or his toy", { because: "says Oliver" })] });
    const out = normalizeStates(set, 16, manuscript, names);
    expect(out.states.find((t) => t.subject === "Oliver" && t.aspect === "holds")!.steps[0].value).toBe("his cup");
  });

  it("never changes scene text, even when it offers a choice", () => {
    const art = { pages: pages({ 6: { action: "Theo looks at the strip or the tree" } }).map((p) => ({ pageNumber: p.pageNumber, scene: p.scene })), coverScene: cover, set: redRock() };
    const out = applyPlans(art, manuscript, names);
    expect(out.pages[5].scene.action).toBe("Theo looks at the strip or the tree");
    expect(out.pages[5].scene.plan!.lines.length).toBeGreaterThan(0);
  });

  it("drops steps outside the book and keeps the later of two on one page, but never drops a step for its quote", () => {
    const set = redRock();
    set.states.push({ subject: "Theo", aspect: "holds", steps: [step(40, "a kite"), step(4, "nothing", { because: "zzz qqq" }), step(4, "the handlebars", { because: "also nonsense" })] });
    const out = normalizeStates(set, 16, manuscript, names).states.find((t) => t.subject === "Theo" && t.aspect === "holds")!;
    expect(out.steps).toEqual([{ page: 4, spot: "", facing: "", value: "the handlebars", because: "also nonsense" }]);
  });

  it("makes spot ids lowercase-with-dashes, unique and different from every place id; where steps follow them", () => {
    const set = redRock();
    set.places[2].spots = [
      { id: "Bend Before Rock", at: "on the trail left of the round rock" },
      { id: "narrow-bend", at: "on the strip" },
      { id: "bend-before-rock", at: "a second spot with the same id" },
    ];
    set.states = [{ subject: "Theo", aspect: "where", steps: [at(3, "Bend Before Rock", "", "right"), at(4, "nowhere-spot", "", "right"), at(5, "Narrow Bend", "", "right"), at(6, "AWAY")] }];
    const out = normalizeStates(set, 16, manuscript, names);
    expect(out.places[2].spots.map((s) => s.id)).toEqual(["bend-before-rock", "narrow-bend-2", "bend-before-rock-2"]);
    expect(out.states[0].steps.map((s) => s.spot)).toEqual(["bend-before-rock", "", "narrow-bend", "away"]);
    // Other aspects carry no spot or facing.
    const moves = normalizeStates({ ...redRock(), states: [{ subject: "Theo", aspect: "moves", steps: [step(2, "rides", { spot: "bend-at-rock", facing: "right" })] }] }, 16, manuscript, names);
    expect(moves.states[0].steps[0]).toMatchObject({ spot: "", facing: "" });
  });

  it("merges two tracks for one subject and aspect, keeps one sky called the sky, and is idempotent", () => {
    const set = redRock();
    set.states.push({ subject: "Dad", aspect: "holds", steps: [step(8, "holds out the water bottle", { because: "Dad holds out the water" })] });
    set.states.push({ subject: "weather", aspect: "sky", steps: [step(1, "a storm")] });
    const once = normalizeStates(set, 16, manuscript, names);
    const dad = once.states.filter((t) => t.subject === "Dad" && t.aspect === "holds");
    expect(dad).toHaveLength(1);
    expect(dad[0].steps.map((s) => s.page)).toEqual([2, 8]);
    expect(once.states.filter((t) => t.aspect === "sky")).toEqual([{ subject: "the sky", aspect: "sky", steps: [step(1, "warm afternoon after night rain, clear blue sky"), step(16, "soft evening light", { because: "the evening light is soft" })] }]);
    expect(normalizeStates(once, 16, manuscript, names)).toEqual(once);
  });
});

describe("a page whose words changed since the plans ignores its plan", () => {
  let userId: string;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
  });
  afterEach(() => vi.restoreAllMocks());

  it("after a text edit and after a page move, today's picture (no plan) is drawn", async () => {
    const child = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const theme = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!;
    const res = await createAndStartBook(userId, { childId: child.id, themeId: theme.id, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const load = async () => {
      const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: { where: { kind: "story" }, orderBy: { index: "asc" } } } });
      return { book, story: book.pages };
    };
    let { book, story } = await load();
    // The offline writer's plan is frozen into every page too.
    expect(story.every((p) => freshScene(p, book).plan?.lines.length)).toBe(true);
    expect(freshScene(story[0], book).plan!.lines[0]).toBe("Teddy: on the left side of the main place, facing right.");
    expect((book.outline as { bookCheckKey?: string }).bookCheckKey).toMatch(/^[0-9a-f]{32}$/);

    expect((await updatePageText(userId, story[2].id, "Teddy stops to tie his shoe.")).ok).toBe(true);
    ({ book, story } = await load());
    expect(freshScene(story[2], book).plan).toBeUndefined();
    expect(freshScene(story[3], book).plan).toBeDefined();

    expect((await movePage(userId, story[5].id, "down")).ok).toBe(true);
    ({ book, story } = await load());
    expect(freshScene(story[5], book).plan).toBeUndefined();
    expect(freshScene(story[6], book).plan).toBeUndefined();
    expect(freshScene(story[7], book).plan).toBeDefined();
  });
});

describe("people stay in the picture", () => {
  const porch = (spots: Array<{ id: string; at: string }> = []): SetSheet =>
    SetSheetSchema.parse({
      world: "a green valley with a cottage",
      places: [{ id: "porch", name: "the porch", indoor: false, layout: "seen from the side, a wooden porch with a round table and chairs", spots }],
      props: [],
      platePlace: "porch",
      states: [],
    });
  const family = ["Theo", "Dad", "Mom", "Rex (a small brown dog)"];
  const scene = (characters: string[]): Scene => ({ action: "at the porch table", characters, setting: "the porch", mood: "warm", framing: "wide", mustShow: [], continuity: "", place: "porch" });
  const who: PlanNames = { hero: ["Theo"], people: ["Theo", "Dad", "Mom", "Rex"], things: [] };
  const words = [1, 2, 3].map((n) => ({ pageNumber: n, text: n === 3 ? "Nobody played with him. Games are no fun alone, thought Theo." : "They played a game on the porch." }));

  it("asks again when someone vanishes between two pages in the same place with no reason", () => {
    const pages = [scene(family), scene(family), scene(["Theo"])].map((s, i) => ({ pageNumber: i + 1, scene: s }));
    expect(stateProblems(porch(), pages, words, who)).toContain(
      'Page 3 happens in the same place as page 2 but leaves out Dad, Mom and Rex, and no where step sends them away: list them in characters, or give a where "away" step on the page whose words make them leave (a thought or feeling is not leaving).',
    );
    // When the page they vanish from is painted already, only a where that keeps them there is worth asking about.
    expect(stateProblems(porch(), pages, words, who, new Set([3])).join(" ")).not.toMatch(/leaves out|painted already/);
    const seated = porch([{ id: "left-chair", at: "left chair at the round table" }]);
    seated.states = [{ subject: "Dad", aspect: "where", steps: [{ page: 1, spot: "left-chair", facing: "", value: "at the table", because: "porch" }] }] as StateTrack[];
    expect(stateProblems(seated, pages, words, who, new Set([3]))).toContain(
      'Page 3 is painted already without Dad, but their where still puts them there: give a where step on page 3 with the spot "away", or the spot they went to.',
    );
    const choice = [{ pageNumber: 1, scene: { ...scene(family), action: "Theo waves or claps" } }];
    expect(stateProblems(porch(), choice, words, who).join(" ")).toMatch(/offers a choice/);
    expect(stateProblems(porch(), choice, words, who, new Set([1])).join(" ")).not.toMatch(/offers a choice/);
  });

  it("lets someone go when a where step on that page sends them away", () => {
    const set = porch([{ id: "left-chair", at: "left chair at the round table" }, { id: "right-chair", at: "right chair at the round table" }]);
    set.states = [
      { subject: "Dad", aspect: "where", steps: [{ page: 1, spot: "left-chair", facing: "", value: "at the table", because: "porch" }, { page: 3, spot: "away", facing: "", value: "gone inside", because: "alone" }] },
      { subject: "Mom", aspect: "where", steps: [{ page: 1, spot: "right-chair", facing: "", value: "at the table", because: "porch" }, { page: 3, spot: "away", facing: "", value: "gone inside", because: "alone" }] },
    ] as StateTrack[];
    const pages = [scene(["Theo", "Dad", "Mom"]), scene(["Theo", "Dad", "Mom"]), scene(["Theo"])].map((s, i) => ({ pageNumber: i + 1, scene: s }));
    expect(stateProblems(set, pages, words, who).join(" ")).not.toMatch(/leaves out/);
  });

  it("asks for seats when people share a place with no spots on two or more pages", () => {
    const pages = [scene(family), scene(family)].map((s, i) => ({ pageNumber: i + 1, scene: s }));
    const problems = stateProblems(porch(), pages, words, who);
    expect(problems).toContain('Dad is with others in the porch on 2 pages but has no where: give the porch spots for its seats (for example "left chair at the table", "top step") and give Dad a where at their seat, so they keep it on every page.');
  });
});

describe("what one page's line still says on the next", () => {
  it.each([
    // From real plans: each of these was told to every page until the next step, against that page's words.
    ["state", "calm, nosing Elsie's pockets", ""],
    ["state", "very happy, looking at a snack in the fridge", ""],
    ["state", "sleepy, muddy to the knees", "muddy to the knees"],
    ["where", "asleep in the mustard armchair with eyes closed", ""],
    ["where", "carrying Rosie past the row of hooks, just left of Mama", "just left of Mama"],
    ["where", "standing by the lamp, turning it down low", "standing by the lamp"],
    ["where", "at his peg, hanging up his bag", "at his peg"],
    ["where", "buckled in the rear-facing baby car seat on the right half of the back seat, leaning back, straps snug", "buckled in the rear-facing baby car seat on the right half of the back seat, leaning back, straps snug"],
    ["holds", "nothing, one hand resting on Toffee's neck", "nothing"],
    ["holds", "holds nothing, two pegs in her coat pocket", "holds nothing, two pegs in her coat pocket"],
    ["holds", "the red bucket of water, setting it down", "nothing"],
    ["wears", "wears blue pajamas, barefoot", "wears blue pajamas, barefoot"],
  ] as const)("%s: %s", (aspect, value, left) => {
    expect(carriedOn(aspect, value, true)).toBe(left);
    expect(carriedOn(aspect, value, false)).toBe(value);
  });

  it("is said in full on its own page and left out on the next", () => {
    const set = { world: "green hills", places: [{ id: "yard", name: "the yard", indoor: false, layout: "a yard", spots: [] }], props: [], platePlace: "yard", states: [{ subject: "Theo", aspect: "state", steps: [step(1, "wet, yawning")] }] } as unknown as SetSheet;
    const pages = [1, 2].map((n) => ({ pageNumber: n, scene: scene(n, { place: "yard" }) }));
    const r = applyPlans({ pages, coverScene: scene(1), set }, [1, 2].map((n) => ({ pageNumber: n, text: "Theo stood in the yard." })), names);
    expect(r.pages.map((p) => p.scene.plan!.lines)).toEqual([["Theo: wet, yawning."], ["Theo: wet."]]);
  });
});

describe("beside somebody who has moved", () => {
  it("is not said again once they are somewhere else", () => {
    const at = (page: number, spot: string, value: string) => ({ page, spot, facing: "", value, because: "" });
    const places = [{ id: "yard", name: "the yard", indoor: false, layout: "a yard", spots: [{ id: "gate", at: "by the gate" }, { id: "pond", at: "by the pond" }] }];
    const states = [
      { subject: "Theo", aspect: "where", steps: [at(1, "gate", "standing"), at(3, "pond", "standing")] },
      { subject: "Dad", aspect: "where", steps: [at(1, "gate", "on the bench just left of Theo")] },
    ];
    const set = { world: "green hills", places, props: [], platePlace: "yard", states } as unknown as SetSheet;
    const pages = [1, 2, 3].map((n) => ({ pageNumber: n, scene: scene(n, { place: "yard", characters: ["Theo", "Dad"] }) }));
    const r = applyPlans({ pages, coverScene: scene(1), set }, pages.map((p) => ({ pageNumber: p.pageNumber, text: "Theo and Dad stood in the yard." })), names);
    const dad = r.pages.map((p) => p.scene.plan!.lines.find((l) => l.startsWith("Dad"))!);
    expect(dad.map((l) => l.includes("left of Theo"))).toEqual([true, true, false]);
    expect(dad[2]).toContain("on the bench");
  });
});

describe("which thing the words name", () => {
  const all = ["the windowsill row", "the treasure row on the wall", "the snails on the wall", "the red lunchbox"];
  it("does not take one thing for another that shares a word", () => {
    const text = "Three treasures lie in a row on the flat wall top";
    expect(refersTo(text, "the windowsill row", all)).toBe(false);
    expect(refersTo(text, "the snails on the wall", all)).toBe(false);
    expect(refersTo(text, "the treasure row on the wall", all)).toBe(true);
    expect(refersTo("The snails creep along", "the snails on the wall", all)).toBe(true);
    expect(refersTo("She holds the lunchbox", "the red lunchbox", all)).toBe(true);
  });
});
