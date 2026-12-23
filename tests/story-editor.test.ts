import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MAX_CHARS } from "@/lib/providers/anthropic/moderation";
import { mockDraftTheme } from "@/lib/providers/story/mock";
import { oneAtATime } from "@/lib/cost/inlineGuard";
import { COULDNT_CHECK } from "@/lib/safety/moderate";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { checkThemeText, getOwnTheme, isThemeAdmin, saveCustomTheme, storyCheckTexts, themeCheckText, THEMES_ADMIN_ONLY } from "@/lib/customThemes";
import { FAMILY_PARTS, planLines, planText, SAMPLE_ROWS, type StoryEdit } from "@/lib/storyEdit";
import { makeUser, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const files = loadBuiltInThemeFiles();
const builtIn = (id: string) => files.find((t) => t.id === id)!;
/** Telling the Moon with its approved 20-page plan, as the story maker saves a story. */
const planned = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync("workshop/story-maker/phase-1/telling-the-moon-planned.json", "utf8")));
const starter = planned.starters![0];
const plan = starter.plan!;
const withStarter = (patch: object): ThemeConfig => ({ ...planned, starters: [{ ...starter, ...patch }] });

/** The live word check, answering what `answer` says and keeping every text it was sent. */
function wordCheck(answer: (text: string) => { ok: boolean } | Error = () => ({ ok: true })) {
  const seen: string[] = [];
  resetProviders({
    moderation: {
      name: "anthropic",
      async check(text: string) {
        seen.push(text);
        const a = answer(text);
        if (a instanceof Error) throw a;
        return { ok: a.ok, categories: a.ok ? [] : ["scary"], message: a.ok ? undefined : "Please keep it gentle.", usage: { provider: "anthropic", costUsd: 0.002 } };
      },
    },
  });
  return seen;
}

let adminId: string;
beforeEach(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
  resetProviders();
  await resetDb();
  adminId = (await makeUser(ADMIN)).id;
});
afterEach(() => {
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
  resetProviders();
});

async function store(config: ThemeConfig, ownerId = adminId): Promise<string> {
  const t = await db.theme.create({ data: { slug: config.id, name: config.name, config: config as unknown as Prisma.InputJsonValue, ownerId, isBuiltIn: false } });
  return t.id;
}
const saved = async (id: string) => (await getOwnTheme(adminId, id))!.config;
/** The theme's own fields as the editor's form sends them: everything it always has a box for. */
function fieldsOf(c: ThemeConfig) {
  const { name, genre, ageRange, pitch, setting, supportingCast, storyBeats, powerIdeas, artDirection, contentRules } = c;
  return { name, genre, ageRange, pitch, setting, supportingCast, storyBeats, powerIdeas, artDirection, contentRules };
}
const storyBoxes = (s: typeof starter): NonNullable<StoryEdit["story"]> => ({ title: s.title, idea: s.idea, summary: s.summary, trait: s.trait, whimsy: s.whimsy, voice: s.voice, openingPages: s.openingPages });

