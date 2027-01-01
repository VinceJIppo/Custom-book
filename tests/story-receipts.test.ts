import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { builtInStories, familiesNeeded, LIVE_BEFORE_THE_GATE, makeReceipt, neededParts, nothingRun, readReceipts, receiptProblems, refreshedReceipts, shippedPicture, storyHash, writeReceipt, type Parts, type Receipt } from "@/lib/storyReceipts";
import type { ThemeConfig } from "@/lib/schemas/theme";

const stories = builtInStories();
const visible = stories.filter((s) => !s.hidden);
const story = (id: string) => stories.find((s) => s.id === id)!;
const HARD = [{ page: 0, ask: ["Is the moon missing?"] }, { page: 5, ask: ["Are there four cups?"] }];
const withHard = (c: ThemeConfig, patch: Partial<ThemeConfig> = {}): ThemeConfig => ({ ...c, ...patch, starters: [{ ...c.starters![0], hardPages: HARD }] });
const old = withHard(story("cottage-hens"));
const fresh = withHard(story("cottage-hens"), { id: "a-new-story" });
const ran = (families: number): Parts => {
  const passed = { status: "passed" as const, note: "Passed." };
  return {
    freeChecks: passed,
    planRead: { ...passed, scores: [9, 9, 8.5] },
    words: { ...passed, families: Array.from({ length: families }, (_, i) => ({ star: `Star ${i}`, scores: [9, 9, 8.5] })) },
    picturePlan: passed,
    hardPages: { ...passed, pages: HARD.map(({ page }) => ({ page, paintings: 2, judges: 2 })) },
    cardPictures: passed,
    wholeBook: passed,
  };
};
const receipt = (c: ThemeConfig, parts: Parts) => makeReceipt(c, { parts, reason: "Tested.", commit: "abcdef1" });
const problems = (c: ThemeConfig, r?: unknown) => receiptProblems([c], r === undefined ? {} : { [c.id]: r });

describe("every story parents can see", () => {
  it("has a receipt for its file exactly as it is (after a story file changed: npm run story-receipt -- --refresh)", () => {
    expect(receiptProblems(stories, readReceipts())).toEqual([]);
  });

  it("from before the gate is one of 20, named once and for all: a new story is never parked past the gate", () => {
    expect(LIVE_BEFORE_THE_GATE).toHaveLength(20);
    for (const id of LIVE_BEFORE_THE_GATE) expect(stories.some((s) => s.id === id), id).toBe(true);
  });
});

describe("a receipt", () => {
  it("lets a new story be shown only when every part passed", () => {
    expect(receipt(fresh, ran(3)).result).toBe("passed");
    expect(problems(fresh, receipt(fresh, ran(3)))).toEqual([]);
    expect(problems(fresh)).toEqual([expect.stringContaining("has no receipt")]);
    for (const name of neededParts(fresh.id)) {
      const parts = { ...ran(3), [name]: nothingRun("Not run.")[name] };
      const r = receipt(fresh, parts);
      expect(r.result, name).toBe("partial");
      expect(problems(fresh, r), name).toEqual([expect.stringContaining("has not been through the whole gate yet")]);
      // Written by hand as passed: still not one.
      expect(problems(fresh, { ...r, result: "passed" }), name).toEqual([expect.stringContaining('says "passed" when it did not')]);
    }
    expect(problems({ ...fresh, hidden: true })).toEqual([]);
  });

  it("is never parked for a new story, whoever it says it is", () => {
    const r = receipt(fresh, ran(3));
    expect(problems(fresh, { ...r, result: "parked" })).toEqual([expect.stringContaining("Only the 20 stories from before the gate")]);
    expect(problems(fresh, { ...r, kind: "live", result: "parked" })).toEqual([expect.stringContaining("counts it among the 20")]);
  });

  it("needs fewer parts for the 20, and The Littlest Hat's approved words are never scored", () => {
    expect([familiesNeeded(old.id), familiesNeeded(fresh.id)]).toEqual([1, 3]);
    const less = { ...nothingRun("Not run."), freeChecks: ran(1).freeChecks, words: ran(1).words, picturePlan: ran(1).picturePlan, hardPages: ran(1).hardPages };
    expect(receipt(old, less).result).toBe("passed");
    expect(problems(old, receipt(old, less))).toEqual([]);
    expect(receipt(old, { ...less, words: nothingRun("Not run.").words }).result).toBe("parked");
    const hat = withHard(story("littlest-hat"));
    expect(receipt(hat, { ...less, words: nothingRun("Approved as they are.").words }).result).toBe("passed");
  });

  it("is not believed when what it shows is less than a pass", () => {
    const says = (parts: Partial<Parts>) => receipt(fresh, { ...ran(3), ...parts }).result;
    expect(says({ words: ran(2).words })).toBe("partial");
    expect(says({ planRead: { status: "passed", note: "Passed.", scores: [9, 9, 6] } })).toBe("partial");
    expect(says({ planRead: { status: "passed", note: "Passed." } })).toBe("partial");
    expect(says({ hardPages: { ...ran(3).hardPages, pages: [{ page: 5, paintings: 2, judges: 2 }] } })).toBe("partial");
    expect(says({ hardPages: { ...ran(3).hardPages, pages: HARD.map(({ page }) => ({ page, paintings: 1, judges: 2 })) } })).toBe("partial");
  });

  it("is for one file: any change to the story or its fixed pictures ends it, but not its place in the list or being shown", () => {
    const hidden = { ...fresh, hidden: true, houseOrder: undefined };
    const r = receipt(hidden, ran(3));
    expect(problems({ ...fresh, hidden: undefined, houseOrder: 12 }, r)).toEqual([]);
    expect(problems({ ...fresh, pitch: `${fresh.pitch} More.` }, r)).toEqual([expect.stringContaining("has changed since its receipt")]);
    const hat = story("littlest-hat");
    const fixed: ThemeConfig = { ...hat, fixedPictures: [{ id: "car", kind: "place", name: "The car", file: "littlest-hat-back-seat.jpg", look: "The back seat of a car", pages: [4] }] };
    const now = storyHash(fixed);
    expect(storyHash(fixed, (f) => Buffer.concat([shippedPicture(f)!, Buffer.from("x")]))).not.toBe(now);
    expect(storyHash(fixed, () => null)).not.toBe(now);
  });

  it("that is broken, or another story's, is no receipt", () => {
    expect(problems(fresh, null)).toEqual([expect.stringContaining("can't be read")]);
    expect(problems(fresh, { ...receipt(fresh, ran(3)), extra: 1 })).toEqual([expect.stringContaining("can't be read")]);
    expect(problems(fresh, { ...receipt(fresh, ran(3)), story: "other" })).toEqual([expect.stringContaining("receipt of another story")]);
  });
});

