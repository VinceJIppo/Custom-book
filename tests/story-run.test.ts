/** Running one story through the app for a test (lib/samples/storyRun.ts, scripts/story-e2e.ts), free with the stand-ins. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { readOpening } from "@/lib/books/opening";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { referenceImages, type CharacterSheetRequest, type IllustrationRequest } from "@/lib/providers/image/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { resetProviders } from "@/lib/providers/registry";
import { allStories, storyOf } from "@/lib/samples";
import { makeSample, samplesToMake } from "@/lib/samples/make";
import { SAMPLE_PEOPLE, type SamplePeople } from "@/lib/samples/people";
import { familyFrom, runStory, storyIdFrom, type StoryRun } from "@/lib/samples/storyRun";
import { houseStories } from "@/lib/schemas/theme";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const LIVE = { STORY_REVIEW: "true", SET_PICTURE: "true" };
const STORY = "one-treasure";
const HIDDEN = "moon-garden";
const KIT: SamplePeople = {
  star: { kind: "child", name: "Kit", age: 7, pronouns: "they", look: "a seven-year-old child with brown skin and short black hair, wearing a green coat" },
  family: [{ kind: "grownup", name: "Odile", nickname: "Mom", relationship: "Mom", pronouns: "she", look: "a grown-up woman with brown skin and long black hair, wearing a gray coat" }],
  dedication: "For Kit who looks up",
};

let folder: string;
const out = (name: string) => path.join(folder, name);
const run = (o: Partial<StoryRun> = {}) => runStory({ story: STORY, until: "plans", max: 2, out: out("run"), ...o });
/** A run of its own needs a database of its own. */
const again = async (o: Partial<StoryRun>) => {
  await resetDb();
  return run(o);
};