describe("the words of a story that are checked", () => {
  type Shape = { type?: string; maxLength?: number; maxItems?: number; enum?: unknown[]; pattern?: string; items?: Shape; properties?: Record<string, Shape> };
  /** Fills every free text the schema allows, as long as it may be, each starting with words of its own. */
  function fill(s: Shape, path: string, all: string[]): unknown {
    if (s.properties) return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, fill(v, `${path} ${k}`, all)]));
    if (s.items) return Array.from({ length: s.maxItems! }, (_, i) => fill(s.items!, `${path} ${i + 1}`, all));
    if (s.type !== "string" || s.enum || s.pattern) return undefined;
    const text = `${path} `.padEnd(s.maxLength!, "a").slice(0, s.maxLength!);
    all.push(text);
    return text;
  }

  it("are all of them, whole, for the longest story the schema allows, in pieces that each fit in one check", () => {
    // Limits and fields read from the schema itself, so a new text field that isn't checked fails here.
    const p = (z.toJSONSchema(ThemeConfigSchema, { io: "input", unrepresentable: "any" }) as Shape).properties!;
    const all: string[] = [];
    const starters = fill(p.starters, "S", all) as Array<object>;
    const familyParts = fill(p.familyParts, "Part", all);
    // 8 stories, each with 4 fields, 24 planned pages, 3 samples and 4 notes, and the 5 family parts.
    expect(all).toHaveLength(8 * (4 + 24 + 3 + 4) + 5);
    expect(new Set(all).size).toBe(all.length);
    const pieces = storyCheckTexts({ ...planned, starters, familyParts } as unknown as ThemeConfig);
    for (const text of all) expect(pieces.filter((x) => x.split("\n").includes(text)), text.slice(0, 40)).toHaveLength(1);
    expect(pieces.length).toBeGreaterThan(5);
    for (const x of pieces) expect(x.length).toBeLessThanOrEqual(MAX_CHARS - 100);
    // And nothing twice: together they are the story's words and the line breaks between them.
    expect(pieces.join("\n").length).toBe(all.join("\n").length);
  });

  it("are not the theme's own (themeCheckText), and a drafted theme has none, so it still makes one check", () => {
    expect(storyCheckTexts(mockDraftTheme({ description: "loves rockets" }))).toEqual([]);
    expect(themeCheckText(planned)).not.toContain(plan.pages[3]);
    expect(storyCheckTexts(planned).join("\n")).toContain(plan.pages[3]);
  });
});

describe("a protected name in the story's own words", () => {
  const page = (text: string) => ({ plan: { ...plan, pages: plan.pages.map((l, i) => (i === 11 ? text : l)) } });
  const NAME = "The child dreams of Pikachu.";
  const cases: Array<[string, ThemeConfig]> = [
    ["title", withStarter({ title: "Pikachu and the Moon" })],
    ["summary", withStarter({ summary: NAME })],
    ["trait", withStarter({ trait: "Being Pikachu" })],
    ["idea", withStarter({ idea: NAME })],
    ["plan line", withStarter(page(NAME))],
    ["sample", withStarter({ plan: { ...plan, samples: [{ page: 2, text: NAME }] } })],
    ["note", withStarter({ plan: { ...plan, notes: [NAME] } })],
    ...FAMILY_PARTS.map((k): [string, ThemeConfig] => [`family part ${k}`, { ...planned, familyParts: { ...planned.familyParts, [k]: NAME } }]),
  ];

  it("is refused wherever it is, before anything is paid", async () => {
    const seen = wordCheck();
    expect(await checkThemeText(planned, adminId)).toBeNull();
    seen.length = 0;
    for (const [where, config] of cases) expect((await checkThemeText(config, adminId))?.message, where).toMatch(/Pikachu|Pokémon|Pokemon/);
    expect(seen).toEqual([]);
  });

  it("typed in the editor is refused, and the stored story stays as it was", async () => {
    const id = await store(planned);
    const edits: StoryEdit[] = [
      { story: { ...storyBoxes(starter), summary: NAME } },
      { plan: { ...plan, pages: page(NAME).plan.pages } },
      { familyParts: { olderChild: NAME } },
    ];
    for (const edit of edits) expect(await saveCustomTheme(adminId, id, fieldsOf(planned), edit)).toMatchObject({ ok: false, message: expect.stringContaining("trademarked") });
    expect(await saved(id)).toEqual(planned);
  });
});

