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
import { checkThemeText, getOwnTheme, isThemeAdmin, saveCustomTheme, storyCheckTexts, THEME_CHANGED, themeCheckText, THEMES_ADMIN_ONLY } from "@/lib/customThemes";
import { FAMILY_PARTS, planLines, planText, SAMPLE_ROWS, type StoryEdit } from "@/lib/storyEdit";
import { approvedPlan } from "@/lib/providers/anthropic/storyPrompts";
import { makeUser, resetDb, sampleChild, sampleOptions } from "./helpers";
import { ownWords } from "@/lib/themeBoxes";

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
/** What an editor opened now is filled from. */
const opened = async (id: string) => (await getOwnTheme(adminId, id))!.hash;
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
    // The one pattern free text has is a question's: it ends in a question mark.
    const asks = s.pattern === "\\?$";
    if (s.type !== "string" || s.enum || (s.pattern && !asks)) return undefined;
    const text = `${path} `.padEnd(s.maxLength!, "a").slice(0, s.maxLength! - (asks ? 1 : 0)) + (asks ? "?" : "");
    all.push(text);
    return text;
  }

  it("are all of them, whole, for the longest story the schema allows, in pieces that each fit in one check", () => {
    // Limits and fields read from the schema itself, so a new text field that isn't checked fails here.
    const p = (z.toJSONSchema(ThemeConfigSchema, { io: "input", unrepresentable: "any" }) as Shape).properties!;
    // Approved words belong to the app's own stories: a copy never has them (asCustomTheme), so nobody types them here.
    delete p.starters.items!.properties!.words;
    const all: string[] = [];
    const starters = fill(p.starters, "S", all) as Array<object>;
    const familyParts = fill(p.familyParts, "Part", all);
    // 8 stories, each with 4 fields, 24 planned pages, 3 samples, 4 notes, 8 times 8 words it must say and 8 hard pages of 3 questions and a way to draw it, and the 5 family parts.
    expect(all).toHaveLength(8 * (4 + 24 + 3 + 4 + 8 * 8 + 8 * (3 + 1)) + 5);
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
    expect((await saved(id)).starters).toEqual([{ ...Object.fromEntries(Object.entries(before).filter(([k]) => k !== "summary" && k !== "openingPages")), ...story, title: "The long slow way home" }]);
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
    expect(await send(id, { pages: plan.pages.slice(0, 19) })).toEqual({ [key]: "This has 19 lines and needs 20, one for each page." });
    expect(await send(id, { pages: [...plan.pages, "One more page."] })).toEqual({ [key]: "This has 21 lines and needs 20, one for each page." });
    // Fewer than any story has: still our words, not the schema's.
    expect(await send(id, { pages: ["Just this."] })).toEqual({ [key]: "This has 1 line and needs 20, one for each page." });
    // Samples or notes without a plan would be lost: refused, never dropped.
    expect(await send(id, { pages: [] })).toEqual({ [key]: "This has 0 lines and needs 20, one for each page. Add them, or empty the sample pages and notes too." });
    expect((await saved(id)).starters![0].plan).toEqual(plan);
    // A 24-page story needs 24.
    const saga = await store({ ...planned, id: "longer", starters: [{ ...starter, id: "longer", length: 24, plan: undefined }] });
    expect(await send(saga, {})).toEqual({ [key]: "This has 20 lines and needs 24, one for each page." });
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
    expect(await errorsFor({ plan: { ...plan, notes: ["One.", "Two.", "Three.", "Four.", "Five."] } })).toEqual({ "starters.0.plan.notes": "This has too many lines. It can have up to 4." });
    for (const page of [0, 21, 1.5]) expect(await errorsFor({ plan: { ...plan, samples: [{ page, text: "The moon was round." }] } }), String(page)).toEqual({ "starters.0.plan.samples.0.page": "This needs its page number, from 1 to 20." });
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

describe("an editor left open while the theme changed", () => {
  const page9 = (line: string) => ({ plan: { ...plan, pages: plan.pages.map((l, i) => (i === 8 ? line : l)) } });

  it("is refused before the word check, and what was saved since stays", async () => {
    const id = await store(planned);
    const old = await opened(id);
    // Page 9 changes in another window.
    const other = await saveCustomTheme(adminId, id, fieldsOf(planned), page9("The kitchen window has a very polite goat in it."), old);
    expect(other).toMatchObject({ ok: true });
    const now = await saved(id);
    const seen = wordCheck();
    // The first window still holds the old page 9, and only the pitch was touched.
    const late = await saveCustomTheme(adminId, id, { ...fieldsOf(planned), pitch: "The child waves at the moon, and one night it waves back." }, { plan }, old);
    expect(late).toEqual({ ok: false, message: THEME_CHANGED, changed: true });
    expect(THEME_CHANGED).toBe("This theme changed after you opened it here, so nothing was saved. Everything you typed is still on this page. Open the theme as it is now, then copy over the words you want to keep.");
    expect(seen).toEqual([]);
    expect(await saved(id)).toEqual(now);
    // A refusal comes before what is wrong with the boxes: those are the old theme's.
    expect(await saveCustomTheme(adminId, id, { ...fieldsOf(planned), pitch: "" }, {}, old)).toEqual({ ok: false, message: THEME_CHANGED, changed: true });
  });

  it("goes on saving in the window that saved last: each save says what the next one starts from", async () => {
    const id = await store(planned);
    const first = await saveCustomTheme(adminId, id, fieldsOf(planned), page9("One."), await opened(id));
    if (!first.ok) throw new Error(first.message);
    expect(first.hash).toBe(await opened(id));
    expect(await saveCustomTheme(adminId, id, fieldsOf(planned), page9("Two."), first.hash)).toMatchObject({ ok: true });
    expect((await saved(id)).starters![0].plan!.pages[8]).toBe("Two.");
  });

  it("is refused too when the theme changes while its words are being checked", async () => {
    const id = await store(planned);
    const from = await opened(id);
    const theirs = { ...planned, name: "Saved in between" };
    wordCheck(() => ({ ok: true }));
    let done = false;
    resetProviders({
      moderation: {
        name: "anthropic",
        async check() {
          if (!done) await db.theme.update({ where: { id }, data: { name: theirs.name, config: theirs as unknown as Prisma.InputJsonValue } });
          done = true;
          return { ok: true, categories: [] };
        },
      },
    });
    // The save may be the first thing in the same millisecond as the theme was made.
    await new Promise((r) => setTimeout(r, 5));
    expect(await saveCustomTheme(adminId, id, { ...fieldsOf(planned), name: "Mine" }, {}, from)).toEqual({ ok: false, message: THEME_CHANGED, changed: true });
    expect(done).toBe(true);
    expect(await saved(id)).toEqual(theirs);
  });

  it("is not told off for its own save that finished late: the same words again are already saved", async () => {
    const id = await store(planned);
    const from = await opened(id);
    const mine = { ...fieldsOf(planned), name: "Rocket Hill" };
    expect(await saveCustomTheme(adminId, id, mine, {}, from)).toMatchObject({ ok: true });
    const seen = wordCheck();
    expect(await saveCustomTheme(adminId, id, mine, {}, from)).toMatchObject({ ok: true, hash: await opened(id) });
    expect(seen).toEqual([]);
  });
});

describe("the outline page's stand-in names", () => {
  const withPage6 = (line: string) => ({ ...plan, pages: plan.pages.map((l, i) => (i === 5 ? line : l)) });

  it("copied into the editor go back to the child and a grown-up, everywhere in the story, and the admin is told", async () => {
    const id = await store(planned);
    const r = await saveCustomTheme(
      adminId,
      id,
      { ...fieldsOf(planned), pitch: "Theo waves at the moon every night.", contentRules: ["Only Mama uses the oven."] },
      {
        story: { ...storyBoxes(starter), idea: "Every night Theo tells the moon about the day, and Mama listens from the door." },
        familyParts: { grownUp: "Mama holds the curtain open for Theo." },
        plan: { pages: withPage6("Theo plays the note, and Theo's lantern winks at Mama.").pages, samples: [{ page: 2, text: "Theo laughed. Mama laughed too." }], notes: ['Secret until page 16: Theo never says it. Keep word for word: "Good night, Theo," says Mama.'] },
      },
    );
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/^Theme saved\. .+ We turned Theo back into "the child" and Mama back into "a grown-up"\. Those names are only for the outline page: each book uses the real ones\.$/) });
    const now = await saved(id);
    expect(now.pitch).toBe("The child waves at the moon every night.");
    expect(now.contentRules).toEqual(["Only a grown-up uses the oven."]);
    expect(now.familyParts!.grownUp).toBe("A grown-up holds the curtain open for the child.");
    const s = now.starters![0];
    expect(s.idea).toBe("Every night the child tells the moon about the day, and a grown-up listens from the door.");
    expect(s.plan!.pages[5]).toBe("The child plays the note, and the child's lantern winks at a grown-up.");
    expect(s.plan!.samples).toEqual([{ page: 2, text: "{child} laughed. {grownup} laughed too." }]);
    // Words to keep word for word are words of the book, so they take the name the book will have.
    expect(s.plan!.notes).toEqual(['Secret until page 16: The child never says it. Keep word for word: "Good night, {child}," says a grown-up.']);
    // What the writer of another child's book is told.
    const told = approvedPlan({ child: { ...sampleChild, nickname: null, firstName: "Emma" }, cast: [], theme: now, options: { ...sampleOptions, length: 20, starterId: s.id } } as unknown as Parameters<typeof approvedPlan>[0], "write");
    expect(told).toContain("Page 6: The child plays the note");
    expect(told).toContain("Page 2: Emma laughed. A grown-up laughed too.");
    expect(told).toContain('"Good night, Emma,"');
    expect(told).not.toMatch(/Theo|Mama/);
  });

  it("are named one at a time when only one was there, and a save without them says nothing about it", async () => {
    const id = await store(planned);
    const say = async (line: string) => {
      const r = await saveCustomTheme(adminId, id, fieldsOf(planned), { plan: withPage6(line) });
      return r.message.replace(/^Theme saved\. .+ story list\./, "");
    };
    expect(await say("Theo finds a red hat behind the gate.")).toBe(' We turned Theo back into "the child". That name is only for the outline page: each book uses the real one.');
    expect(await say("The hat is Mama's.")).toBe(' We turned Mama back into "a grown-up". That name is only for the outline page: each book uses the real one.');
    expect(await say("The child finds a red hat. Theodore the cat looks on.")).toBe("");
  });

  it("stay when the story has a character of that name", async () => {
    const mouse = { name: "Theo", role: "A mouse with plans", look: "Small and gray, in a yellow scarf" };
    const duck = { name: "Mama Duck", role: "Leads the way", look: "White, with orange feet" };
    const id = await store(planned);
    const line = "Theo and Mama Duck cross the yard, and the child waits.";
    const r = await saveCustomTheme(adminId, id, { ...fieldsOf(planned), supportingCast: [mouse, duck] }, { plan: withPage6(line) });
    expect(r).toMatchObject({ ok: true });
    expect(r.message).not.toMatch(/turned/);
    expect((await saved(id)).starters![0].plan!.pages[5]).toBe(line);
    expect((await saved(id)).supportingCast).toEqual([mouse, duck]);
    // Only the name that is a character's: the other one still goes back.
    const mama = await saveCustomTheme(adminId, id, { ...fieldsOf(planned), supportingCast: [mouse] }, { plan: withPage6("Theo squeaks at Mama.") });
    expect(mama.message).toContain('We turned Mama back into "a grown-up".');
    expect((await saved(id)).starters![0].plan!.pages[5]).toBe("Theo squeaks at a grown-up.");
  });

  it("leave the theme's own name too when it is the story's title", async () => {
    const lantern = "Theo and the Lantern";
    const theme = ThemeConfigSchema.parse({ ...planned, name: lantern, starters: [{ ...planned.starters![0], title: lantern }] });
    const { config } = ownWords(theme);
    expect([config.name, config.starters![0].title]).toEqual(["The child and the Lantern", "The child and the Lantern"]);
    expect(ownWords({ ...theme, name: "Test copy for Theo" }).config.name).toBe("Test copy for Theo");
  });

  it("stay in a name the admin gave the theme, which Before parents see it then asks about", async () => {
    const id = await store(planned);
    const r = await saveCustomTheme(adminId, id, { ...fieldsOf(planned), name: "Test copy for Theo" });
    expect(r).toMatchObject({ ok: true, message: expect.not.stringContaining("turned") });
    expect((await saved(id)).name).toBe("Test copy for Theo");
  });

  it("are left alone in a theme that never had an outline page: one without exactly one story", async () => {
    const own = { ...mockDraftTheme({ description: "loves rockets" }), id: "rockets", pitch: "Theo flies to the stars with a robot." };
    const id = await store(ThemeConfigSchema.parse(own));
    expect(await saveCustomTheme(adminId, id, fieldsOf(await saved(id)))).toMatchObject({ ok: true });
    expect((await saved(id)).pitch).toBe(own.pitch);
  });

  it("that make a line too long once they are turned back are said to be the reason", async () => {
    const id = await store(planned);
    const line = `Theo ${"x".repeat(193)}.`;
    expect(line).toHaveLength(199);
    const r = await saveCustomTheme(adminId, id, fieldsOf(planned), { plan: withPage6(line) });
    expect(r).toMatchObject({ ok: false, errors: { "starters.0.plan.pages.5": 'Page 6 is too long, because Theo is saved as "the child". It can have up to 200 characters.' } });
    expect(await saved(id)).toEqual(planned);
  });

  it("aside, only {child} and {grownup} can be in braces: any other is refused on its own box", async () => {
    const id = await store(planned);
    const seen = wordCheck();
    const say = "has curly brackets that no book can fill in. Only {child} and {grownup} work.";
    const r = await saveCustomTheme(adminId, id, fieldsOf(planned), {
      story: { ...storyBoxes(starter), summary: "Your {star} waves at the moon." },
      plan: { ...withPage6("The child and {friend} wave."), samples: [{ page: 20, text: "Good night, {child." }] },
    });
    expect(r).toMatchObject({ ok: false, message: `Story summary: it ${say} 2 more boxes are outlined too. Nothing was saved yet.` });
    expect(r.ok ? null : r.errors).toEqual({ "starters.0.summary": `This ${say}`, "starters.0.plan.pages.5": `Page 6 ${say}`, "starters.0.plan.samples.0.text": `Page 20 ${say}` });
    expect(seen).toEqual([]);
    // The two that work do, however they are typed.
    expect(await saveCustomTheme(adminId, id, fieldsOf(planned), { story: { ...storyBoxes(starter), idea: "{Child} waves at the moon, and {Grown-up} waves too." } })).toMatchObject({ ok: true });
    expect((await saved(id)).starters![0].idea).toBe("{child} waves at the moon, and {grownup} waves too.");
  });
});

