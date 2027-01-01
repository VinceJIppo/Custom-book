import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { Prisma, type GenerationJob } from "@prisma/client";
import { createAndStartBook, retryBook } from "@/lib/books/service";
import { dropOutfitDrawings } from "@/lib/books/outfitDrawings";
import { restoreVersion } from "@/lib/books/pages";
import { MAX_MADE_UP, MAX_OUTFITS, MAX_PLACES, dressedBible, madeUpIn, outfitIn, outfitOn, referencesOf, wantedReferences } from "@/lib/books/references";
import { plateOf, sceneSet } from "@/lib/books/set";
import { createChild, createGrownUp, deleteChildEverything } from "@/lib/children/service";
import { deleteCharacterSheet } from "@/lib/characters/service";
import { resetConfigCache } from "@/lib/config";
import { MAX_PAGE_REFERENCES } from "@/lib/cost/pictures";
import { db } from "@/lib/db";
import { editHandler, illustrateHandler } from "@/lib/jobs/handlers/illustrate";
import { setGaveUp, setHandler } from "@/lib/jobs/handlers/set";
import { drainQueue } from "@/lib/jobs/runner";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { buildCharacterSheetPrompt, buildEditPrompt, buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { editImages, referenceImages, sheetImages, type CharacterSheetRequest, type EditRequest, type IllustrationRequest } from "@/lib/providers/image/types";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import { PermanentProviderError, ProviderAuthError, type ImageData } from "@/lib/providers/types";
import type { PageCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import { SetSheetSchema, type CharacterBible, type Scene, type SetSheet } from "@/lib/schemas/story";
import { toReference } from "@/lib/images/process";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

const PAJAMAS = "wears blue pajamas with white stars, barefoot";
const RAINCOAT = "wears his usual outfit from the character sheet plus a yellow raincoat and red boots";
const USUAL = "wears his usual outfit from the character sheet";
const step = (page: number, value: string) => ({ page, spot: "", facing: "" as const, value, because: "" });
const scene = (over: Partial<Scene> = {}): Scene => ({ action: "Teddy looks out", characters: ["Teddy"], setting: "a wet morning", mood: "calm", framing: "wide", mustShow: [], continuity: "", ...over });

/** A kitchen and a lane, pajamas and a raincoat, and a conductor the story made up. */
const rainySet = (): SetSheet =>
  SetSheetSchema.parse({
    world: "wet green hills under a soft grey sky",
    places: [
      { id: "kitchen", name: "the kitchen", indoor: true, layout: "a small yellow kitchen with a round table by the window" },
      { id: "lane", name: "the lane", indoor: false, layout: "a stony lane between two hedges" },
      { id: "shed", name: "the shed", indoor: true, layout: "a dark little shed with one lamp" },
    ],
    props: [],
    platePlace: "lane",
    states: [
      { subject: "Teddy", aspect: "wears", steps: [step(1, PAJAMAS), step(5, RAINCOAT), step(10, USUAL), step(11, PAJAMAS)] },
      { subject: "the sky", aspect: "sky", steps: [step(1, "soft grey morning light")] },
    ],
  });
const placeOn = (n: number) => (n <= 4 || n >= 11 ? "kitchen" : n === 9 ? "shed" : "lane");
const whoOn = (n: number) => (n >= 5 && n <= 8 ? ["Teddy", "Mr. Hale"] : ["Teddy"]);

class RainyStory extends MockStoryProvider {
  override async generateOutline(...args: Parameters<MockStoryProvider["generateOutline"]>) {
    const r = await super.generateOutline(...args);
    r.value.characters = [{ name: "Mr. Hale", species: "a tall old train conductor", look: "a grey mustache, a round navy cap and a navy coat with two rows of brass buttons" }];
    return r;
  }
  override async generatePages(...args: Parameters<MockStoryProvider["generatePages"]>) {
    const r = await super.generatePages(...args);
    r.value.set = rainySet();
    for (const p of r.value.pages) p.scene = scene({ action: `Teddy is at ${placeOn(p.pageNumber)}`, characters: whoOn(p.pageNumber), place: placeOn(p.pageNumber) });
    return r;
  }
}

describe("what a book wants drawn before its pages", () => {
  it("reads the clothes out of a plan, and nothing when they are the ones on the character's own drawing", () => {
    expect(outfitIn(PAJAMAS)).toBe("blue pajamas with white stars, barefoot");
    expect(outfitIn(RAINCOAT)).toBe("the same clothes as in the attached character drawing plus a yellow raincoat and red boots");
    for (const same of [USUAL, "wears her usual outfit from the character sheet.", "wears their usual outfit", "wears the usual clothes from the sheet, no coat", "wears his usual outfit from the character sheet, without a helmet", "wears the outfit on the character sheet again", "", "wears his usual outfit from the character sheet, raincoat off now", "wears their usual outfit from the character sheet, the helmet hung up by the door"])
      expect(outfitIn(same), same).toBe("");
    // What is left out ends where something is added.
    expect(outfitIn("wears her usual outfit from the character sheet, no coat but a red scarf")).toContain("a red scarf");
    for (const kept of ["an off-white dress", "an off white dress", "cut-off jean shorts and a yellow t-shirt", "blue pajamas with white stars and one sock off"]) expect(outfitIn(`wears ${kept}`)).toBe(kept);
    expect(outfitIn("wears their usual outfit from the character sheet plus a yellow raincoat with the hood off")).toContain("a yellow raincoat with the hood off");
    for (const off of ["with the raincoat off", "red boots off", "and the helmet now off and hung up", ", raincoat taken off and folded on the chair", ", helmet off and under his arm", ", boots off and by the door", "with the coat off and in his hands", "with the boots off and in the front hall", ", helmet off and in his left hand", ", hat off and in Mom's hand", ", coat off and in the hall by the boots", ", raincoat off and in the cubby", ", mittens off and in his coat pocket", ", boots off and in the coat closet"]) expect(outfitIn(`wears their usual outfit from the character sheet ${off}`), off).toBe("");
    const bible = { hair: "brown", signatureOutfit: "a green t-shirt and jeans." } as CharacterBible;
    // What they changed into after taking something off is still an outfit.
    for (const into of ["with the boots off and in slippers", "with the shoes off and in striped socks", "with the coat off and now in a red sweater", "with the pajamas off and in his warm wool socks"]) expect(outfitIn(`wears their usual outfit from the character sheet ${into}`), into).toContain(into.split(" in ")[1]);
    expect(dressedBible(bible, outfitIn(RAINCOAT))!.signatureOutfit).toBe("a green t-shirt and jeans plus a yellow raincoat and red boots");
    expect(dressedBible(bible, outfitIn(PAJAMAS))!.signatureOutfit).toBe("blue pajamas with white stars, barefoot");
    // Shoes on their own drawing and none on these pages: the words say which one is right.
    const shod = { ...bible, signatureOutfit: "a green t-shirt, jeans and red sneakers" };
    expect(dressedBible(shod, outfitIn("wears their usual outfit from the character sheet, barefoot"))!.signatureOutfit).toBe("a green t-shirt, jeans and red sneakers, barefoot (in place of the shoes named first)");
    expect(dressedBible(shod, outfitIn("wears their usual outfit from the character sheet plus a red scarf"))!.signatureOutfit).toBe("a green t-shirt, jeans and red sneakers plus a red scarf");
    expect(dressedBible(null, outfitIn(PAJAMAS))).toBeNull();
  });

  const ctx = (over: Record<string, unknown> = {}) =>
    ({
      child: { id: "c", firstName: "Theodore", nickname: "Teddy", pronouns: "he", age: 5, friends: [] },
      cast: [
        { id: "mom", kind: "grownup", name: "Ann", relationship: "Mom", pronouns: "she" },
        { id: "dog", kind: "pet", name: "Rex", species: "beagle", pronouns: "he" },
      ],
      theme: {},
      options: {},
      ...over,
    }) as unknown as StoryContext;
  const plan = (...lines: string[]) => ({ lines, away: [], changed: [] }) as unknown as NonNullable<Scene["plan"]>;
  const page = (n: number, over: Partial<Scene>) => ({ page: n, text: "", scene: scene(over) });
  const drawings = new Map([["hero", "sheet-teddy"], ["mom", "sheet-mom"], ["dog", "sheet-rex"]]);
  const wanted = (pages: Array<ReturnType<typeof page>>, o: Partial<Parameters<typeof wantedReferences>[0]> = {}) => wantedReferences({ ctx: ctx(), set: rainySet(), guide: [], pages, drawings, room: () => 1, ...o });

  it("places: the main one always, then each that two or more pages happen in, rooms too", () => {
    const at = (...places: string[]) => wanted(places.map((place, i) => page(i + 1, { place }))).places.map((p) => p.id);
    expect(at("kitchen", "kitchen", "kitchen", "lane", "shed")).toEqual(["lane", "kitchen"]);
    expect(at("kitchen", "shed")).toEqual(["lane"]);
    expect(at("shed", "shed", "kitchen", "kitchen", "kitchen", "lane", "lane")).toEqual(["lane", "kitchen", "shed"]);
    // A story that is all indoors has no main place.
    const indoors = { ...rainySet(), platePlace: "" };
    expect(wanted([page(1, { place: "kitchen" }), page(2, { place: "kitchen" })], { set: indoors }).places.map((p) => p.id)).toEqual(["kitchen"]);
    expect(MAX_PLACES).toBe(4);
  });

  it("outfits: only what someone with an approved drawing wears on two or more pages, never a pet's or a newborn's", () => {
    const set = rainySet();
    set.states.push(
      { subject: "Mom", aspect: "wears", steps: [step(1, "wears a red apron over a grey dress")] },
      { subject: "Rex", aspect: "wears", steps: [step(1, "wears a blue bandana")] },
      { subject: "Mr. Hale", aspect: "wears", steps: [step(1, "wears a navy coat")] },
    );
    const pages = [1, 2, 3].map((n) => page(n, { plan: plan(`Teddy: ${n < 3 ? PAJAMAS : RAINCOAT}.`, "Mom: at the table; wears a red apron over a grey dress.", "Rex: wears a blue bandana.", "Mr. Hale: wears a navy coat.") }));
    const out = wanted(pages, { set }).outfits;
    expect(out).toEqual([
      { who: "mom", subject: "Mom", value: "wears a red apron over a grey dress", outfit: "a red apron over a grey dress", from: "sheet-mom" },
      { who: "hero", subject: "Teddy", value: PAJAMAS, outfit: "blue pajamas with white stars, barefoot", from: "sheet-teddy" },
    ]);
    expect(wanted(pages, { set, drawings: new Map([["mom", "sheet-mom"]]) }).outfits.map((o) => o.who)).toEqual(["mom"]);
    expect(wanted(pages, { set, ctx: ctx({ child: { ...ctx().child, newborn: true } }) }).outfits.map((o) => o.who)).toEqual(["mom"]);
    // No more than the limit, the most worn first.
    const many = rainySet();
    many.states = [{ subject: "Teddy", aspect: "wears", steps: Array.from({ length: 10 }, (_, i) => step(i + 1, `wears coat number ${String.fromCharCode(97 + i)}`)) }];
    const worn = Array.from({ length: 20 }, (_, i) => page(i + 1, { plan: plan(`Teddy: wears coat number ${String.fromCharCode(97 + Math.floor(i / 2))}.`) }));
    expect(wanted(worn, { set: many }).outfits).toHaveLength(MAX_OUTFITS);
  });

  it("outfits: someone whose name is only part of another's isn't taken for them", () => {
    const set = rainySet();
    set.states = [
      { subject: "Teddy's toy bear", aspect: "wears", steps: [step(1, "wears a blue bow tie")] },
      { subject: "Teddy Rumble", aspect: "wears", steps: [step(1, "wears a tall hat")] },
      { subject: "Ann (Mom)", aspect: "wears", steps: [step(1, "wears a long red coat")] },
    ];
    const pages = [1, 2].map((n) => page(n, { plan: plan("Teddy's toy bear: wears a blue bow tie.", "Teddy Rumble: wears a tall hat.", "Ann (Mom): wears a long red coat.") }));
    expect(wanted(pages, { set }).outfits.map((o) => [o.who, o.subject])).toEqual([["mom", "Ann (Mom)"]]);

    // A boy and his dad are both Sam: the note in brackets says which, and never the wrong one.
    const sams = ctx({ child: { ...ctx().child, firstName: "Sam", nickname: undefined }, cast: [{ id: "dad", kind: "grownup", name: "Sam", relationship: "Dad", pronouns: "he" }] });
    const both = new Map([["hero", "sheet-sam"], ["dad", "sheet-dad"]]);
    const whose = (subject: string) => {
      const states = rainySet();
      states.states = [{ subject, aspect: "wears", steps: [step(1, "wears a long red coat")] }];
      return wanted([1, 2].map((n) => page(n, { plan: plan(`${subject}: wears a long red coat.`) })), { set: states, ctx: sams, drawings: both }).outfits.map((o) => o.who);
    };
    expect(whose("Sam (Dad)")).toEqual(["dad"]);
    expect(whose("Sam (Daddy, a real person)")).toEqual(["dad"]);
    expect(whose("Sam (the hero)")).toEqual(["hero"]);
    expect(whose("Sam")).toEqual(["hero"]);
    expect(whose("Dad")).toEqual(["dad"]);
    expect(whose("Sam (with the lantern)")).toEqual([]);
    // The same when Dad is saved with his full name.
    sams.cast![0].name = "Sam Hale";
    expect(whose("Sam (Dad)")).toEqual(["dad"]);
    expect(whose("Sam (with the lantern)")).toEqual(["hero"]);
  });

  it("made-up characters: a grandparent by what the grandkids call them is real, and a grown-up with no face is never drawn", () => {
    const people = [
      { id: "pop", kind: "grownup", name: "Walter", relationship: "Pop", pronouns: "he" },
      { id: "ma", kind: "grownup", name: "Linda", relationship: "Mom's mom", pronouns: "she" },
      { id: "gg", kind: "grownup", name: "Gigi", relationship: "Gigi", pronouns: "she" },
      { id: "gm", kind: "grownup", name: "Karen Smith", relationship: "Godmother (Mom's friend)", pronouns: "she" },
    ];
    const looks: Record<string, string> = { "The voice": "a tall shape; the face is never shown", "The neighbor": "only a hand in a blue sleeve", Bolt: "a tin robot with only one arm" };
    const names = ["Pop", "Godmother", "Karen", "Pop Tortoise", "Mama Goose", "a grown-up", "Grown-up's hands", "Grown-up hands", "The voice", "The neighbor", "Bramble", "Bolt", "Grandma", "Pop Pop", "Grandma Gigi", "Grandma Goose"];
    const guide = names.map((name) => ({ name, species: name === "The neighbor" ? "a grown-up" : "someone", look: looks[name] ?? "blue" }));
    const pages = [1, 2].map((n) => page(n, { characters: names }));
    const of = (...only: string[]) => wanted(pages, { ctx: ctx({ cast: people }), guide: guide.filter((c) => only.includes(c.name)) }).people.map((c) => c.name);
    expect(of("Pop", "Godmother", "Karen")).toEqual([]);
    expect(of("Grandma", "Pop Pop", "Grandma Gigi")).toEqual([]);
    expect(of("Pop Tortoise", "Grandma Goose")).toEqual(["Pop Tortoise", "Grandma Goose"]);
    expect(of("a grown-up", "Grown-up's hands", "Grown-up hands", "The voice", "The neighbor")).toEqual([]);
    expect(of("Mama Goose", "Bramble", "Bolt")).toEqual(["Mama Goose", "Bramble", "Bolt"]);
  });

  it("made-up characters in a picture: a note in brackets names nobody, and only they themselves can be away", () => {
    const all = ["Pip", "Mother Duck", "Old Willa"];
    const here = (characters: string[], away: string[] = []) => madeUpIn(all, scene({ characters, plan: { lines: [], away, changed: [] } }), all);
    expect(here(["Pip (a small yellow duck)"])).toEqual(["Pip"]);
    expect(here(["Old Willa"], ["Old Willa's lantern (left at home)"])).toEqual(["Old Willa"]);
    expect(here(["Old Willa", "Pip"], ["Old Willa"])).toEqual(["Pip"]);
  });

  it("made-up characters: the ones on two or more pages with room for a drawing, never the star, the family or their pet", () => {
    const guide = ["Teddy", "Mom", "Rex", "Mr. Hale", "Pip", "Old Willa", "Gus", "Nan"].map((name) => ({ name, species: "someone", look: "blue" }));
    const pages = [page(1, { characters: ["Teddy", "Mr. Hale", "Pip"] }), page(2, { characters: ["Teddy", "Mr. Hale", "Rex", "Mom"] }), page(3, { characters: ["Pip (a small red fox)", "Mr. Hale"] }), page(4, { characters: ["Old Willa"] })];
    expect(wanted(pages, { guide }).people.map((c) => c.name)).toEqual(["Mr. Hale", "Pip"]);
    // A page with no room for another drawn person doesn't count.
    expect(wanted(pages, { guide, room: (p) => (p.page === 3 ? 0 : 1) }).people.map((c) => c.name)).toEqual(["Mr. Hale"]);
    const all = [1, 2].map((n) => page(n, { characters: ["Mr. Hale", "Pip", "Old Willa", "Gus", "Nan"] }));
    expect(wanted(all, { guide }).people).toHaveLength(MAX_MADE_UP);
    // Someone the plan keeps out of the picture isn't in it, and whoever the action names comes first.
    const busy = scene({ action: "Pip waves", characters: ["Mr. Hale", "Pip", "Gus"], plan: { lines: [], away: ["Gus (gone home)"], changed: [] } });
    expect(madeUpIn(["Mr. Hale", "Pip", "Gus"], busy, guide.map((c) => c.name))).toEqual(["Pip", "Mr. Hale"]);
  });

  it("an outfit is used only while the page's plan has exactly those clothes, from the drawing they have now", () => {
    const refs = { places: [], people: [], skipped: [], outfits: [{ who: "hero", subject: "Teddy", value: PAJAMAS, outfit: "blue pajamas", from: "sheet-1", key: "k", usd: 0.05 }] };
    const set = rainySet();
    expect(outfitOn(refs, set, plan(`Teddy: in the kitchen; ${PAJAMAS}; holds a cup.`), "hero", "sheet-1")?.key).toBe("k");
    expect(outfitOn(refs, set, plan(`Teddy: ${RAINCOAT}.`), "hero", "sheet-1")).toBeUndefined();
    expect(outfitOn(refs, set, plan(`Teddy: ${PAJAMAS}.`), "hero", "sheet-2")).toBeUndefined();
    expect(outfitOn(refs, set, undefined, "hero", "sheet-1")).toBeUndefined();
    // "Usual outfit plus a raincoat" is never taken for the usual outfit.
    const usual = { ...refs, outfits: [{ ...refs.outfits[0], value: USUAL }] };
    expect(outfitOn(usual, set, plan(`Teddy: ${RAINCOAT}.`), "hero", "sheet-1")).toBeUndefined();
  });

  it("a made-up character's drawing is asked for from the book's own words, whatever kind of being it is", () => {
    const p = buildCharacterSheetPrompt({ subject: "character", description: "a small red fox: a white tail tip and a green scarf.", style: "crayon", variant: 0, hasPhotos: false });
    expect(p).toContain("Draw an original character who is made up, exactly as described: a small red fox: a white tail tip and a green scarf. Follow every detail");
    expect(p).toContain("three times side by side");
    expect(p).not.toMatch(/real child|grown-up|photo/);
  });
});

describe("the drawings every page copies, made once before the pages", () => {
  const image = async (r: number, w = 96, h = 64): Promise<ImageData> => ({ data: await sharp({ create: { width: w, height: h, channels: 3, background: { r, g: 120, b: 90 } } }).png().toBuffer(), mimeType: "image/png", width: w, height: h });
  let n = 0;
  class Images extends MockImageProvider {
    pages: IllustrationRequest[] = [];
    sheets: CharacterSheetRequest[] = [];
    edits: EditRequest[] = [];
    /** Throws for these drawings: what a request is about, and the error. */
    fail: (what: string) => Error | null = () => null;
    private made = async (what: string) => {
      const err = this.fail(what);
      if (err) throw err;
      return { value: await image((n += 7) % 255), usage: { provider: "mock", costUsd: 0.04, imageCalls: 1 } };
    };
    override async generateIllustration(req: IllustrationRequest) {
      this.pages.push(req);
      return this.made(req.kind === "set" ? `place ${req.set?.place?.name}` : req.label);
    }
    override async generateCharacterSheet(req: CharacterSheetRequest) {
      this.sheets.push(req);
      const r = await this.made(req.subject === "character" ? "made up" : `outfit ${req.outfit}`);
      return { ...r, value: [r.value] };
    }
    override async editIllustration(req: EditRequest) {
      this.edits.push(req);
      return this.made("edit");
    }
  }
  let images: Images;
  let checks: PageCheckInput[];
  let wrong: (input: PageCheckInput) => boolean;
  let bookId: string;
  let sheetId: string;
  let teddy: Buffer;
  const setEnv = (vars: Record<string, string>) => {
    Object.assign(process.env, vars);
    resetConfigCache();
  };

  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    const userId = (await makeUser()).id;
    const child = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const key = `users/${userId}/children/${child.id}/sheets/teddy.png`;
    teddy = (await image(3)).data;
    await getStorage().put(key, teddy, "image/png");
    sheetId = (
      await db.characterSheet.create({
        data: { childId: child.id, style: "crayon", status: "approved", imageKeys: [key], selectedIndex: 0, approvedAt: new Date(), bibleStatus: "ready", bible: { hair: "brown curls", eyes: "brown", skinTone: "warm", faceShape: "round", glasses: "none", freckles: "none", signatureOutfit: "a green t-shirt and jeans", otherDetails: "" } as unknown as Prisma.InputJsonValue },
      })
    ).id;
    images = new Images();
    checks = [];
    wrong = () => false;
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      checkPhoto: async () => ({ value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } }),
      checkPage: async (input) => {
        checks.push(input);
        const bad = wrong(input);
        return { value: { likeness: input.sheet ? { score: bad ? 0.2 : 1, issues: bad ? ["the hair is blond"] : [] } : null, story: { score: bad ? 0.2 : 1, missing: [] }, ok: !bad }, usage: { provider: "fake", costUsd: 0.01 } };
      },
    };
    resetProviders({ image: images, vision, story: new RainyStory() });
    setEnv({ SET_PICTURE: "true", STORY_REVIEW: "false", CONSISTENCY_QA: "true", BOOK_CHECK: "off" });
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setEnv({ SET_PICTURE: "false", CONSISTENCY_QA: "false" });
    delete process.env.CONSISTENCY_QA;
    delete process.env.BOOK_CHECK;
    resetConfigCache();
    resetProviders();
  });
  const book = () => db.book.findUniqueOrThrow({ where: { id: bookId } });
  const setJob = () => db.generationJob.findFirst({ where: { bookId, type: "book.set" } });
  /** The words and plans done, and the drawings about to be made. */
  async function untilDrawings(): Promise<GenerationJob> {
    for (let i = 0; i < 30 && !(await setJob()); i++) await drainQueue({ maxJobs: 1 });
    return (await setJob())!;
  }
  const stored = async (key: string) => (await getStorage().get(key))!.data;
  const onPage = (k: number) => images.pages.find((r) => r.label === `Page ${k}`)!;

  it("draws the lane, the kitchen, the pajamas, the raincoat and Mr. Hale once, and every page copies the ones it shows", async () => {
    await drainQueue();
    const b = await book();
    expect(b.status).toBe("ready");
    const refs = referencesOf(b);
    expect(refs.places.map((p) => p.id).sort()).toEqual(["kitchen", "lane"]);
    expect(refs.outfits.map((o) => [o.who, o.value, o.from]).sort()).toEqual([["hero", PAJAMAS, sheetId], ["hero", RAINCOAT, sheetId]].sort());
    expect(refs.people.map((p) => p.name)).toEqual(["Mr. Hale"]);
    expect(refs.skipped).toEqual([]);
    expect(plateOf(b)).toEqual({ key: refs.places.find((p) => p.id === "lane")!.key, placeId: "lane" });
    // Each drawn once, small, before the first page.
    expect(images.pages.filter((r) => r.kind === "set").map((r) => r.set!.place!.name).sort()).toEqual(["the kitchen", "the lane"]);
    expect(images.sheets).toHaveLength(3);
    expect(images.sheets.every((s) => s.size === "1K" && s.count === 1 && s.photos.length === 0)).toBe(true);
    const made = images.sheets.find((s) => s.subject === "character")!;
    expect(made.description).toBe("a tall old train conductor: a grey mustache, a round navy cap and a navy coat with two rows of brass buttons");
    expect(made.drawing).toBeUndefined();
    const rain = images.sheets.find((s) => s.outfit?.includes("raincoat"))!;
    expect(rain.subject).toBe("child");
    expect(rain.drawing!.data.equals(teddy)).toBe(true);
    expect(images.pages.findIndex((r) => r.kind !== "set")).toBe(2);
    // The land is the lane's, never the kitchen's.
    const plates = Object.fromEntries(images.pages.filter((r) => r.kind === "set").map((r) => [r.set!.place!.name, r]));
    expect(plates["the lane"].set!.world).toBe("wet green hills under a soft grey sky");
    expect(plates["the kitchen"].set!.world).toBe("");

    const files = { lane: await stored(refs.places.find((p) => p.id === "lane")!.key), kitchen: await stored(refs.places.find((p) => p.id === "kitchen")!.key), pajamas: await stored(refs.outfits.find((o) => o.value === PAJAMAS)!.key), raincoat: await stored(refs.outfits.find((o) => o.value === RAINCOAT)!.key), hale: await stored(refs.people[0].key) };
    const sent = (k: number) => referenceImages(onPage(k)).map((img) => Object.entries(files).find(([, f]) => f.equals(img.data))?.[0] ?? (img.data.equals(teddy) ? "own drawing" : "?"));
    expect(sent(2)).toEqual(["pajamas", "kitchen"]);
    expect(sent(6)).toEqual(["raincoat", "hale", "lane"]);
    // The shed is seen once: no picture of it, and nobody else's room instead.
    expect(sent(9)).toEqual(["raincoat"]);
    // His usual clothes: his own drawing.
    expect(sent(10)).toEqual(["own drawing", "lane"]);
    expect(sent(12)).toEqual(["pajamas", "kitchen"]);
    expect(images.pages.every((r) => referenceImages(r).length <= MAX_PAGE_REFERENCES)).toBe(true);

    expect(onPage(6).bible!.signatureOutfit).toBe("a green t-shirt and jeans plus a yellow raincoat and red boots");
    expect(onPage(2).set!.plate).toMatchObject({ placeName: "the kitchen", same: true });
    const prompt = buildIllustrationPrompt(onPage(6));
    expect(prompt).toContain("The second attached image is the approved character sheet for Mr. Hale, a tall old train conductor. Draw Mr. Hale exactly like that sheet");
    expect(buildIllustrationPrompt(onPage(2))).not.toContain("The land in this book");
    // The page's own check looks at him in the same clothes, and each drawing was checked before any page copied it.
    expect(checks.filter((c) => c.subject === "sheet").map((c) => [c.childName, !!c.sheet]).sort()).toEqual([["Mr. Hale", false], ["Teddy", true], ["Teddy", true]]);
    expect(checks.find((c) => c.subject === undefined && c.plan?.some((l) => l.includes("raincoat")))!.sheet!.data.equals(files.raincoat)).toBe(true);
    // What it all cost is on the job.
    const job = (await setJob())!;
    expect(job).toMatchObject({ status: "succeeded", result: { drawn: 5, skipped: 0 } });
    expect(job.costUsd).toBeCloseTo(5 * 0.05, 6);
    expect((job.usage as { imageCalls: number }).imageCalls).toBe(5);
  });

  it("a parent's note gets both drawings of someone in other clothes, and the words say when to use which", async () => {
    await drainQueue();
    const page = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 6 } });
    const rain = await stored(referencesOf(await book()).outfits.find((o) => o.value === RAINCOAT)!.key);
    const sent = (list: ImageData[]) => list.map((i) => (i.data.equals(rain) ? "raincoat" : i.data.equals(teddy) ? "usual" : "other"));
    // A change to the finished picture, whatever it is about.
    for (const note of ["make Mr. Hale smile", "put him in his normal clothes"]) {
      images.edits = [];
      await editHandler({ id: "edit", bookId, pageId: page.id, usage: null, payload: { pageId: page.id, note } } as unknown as GenerationJob);
      const edit = images.edits[0];
      const hale = edit.cast ?? [];
      expect(hale.map((c) => c.name)).toEqual(note.includes("Hale") ? ["Mr. Hale"] : []);
      expect(sent(editImages(edit))).toEqual(["other", "raincoat", ...hale.map(() => "other"), "usual"]);
      const words = buildEditPrompt({ ...edit, hasCharacterRef: true, textZone: null });
      expect(words).toContain(`The ${hale.length ? "fourth" : "third"} attached image shows Teddy in Teddy's usual clothes.`);
      expect(words).toContain("only if the requested change asks for Teddy to be in the usual clothes");
      // An earlier change may have taken the raincoat off: what nobody asks about stays as it is in the picture.
      expect(words).toContain("If the requested change says nothing about Teddy's clothes, Teddy keeps on exactly what Teddy is wearing in the first attached image");
      expect(words).toContain("the clothes go by what is said below");
    }
    // A new picture: before the picture of the place, which the words call the last one.
    images.pages = [];
    const redraw = (note?: string) => illustrateHandler({ id: "redraw", bookId, pageId: page.id, usage: null, payload: { pageId: page.id, note, redraw: true } } as unknown as GenerationJob);
    await redraw("a bigger moon please");
    const [req] = images.pages;
    expect(sent(referenceImages(req))).toEqual(["raincoat", "other", "usual", "other"]);
    expect(referenceImages(req).at(-1)).toBe(req.set!.plate!.image);
    const words = buildIllustrationPrompt(req);
    expect(words).toContain("The last attached image is this book's set picture");
    expect(words).toContain("The third attached image shows Teddy in Teddy's usual clothes.");
    expect(words).toContain("only if the parent's note asks for Teddy to be in the usual clothes");
    // With no note there is nothing to choose.
    images.pages = [];
    await redraw();
    expect(sent(referenceImages(images.pages[0]))).toEqual(["raincoat", "other", "other"]);
    expect(buildIllustrationPrompt(images.pages[0])).not.toContain("usual clothes. In this part");
  });

  it("a change that names nobody brings the rest of the family's usual clothes too: three in drawings, more in words", async () => {
    const b = await book();
    const family = [["Ann", "Mom"], ["Bob", "Dad"], ["Cleo", "Aunt"], ["Dan", "Uncle"]];
    const ids: string[] = [];
    for (const [i, [firstName, relationship]] of family.entries()) {
      const who = await createGrownUp(b.userId, { firstName, relationship, pronouns: i % 2 ? "he" : "she" });
      if (!who.ok) throw new Error("family");
      const key = `users/${b.userId}/children/${who.id}/sheets/${firstName}.png`;
      await getStorage().put(key, (await image(30 + i, 90, 60)).data, "image/png");
      await db.characterSheet.create({ data: { childId: who.id, style: "crayon", status: "approved", imageKeys: [key], selectedIndex: 0, approvedAt: new Date(), bibleStatus: "ready", bible: { hair: "black", eyes: "brown", skinTone: "warm", faceShape: "oval", glasses: "none", freckles: "none", signatureOutfit: `${firstName}'s striped shirt`, otherDetails: "" } as unknown as Prisma.InputJsonValue } });
      ids.push(who.id);
    }
    const everyone = ["Teddy", ...family.map(([name]) => name)];
    class FamilyStory extends RainyStory {
      override async generatePages(...args: Parameters<MockStoryProvider["generatePages"]>) {
        const r = await super.generatePages(...args);
        const set = rainySet();
        r.value.set = { ...set, states: [...set.states, ...family.map(([subject]) => ({ subject, aspect: "wears" as const, steps: [step(1, USUAL), step(5, "wears their usual outfit from the character sheet plus a grey raincoat"), step(9, USUAL)] }))] };
        for (const p of r.value.pages) if (p.pageNumber === 6 || p.pageNumber === 7) p.scene = scene({ action: "the whole family walks down the lane", characters: everyone, place: "lane" });
        return r;
      }
    }
    resetProviders({ image: images, story: new FamilyStory() });
    setEnv({ CONSISTENCY_QA: "false" });
    // A story for a whole family has room for more than 3.
    const theme = await db.theme.findUniqueOrThrow({ where: { id: b.themeId! } });
    await db.theme.update({ where: { id: theme.id }, data: { config: { ...(theme.config as Prisma.JsonObject), maxCast: 6 } } });
    const res = await createAndStartBook(b.userId, { childId: b.childId, themeId: b.themeId!, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false, cast: ids.map((profileId) => ({ profileId })) } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const mine = await db.book.findUniqueOrThrow({ where: { id: res.bookId } });
    expect(referencesOf(mine).outfits).toHaveLength(6);
    const page = await db.page.findFirstOrThrow({ where: { bookId: mine.id, storyNumber: 6 } });
    const change = async (note: string) => {
      images.edits = [];
      await editHandler({ id: "edit", bookId: mine.id, pageId: page.id, usage: null, payload: { pageId: page.id, note } } as unknown as GenerationJob);
      return images.edits[0];
    };
    const edit = await change("no raincoats, they're indoors");
    expect(edit.cast!.every((c) => c.usual && !c.usual.data.equals(c.image.data))).toBe(true);
    expect([...edit.cast!.map((c) => c.name), ...edit.others!.map((o) => o.name)].sort()).toEqual(["Ann", "Bob", "Cleo", "Dan"]);
    expect([edit.cast!.length, edit.others!.length]).toEqual([3, 1]);
    // The picture, Teddy, the three, then Teddy and the three in their usual clothes.
    expect(editImages(edit)).toHaveLength(9);
    const words = buildEditPrompt({ ...edit, hasCharacterRef: true });
    expect(words).toContain(`The ninth attached image shows ${edit.cast![2].name} in ${edit.cast![2].name}'s usual clothes.`);
    const [told] = edit.others!;
    expect(words).toContain(`${told.name}'s usual clothes: ${told.name}'s striped shirt. If the requested change says nothing about ${told.name}'s clothes, ${told.name} keeps on exactly`);
    expect(words).toContain("marked or wrong, put just that right.");
    expect(words).toContain("Anyone who is not in the first attached image stays out of it unless the requested change adds them.");
    expect(words).toContain("or adds Ann to the picture without a word about clothes");
    // Whoever the change names comes first.
    expect((await change("make Dan wave")).cast!.map((c) => c.name)[0]).toBe("Dan");
    // All four named: the fourth in words, as before.
    const all = await change("take the raincoats off Ann, Bob, Cleo and Dan");
    expect([all.cast!.length, all.others!.length]).toEqual([3, 1]);
  });

  it("the check of a second change knows what the first one asked for, until the page is drawn anew", async () => {
    await drainQueue();
    const page = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 6 } });
    const ALL = "(one after another; where two disagree only the last one counts) ";
    const told = async (handler: typeof editHandler, payload: object) => {
      checks = [];
      await handler({ id: "job", bookId, pageId: page.id, usage: null, payload: { pageId: page.id, ...payload } } as unknown as GenerationJob);
      return checks[0].parentNote;
    };
    expect(await told(editHandler, { note: "Take his raincoat off" })).toBe("Take his raincoat off");
    expect(await told(editHandler, { note: "make him smile" })).toBe(`${ALL}Take his raincoat off. make him smile`);
    expect(await told(editHandler, { note: "a bigger moon!" })).toBe(`${ALL}Take his raincoat off. make him smile. a bigger moon!`);
    // Putting an older picture back brings back what had been asked until then.
    const first = await db.pageVersion.findFirstOrThrow({ where: { pageId: page.id, note: "Edit: make him smile" } });
    const owner = (await book()).userId;
    await restoreVersion(owner, page.id, first.id);
    expect(await told(editHandler, { note: "add a cat" })).toBe(`${ALL}Take his raincoat off. add a cat`);
    expect(await told(illustrateHandler, { note: "in the rain", redraw: true })).toBe("in the rain");
    expect(await told(editHandler, { note: "add a dog" })).toBe(`${ALL}in the rain. add a dog`);
    // A change that failed left the picture as it was: nobody has to keep to it, and its own next try doesn't count it.
    images.fail = (what) => (what === "edit" || what === "Page 6" ? new Error("the image service is busy") : null);
    await expect(told(editHandler, { note: "take Mr. Hale out" })).rejects.toThrow();
    await expect(told(editHandler, { note: "take Mr. Hale out" })).rejects.toThrow();
    await expect(told(illustrateHandler, { note: "on the moon", redraw: true })).rejects.toThrow();
    images.fail = () => null;
    expect(await told(editHandler, { note: "add a bird" })).toBe(`${ALL}in the rain. add a dog. add a bird`);
    await told(illustrateHandler, { redraw: true });
    expect(await told(editHandler, { note: "add a frog" })).toBe("add a frog");
    // One that failed just before the picture that is put back doesn't count either.
    images.fail = (what) => (what === "edit" ? new Error("the image service is busy") : null);
    await expect(told(editHandler, { note: "add a whale" })).rejects.toThrow();
    images.fail = () => null;
    await told(editHandler, { note: "add a kite" });
    const kite = await db.pageVersion.findFirstOrThrow({ where: { pageId: page.id, note: "Edit: add a kite" } });
    await restoreVersion(owner, page.id, kite.id);
    expect(await told(editHandler, { note: "add a boat" })).toBe(`${ALL}add a frog. add a boat`);
  });

  it("a hiccup keeps what was drawn: the next try draws only the rest, and the pages wait for it", async () => {
    const job = await untilDrawings();
    images.fail = (what) => (what === "place the kitchen" ? new Error("the connection dropped") : null);
    const err = (await setHandler(job).catch((e) => e)) as Error & { usage?: { costUsd: number; imageCalls: number } };
    expect(err.message).toBe("the connection dropped");
    // The four that were drawn are charged now and kept.
    expect(err.usage).toMatchObject({ imageCalls: 4 });
    expect(err.usage!.costUsd).toBeCloseTo(4 * 0.05, 6);
    let b = await book();
    expect(referencesOf(b).places.map((p) => p.id)).toEqual(["lane"]);
    expect(referencesOf(b).outfits).toHaveLength(2);
    expect(plateOf(b)).toBeNull();
    expect(await db.generationJob.count({ where: { bookId, type: "page.illustrate" } })).toBe(0);
    images.fail = () => null;
    const before = images.sheets.length + images.pages.length;
    const again = await setHandler({ ...job, usage: err.usage } as unknown as GenerationJob);
    expect(again.result).toEqual({ drawn: 1, skipped: 0 });
    expect(images.sheets.length + images.pages.length).toBe(before + 1);
    b = await book();
    expect(referencesOf(b).places.map((p) => p.id)).toEqual(["lane", "kitchen"]);
    expect(plateOf(b)).toMatchObject({ placeId: "lane" });
    expect(await db.generationJob.count({ where: { bookId, type: "page.illustrate" } })).toBe(12);
  });

  it("when nothing can be kept, no more is bought, and the next try still gets every place", async () => {
    const job = await untilDrawings();
    expect(job.maxAttempts).toBe(6);
    const put = vi.spyOn(getStorage(), "put").mockRejectedValue(new Error("storage is down"));
    const err = (await setHandler(job).catch((e) => e)) as Error & { usage?: { imageCalls: number } };
    expect(err.message).toBe("storage is down");
    // The four under way, not the fifth.
    expect(err.usage).toMatchObject({ imageCalls: 4 });
    put.mockRestore();
    const again = await setHandler({ ...job, usage: err.usage } as unknown as GenerationJob);
    expect(again.result).toEqual({ drawn: 5, skipped: 0 });
    expect(referencesOf(await book()).places.map((p) => p.id).sort()).toEqual(["kitchen", "lane"]);
  });

  it("a later try finds out first whether anything can be stored, and never stores one drawing over another", async () => {
    const job = await untilDrawings();
    images.fail = (what) => (what === `outfit ${outfitIn(RAINCOAT)}` ? new Error("the connection dropped") : null);
    await setHandler(job).catch(() => undefined);
    images.fail = () => null;
    const before = images.sheets.length;
    const put = vi.spyOn(getStorage(), "put").mockRejectedValue(new Error("storage is down"));
    await expect(setHandler({ ...job, attempts: 2 } as GenerationJob)).rejects.toThrow("storage is down");
    expect(images.sheets).toHaveLength(before);
    put.mockRestore();
    await setHandler({ ...job, attempts: 3 } as GenerationJob);
    const refs = referencesOf(await book());
    const all = [...refs.places, ...refs.outfits, ...refs.people].map((r) => r.key);
    expect(new Set(all).size).toBe(5);
    expect((await getStorage().get(refs.outfits.find((o) => o.value === PAJAMAS)!.key))!.data.length).toBeGreaterThan(0);
  });

  it("the image service is out for the drawings and the pages: Try again makes the drawings first", async () => {
    await untilDrawings();
    images.fail = () => new ProviderAuthError("Gemini image request failed (HTTP 403): the key was refused");
    await drainQueue();
    let b = await book();
    expect(await db.page.count({ where: { bookId, kind: "story", imageStatus: "failed" } })).toBe(12);
    // The site itself was refused: no drawing is given up on, and only the first four were asked for.
    expect(referencesOf(b).skipped).toEqual([]);
    expect(images.pages.filter((r) => r.kind === "set").length + images.sheets.length).toBe(4);
    images.fail = () => null;
    images.pages = [];
    images.sheets = [];
    expect(await retryBook(b.userId, bookId)).toMatchObject({ ok: true });
    await drainQueue();
    b = await book();
    expect(b.status).toBe("ready");
    expect(referencesOf(b).places).toHaveLength(2);
    expect(images.pages.slice(0, 2).every((r) => r.kind === "set")).toBe(true);
    // Each page and the cover once, with the drawings.
    expect(images.pages.filter((r) => r.kind !== "set")).toHaveLength(13);
    expect(onPage(6).cast!.map((c) => c.name)).toEqual(["Mr. Hale"]);
    expect(onPage(2).set!.plate).toMatchObject({ placeName: "the kitchen" });
  });

  it("the image service goes out partway through the drawings: Try again makes the rest first, and a parent's own redraw keeps its note", async () => {
    const out = new ProviderAuthError("Gemini image request failed (HTTP 402): the credits ran out");
    await untilDrawings();
    images.fail = (what) => (what.startsWith("place") ? null : out);
    await drainQueue();
    let b = await book();
    const before = { key: (b.outline as { bookCheckKey: string }).bookCheckKey, places: referencesOf(b).places.map((p) => p.key) };
    expect(before.places).toHaveLength(2);
    expect(plateOf(b)).toMatchObject({ placeId: expect.any(String) });
    expect(await db.page.count({ where: { bookId, kind: "story", imageStatus: "failed" } })).toBe(12);
    // Meanwhile the parent asked for a new cover, which failed too.
    await db.generationJob.updateMany({ where: { bookId, type: "book.cover" }, data: { status: "cancelled" } });
    await db.generationJob.create({ data: { type: "book.cover", userId: b.userId, bookId, status: "failed", payload: { note: "make the hat red", redraw: true } } });
    // A plain redraw that says nothing waits for the drawings like the other pages.
    const three = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 3 } });
    await db.generationJob.updateMany({ where: { pageId: three.id, type: "page.illustrate" }, data: { payload: { pageId: three.id, redraw: true } } });
    images.fail = () => null;
    images.pages = [];
    images.sheets = [];
    expect(await retryBook(b.userId, bookId)).toMatchObject({ ok: true });
    // Until the drawings are there only the cover they wrote a note for is waiting to be made.
    const waiting = await db.generationJob.findMany({ where: { bookId, type: { in: ["page.illustrate", "book.cover"] }, status: "queued" }, select: { type: true, payload: true } });
    expect(waiting).toEqual([{ type: "book.cover", payload: { note: "make the hat red", redraw: true } }]);
    await drainQueue();
    b = await book();
    expect(b.status).toBe("ready");
    // The two places are kept, and everything else is drawn before the pages that show it.
    expect(referencesOf(b).places.map((p) => p.key)).toEqual(before.places);
    expect(images.pages.filter((r) => r.kind === "set")).toHaveLength(0);
    expect(images.sheets.length).toBeGreaterThan(0);
    expect(onPage(6).cast!.map((c) => c.name)).toEqual(["Mr. Hale"]);
    // One cover, the one they asked for.
    expect(images.pages).toHaveLength(13);
    expect(images.pages.filter((r) => r.note === "make the hat red")).toHaveLength(1);
    expect(images.pages.filter((r) => r.label === "Page 3")).toHaveLength(1);
    expect(onPage(3).characterRef!.data.equals(await stored(referencesOf(b).outfits.find((o) => o.value === PAJAMAS)!.key))).toBe(true);
    // The finished book gets its own look as a whole.
    expect((b.outline as { bookCheckKey: string }).bookCheckKey).not.toBe(before.key);
  });

  it("drawings kept by a try that was cut off are charged by the next one", async () => {
    const job = await untilDrawings();
    images.fail = (what) => (what === "place the kitchen" ? new Error("the connection dropped") : null);
    await setHandler(job).catch(() => undefined);
    images.fail = () => null;
    // The worker went away before it could say what the four cost.
    const again = await setHandler({ ...job, costUsd: 0 } as GenerationJob);
    expect(again.usage!.costUsd).toBeCloseTo(5 * 0.05, 6);
    expect((again.usage as { imageCalls: number }).imageCalls).toBe(1);
  });

  it("one at a time when the worker does one thing at a time, and nothing more for a book that was deleted", async () => {
    const job = await untilDrawings();
    setEnv({ WORKER_CONCURRENCY: "1" });
    let now = 0;
    let most = 0;
    images.fail = () => {
      most = Math.max(most, ++now);
      setTimeout(() => now--, 0);
      return null;
    };
    const sheets = vi.spyOn(images, "generateIllustration").mockImplementationOnce(async function (this: Images, req) {
      await db.book.delete({ where: { id: bookId } });
      images.pages.push(req);
      return { value: await image(9), usage: { provider: "mock", costUsd: 0.04, imageCalls: 1 } };
    });
    try {
      const r = await setHandler(job);
      expect(r.result).toEqual({ gone: true });
      expect(r.usage!.costUsd).toBeCloseTo(0.05, 6);
      expect(images.pages.length + images.sheets.length).toBe(1);
      expect(most).toBeLessThanOrEqual(1);
    } finally {
      sheets.mockRestore();
      delete process.env.WORKER_CONCURRENCY;
      resetConfigCache();
    }
  });

  it("planning the pictures again makes new drawings, and the old files go", async () => {
    await drainQueue();
    const b = await book();
    const keysOf = (x: typeof b) => { const r = referencesOf(x); return [...r.places, ...r.outfits, ...r.people].map((d) => d.key); };
    const old = keysOf(b);
    await db.book.update({ where: { id: b.id }, data: { status: "generating" } });
    await db.page.updateMany({ where: { bookId, storyNumber: 3 }, data: { imageStatus: "pending" } });
    await db.generationJob.create({ data: { type: "book.artdirect", userId: b.userId, bookId, payload: {} } });
    await drainQueue();
    const now = keysOf(await book());
    expect(now.length).toBeGreaterThan(0);
    for (const key of old) expect(await getStorage().exists(key)).toBe(false);
    for (const key of now) expect(await getStorage().exists(key)).toBe(true);
  });

  it("deleting someone's drawing deletes the drawings of them in other clothes, also in another person's book", async () => {
    await drainQueue();
    const b = await book();
    const refs = referencesOf(b);
    const outfits = refs.outfits.map((o) => o.key);
    expect(outfits).toHaveLength(2);
    expect(await dropOutfitDrawings(b.userId, ["someone-else"])).toBe(0);
    expect((await deleteCharacterSheet(b.userId, sheetId)).ok).toBe(true);
    for (const key of outfits) expect(await getStorage().exists(key)).toBe(false);
    const after = referencesOf(await book());
    expect(after.outfits).toEqual([]);
    expect(after.places).toEqual(refs.places);
    expect(after.people).toEqual(refs.people);
    // A file that can't be deleted now stays on the list, for the second pass or the next time.
    await getStorage().put(outfits[0], teddy, "image/png");
    await db.book.update({ where: { id: b.id }, data: { outline: { ...(b.outline as object), references: { ...after, outfits: refs.outfits.slice(0, 1) } } as unknown as Prisma.InputJsonValue } });
    const stuck = vi.spyOn(getStorage(), "delete").mockRejectedValue(new Error("storage is slow"));
    expect(await dropOutfitDrawings(b.userId, [sheetId])).toBe(0);
    expect(referencesOf(await book()).outfits).toHaveLength(1);
    stuck.mockRestore();
    expect(await dropOutfitDrawings(b.userId, [sheetId])).toBe(1);
    expect(await getStorage().exists(outfits[0])).toBe(false);
    // A parent's drawing used in their child's book goes when that person is deleted.
    const mom = await createChild(b.userId, { firstName: "Ann", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!mom.ok) throw new Error("mom");
    const sheet = await db.characterSheet.create({ data: { childId: mom.id, style: "crayon", status: "approved", imageKeys: [], approvedAt: new Date() } });
    const key = `users/${b.userId}/children/${b.childId}/books/${b.id}/set/outfit-9-x.png`;
    await getStorage().put(key, teddy, "image/png");
    await db.book.update({ where: { id: b.id }, data: { outline: { ...(b.outline as object), references: { ...after, outfits: [{ who: "mom", subject: "Mom", value: "wears a red coat", outfit: "a red coat", from: sheet.id, key }] } } as unknown as Prisma.InputJsonValue } });
    expect(await deleteChildEverything(b.userId, mom.id)).toMatchObject({ ok: true });
    expect(await getStorage().exists(key)).toBe(false);
    expect(referencesOf(await book()).outfits).toEqual([]);
  });

  it("a drawing deleted while its outfit is being drawn: the outfit isn't kept", async () => {
    const job = await untilDrawings();
    const real = images.generateCharacterSheet.bind(images);
    vi.spyOn(images, "generateCharacterSheet").mockImplementation(async (req) => {
      const r = await real(req);
      await db.characterSheet.update({ where: { id: sheetId }, data: { status: "deleted" } });
      return r;
    });
    await setHandler(job);
    const refs = referencesOf(await book());
    expect(refs.outfits).toEqual([]);
    expect(refs.people).toHaveLength(1);
    expect(plateOf(await book())).toMatchObject({ placeId: "lane" });
  });

  it("out of tries: the pages go ahead with the drawings there are", async () => {
    const job = await untilDrawings();
    images.fail = (what) => (what.startsWith("place") ? new Error("the connection dropped") : null);
    await setHandler(job).catch(() => undefined);
    await setGaveUp(job);
    await setGaveUp(job);
    expect(plateOf(await book())).toEqual({ failed: true });
    expect(await db.generationJob.count({ where: { bookId, type: "page.illustrate" } })).toBe(12);
    images.fail = () => null;
    await db.generationJob.updateMany({ where: { id: job.id }, data: { status: "failed" } });
    await drainQueue();
    expect((await book()).status).toBe("ready");
    expect(onPage(6).set!.plate).toBeUndefined();
    expect(onPage(6).cast!.map((c) => c.name)).toEqual(["Mr. Hale"]);
  });

  it("one that is refused is left out and never tried again, and its pages go by the words", async () => {
    images.fail = (what) => (what === "made up" ? new PermanentProviderError("The image service declined this picture.") : null);
    await drainQueue();
    const b = await book();
    expect(b.status).toBe("ready");
    expect(referencesOf(b)).toMatchObject({ people: [], skipped: [{ id: "person:Mr. Hale" }] });
    expect(await setJob()).toMatchObject({ status: "succeeded", result: { drawn: 4, skipped: 1 } });
    expect(onPage(6).cast).toEqual([]);
    expect(buildIllustrationPrompt(onPage(6))).toContain("- Mr. Hale is a tall old train conductor on every page");
  });

  it("a place that fails its check twice is left out, and its pages go by the words", async () => {
    let looks = 0;
    wrong = (c) => c.subject === "set" && (looks++, true);
    await drainQueue();
    const b = await book();
    expect(b.status).toBe("ready");
    expect(referencesOf(b).places).toEqual([]);
    expect(referencesOf(b).skipped.every((x) => x.id.startsWith("place:"))).toBe(true);
    expect(looks).toBe(2 * referencesOf(b).skipped.length);
    expect(plateOf(b)).toEqual({ failed: true });
    for (const r of images.pages) expect(r.set?.plate).toBeUndefined();
    expect(onPage(6).set?.place?.layout).toBeTruthy();
  });

  it("a drawing that doesn't look like them is drawn once more with what was wrong, then left out", async () => {
    wrong = (c) => c.subject === "sheet" && c.mustShow.join().includes("raincoat");
    await drainQueue();
    const refs = referencesOf(await book());
    const rain = images.sheets.filter((s) => s.outfit?.includes("raincoat"));
    expect(rain.map((s) => s.note)).toEqual([undefined, "the hair is blond"]);
    expect(refs.outfits.map((o) => o.value)).toEqual([PAJAMAS]);
    expect(refs.skipped).toEqual([{ id: `outfit:hero|${sheetId}|${RAINCOAT}` }]);
    // Those pages get his own drawing and the plan's words, as before.
    expect(onPage(6).characterRef!.data.equals(teddy)).toBe(true);
    expect(onPage(6).bible!.signatureOutfit).toBe("a green t-shirt and jeans");
    expect(buildIllustrationPrompt(onPage(6))).toContain("plus a yellow raincoat and red boots");
    // Right the second time: used.
    expect((await setJob())!.usage).toMatchObject({ imageCalls: 6 });
  });

  it("what the pages painted before the book was bought show is drawn to match them", async () => {
    const job = await untilDrawings();
    const first = await db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" }, take: 2 });
    const painted: Buffer[] = [];
    const at = (i: number) => `users/${job.userId}/children/c/books/${bookId}/preview/page${i + 1}.png`;
    for (const [i, p] of first.entries()) {
      const file = await image(200 + i, 300, 200);
      painted.push((await toReference(file)).data);
      await getStorage().put(at(i), file.data, file.mimeType);
      const shown = { ...(p.scene as object), characters: i ? ["Teddy", "Mr. Hale"] : ["Teddy"] };
      await db.page.update({ where: { id: p.id }, data: { imageKey: at(i), workingImageKey: at(i), imageStatus: "ready", scene: shown } });
    }
    const opening = Prisma.DbNull;
    await db.bookPreview.create({ data: { bookId, title: "", opening, page1Key: at(0), page2Key: at(1) } });
    await setHandler(job);
    const sheet = (what: (s: CharacterSheetRequest) => boolean) => images.sheets.find(what)!;
    const pajamas = sheet((s) => !!s.outfit?.includes("pajamas"));
    const hale = sheet((s) => s.subject === "character");
    expect(pajamas.painted!.data.equals(painted[0])).toBe(true);
    expect(sheetImages(pajamas).map((i) => i.data.equals(teddy))).toEqual([true, false]);
    expect(hale.painted!.data.equals(painted[1])).toBe(true);
    // Nobody saw the raincoat or the lane yet.
    expect(sheet((s) => !!s.outfit?.includes("raincoat")).painted).toBeNull();
    const place = (name: string) => images.pages.find((r) => r.set?.place?.name === name)!.set!.painted;
    expect(place("the kitchen")!.data.equals(painted[0])).toBe(true);
    expect(place("the lane")).toBeUndefined();
    const asked = (s: CharacterSheetRequest) => buildCharacterSheetPrompt({ ...s, variant: 0, hasPhotos: false, fromDrawing: !!s.drawing, hasPainted: !!s.painted });
    expect(asked(pajamas)).toContain("The last attached image is a finished page of this very book where they wear this outfit.");
    expect(asked(hale)).toContain("The attached image is a finished page of this very book with this character in it. Draw exactly the character that is there");
  });

  it("someone seen only on the cover painted before the book was bought is drawn to match it", async () => {
    const job = await untilDrawings();
    const b = await book();
    const file = await image(77, 300, 200);
    const cover = `users/${job.userId}/children/c/books/${bookId}/preview/cover.png`;
    await getStorage().put(cover, file.data, file.mimeType);
    await db.book.update({ where: { id: bookId }, data: { coverImageKey: cover, outline: { ...(b.outline as object), coverScene: scene({ action: "Teddy and Mr. Hale wave", characters: ["Teddy", "Mr. Hale"], place: "lane" }) } as unknown as Prisma.InputJsonValue } });
    await db.bookPreview.create({ data: { bookId, title: "", opening: Prisma.DbNull, coverKey: cover } });
    await setHandler(job);
    const shown = (await toReference(file)).data;
    expect(images.sheets.find((s) => s.subject === "character")!.painted!.data.equals(shown)).toBe(true);
    expect(images.pages.find((r) => r.set?.place?.name === "the lane")!.set!.painted!.data.equals(shown)).toBe(true);
    // Its clothes have no plan, so no outfit is taken from it.
    expect(images.sheets.filter((s) => s.outfit).every((s) => !s.painted)).toBe(true);
  });

  it("once someone is drawn again, their old outfits are no longer copied", async () => {
    await drainQueue();
    const b = await book();
    const copy = await db.characterSheet.findUniqueOrThrow({ where: { id: sheetId } });
    const { id: _id, bible, imageKeys, ...rest } = copy;
    const next = await db.characterSheet.create({ data: { ...rest, bible: bible as Prisma.InputJsonValue, imageKeys: imageKeys as Prisma.InputJsonValue } });
    await db.book.update({ where: { id: b.id }, data: { characterSheetId: next.id } });
    images.pages = [];
    const page = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 2 } });
    await db.generationJob.create({ data: { type: "page.illustrate", userId: b.userId, bookId, pageId: page.id, payload: { pageId: page.id, redraw: true } } });
    await drainQueue();
    expect(onPage(2).characterRef!.data.equals(teddy)).toBe(true);
    expect(onPage(2).set!.plate).toMatchObject({ placeName: "the kitchen", same: true });
  });

  it("the cover matches the land only, and a story far from home keeps each faraway place's own picture", async () => {
    await drainQueue();
    const b = await book();
    const cover = images.pages.find((r) => r.label === "Cover")!;
    expect(cover.set!.plate).toMatchObject({ placeName: "the lane", same: false });
    const outline = b.outline as { set: SetSheet };
    const moon = { ...outline, set: { ...outline.set, places: outline.set.places.map((p) => (p.id === "kitchen" ? { ...p, name: "the moon", indoor: false } : p)) } };
    const ctx = { theme: { setting: "", journey: true, artDirection: { mood: "" } } } as unknown as StoryContext;
    const far = await sceneSet({ outline: moon as unknown as Prisma.JsonValue }, ctx, scene({ place: "kitchen" }), 3);
    expect(far).toMatchObject({ world: "", plate: { placeName: "the moon", same: true } });
  });
});