describe("the paid check of a story's words", () => {
  it("reads the theme, then each piece of the story in turn, and stops at the first problem", async () => {
    const long = { ...planned, starters: Array.from({ length: 3 }, (_, i) => ({ ...starter, id: `s${i}`, title: `Story number ${i}` })) };
    const pieces = storyCheckTexts(long);
    expect(pieces.length).toBeGreaterThan(1);
    const seen = wordCheck();
    expect(await checkThemeText(long, adminId)).toBeNull();
    expect(seen).toEqual([themeCheckText(long), ...pieces]);
    const stopped = wordCheck((t) => ({ ok: t !== pieces[0] }));
    // Another account: recent answers are remembered for each one.
    const other = (await makeUser("second@storystar.test")).id;
    expect(await checkThemeText(long, other)).toEqual({ message: "Please keep it gentle.", couldntCheck: undefined });
    expect(stopped).toEqual([themeCheckText(long), pieces[0]]);
  });

  it("still checks every piece when only one check's place was taken, instead of letting a story through", async () => {
    const seen = wordCheck();
    expect(await oneAtATime(adminId, () => checkThemeText(planned, adminId, { reserved: true }))).toBeNull();
    expect(seen).toEqual([themeCheckText(planned), ...storyCheckTexts(planned)]);
  });

  it("is not made for a built-in story's own words, but is for any change to them", async () => {
    const seen = wordCheck();
    const copy = { ...builtIn("pinecone-pond"), id: "pond-copy", name: "My pond" };
    const id = await store(copy);
    expect(await saveCustomTheme(adminId, id, fieldsOf(copy))).toMatchObject({ ok: true });
    expect(seen).toEqual([themeCheckText(copy)]);
    seen.length = 0;
    const s = copy.starters![0];
    expect(await saveCustomTheme(adminId, id, fieldsOf(copy), { story: { ...storyBoxes(s), trait: "Calm" } })).toMatchObject({ ok: true });
    // The theme's words are as they were a moment ago (remembered); the story's changed.
    expect(seen).toEqual(storyCheckTexts(await saved(id)));
    expect(seen[0]).toContain("\nCalm\n");
  });

  it("is made for a stored story nobody checked, so its words can't slip through on a save that doesn't touch them", async () => {
    const stored = withStarter({ idea: "The child finds something far too frightening for a picture book in the attic." });
    const id = await store(stored);
    const seen = wordCheck((t) => ({ ok: !t.includes("far too frightening") }));
    expect(await saveCustomTheme(adminId, id, { ...fieldsOf(stored), name: "New name" })).toMatchObject({ ok: false, message: "Please keep it gentle." });
    expect(seen).toHaveLength(2);
    expect((await saved(id)).name).toBe(planned.name);
  });

  it("that fails for a moment saves nothing", async () => {
    const id = await store(planned);
    const idea = "The child draws the moon every night, and one night a whole new idea comes along.";
    wordCheck((t) => (t.includes(idea) ? new Error("fetch failed") : { ok: true }));
    expect(await saveCustomTheme(adminId, id, fieldsOf(planned), { story: { ...storyBoxes(starter), idea } })).toMatchObject({ ok: false, message: COULDNT_CHECK });
    expect(await saved(id)).toEqual(planned);
    expect(await checkThemeText(withStarter({ idea }), adminId)).toEqual({ message: COULDNT_CHECK, couldntCheck: true });
  });
});