beforeEach(async () => {
  Object.assign(process.env, LIVE);
  resetConfigCache();
  resetProviders();
  await resetDb();
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "story-run-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(process.env, { STORY_REVIEW: "false", SET_PICTURE: "false" });
  resetConfigCache();
  resetProviders();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("a hidden story", () => {
  it("is found only when asked for, and no list a parent or an admin reads has it", async () => {
    expect(storyOf(HIDDEN)).toBeNull();
    expect(storyOf(HIDDEN, { hidden: true })?.starter.id).toBe(HIDDEN);
    expect(storyOf(STORY, { hidden: true })).toEqual(storyOf(STORY));
    expect(allStories().some((s) => s.theme.hidden)).toBe(false);
    await syncBuiltInThemes(true);
    const themes = await listThemesForUser((await makeUser()).id);
    expect(houseStories(themes).some((s) => s.starter.id === HIDDEN)).toBe(false);
    expect(houseStories(themes, { hidden: true }).some((s) => s.starter.id === HIDDEN)).toBe(true);
  });

  it("is made only when the script says so, even with its people chosen", async () => {
    SAMPLE_PEOPLE[HIDDEN] = KIT;
    try {
      expect((await makeSample(HIDDEN)).ok).toBe(false);
      expect(await samplesToMake()).not.toContain(HIDDEN);
      expect(await db.generationJob.count()).toBe(0);
    } finally {
      delete SAMPLE_PEOPLE[HIDDEN];
    }
    const r = await run({ story: HIDDEN, until: "words", people: KIT });
    expect(r).toMatchObject({ ok: true, why: "words done", story: HIDDEN, people: KIT });
    expect(r.pages.length).toBeGreaterThan(11);
    // The family was for this run only.
    expect(SAMPLE_PEOPLE[HIDDEN]).toBeUndefined();
  });

  it("says plainly when it has no made-up people, or isn't there", async () => {
    await expect(run({ story: HIDDEN })).rejects.toThrow("moon-garden has no made-up people yet. Add them to lib/samples/people.ts, or pass --people <json file>.");
    await expect(run({ story: "no-such-story" })).rejects.toThrow("There is no story called no-such-story");
    expect(storyIdFrom("misty-woods")).toBe(STORY);
  });
});

describe("another family", () => {
  it("stars in a story that has its own people, and its saved words keep it", async () => {
    const r = await run({ people: KIT });
    const star = await db.childProfile.findFirstOrThrow({ where: { firstName: "Kit" } });
    expect(star.age).toBe(7);
    expect(await db.childProfile.count({ where: { firstName: "Hugo" } })).toBe(0);
    expect(SAMPLE_PEOPLE[STORY].star.name).toBe("Hugo");
    const saved = JSON.parse(fs.readFileSync(out("run/result.json"), "utf8"));
    expect(saved.people).toEqual(KIT);
    await expect(run({ paint: saved, people: KIT, pages: [5] })).rejects.toThrow("their own family");
    const painted = await again({ paint: saved, pages: [5], times: 1, out: out("paint") });
    expect(painted).toMatchObject({ ok: true, why: "pictures done", people: KIT, title: r.title });
  });

  it("says what is wrong with a family file", () => {
    expect(familyFrom(KIT)).toEqual(KIT);
    expect(() => familyFrom({ ...KIT, star: { ...KIT.star, look: undefined } })).toThrow("star.look: say how they look");
    expect(() => familyFrom({ ...KIT, star: { ...KIT.star, age: undefined } })).toThrow("star.age: a child needs an age");
    expect(() => familyFrom({ ...KIT, star: { ...KIT.star, hair: "red" } })).toThrow(/hair/);
    const baby = { hairAmount: "fuzz", hairColor: "red", eyeColor: "blue", skinTone: "fair" };
    expect(familyFrom({ star: { kind: "child", name: "Bo", baby, pronouns: "he" }, dedication: "For Bo" }).star.look).toContain("a newborn baby");
  });
});

/** Keeps what it was asked to paint, and fails what a test says fails. */
class Painter extends MockImageProvider {
  asked: IllustrationRequest[] = [];
  sheets: CharacterSheetRequest[] = [];
  fails: (req: IllustrationRequest) => boolean = () => false;
  override async generateIllustration(req: IllustrationRequest) {
    this.asked.push(req);
    if (this.fails(req)) throw new PermanentProviderError("no picture");
    return super.generateIllustration(req);
  }
  override async generateCharacterSheet(req: CharacterSheetRequest) {
    this.sheets.push(req);
    return super.generateCharacterSheet(req);
  }
}
const painter = () => {
  const image = new Painter();
  resetProviders({ image });
  return image;
};
const saved = (name: string) => JSON.parse(fs.readFileSync(out(`${name}/result.json`), "utf8"));

describe("the first pages made before the book", () => {
  it("come before its plan, and the words and plans are made around them", async () => {
    const r = await run({ firstPages: true });
    expect(r).toMatchObject({ ok: true, why: "plans done", costUsd: 0 });
    const order = r.jobs.map((j) => j.type).filter((t) => /^(preview|book)\./.test(t));
    const ran = await db.generationJob.findMany({ where: { type: { in: ["preview.words", "preview.picture", "book.outline"] } }, orderBy: { startedAt: "asc" } });
    expect(ran.map((j) => j.type)).toEqual(["preview.words", "preview.picture", "preview.picture", "preview.picture", "book.outline"]);
    expect(order).toContain("book.artdirect");
    const opening = readOpening(saved("run").opening)!;
    expect(r.title).toBe(opening.title);
    for (const p of opening.pages) expect(r.pages[p.pageNumber - 1]).toMatchObject({ n: p.pageNumber, text: p.text, scene: { action: p.scene.action } });
    expect((r.outline as { coverScene?: unknown }).coverScene).toEqual(opening.coverScene);
    expect(Array.isArray(r.editorNotes)).toBe(true);
  });

  it("stop at the words too, and go into the finished book as they are", async () => {
    expect(await run({ firstPages: true, until: "words" })).toMatchObject({ ok: true, why: "words done", opening: { title: expect.any(String) } });
    const image = painter();
    const r = await again({ firstPages: true, until: "pictures", out: out("whole") });
    expect(r).toMatchObject({ ok: true, why: "finished", opening: { pictures: { cover: "first-cover.jpg", page1: "first-page-01.jpg", page2: "first-page-02.jpg" } } });
    // Painted once each: the book never paints them again.
    expect(image.asked.filter((q) => ["Cover", "Page 1", "Page 2"].includes(q.label)).map((q) => q.label)).toEqual(["Cover", "Page 1", "Page 2"]);
    expect(fs.readFileSync(out("whole/page-01.jpg")).equals(fs.readFileSync(out("whole/first-page-01.jpg")))).toBe(true);
    // Without them, the book has no opening.
    expect((await again({ until: "words", out: out("plain") })).opening).toBeNull();
  });

  it("stop the run when they can't be painted", async () => {
    painter().fails = (q) => q.label === "Page 2";
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await run({ firstPages: true })).toMatchObject({ ok: false, why: "stopped: the first pages could not be made" });
    expect(await db.generationJob.count({ where: { type: "book.outline", status: "succeeded" } })).toBe(0);
  });

  it("are painted again from a saved result, and the rest is matched to them", async () => {
    await run({ firstPages: true });
    const image = painter();
    const r = await again({ paint: saved("run"), firstPages: true, pages: [0, 1, 5], out: out("paint") });
    expect(r).toMatchObject({ ok: true, why: "pictures done" });
    const labels = image.asked.map((q) => q.label);
    expect(labels.slice(0, 3)).toEqual(["Cover", "Page 1", "Page 2"]);
    expect(labels.filter((l) => l === "Page 1")).toHaveLength(2);
    expect(labels.filter((l) => l === "Cover")).toHaveLength(2);
    expect(labels.filter((l) => l === "Page 2")).toHaveLength(1);
    expect(labels.filter((l) => l === "Page 5")).toHaveLength(2);
    // As before buying: page 1 copies no place, and the place is matched to page 1.
    expect(image.asked.filter((q) => q.label === "Page 1").every((q) => !q.set?.plate)).toBe(true);
    expect(image.asked.find((q) => q.kind === "set")?.set?.painted).toBeTruthy();
    for (const f of ["cover-1", "cover-2", "page-01-1", "page-01-2", "page-05-1", "page-05-2"]) expect(fs.existsSync(out(`paint/${f}.jpg`)), f).toBe(true);
    const { opening: _none, ...plain } = saved("run");
    void _none;
    await expect(run({ paint: plain, firstPages: true, pages: [5] })).rejects.toThrow("no first pages");
  });
});

describe("painting the cover (page 0)", () => {
  it("alone, it still waits for the drawings a whole book's cover copies", async () => {
    await run();
    const image = painter();
    expect(await again({ paint: saved("run"), pages: [0], out: out("paint") })).toMatchObject({ ok: true, cover: "cover.jpg" });
    expect(image.asked.map((q) => q.label)).toEqual(["Set picture", "Cover", "Cover"]);
    expect(image.asked[1].set?.plate).toBeTruthy();
    expect(fs.existsSync(out("paint/cover-2.jpg"))).toBe(true);
    await expect(run({ paint: saved("run"), pages: [99] })).rejects.toThrow("no page 99");
  });
});

/** What was asked for a page, as the image service would get it: the words, and the pictures beside them. */
const sent = (image: Painter, label: string) => image.asked.filter((q) => q.label === label).map((q) => ({ prompt: buildIllustrationPrompt(q), images: referenceImages(q).length, cast: q.cast?.map((c) => [c.name, !!c.image]), plate: q.set?.plate?.placeName }));

/**
 * A saved run with three places (the den is the main one and the porch is seen once), a character the story made
 * up on pages 2 and 7, and Hugo in pajamas on pages 9 and 10. Mom is only on pages 3 to 6.
 */
async function busyBook() {
  await run();
  const r = saved("run");
  const place = (id: string, name: string) => ({ id, name, layout: `${name} with a door on the left and a window on the right`, indoor: id === "kitchen", spots: [] });
  const wears = "wears striped pajamas";
  r.outline.set = { ...r.outline.set, places: [place("den", "The Den"), place("kitchen", "The Kitchen"), place("porch", "The Porch")], platePlace: "den", props: [], states: [{ subject: "Hugo", aspect: "wears", steps: [{ page: 1, value: "wears the usual outfit from his sheet" }, { page: 9, value: wears }, { page: 11, value: "wears the usual outfit from his sheet" }] }] };
  r.outline.characters = [...r.outline.characters, { name: "Pipkin", species: "small green frog", look: "a small bright green frog with round yellow eyes" }];
  r.outline.coverScene = { ...r.outline.coverScene, action: "Hugo waves", characters: ["Hugo"], mustShow: [], continuity: "", plan: undefined };
  for (const p of r.pages) {
    const mom = p.n >= 3 && p.n <= 6;
    const frog = p.n === 2 || p.n === 7;
    p.text = mom ? "Mom laughed." : "Hugo looked around.";
    p.scene = { ...p.scene, action: mom ? "Mom laughs beside Hugo" : "Hugo looks around", characters: ["Hugo", ...(mom ? ["Mom"] : []), ...(frog ? ["Pipkin"] : [])], mustShow: [], continuity: "", place: p.n === 8 ? "porch" : p.n >= 9 ? "kitchen" : "den", plan: { lines: [`Hugo: ${p.n === 9 || p.n === 10 ? wears : "wears the usual outfit from his sheet"}.`], away: [], changed: [] } };
    r.outline.artText[p.n] = p.text;
  }
  return r;
}
const paint = (r: unknown, pages: number[], o: Partial<StoryRun> = {}) => again({ paint: r as StoryRun["paint"], pages, times: 1, out: out("paint"), ...o });
const drawn = (r: Awaited<ReturnType<typeof run>>, from = "painted") => r.drawings.filter((d) => d.from === from).map((d) => `${d.kind}: ${d.name}`).sort();

describe("painting chosen pages for less", () => {
  it("draws only what those pages copy, and sends the painter just what a whole book would", async () => {
    const book = await busyBook();
    const every = book.pages.map((p: { n: number }) => p.n);
    const whole = painter();
    const all = await paint(book, [0, ...every], { out: out("all") });
    expect(all.ok).toBe(true);
    expect(drawn(all)).toEqual(["character: Pipkin", "clothes: Hugo", "person: Hugo", "person: Ingrid", "place: The Den", "place: The Kitchen"]);

    const cases: Array<[number, string[]]> = [
      [4, ["person: Hugo", "person: Ingrid", "place: The Den"]],
      [7, ["character: Pipkin", "person: Hugo", "place: The Den"]],
      // Seen once, the porch has no drawing of its own: the main place shows the land.
      [8, ["person: Hugo", "place: The Den"]],
      [9, ["clothes: Hugo", "person: Hugo", "place: The Kitchen"]],
      [0, ["person: Hugo", "place: The Den"]],
    ];
    for (const [page, want] of cases) {
      const few = painter();
      const r = await paint(book, [page]);
      expect(r.ok, `page ${page}`).toBe(true);
      expect(drawn(r), `page ${page}`).toEqual(want);
      const label = page ? `Page ${page}` : "Cover";
      expect(sent(few, label), label).toEqual(sent(whole, label));
      expect(sent(few, label)).toHaveLength(1);
      // All of it is in the result, for finding causes.
      expect(r.paintings).toEqual([expect.objectContaining({ page, round: 1, prompt: sent(few, label)[0].prompt })]);
      expect(r.paintings[0].copies[0]).toBe("Hugo");
    }
  });

  it("uses the drawings of an earlier run again for nothing, until what they are asked for changes", async () => {
    const book = await busyBook();
    const costly = () => {
      const image = painter();
      // Paid for, and never the same picture twice.
      let n = 0;
      const art = MockImageProvider.prototype.generateIllustration;
      vi.spyOn(MockImageProvider.prototype, "generateIllustration").mockImplementation(async function (this: MockImageProvider, q) {
        const r = await art.call(this, q);
        return { value: { ...r.value, data: Buffer.concat([r.value.data, Buffer.from(`<!-- ${++n} ${Math.random()} -->`)]) }, usage: { ...r.usage, costUsd: 0.05 } };
      });
      return image;
    };
    costly();
    const one = await paint(book, [4, 7, 9], { out: out("one") });
    expect(one.costUsd).toBeCloseTo(0.25);
    expect(JSON.parse(fs.readFileSync(out("one/drawings.json"), "utf8"))).toContainEqual(expect.objectContaining({ kind: "place", name: "The Den", words: expect.stringContaining("The Den with a door"), usd: 0.05, from: "painted" }));
    vi.restoreAllMocks();

    const second = costly();
    const two = await paint(book, [4, 7, 9], { out: out("two"), keep: out("one") });
    expect(second.sheets).toHaveLength(0);
    expect(second.asked.map((q) => q.label)).toEqual(["Page 4", "Page 7", "Page 9"]);
    expect(two.costUsd).toBeCloseTo(0.15);
    expect(drawn(two)).toEqual([]);
    expect(drawn(two, "kept")).toEqual(drawn(one));
    for (const d of one.drawings) expect(fs.readFileSync(out(`two/${d.file}`)).equals(fs.readFileSync(out(`one/${d.file}`))), d.file).toBe(true);
    vi.restoreAllMocks();

    // The kitchen is described anew, and so is Hugo: his pajamas are drawn from him. What isn't asked for is carried along.
    const fixed = structuredClone(book);
    fixed.outline.set.places[1].layout += ", and a blue stove";
    fixed.people.star.look = fixed.people.star.look.replace("blond", "brown");
    costly();
    const three = await paint(fixed, [7, 9], { out: out("three"), keep: out("two") });
    expect(drawn(three)).toEqual(["clothes: Hugo", "person: Hugo", "place: The Kitchen"]);
    expect(drawn(three, "kept")).toEqual(["character: Pipkin", "place: The Den"]);
    expect(drawn(three, "unused")).toEqual(["clothes: Hugo", "person: Hugo", "person: Ingrid", "place: The Kitchen"]);
    vi.restoreAllMocks();

    await expect(again({ paint: book, pages: [4], keep: out("nowhere") })).rejects.toThrow("no drawings.json in");
    await expect(run({ keep: out("one") })).rejects.toThrow("--keep is for runs that paint");
  });

  it("keeps first pages nobody asked to see again, and paints a chosen one anew", async () => {
    await run({ firstPages: true });
    const r = saved("run");
    painter();
    const one = await paint(r, [5], { firstPages: true, out: out("one") });
    expect(drawn(one)).toEqual(expect.arrayContaining(["first page: Cover", "first page: Page 1", "first page: Page 2"]));
    const image = painter();
    const two = await paint(r, [1, 5], { firstPages: true, out: out("two"), keep: out("one") });
    expect(two.ok).toBe(true);
    expect(image.asked.map((q) => q.label).filter((l) => l !== "Set picture")).toEqual(["Page 1", "Page 5"]);
    expect(image.sheets).toHaveLength(0);
  });
});

describe("keeping the words of an earlier run", () => {
  it("plans the pictures again and writes nothing", async () => {
    const first = await run({ until: "words" });
    first.pages[3].text = "Only this run has these words.";
    const { getStoryProvider } = await import("../lib/providers/registry");
    await resetDb();
    const writer = getStoryProvider();
    const outline = vi.spyOn(writer, "generateOutline");
    const second = await run({ words: first as unknown as StoryRun["words"], out: out("again") });
    expect(second).toMatchObject({ ok: true, why: "plans done", title: first.title });
    expect(second.pages.map((p) => p.text)).toEqual(first.pages.map((p) => p.text));
    expect(second.pages.every((p) => p.scene)).toBe(true);
    expect(outline).not.toHaveBeenCalled();
  });

  it("refuses a result of another story, and a run that would write them again", async () => {
    const first = await run({ until: "words" });
    await expect(run({ words: { ...first, story: HIDDEN } as unknown as StoryRun["words"] })).rejects.toThrow(/same story/);
    await expect(run({ words: first as unknown as StoryRun["words"], until: "words" })).rejects.toThrow(/nothing to do/);
  });
});
