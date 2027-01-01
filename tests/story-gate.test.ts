import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MORE_FAMILIES } from "@/lib/samples/gateFamilies";
import { peopleIn, SAMPLE_PEOPLE, type SamplePeople } from "@/lib/samples/people";
import { ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { cardPictures, e2eArgs, e2eEnv, freeProblems, planForReading, resultProblem, runGate, type GateOptions, type GateOutcome, type Run, type RunResult } from "@/lib/storyGate";
import { builtInStories, readReceipts, receiptProblems } from "@/lib/storyReceipts";

const visible = builtInStories().filter((s) => !s.hidden);
const planned = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync("workshop/story-maker/phase-1/telling-the-moon-planned.json", "utf8")));
const ID = "the-waving-window";
const config: ThemeConfig = {
  ...planned,
  id: ID,
  name: "The Waving Window",
  ageRange: [3, 8],
  hidden: true,
  starters: [
    {
      ...planned.starters![0],
      id: ID,
      title: "The Waving Window",
      trait: "Attention",
      plan: { ...planned.starters![0].plan!, mustSay: [{ page: 20, any: ["moon"], when: "by" }] },
      hardPages: [{ page: 0, ask: ["Is the moon in the sky?"] }, { page: 5, ask: ["Is the moon missing from the window?", "Is the child at the window?"] }],
    },
  ],
};
const person = (name: string, age: number, look: string): SamplePeople["star"] => ({ kind: "child", name, age, pronouns: "they", look });
const grownUp = (name: string) => ({ kind: "grownup" as const, name, relationship: "Aunt", pronouns: "she" as const, look: `a tall grown-up called ${name}` });
const families: SamplePeople[] = [
  { star: person("Ada", 3, "a three-year-old in a red coat"), family: [grownUp("Bea")], dedication: "For Ada" },
  { star: person("Cy", 5, "a five-year-old in a blue coat"), dedication: "For Cy" },
  { star: person("Dot", 7, "a seven-year-old in a green coat"), family: [grownUp("Eve"), person("Flo", 4, "a four-year-old in a pink coat")], dedication: "For Dot" },
];

