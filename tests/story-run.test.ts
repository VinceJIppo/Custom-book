/** Running one story through the app for a test (lib/samples/storyRun.ts, scripts/story-e2e.ts), free with the stand-ins. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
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
