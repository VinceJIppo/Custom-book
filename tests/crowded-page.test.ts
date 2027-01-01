import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import type { PageCheckInput, PersonProblem } from "@/lib/providers/vision/types";
import { buildEditPrompt, buildIllustrationPrompt, rosterLine } from "@/lib/providers/image/prompt";
import { editImages, type CastRef, type EditCastRef, type IllustrationRequest } from "@/lib/providers/image/types";
import { heroCounted, mendCrowd, peopleFixText, rosterOf, takenOut } from "@/lib/jobs/handlers/illustrate";
import { estimateBookCost } from "@/lib/cost/estimate";
import { flaggedNote } from "@/lib/books/flagged";
import type { ImageData } from "@/lib/providers/types";

const pic = (tag: string): ImageData => ({ data: Buffer.from(tag), mimeType: "image/png", width: 10, height: 10 });
async function realPic(color: string): Promise<ImageData> {
  const data = await sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).png().toBuffer();
  return { data, mimeType: "image/png", width: 40, height: 30 };
}

// Papa stars; Gigi has her own drawing; everyone else is in the lineup; Rosa is away on this page.
const cast: CastRef[] = [
  { name: "Gigi", label: "the grandchildren's grandma, a grown-up who stars with Papa", kind: "grownup", image: pic("gigi"), bible: null },
  { name: "Theo", label: "Papa's grandchild", kind: "child", image: pic("theo"), bible: null },
  { name: "Vince", label: "Dad to the grandchildren, a grown-up", kind: "grownup", image: null, bible: null, lineupSlot: 1 },
  { name: "Joe", label: "Dad to the grandchildren, a grown-up", kind: "grownup", image: null, bible: null, lineupSlot: 2 },
  { name: "Anthony", label: "Uncle to the grandchildren, a grown-up", kind: "grownup", image: null, bible: null, lineupSlot: 3 },
  { name: "Capri", label: "Papa's grandchild", kind: "child", image: null, bible: null, lineupSlot: 4 },
  { name: "Siena", label: "Papa's grandchild", kind: "child", image: null, bible: null, lineupSlot: 5 },
  { name: "Rosa", label: "Papa's grandchild", kind: "child", image: null, bible: null, away: true },
];
const lineup = { image: pic("lineup"), names: ["Vince (Dad)", "Joe (Dad)", "Anthony (Uncle)", "Capri", "Siena"], columns: 3, rows: 2 };
const scene = { action: "everyone in the kitchen", characters: ["Papa", "Gigi"], setting: "the kitchen", mood: "warm", framing: "wide", mustShow: [], continuity: "" };
const req: IllustrationRequest = { characterRef: pic("papa"), bible: null, childName: "Papa", scene, aspect: 1.5, textZone: "top", palette: [], label: "Page 24", style: "painted-whimsy", cast, lineup, heroGrownUp: true };
const roster = rosterOf("Papa", { grownUp: true }, cast);

describe("a crowded page says exactly who is in it", () => {
  it("counts the grown-ups and the children by name, never the one the plan sends away", () => {
    expect(roster).toEqual([
      { name: "Papa", group: "grown-up" },
      { name: "Gigi", group: "grown-up" },
      { name: "Theo", group: "child" },
      { name: "Vince", group: "grown-up" },
      { name: "Joe", group: "grown-up" },
      { name: "Anthony", group: "grown-up" },
      { name: "Capri", group: "child" },
      { name: "Siena", group: "child" },
    ]);
    const line = rosterLine(req);
    expect(line).toContain("Exactly 8 people are in this picture: 5 grown-ups (Papa, Gigi, Vince, Joe and Anthony) and 3 children (Theo, Capri and Siena).");
    expect(line).toContain("Never mix two people's looks into one");
    expect(line).toContain("two grown-ups with the same role (two dads or two moms) are two different people");
    expect(line).not.toContain("Rosa");
    expect(buildIllustrationPrompt(req)).toContain(line);
    // A page with room for everyone's own drawing is told nothing new.
    expect(rosterLine({ ...req, lineup: undefined })).toBe("");
    expect(buildIllustrationPrompt({ ...req, lineup: undefined, cast: cast.slice(0, 2) })).not.toContain("Exactly");
  });
});