describe("writing the receipts again after story files changed", () => {
  const again = (c: ThemeConfig, r?: Receipt, reason?: string) => refreshedReceipts([c], r ? { [c.id]: r } : {}, { commit: "abcdef2", reason });
  const changed = { ...old, pitch: `${old.pitch} More.` };

  it("keeps a receipt that still fits, and parks a story from before the gate that changed or has none", () => {
    const passed = receipt(old, ran(1));
    expect(again(old, passed)).toEqual({ write: [], left: [] });
    const [r] = again(changed, passed).write;
    expect(r).toMatchObject({ result: "parked", reason: `Changed since it passed on ${passed.date}, and not tested again yet.`, hash: storyHash(changed) });
    expect(r.parts).toEqual(nothingRun("Not tested yet, as the story is now."));
    expect(problems(changed, r)).toEqual([]);
    expect(again(old).write[0].reason).toBe("Not tested yet.");
    expect(again(changed, { ...passed, result: "parked", reason: "The moon stays in the window." }).write[0].reason).toBe("The moon stays in the window.");
    expect(again(old, undefined, "Why.").write[0].reason).toBe("Why.");
  });

  it("never writes one for a new story", () => {
    expect(again(fresh)).toEqual({ write: [], left: [expect.stringContaining("has no receipt")] });
  });
});

describe("the build", () => {
  const scripts = (JSON.parse(fs.readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }).scripts;
  const check = (cwd: string) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME } as unknown as NodeJS.ProcessEnv;
    try {
      return { code: 0, out: execFileSync(process.execPath, ["--import", "tsx", path.join(cwd, "scripts/check-receipts.ts")], { cwd, env, encoding: "utf8", stdio: "pipe" }) };
    } catch (err) {
      const e = err as { status: number; stderr: string };
      return { code: e.status, out: e.stderr };
    }
  };

  it("checks the receipts before anything else, both ways of building", () => {
    for (const name of ["build", "build:production"]) expect(scripts[name], name).toMatch(/^tsx scripts\/check-receipts\.ts && /);
  });

  it("goes on with a receipt for every story, and stops without one, with no keys and no database", () => {
    // Only what the check needs, in a folder of its own, so the real receipts are never touched.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "receipts-"));
    try {
      for (const d of ["themes", "lib", "scripts"]) fs.cpSync(d, path.join(dir, d), { recursive: true });
      fs.cpSync("public/story-pictures", path.join(dir, "public/story-pictures"), { recursive: true });
      for (const f of ["package.json", "tsconfig.json"]) fs.copyFileSync(f, path.join(dir, f));
      fs.symlinkSync(fs.realpathSync("node_modules"), path.join(dir, "node_modules"));
      for (const s of visible) writeReceipt(makeReceipt(s, { parts: nothingRun("Not run."), reason: "Not tested yet.", commit: "abcdef1" }), dir);
      expect(check(dir)).toMatchObject({ code: 0, out: expect.stringContaining(`all ${visible.length} stories`) });
      fs.rmSync(path.join(dir, "themes/receipts/cottage-hens.json"));
      const stopped = check(dir);
      expect(stopped.code).toBe(1);
      expect(stopped.out).toContain("The Last Hen Home (themes/cottage-hens.json) has no receipt");
      expect(stopped.out).toContain("npm run story-receipt -- --refresh");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