let root: string;
/** What the fake story-e2e was asked to make. */
let made: Run[];
const inRoot = (...p: string[]) => path.join(root, ...p);
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
  made = [];
  for (const f of cardPictures(ID, ID)) {
    fs.mkdirSync(path.dirname(inRoot(f)), { recursive: true });
    fs.writeFileSync(inRoot(f), f);
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const COST = { plans: 1.15, words: 0.95, paint: 0.4, book: 4.4 };
/** What a run really leaves behind: result.json and its pictures. */
function leave(run: Run, family: SamplePeople, patch: Partial<RunResult> = {}) {
  fs.mkdirSync(run.out, { recursive: true });
  const painted = run.kind === "paint" || run.kind === "book";
  const pages = Array.from({ length: 20 }, (_, i) => ({ n: i + 1, text: `${family.star.name} looked at the moon, ${i + 1}.`, scene: { action: `Scene ${i + 1}` }, status: "ready", file: run.kind === "book" ? `page-${String(i + 1).padStart(2, "0")}.jpg` : null }));
  const providers = { story: run.kind === "paint" ? "mock" : "anthropic", vision: run.kind === "paint" ? "mock" : "anthropic", moderation: run.kind === "paint" ? "mock" : "anthropic", image: painted ? "gemini" : "mock" };
  const result: RunResult = { story: run.story, until: painted ? "pictures" : run.kind, ok: true, why: "done", providers, title: `${family.star.name} and the Window`, costUsd: COST[run.kind], people: family, outline: { coverScene: { action: "The cover" } }, pages, cover: run.kind === "book" ? "cover.jpg" : null, ...patch };
  fs.writeFileSync(path.join(run.out, "result.json"), JSON.stringify(result));
  const files = run.kind === "paint" ? ["cover-1.jpg", "cover-2.jpg", "page-05-1.jpg", "page-05-2.jpg"] : run.kind === "book" ? ["cover.jpg", ...pages.map((p) => p.file!)] : [];
  for (const f of files) fs.writeFileSync(path.join(run.out, f), `${run.kind} ${f}`);
}
const familyOf = (run: Run) => JSON.parse(fs.readFileSync(run.people, "utf8")) as SamplePeople;
const gate = (o: Partial<GateOptions> = {}) =>
  runGate({
    root,
    config,
    visible,
    registered: config,
    families,
    maxUsd: 10,
    commit: "abcdef1",
    keysWork: async () => true,
    make: async (run) => {
      made.push(run);
      leave(run, familyOf(run));
    },
    ...o,
  });
const receipt = () => readReceipts(root)[ID] as { result: string; reason: string; parts: Record<string, { status: string; note: string }> };
const argsOf = (r: GateOutcome) => JSON.parse(fs.readFileSync(/what is in (\S+args\.json)/.exec(r.lines.join("\n"))![1], "utf8")) as { groups?: string[][]; batches?: string[]; instructions: string; judges: number; extra?: string };
type Asked = Array<{ name: string; file: string; words: string; ask: string[] }>;
/** Kind judges: full marks for whatever the gate just wrote for them, in the form the scripts give back. */
function kind(r: GateOutcome, change: (answer: Record<string, unknown>) => void = () => {}) {
  const args = argsOf(r);
  const all: Array<Record<string, unknown>> = args.groups
    ? args.groups.flat().flatMap((f) => [1, 2, 3].map((judge) => ({ story: path.basename(f, ".md"), judge, score: 9, why: "", stops: [], rules: [] })))
    : args.batches!.flatMap((b) => (JSON.parse(fs.readFileSync(b, "utf8")) as Asked).flatMap((p) => [1, 2].map((judge) => ({ picture: p.name, judge, seen: "", other: [], answers: p.ask.map((question) => ({ question, how: "", answer: "yes" })) }))));
  all.forEach(change);
  return all;
}
/** Goes on with kind judges until the gate waits for `until`, or is through. */
async function goOn(until = "", o: Partial<GateOptions> = {}) {
  let r = await gate(o);
  for (let i = 0; i < 12 && r.lines.some((l) => l.startsWith("The judges are next")) && !(until && r.parts[until as keyof typeof r.parts].note === "Not finished yet."); i++) r = await gate({ ...o, answers: kind(r) });
  return r;
}

describe("the free checks", () => {
  const free = (c: ThemeConfig = config, f = families, registered: ThemeConfig | null = c) => freeProblems(c, { visible, registered, families: f, root });
  const starter = (patch: object): ThemeConfig => ({ ...config, starters: [{ ...config.starters![0], ...patch }] });

  it("pass a story that is ready, and name each thing that is missing", () => {
    expect(free()).toEqual([]);
    expect(free(config, families, null)).toEqual([expect.stringContaining("Register it in themes/index.ts")]);
    expect(free(config, families, { ...config, pitch: `${config.pitch} More.` })).toEqual([expect.stringContaining("not the file the app has")]);
    expect(free(starter({ hardPages: undefined }))).toEqual([expect.stringContaining("at least two hard pages")]);
    expect(free(starter({ plan: undefined }))).toEqual([expect.stringContaining("no page plan and no approved words")]);
    expect(free(starter({ trait: "Gratitude" }))).toEqual([expect.stringContaining("Gratitude is already used by Telling the Moon")]);
    expect(free({ ...config, fixedPictures: [{ id: "window", kind: "place", name: "The window", file: "no-such.jpg", look: "A window seat with cushions", pages: [5] }] })).toEqual([expect.stringContaining("no-such.jpg is missing")]);
    fs.rmSync(inRoot("public/theme-samples", ID, "stories", `${ID}.jpg`));
    expect(free()).toEqual([expect.stringContaining(`npm run theme-samples -- ${ID}`)]);
  });

  it("want three families that differ, and one of the 20 from before the gate needs one", () => {
    expect(free(config, families.slice(0, 2))).toEqual([expect.stringContaining("2 of 3 families")]);
    expect(free(config, [families[0], families[2], families[0]]).join(" ")).toContain("needs no grown-up");
    expect(free({ ...config, needsGrownUp: true }).join(" ")).toContain("Cy's family has no grown-up");
    expect(free({ ...config, supportingCast: [{ name: "Dot the Cat", role: "a cat", look: "gray" }] }).join(" ")).toContain("Dot is also the name of a character");
    const same = families.map((f) => ({ ...f, star: { ...f.star, age: 4 } }));
    expect(free(config, same)).toEqual(["The three stars are all the same age."]);
    const old = { ...config, id: "cottage-hens", hidden: undefined };
    expect(free(old, families.slice(0, 1)).filter((p) => /famil/.test(p))).toEqual([]);
  });

  it("stop the gate before anything is paid, and the receipt says so", async () => {
    const r = await gate({ registered: null });
    expect(r).toMatchObject({ at: "failed", parts: { freeChecks: { status: "failed" }, planRead: { status: "not run" } } });
    expect(made).toEqual([]);
    expect(receipt()).toMatchObject({ result: "partial", reason: expect.stringContaining("It failed at the free checks") });
  });
});

describe("the whole way through", () => {
  it("passes with every part done once, and then the story can be shown", async () => {
    const r = await goOn();
    expect([r.at, r.lines]).toEqual(["passed", []]);
    expect(made.map((m) => m.kind)).toEqual(["plans", "words", "words", "paint", "book"]);
    expect(receipt().result).toBe("passed");
    expect(receiptProblems([{ ...config, hidden: undefined, houseOrder: 12 }], readReceipts(root))).toEqual([]);
    // Everything is saved: nothing is made, asked or paid again.
    const spent = fs.readFileSync(inRoot("workshop/story-gate", ID, "spent.json"), "utf8");
    expect((JSON.parse(spent) as Array<{ usd: number; known: boolean }>).reduce((n, l) => n + l.usd, 0)).toBeCloseTo(1.15 + 2 * 0.95 + 0.4 + 4.4);
    expect((await gate({ keysWork: async () => false })).at).toBe("passed");
    expect(made).toHaveLength(5);
    expect(fs.readFileSync(inRoot("workshop/story-gate", ID, "spent.json"), "utf8")).toBe(spent);
  });

  it("gives the judges neutral names and folders, each family's words to other readers, and the two paintings apart", async () => {
    const plan = argsOf(await gate());
    expect(plan).toMatchObject({ judges: 3, instructions: expect.stringContaining("word-judge.md"), extra: expect.stringContaining("page plans") });
    const words = argsOf(await goOn("words"));
    expect(words.groups).toHaveLength(1);
    const text = fs.readFileSync(words.groups![0][0], "utf8");
    expect(text).toContain("For a child of about 3.");
    expect(text).toContain("Page 20: Ada looked at the moon, 20.");
    const pictures = argsOf(await goOn("hardPages"));
    expect(pictures).toMatchObject({ judges: 2, batches: [expect.any(String), expect.any(String)] });
    const batches = pictures.batches!.map((b) => JSON.parse(fs.readFileSync(b, "utf8")) as Asked);
    expect(batches.map((b) => b.map((p) => fs.readFileSync(p.file, "utf8")))).toEqual([["paint cover-1.jpg", "paint page-05-1.jpg"], ["paint cover-2.jpg", "paint page-05-2.jpg"]]);
    for (const f of [...plan.groups!.flat(), ...words.groups!.flat(), ...batches.flat().map((p) => p.file)]) {
      expect(f).not.toContain(ID);
      expect(path.basename(f)).toMatch(/^(story|picture)-[0-9a-f]{6}\.(md|jpg)$/);
    }
  });

  it("judges the first family's words before the others are paid for", async () => {
    await goOn("words");
    expect(made.map((m) => m.kind)).toEqual(["plans"]);
  });

  it("starts over for a file that changed, and for a picture that changed asks only the judges again", async () => {
    await goOn();
    fs.writeFileSync(inRoot("public/theme-samples", ID, "1.jpg"), "painted again");
    const r = await gate();
    expect(r).toMatchObject({ at: "waiting", parts: { hardPages: { status: "passed" }, cardPictures: { status: "not run" } } });
    const changed = { ...config, pitch: `${config.pitch} More.` };
    const again = await gate({ config: changed, registered: changed });
    expect(again.parts).toMatchObject({ freeChecks: { status: "passed" }, planRead: { status: "not run" } });
    expect(receipt().result).toBe("partial");
  });

  it("is not a pass with fewer families or no whole book, and the receipt says what was not run", async () => {
    const r = await goOn("", { familyCount: 1, noBook: true });
    expect(r.at).toBe("partial");
    expect(made.map((m) => m.kind)).toEqual(["plans", "paint"]);
    expect(receipt()).toMatchObject({ result: "partial", parts: { words: { status: "not run", note: expect.stringContaining("1 of 3 families passed") }, hardPages: { status: "passed" }, wholeBook: { status: "not run", note: "Left out this time (--no-book)." } } });
    expect(receiptProblems([{ ...config, hidden: undefined }], readReceipts(root))).toEqual([expect.stringContaining("not been through the whole gate")]);
  });
});

describe("the judges' answers", () => {
  it("fail the story at the first thing that fails, and nothing more is paid for", async () => {
    const waits = await goOn("words");
    const r = await gate({ answers: kind(waits, (a) => (a.score = 8)) });
    expect(r).toMatchObject({ at: "failed", lines: [expect.stringContaining("The words for Ada: The readers gave 8 on average")] });
    expect(made).toHaveLength(1);
    expect((await gate()).at).toBe("failed");
    expect(receipt().parts.words.status).toBe("failed");
  });

  it("with a rule one reader marked wait for a reason, which counts only once the mark was shown", async () => {
    const one = (a: Record<string, unknown>) => a.judge === 2 && (a.rules = [{ page: 3, rule: "The ending is vague", sentence: "It was." }]);
    const answers = kind(await gate(), one);
    const first = await gate({ answers, ruleOk: "I did not look." });
    expect(first).toMatchObject({ at: "waiting", lines: expect.arrayContaining([expect.stringContaining("a vague ending"), expect.stringContaining("--rule-ok")]) });
    expect((await gate()).at).toBe("waiting");
    const next = await gate({ ruleOk: "Page 1 has the same window." });
    expect(next.parts.planRead).toMatchObject({ status: "passed", note: expect.stringContaining("Page 1 has the same window.") });
  });

  it("fail a hard page on one judge's cannot tell in one painting", async () => {
    let n = 0;
    const r = await gate({ answers: kind(await goOn("hardPages"), (a) => n++ === 3 && ((a.answers as Array<{ answer: string }>)[0].answer = "cannot tell")) });
    expect(r).toMatchObject({ at: "failed", lines: [expect.stringContaining("judge 2 says cannot tell")] });
    expect(made.map((m) => m.kind)).not.toContain("book");
  });

  it("that are incomplete, or for something else, are not saved", async () => {
    const waits = await gate();
    expect((await gate({ answers: kind(waits).slice(1) })).lines).toEqual(["The judges' answers are not complete, so nothing was saved.", expect.stringContaining("Only 2 of 3 readers")]);
    expect((await gate()).parts.planRead.status).toBe("not run");
    const other = await gate({ answers: [{ story: "story-000000", judge: 1, score: 9, why: "", stops: [], rules: [] }] });
    expect(other.lines[0]).toContain("not for anything the gate is waiting for");
  });

  it("don't end the gate while the app's own check flagged a page of the whole book", async () => {
    const make = async (run: Run) => {
      leave(run, familyOf(run));
      if (run.kind !== "book") return;
      const file = path.join(run.out, "result.json");
      const r = JSON.parse(fs.readFileSync(file, "utf8")) as RunResult;
      Object.assign(r.pages[8], { status: "flagged", qaIssues: ["Story: the cup is missing"] });
      fs.writeFileSync(file, JSON.stringify(r));
    };
    const waits = await goOn("wholeBook", { make });
    const r = await gate({ answers: kind(waits) });
    expect(r).toMatchObject({ at: "waiting", lines: expect.arrayContaining([expect.stringContaining("Page 9 was flagged by the app's own check: Story: the cup is missing")]) });
    expect((await gate({ lookOk: "The cup is behind the jug." })).at).toBe("passed");
  });
});

describe("the money", () => {
  it("is set aside before a run, and a run that would go over the limit is never started", async () => {
    const r = await goOn("", { maxUsd: 3 });
    expect(r).toMatchObject({ at: "waiting", lines: [expect.stringContaining("Stopped before the words for Dot: it may cost $1.50, $2.10 is spent on this story, and the limit is $3.00.")] });
    expect(made.map((m) => m.kind)).toEqual(["plans", "words"]);
    expect(receipt().result).toBe("partial");
  });

  it("counts a run that died in full, keeps what there is, and never saves it as a result", async () => {
    const r = await goOn("", { make: async () => Promise.reject(new Error("See log.txt.")) });
    expect(r).toMatchObject({ at: "failed", lines: [expect.stringContaining("There is no result to read. See log.txt.")] });
    expect(JSON.parse(fs.readFileSync(inRoot("workshop/story-gate", ID, "spent.json"), "utf8"))).toMatchObject([{ usd: 1.8, known: false }]);
    // A later run works, and both are counted.
    await goOn("words");
    expect(JSON.parse(fs.readFileSync(inRoot("workshop/story-gate", ID, "spent.json"), "utf8"))).toMatchObject([{ usd: 1.8 }, { usd: 1.15, known: true }]);
  });

  it("--again makes the results once more, and the receipt tells how many tries it took", async () => {
    await goOn();
    const r = await goOn("", { maxUsd: 20, again: undefined });
    expect(r.at).toBe("passed");
    await gate({ maxUsd: 20, again: "pictures" });
    expect(made.map((m) => m.kind)).toEqual(["plans", "words", "words", "paint", "book", "paint"]);
    // The drawings that still fit are used again.
    expect(made.at(-1)!.keep).toContain("earlier-1");
    expect((await goOn()).receipt).toMatchObject({ result: "passed", reason: expect.stringContaining("This was try 2") });
  });
});

describe("without keys that work", () => {
  const noKeys = { keysWork: async () => false };
  const jobsIn = (r: GateOutcome) => JSON.parse(r.lines.find((l) => l.startsWith("{"))!) as { number: number; jobs: Array<{ id: string; script: string; max: number; args: string[] }> };
  /** What the job leaves on claude/story-results. */
  const job = (jobs: ReturnType<typeof jobsIn>, patch: Partial<RunResult> = {}) => {
    const folder = inRoot("fetched", `run-${jobs.number}`);
    for (const j of jobs.jobs) {
      const at = (flag: string) => j.args[j.args.indexOf(flag) + 1];
      const paint = j.args.includes("--paint");
      const family = paint ? families[0] : (JSON.parse(fs.readFileSync(inRoot(at("--people")), "utf8")) as SamplePeople);
      leave({ kind: paint ? "paint" : j.args.includes("--first-pages") ? "book" : (at("--until") as "plans"), story: at("--story"), people: "", out: path.join(folder, j.id), practice: false }, family, patch);
    }
    return folder;
  };

  it("says exactly what to give the GitHub job, and takes its results back", async () => {
    fs.mkdirSync(inRoot("workshop/story-reliability"), { recursive: true });
    fs.writeFileSync(inRoot("workshop/story-reliability/next.json"), '{"number": 7, "jobs": []}');
    let r = await goOn("words", noKeys);
    r = await gate({ ...noKeys });
    const asked = jobsIn(r);
    expect(asked.number).toBe(8);
    expect(asked.jobs).toEqual([{ id: expect.stringMatching(/^gate-[0-9a-f]{8}-plans-[0-9a-f]{6}$/), script: "story-e2e", max: 1.5, args: ["--story", ID, "--people", expect.stringMatching(/^workshop\/story-gate\/the-waving-window\/\w+\/people-\w+\.json$/), "--until", "plans"] }]);
    // As run.sh reads them.
    for (const j of asked.jobs) expect(j.id).toMatch(/^[a-z0-9-]{1,40}$/);
    r = await gate({ ...noKeys, results: job(asked) });
    expect(r.lines[0]).toContain("The judges are next");
    r = await gate({ ...noKeys, answers: kind(r) });
    expect(jobsIn(r).jobs).toHaveLength(2);
    // All the way, the painter's job included.
    for (let i = 0; i < 12 && r.at === "waiting"; i++) r = await gate({ ...noKeys, ...(r.lines.some((l) => l.startsWith("{")) ? { results: job(jobsIn(r)) } : { answers: kind(r) }) });
    expect(r.at).toBe("passed");
    expect(made).toEqual([]);
  });

  it("asks the job for the painter with the word its workflow looks for", async () => {
    let r = await goOn("hardPages", { keysWork: async (k) => k !== "paint" });
    r = await gate({ keysWork: async (k) => k !== "paint" });
    expect(jobsIn(r).jobs[0].args).toEqual(["--story", ID, "--paint", expect.stringMatching(/plans-\w+\/result\.json$/), "--pages", "0,5", "--times", "2", "--until", "pictures"]);
  });

  it("refuses a practice run from the job, and saves nothing of it", async () => {
    let r = await goOn("words", noKeys);
    r = await gate(noKeys);
    const mock = job(jobsIn(r), { providers: { story: "mock", image: "mock", vision: "mock", moderation: "mock" }, costUsd: 0 });
    expect(await gate({ ...noKeys, results: mock })).toMatchObject({ at: "failed", lines: [expect.stringContaining("practice run")] });
    expect((await gate(noKeys)).lines[0]).toContain("The keys here don't reach");
  });
});

describe("practice", () => {
  const practice: Partial<GateOptions> = { practice: true, keysWork: async () => false, make: async (run) => (made.push(run), leave(run, familyOf(run), { providers: { story: "mock", image: "mock", vision: "mock", moderation: "mock" }, costUsd: 0 })) };

  it("goes the whole way for nothing, never writes a receipt, and never counts as real", async () => {
    const r = await goOn("", practice);
    expect([r.at, r.receipt]).toEqual(["passed", null]);
    expect(made.every((m) => m.practice)).toBe(true);
    expect(readReceipts(root)).toEqual({});
    expect(fs.existsSync(inRoot("workshop/story-gate", ID))).toBe(false);
    expect((await gate()).parts.planRead.status).toBe("not run");
  });

  it("uses no key and no real service, and a real run uses only what it needs", () => {
    expect(e2eEnv({ kind: "book", practice: true })).toMatchObject({ STORY_PROVIDER: "mock", IMAGE_PROVIDER: "mock", VISION_PROVIDER: "mock", MODERATION_PROVIDER: "mock", ANTHROPIC_API_KEY: "", STORYSTAR_ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", OPENAI_API_KEY: "" });
    expect(e2eEnv({ kind: "plans", practice: false })).toMatchObject({ STORY_PROVIDER: "anthropic", IMAGE_PROVIDER: "mock" });
    expect(e2eEnv({ kind: "paint", practice: false })).toMatchObject({ STORY_PROVIDER: "mock", VISION_PROVIDER: "mock", IMAGE_PROVIDER: "gemini", GEMINI_PAGE_SIZE: "1K" });
    expect(e2eEnv({ kind: "book", practice: false })).toMatchObject({ STORY_PROVIDER: "anthropic", VISION_PROVIDER: "anthropic", MODERATION_PROVIDER: "anthropic", IMAGE_PROVIDER: "gemini" });
  });
});

describe("a run's result", () => {
  const run: Run = { kind: "book", story: ID, people: "", out: "", practice: false };
  const o = { length: 20, family: families[0], has: () => true };
  const good = (): RunResult => {
    leave({ ...run, out: inRoot("one") }, families[0]);
    return JSON.parse(fs.readFileSync(inRoot("one/result.json"), "utf8")) as RunResult;
  };

  it("is used only when every service that matters was real, it cost something, and it is whole", () => {
    expect(resultProblem(good(), run, o)).toBeNull();
    for (const p of ["story", "image", "vision", "moderation"]) expect(resultProblem({ ...good(), providers: { ...good().providers, [p]: "mock" } }, run, o), p).toContain("practice run");
    expect(resultProblem({ ...good(), costUsd: 0 }, run, o)).toContain("cost nothing");
    expect(resultProblem({ ...good(), story: "other" }, run, o)).toContain("another story");
    expect(resultProblem({ ...good(), people: families[1] }, run, o)).toContain("another family");
    expect(resultProblem({ ...good(), ok: false, why: "stopped at $4" }, run, o)).toContain("stopped at $4");
    expect(resultProblem({ ...good(), until: "plans" }, run, o)).toContain("went as far as plans");
    expect(resultProblem({ ...good(), pages: good().pages.slice(1) }, run, o)).toContain("all 20 pages");
    expect(resultProblem(good(), run, { ...o, has: (f) => f !== "page-03.jpg" })).toContain("page-03.jpg");
    expect(resultProblem(null, run, o)).toContain("no result");
  });

  // These options come with lib/samples/storyRun.ts, which another branch adds: until the two are merged there is nothing to check.
  it.skipIf(!fs.existsSync("lib/samples/storyRun.ts"))("is asked for with options story-e2e has", () => {
    const known = fs.readFileSync("scripts/story-e2e.ts", "utf8");
    const used = [e2eArgs(run), e2eArgs({ ...run, kind: "plans" }), e2eArgs({ ...run, kind: "paint", from: "r.json", pages: [0, 5], keep: "earlier" })].flat().filter((a) => a.startsWith("--"));
    for (const flag of new Set(used)) expect(known, flag).toMatch(new RegExp(`${flag.slice(2)}"?: \\{ type:`));
  });
});

describe("the families for the gate (lib/samples/gateFamilies.ts)", () => {
  it("are made up, never in two books, and only for stories there are", () => {
    const own = Object.values(SAMPLE_PEOPLE);
    const names = [...own, ...Object.values(MORE_FAMILIES).flat()].flatMap(peopleIn).map((p) => p.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    const ids = builtInStories().flatMap((t) => t.starters?.map((s) => s.id) ?? []);
    for (const id of Object.keys(MORE_FAMILIES)) expect(ids).toContain(id);
    for (const p of Object.values(MORE_FAMILIES).flat().flatMap(peopleIn)) expect(p.look.length, p.name).toBeLessThanOrEqual(240);
  });
});

describe("the plan as the judges read it", () => {
  it("has a line for every page and the samples with nobody's name in them", () => {
    const text = planForReading(config)("story-1");
    expect(text).toContain("Name: story-1.");
    expect(text.match(/^Page \d+: /gm)).toHaveLength(20);
    expect(text).toContain("(How it will sound: ");
    expect(text).not.toMatch(/[{}]/);
    const hat = planForReading(builtInStories().find((s) => s.id === "littlest-hat")!)("story-2");
    expect(hat).not.toMatch(/[{}]/);
  });
});