describe("the hero is counted only when in the picture", () => {
  const child = { firstName: "Linda", kind: "grownup" } as never;
  it("leaves out a hero the plan sends away, or the scene doesn't have, and counts the whole family", () => {
    const base = { characters: ["Joe", "Ava"], plan: undefined } as never;
    expect(heroCounted({ child }, base, "Grandma Linda")).toBe(false);
    expect(heroCounted({ child }, { characters: ["the whole family"] } as never, "Grandma Linda")).toBe(true);
    expect(heroCounted({ child }, { characters: ["Grandma Linda", "Joe"] } as never, "Grandma Linda")).toBe(true);
    expect(heroCounted({ child }, { characters: ["Grandma Linda", "Joe"], plan: { lines: [], away: ["Grandma Linda (at the market)"], changed: [] } } as never, "Grandma Linda")).toBe(false);
    const away = rosterOf("Papa", { grownUp: true, here: false }, cast);
    expect(away.map((r) => r.name)).not.toContain("Papa");
    expect(rosterLine({ ...req, heroInPicture: false })).toContain("Exactly 7 people are in this picture: 4 grown-ups (Gigi, Vince, Joe and Anthony)");
    // Someone with no drawing to compare is marked, so the check only asks whether they are there.
    const drawn = rosterOf("Papa", { grownUp: true }, cast, new Map([["Gigi", pic("g")]]));
    expect(drawn.find((r) => r.name === "Gigi")?.drawn).toBeUndefined();
    expect(drawn.find((r) => r.name === "Capri")?.drawn).toBe(false);
  });

  it("adds the fix passes to a big family's estimate", () => {
    const args = { storyPages: 24, storyProvider: "mock", storyModel: "mock", imageProvider: "gemini", upscaler: "mock", vision: "anthropic" };
    const small = estimateBookCost(args);
    const big = estimateBookCost({ ...args, crowd: true });
    const line = big.lines.find((l) => l.label.startsWith("Family fix passes"));
    expect(line?.label).toBe("Family fix passes on crowded pages (about 13: someone missing or drawn like someone else)");
    expect(big.totalUsd).toBeGreaterThan(small.totalUsd);
    expect(small.lines.some((l) => l.label.startsWith("Family fix passes"))).toBe(false);
  });
});

describe("an edit can carry other people's drawings", () => {
  it("attaches them after the picture and the hero's sheet, and says whose each one is", () => {
    const others: EditCastRef[] = [
      { name: "Anthony", label: "Uncle to the grandchildren, a grown-up", image: pic("anthony") },
      { name: "Capri", label: "Papa's grandchild", image: pic("capri") },
    ];
    const images = editImages({ image: pic("page"), characterRef: pic("papa"), cast: others });
    expect(images.map((i) => i.data.toString())).toEqual(["page", "papa", "anthony", "capri"]);
    const prompt = buildEditPrompt({ instruction: "Add Anthony next to Papa.", style: "painted-whimsy", childName: "Papa", hasCharacterRef: true, textZone: null, heroGrownUp: true, cast: others });
    expect(prompt).toContain("The third attached image is the approved character drawing of Anthony, Uncle to the grandchildren, a grown-up.");
    expect(prompt).toContain("The fourth attached image is the approved character drawing of Capri, Papa's grandchild.");
    expect(prompt).toContain("never copy their white background or standing pose.");
    // The parent's note may change others too: the drawings never stop that.
    expect(prompt).not.toContain("change nobody else");
    // A pet stays a real animal, and a newborn a baby.
    const pets = buildEditPrompt({ instruction: "Add Biscuit and Mia.", style: "painted-whimsy", childName: "Papa", hasCharacterRef: true, textZone: null, cast: [{ name: "Biscuit", label: "the family's dog", kind: "pet", species: "beagle", image: pic("b") } as EditCastRef, { name: "Mia", label: "Papa's newborn grandchild", kind: "child", newborn: true, image: pic("m") } as EditCastRef] });
    expect(pets).toContain("draw Biscuit exactly like that drawing: the same coat colors, markings, size and eyes, as a real beagle with natural animal anatomy");
    expect(pets).toMatch(/Mia exactly like that drawing: the same face[^\n]*newborn/);
    // Without a hero sheet the drawings start at the second image; with none, the prompt is as before.
    expect(buildEditPrompt({ instruction: "x", style: "painted-whimsy", childName: "Papa", hasCharacterRef: false, textZone: null, cast: others.slice(0, 1) })).toContain("The second attached image is the approved character drawing of Anthony");
    expect(buildEditPrompt({ instruction: "x", style: "painted-whimsy", childName: "Papa", hasCharacterRef: true, textZone: null })).not.toContain("character drawing of");
    expect(editImages({ image: pic("page"), characterRef: null })).toHaveLength(1);
  });
});