describe("a word that can't be in a book", () => {
  it("is named, with its section and line, before anything is paid", async () => {
    const id = await store(planned);
    const seen = wordCheck();
    const say = 'StoryStar never uses the word "knife" in a book. Say it another way.';
    const r = await saveCustomTheme(adminId, id, { ...fieldsOf(planned), contentRules: ["Gentle all the way.", "Only a grown-up uses a knife."] }, { plan: { ...plan, pages: plan.pages.map((l, i) => (i === 7 ? "The child levels it with a knife." : l)) } });
    expect(r).toEqual({
      ok: false,
      message: `Page plan, page 8: ${say} 1 more box is outlined too. Nothing was saved yet.`,
      errors: { "starters.0.plan.pages.7": `Page 8: ${say}`, "contentRules.1": `Line 2: ${say}` },
    });
    expect(seen).toEqual([]);
    expect(await saved(id)).toEqual(planned);
  });

  it("is named with the words that matched when it is a protected name, whoever's name it is", async () => {
    const say = async (config: ThemeConfig) => (await checkThemeText(config, adminId))?.message;
    const samples = [{ page: 20, text: "A big bird lands on the fence." }];
    expect(await say(withStarter({ plan: { ...plan, samples } }))).toMatch(/^Sample pages, page 20: The words "Big Bird" are also a trademarked name \(Sesame Street\), so no book can use them\. Say it another way\.$/);
    expect(await say({ ...planned, supportingCast: [{ name: "Pip", role: "friend", look: "yellow, like Pikachu" }] })).toMatch(/^Supporting cast, Pip's look: The words "Pikachu" are/);
    expect(await say({ ...planned, familyParts: { ...planned.familyParts, olderChild: "Hums the flash of lightning song from The Flash." } })).toMatch(/^Family parts, an older child: The words "/);
    expect(await say({ ...planned, setting: "A house where Pikachu lives." })).toMatch(/^Setting: The words "Pikachu"/);
  });

  it("is looked for in every text the paid check reads, and in no built-in story by mistake", async () => {
    wordCheck();
    for (const t of files) expect(await checkThemeText(t), t.id).toBeNull();
    // A name in two halves, one box after the other, is still caught, without a box to blame.
    const halves = { ...planned, supportingCast: [{ name: "Pip", role: "Best friend of Paw", look: "Patrol hat and a red scarf" }] };
    expect((await checkThemeText(halves, adminId))?.message).toMatch(/^The words "Paw Patrol" are/);
  });
});

describe("a save that is refused", () => {
  const refusal = async (raw: object, edit: StoryEdit = {}) => {
    const r = await saveCustomTheme(adminId, await store({ ...planned, id: `t${await db.theme.count()}` }), { ...fieldsOf(planned), ...raw }, edit);
    if (r.ok) throw new Error("saved");
    return r;
  };

  it("says what the first problem on the page is, and in which section", async () => {
    const still = " Nothing was saved yet.";
    const cases: Array<[object, StoryEdit, string]> = [
      [{}, { plan: { ...plan, pages: plan.pages.slice(0, 19) } }, "Page plan: it has 19 lines and needs 20, one for each page."],
      [{ genre: "a" }, {}, "Genre: it is too short. It needs at least 2 characters."],
      [{ artDirection: { ...planned.artDirection, mood: "" } }, {}, "Mood: it can't be empty."],
      [{ ageRange: [7, 3] }, {}, "Ages: it needs the younger age first."],
      [{ ageRange: [0, 5] }, {}, "Ages: it must be at least 1."],
      [{}, { familyParts: { youngerChild: "Hums." } }, "Family parts, a younger child: it is too short. It needs at least 10 characters."],
      [{ supportingCast: [{ name: "Pip", role: "friend", look: "" }] }, {}, "Supporting cast, Pip's look: it can't be empty."],
      [{ supportingCast: [{ name: "", role: "lantern keeper", look: "tall" }] }, {}, 'Supporting cast, the name of the character with the role "lantern keeper": it can\'t be empty.'],
      [{ storyBeats: ["morning", "x", "noon", "night"] }, {}, "Story beats, line 2: it is too short. It needs at least 2 characters."],
      [{ storyBeats: ["morning"] }, {}, "Story beats: it has too few lines. It needs at least 4."],
      [{ artDirection: { ...planned.artDirection, defaultStyle: "neon" } }, {}, "Default art style: it isn't something we can use. Please choose it again."],
    ];
    for (const [raw, edit, message] of cases) expect((await refusal(raw, edit)).message).toBe(message + still);
    // In the order of the page, not of the checks, and how many more there are to look for.
    const many = await refusal({ genre: "a", supportingCast: [{ name: "Pip", role: "", look: "" }] }, { plan: { ...plan, pages: plan.pages.slice(0, 19) } });
    expect(many.message).toBe(`Genre: it is too short. It needs at least 2 characters. 3 more boxes are outlined too.${still}`);
    expect(many.errors).toEqual({
      genre: "This is too short. It needs at least 2 characters.",
      "starters.0.plan.pages": "This has 19 lines and needs 20, one for each page.",
      "supportingCast.0.role": "Pip's role can't be empty.",
      "supportingCast.0.look": "Pip's look can't be empty.",
    });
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