describe("saving the story sections", () => {
  it("changes what they have a box for and keeps the rest: the story's id and length, and every section not sent", async () => {
    const saga = { ...builtIn("hearthlight"), id: "saga", name: "Saga" };
    delete saga.houseOrder;
    const before = saga.starters![0];
    const id = await store(saga);
    const story = { title: "the long, slow way home", idea: "A small dog follows a warm light over the hills and back again.", trait: "Patience", whimsy: 2, voice: "quiet-wisdom" };
    expect(await saveCustomTheme(adminId, id, fieldsOf(saga), { story: { ...story, summary: undefined, openingPages: undefined } })).toMatchObject({ ok: true });
    // The title is a heading: no comma, and a capital first. The emptied boxes are off the story.
    expect((await saved(id)).starters).toEqual([{ ...story, id: before.id, length: 24, title: "The long slow way home" }]);
    expect((await saved(id)).familyParts).toEqual(saga.familyParts);
    // One part changed and one emptied; the others stay.
    expect(await saveCustomTheme(adminId, id, fieldsOf(saga), { familyParts: { grownUp: "Carries the lantern and hums.", olderChild: undefined } })).toMatchObject({ ok: true });
    const { olderChild, ...rest } = saga.familyParts!;
    expect(olderChild).toBeTruthy();
    expect((await saved(id)).familyParts).toEqual({ ...rest, grownUp: "Carries the lantern and hums." });
    // The rest of the theme went along unharmed.
    expect(await saved(id)).toMatchObject({ forPets: true, journey: true, supportingCast: saga.supportingCast });
    // With no sections at all, nothing about the story moves.
    const now = await saved(id);
    expect(await saveCustomTheme(adminId, id, fieldsOf(saga))).toMatchObject({ ok: true });
    expect(await saved(id)).toEqual(now);
  });

  it("touches nothing in a theme without exactly one story", async () => {
    const two = { ...builtIn("ocean-deep"), id: "ocean-copy" };
    delete two.hidden;
    const none = { ...mockDraftTheme({ description: "loves rockets" }), id: "rockets" };
    for (const config of [two, none]) {
      const id = await store(ThemeConfigSchema.parse(config));
      const before = await saved(id);
      expect(await saveCustomTheme(adminId, id, fieldsOf(before), { story: storyBoxes(starter), familyParts: { grownUp: "Waits by the door." }, plan })).toMatchObject({ ok: true });
      expect(await saved(id)).toEqual(before);
    }
  });

  it("holds a page plan to one line for each page of the story, and says how many it has and needs", async () => {
    const key = "starters.0.plan.pages";
    const id = await store(planned);
    const send = async (themeId: string, over: Partial<typeof plan>) => {
      const r = await saveCustomTheme(adminId, themeId, fieldsOf(planned), { plan: { ...plan, ...over } });
      return r.ok ? null : { ...r.errors };
    };
    expect(await send(id, { pages: plan.pages.slice(0, 19) })).toEqual({ [key]: "The page plan has 19 lines and this story needs 20, one for each page." });
    expect(await send(id, { pages: [...plan.pages, "One more page."] })).toEqual({ [key]: "The page plan has 21 lines and this story needs 20, one for each page." });
    // Fewer than any story has: still our words, not the schema's.
    expect(await send(id, { pages: ["Just this."] })).toEqual({ [key]: "The page plan has 1 line and this story needs 20, one for each page." });
    // Samples or notes without a plan would be lost: refused, never dropped.
    expect(await send(id, { pages: [] })).toEqual({ [key]: "The page plan has 0 lines and this story needs 20. Add them, or clear the sample pages and notes too." });
    expect((await saved(id)).starters![0].plan).toEqual(plan);
    // A 24-page story needs 24.
    const saga = await store({ ...planned, id: "longer", starters: [{ ...starter, id: "longer", length: 24, plan: undefined }] });
    expect(await send(saga, {})).toEqual({ [key]: "The page plan has 20 lines and this story needs 24, one for each page." });
    expect(await send(saga, { pages: Array.from({ length: 24 }, (_, i) => `The child does thing ${i + 1}.`) })).toBeNull();
    expect((await saved(saga)).starters![0]).toMatchObject({ length: 24, plan: { pages: { length: 24 } } });
    // Nothing in any of its boxes: no plan, and the rest of the story stays.
    expect(await send(id, { pages: [], samples: [], notes: [] })).toBeNull();
    const { plan: gone, ...rest } = starter;
    expect(gone).toBeTruthy();
    expect((await saved(id)).starters).toEqual([rest]);
  });

  it("says in plain words which line is too long, and that a sample needs a page of this story", async () => {
    const id = await store(planned);
    const errorsFor = async (edit: StoryEdit) => {
      const r = await saveCustomTheme(adminId, id, fieldsOf(planned), edit);
      return r.ok ? null : r.errors;
    };
    expect(await errorsFor({ plan: { ...plan, pages: plan.pages.map((l, i) => (i === 6 ? "x".repeat(201) : l)) } })).toEqual({ "starters.0.plan.pages.6": "Page 7 is too long. It can have up to 200 characters." });
    expect(await errorsFor({ plan: { ...plan, notes: ["Fine.", "x".repeat(161)] } })).toEqual({ "starters.0.plan.notes.1": "Line 2 is too long. It can have up to 160 characters." });
    expect(await errorsFor({ plan: { ...plan, notes: ["One.", "Two.", "Three.", "Four.", "Five."] } })).toEqual({ "starters.0.plan.notes": "There are too many here. Please keep it to 4." });
    for (const page of [0, 21, 1.5]) expect(await errorsFor({ plan: { ...plan, samples: [{ page, text: "The moon was round." }] } }), String(page)).toMatchObject({ "starters.0.plan.samples": "Every sample page needs its page number, from 1 to 20." });
    expect(await errorsFor({ story: { ...storyBoxes(starter), title: "A," } })).toEqual({ "starters.0.title": "This is too short. It needs at least 2 characters." });
    expect(await errorsFor({ story: { ...storyBoxes(starter), openingPages: 9 } })).toEqual({ "starters.0.openingPages": "This can be 8 at most." });
    expect(await errorsFor({ familyParts: { grownUp: "Waits." } })).toEqual({ "familyParts.grownUp": "This is too short. It needs at least 10 characters." });
    expect(await saved(id)).toEqual(planned);
  });

  it("is for admins only, refused before the story is read or checked", async () => {
    const parentId = (await makeUser("parent@example.com")).id;
    const id = await store(planned, parentId);
    const seen = wordCheck();
    expect(await isThemeAdmin(parentId)).toBe(false);
    expect(await isThemeAdmin("nobody")).toBe(false);
    expect(await isThemeAdmin(adminId)).toBe(true);
    expect(await saveCustomTheme(parentId, id, fieldsOf(planned), { story: { ...storyBoxes(starter), title: "Taken over" } })).toEqual({ ok: false, message: THEMES_ADMIN_ONLY });
    // Nor may an admin change someone else's.
    expect(await saveCustomTheme(adminId, id, fieldsOf(planned), { story: { ...storyBoxes(starter), title: "Taken over" } })).toMatchObject({ ok: false });
    expect(seen).toEqual([]);
    expect((await db.theme.findUniqueOrThrow({ where: { id } })).config).toEqual(planned);
  });
});