describe("fixing the people a crowded page's check finds missing or blended", () => {
  const missing: PersonProblem = { name: "Anthony", status: "missing", seen: "only 4 grown-ups at the table" };
  const unlike: PersonProblem = { name: "Capri", status: "unlike", seen: "the curly-haired girl at the stove has Siena's bob." };

  it("writes a fix that names only them, from their drawings, and the head count to end with", () => {
    const text = peopleFixText([missing, unlike], cast, roster);
    expect(text).toContain("Fix only these people and keep everything else in the picture exactly as it is");
    expect(text).toContain("- Anthony (Uncle to the grandchildren, a grown-up) is missing (the check saw: only 4 grown-ups at the table): add Anthony to the scene");
    expect(text).toContain("- Capri (Papa's grandchild) is drawn like someone else (the check saw: the curly-haired girl at the stove has Siena's bob): give that person Capri's face");
    expect(text).toContain("exactly 5 grown-ups and 3 children");
  });

  async function setup(checks: Array<PersonProblem[] | null>, score = 0.9) {
    const drawings = new Map<string, ImageData>([
      ["Anthony", await realPic("#aa0000")],
      ["Capri", await realPic("#00aa00")],
      ["Siena", await realPic("#0000aa")],
      ["Vince", await realPic("#aaaa00")],
    ]);
    const edits: Array<{ instruction: string; others: string[] }> = [];
    let n = 0;
    const edit = async (_src: ImageData, instruction: string, others: EditCastRef[]) => {
      edits.push({ instruction, others: others.map((o) => o.name) });
      return pic(`fixed-${++n}`);
    };
    const check = async () => {
      const people = checks.shift();
      return people === null || people === undefined ? null : { people, score };
    };
    return { drawings, edits, edit, check };
  }

  it("leaves out whoever an earlier change took out, and mends everyone else an earlier change only named", () => {
    const named = (asked: string) => ["Ann", "Bob", "Grandma"].filter((n) => asked.includes(n));
    const leave = (before: string[], note?: string) => [...takenOut(before, note, named)];
    expect(leave(["Take Bob out of the picture."], "a bigger moon")).toEqual(["Bob"]);
    expect(leave(["make Grandma smile.", "take the raincoats off Ann and Bob."], "a bigger moon")).toEqual([]);
    expect(leave(["Remove Bob.", "Put Bob back by the door."], "a bigger moon")).toEqual([]);
    expect(leave(["Remove Bob."], "make Ann wave")).toEqual(["Bob", "Ann"]);
    expect(leave([], undefined)).toEqual([]);
  });

  it("fixes the missing first with at most 3 drawings, and keeps a pass that leaves fewer people wrong", async () => {
    const s = await setup([[]]);
    const first = { people: [unlike, missing, { name: "Siena", status: "unlike" as const, seen: "" }, { name: "Vince", status: "missing" as const, seen: "" }], score: 0.9 };
    const r = await mendCrowd({ working: pic("first"), result: first, drawings: s.drawings, cast, roster, passes: 2, canDraw: () => true, edit: s.edit, check: s.check, noWorse: (a, b) => a.score >= Math.min(b.score, 0.7) });
    expect(s.edits).toHaveLength(1);
    expect(s.edits[0].others).toEqual(["Anthony", "Vince", "Capri"]);
    expect(r.working.data.toString()).toBe("fixed-1");
    expect(r.result.people).toEqual([]);
    expect(r.passes).toBe(1);
  });

  it("drops a pass that leaves as many wrong or loses the rest of the check, and stops at the limit", async () => {
    // Same count after the first pass; better count but a much lower score after the second.
    const s = await setup([[missing, unlike], [missing]]);
    const scores = [0.9, 0.3];
    const check = async () => {
      const r = await s.check();
      return r ? { ...r, score: scores.shift()! } : null;
    };
    const r = await mendCrowd({ working: pic("first"), result: { people: [missing, unlike], score: 0.9 }, drawings: s.drawings, cast, roster, passes: 2, canDraw: () => true, edit: s.edit, check, noWorse: (a, b) => a.score >= Math.min(b.score, 0.7) });
    expect(s.edits).toHaveLength(2);
    expect(r.working.data.toString()).toBe("first");
    expect(r.result.people).toHaveLength(2);
  });

  it("never draws past the picture's limit, and skips people with no drawing", async () => {
    const s = await setup([[]]);
    const none = await mendCrowd({ working: pic("first"), result: { people: [missing], score: 0.9 }, drawings: s.drawings, cast, roster, passes: 2, canDraw: () => false, edit: s.edit, check: s.check, noWorse: (a, b) => a.score >= Math.min(b.score, 0.7) });
    expect(none.passes).toBe(0);
    const nobody = await mendCrowd({ working: pic("first"), result: { people: [{ name: "Gigi", status: "unlike" as const, seen: "" }], score: 0.9 }, drawings: s.drawings, cast, roster, passes: 2, canDraw: () => true, edit: s.edit, check: s.check, noWorse: (a, b) => a.score >= Math.min(b.score, 0.7) });
    expect(nobody.passes).toBe(0);
    expect(s.edits).toHaveLength(0);
  });

  it("keeps the picture so far when a pass's edit fails, and charges what it cost", async () => {
    const s = await setup([[]]);
    const errors: unknown[] = [];
    const r = await mendCrowd({
      working: pic("first"),
      result: { people: [missing], score: 0.9 },
      drawings: s.drawings,
      cast,
      roster,
      passes: 2,
      canDraw: () => true,
      edit: async () => {
        throw Object.assign(new Error("no picture came back"), { usage: { provider: "gemini", costUsd: 0.05 } });
      },
      check: s.check,
      noWorse: () => true,
      onError: (e) => errors.push(e),
    });
    expect(r.working.data.toString()).toBe("first");
    expect(r.result.people).toEqual([missing]);
    expect(errors).toHaveLength(1);
  });

  it("never changes someone the parent's note names, and never keeps a pass that draws someone twice", async () => {
    const s = await setup([[{ name: "Anthony", status: "twice", seen: "two uncles by the door" }]]);
    const left = await mendCrowd({ working: pic("first"), result: { people: [missing], score: 0.9 }, drawings: s.drawings, cast, roster, passes: 2, canDraw: () => true, edit: s.edit, check: s.check, noWorse: () => true, leave: new Set(["Anthony"]) });
    expect(left.passes).toBe(0);
    // Capri is fixed, but Anthony now shows twice: as many wrong as before, so the pass is dropped.
    const twice = await mendCrowd({ working: pic("first"), result: { people: [unlike], score: 0.9 }, drawings: s.drawings, cast, roster, passes: 1, canDraw: () => true, edit: s.edit, check: s.check, noWorse: () => true });
    expect(twice.working.data.toString()).toBe("first");
    expect(s.edits).toHaveLength(1);
    expect(s.edits[0].others).toEqual(["Capri"]);
  });

  it("writes a pet's and a newborn's fix as an animal and a baby", () => {
    const family: CastRef[] = [
      { name: "Biscuit", label: "the family's beagle", kind: "pet", species: "beagle", image: null, bible: null, lineupSlot: 1 },
      { name: "Mia", label: "Papa's newborn grandchild", kind: "child", newborn: true, image: null, bible: null, lineupSlot: 2 },
    ];
    const text = peopleFixText([{ name: "Biscuit", status: "missing", seen: "" }, { name: "Mia", status: "missing", seen: "" }], family, rosterOf("Papa", { grownUp: true }, family));
    expect(text).toContain("add Biscuit near the family as a real beagle on all fours");
    expect(text).toContain("add Mia as a tiny newborn held in a grown-up's arms or lying in a carrier");
    expect(text).not.toContain("Biscuit to the scene in a natural open spot near the others, doing what everyone else is doing");
    expect(text).toContain("exactly 1 grown-up and 1 child");
  });

  it("shows the parent who is missing on a flagged page", () => {
    const n = flaggedNote(["People: Anthony is missing (only 4 grown-ups)", "Story: the kettle should be steaming"]);
    expect(n.people).toEqual(["Anthony is missing (only 4 grown-ups)"]);
    expect(n.likeness).toEqual([]);
    expect(n.headline).toBe("This picture may not show everyone like their own drawing or match the words.");
    expect(flaggedNote(["People: Capri looks like someone else"]).headline).toBe("This picture may not show everyone like their own drawing.");
  });
});

