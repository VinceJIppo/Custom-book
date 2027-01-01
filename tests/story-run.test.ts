/** Running one story through the app for a test (lib/samples/storyRun.ts, scripts/story-e2e.ts), free with the stand-ins. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { readOpening } from "@/lib/books/opening";
import { MockImageProvider } from "@/lib/providers/image/mock";
import type { CharacterSheetRequest, IllustrationRequest } from "@/lib/providers/image/types";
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