describe("the page plan's box", () => {
  it("takes the numbers off pasted lines, and only the numbers", () => {
    const cases: Array<[string, string]> = [
      ["1. The child wakes up.", "The child wakes up."],
      ["12.The child wakes up.", "The child wakes up."],
      ["3) The child wakes up.", "The child wakes up."],
      ["Page 1: The child wakes up.", "The child wakes up."],
      ["page 20 - The child wakes up.", "The child wakes up."],
      ["Page 4 \u2013 The child wakes up.", "The child wakes up."],
      ["  7:\tThe child wakes up.  ", "The child wakes up."],
      ["12 candles are lit.", "12 candles are lit."],
      ["7:30 in the morning. The child wakes up.", "7:30 in the morning. The child wakes up."],
      ["10-foot waves roll in.", "10-foot waves roll in."],
      ["3... 2... 1... The rocket is off.", "3... 2... 1... The rocket is off."],
      ["Page 3 of the diary is empty.", "Page 3 of the diary is empty."],
      ["1. {Child} waves at {grown-up}.", "{child} waves at {grownup}."],
    ];
    for (const [typed, line] of cases) expect(planLines(typed), typed).toEqual([line]);
    // A number with nothing after it, and an empty line, are no pages.
    expect(planLines("1. One thing.\r\n\r\n2.\r\nPage 3\n4. Another thing.\n5")).toEqual(["One thing.", "Another thing."]);
  });

  it("shows a plan numbered, and reads it back exactly as it was", () => {
    expect(planText(plan).split("\n")[8]).toBe("9. The kitchen window has the back fence in it, and a lot of dark.");
    expect(planLines(planText(plan))).toEqual(plan.pages);
    const counting = ["3... 2... 1... The rocket is off.", "1. Is what the sign says."];
    expect(planLines(planText({ pages: counting, samples: [], notes: [] }))).toEqual(counting);
    expect(planText(undefined)).toBe("");
  });

  it("has a row for every sample a plan may have", () => {
    const samples = (n: number) => ThemeConfigSchema.safeParse(withStarter({ plan: { ...plan, samples: Array.from({ length: n }, () => ({ page: 1, text: "A line." })) } })).success;
    expect([samples(SAMPLE_ROWS), samples(SAMPLE_ROWS + 1)]).toEqual([true, false]);
  });
});