describe("the page check on a crowded page", () => {
  const input: PageCheckInput = {
    page: pic("page"),
    sheet: pic("papa"),
    bible: null,
    childName: "Papa",
    pageText: "Everyone said thank you.",
    mustShow: [],
    continuity: "",
    heroGrownUp: true,
    people: {
      roster,
      refs: [
        { image: pic("gigi"), caption: "the approved character drawing of Gigi, the grandchildren's grandma" },
        { image: lineup.image, caption: "the family lineup: 1 Vince (Dad), 2 Joe (Dad)" },
      ],
    },
  };

  function scripted(body: unknown) {
    const seen: unknown[] = [];
    const caller: ModelCaller = async ({ content }) => {
      seen.push(content);
      return { text: JSON.stringify(body), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 9000, output_tokens: 600 } };
    };
    return { caller, seen };
  }
  const base = { likenessScore: 0.9, likenessIssues: [], storyScore: 0.9, missing: [], plan: [] };

  it("shows every drawing before the page, asks about every name, and fails on someone missing", async () => {
    const { caller, seen } = scripted({
      ...base,
      grownUps: 4,
      children: 3,
      people: [
        { name: "Papa", status: "unlike", seen: "x" },
        { name: "Anthony", status: "missing", seen: "only 4 grown-ups" },
        { name: "capri", status: "unlike", seen: "has Siena's bob" },
        { name: "Theo", status: "here", seen: "" },
        { name: "Nobody", status: "missing", seen: "" },
      ],
    });
    const r = await new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller }).checkPage(input);
    const blocks = seen[0] as Array<{ type: string; text?: string }>;
    expect(blocks.map((b) => b.type)).toEqual(["image", "image", "image", "image", "text"]);
    const text = blocks[4].text!;
    expect(text).toContain("Image 1 is the approved character sheet for the hero, Papa. Image 2 is the approved character drawing of Gigi, the grandchildren's grandma. Image 3 is the family lineup: 1 Vince (Dad), 2 Joe (Dad). Image 4 is the page illustration to check.");
    expect(text).toContain("4. people: this picture must show exactly 5 grown-ups and 3 children: Papa (grown-up), Gigi (grown-up), Theo (child)");
    // Only roster names, never the hero (likeness covers the hero), and a name in any case.
    expect(r.value.people).toEqual([
      { name: "Anthony", status: "missing", seen: "only 4 grown-ups" },
      { name: "Capri", status: "unlike", seen: "has Siena's bob" },
    ]);
    expect(r.value.ok).toBe(false);
  });

  it("reads a name the way the list or the lineup wrote it, and ignores unlike for someone with no drawing", async () => {
    const { caller, seen } = scripted({
      ...base,
      grownUps: 4,
      children: 3,
      people: [
        { name: "Anthony (grown-up)", status: "missing", seen: "" },
        { name: "4 Capri", status: "twice", seen: "two by the stove" },
        { name: "Siena (child)", status: "unlike", seen: "" },
      ],
    });
    const undrawn = { ...input, parentNote: "take Joe out", people: { ...input.people!, roster: input.people!.roster.map((r) => (r.name === "Siena" ? { ...r, drawn: false } : r)) } };
    const r = await new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller }).checkPage(undrawn);
    expect(r.value.people).toEqual([
      { name: "Anthony", status: "missing", seen: "" },
      { name: "Capri", status: "twice", seen: "two by the stove" },
    ]);
    const text = (seen[0] as Array<{ type: string; text?: string }>).find((b) => b.type === "text")!.text!;
    expect(text).toContain('There is no drawing of Siena: answer only "here" or "missing" for them.');
    expect(text).toContain(`Someone the parent's request above takes out of the picture is "here".`);
  });

  it("passes when everyone is here, and a page without a crowd is asked nothing about people", async () => {
    const all = scripted({ ...base, grownUps: 5, children: 3, people: roster.map((p) => ({ name: p.name, status: "here", seen: "" })) });
    const ok = await new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller: all.caller }).checkPage(input);
    expect(ok.value).toMatchObject({ ok: true, people: [] });
    const plain = scripted(base);
    const r = await new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller: plain.caller }).checkPage({ ...input, people: undefined });
    const text = (plain.seen[0] as Array<{ type: string; text?: string }>).find((b) => b.type === "text")!.text!;
    expect(text).toContain("Image 1 is the approved character sheet for the hero, Papa. Image 2 is a page illustration.");
    expect(text).not.toContain("4. people");
    expect(r.value.people).toBeUndefined();
    expect(r.value.ok).toBe(true);
  });
});
