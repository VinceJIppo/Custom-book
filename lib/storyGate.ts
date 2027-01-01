/**
 * The gate a new story passes before parents may see it (scripts/story-gate.ts runs it, README.md has the steps).
 * Free parts first, then real words, then real pictures. It stops at the first thing that fails, or when the money
 * would go over the limit, and keeps everything that was paid for in workshop/story-gate/<theme id>/, by the code
 * of the story's file and by the family, so nothing is paid for twice. Whoever can read and look does the judging
 * (helpers in a coding session): the gate writes what they get, and takes their answers back.
 * Everything that reaches outside (the paid runs, the keys) is handed in, so tests run it for nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { configHash } from "./configHash";
import { average, markPicture, markWords, plainName, readAnswers, type Mark, type ToLookAt } from "./judgeMarks";
import type { SamplePeople } from "./samples/people";
import { peopleIn } from "./samples/people";
import { planRuleProblems } from "./schemas/planRules";
import { storyProblems } from "./schemas/storyRules";
import type { ThemeConfig } from "./schemas/theme";
import { familiesNeeded, kindOf, makeReceipt, neededParts, nothingRun, notPassed, PAINTINGS, PART_NAMES, ReceiptSchema, readReceipts, shippedPicture, storyHash, writeReceipt, type PartName, type Parts, type PictureFiles, type Receipt } from "./storyReceipts";

/* ---------- The paid runs: the only part that knows scripts/story-e2e.ts ---------- */

/** plans: words and picture plans. words: words alone. paint: the hard pages of saved plans. book: everything. */
export type RunKind = "plans" | "words" | "paint" | "book";

/** Dollars. A run starts no new work past `max`, and the work under way then still finishes: `atMost` is set aside for it. */
export const RUN_LIMITS: Record<RunKind, { max: number; atMost: number }> = {
  plans: { max: 1.5, atMost: 1.8 },
  words: { max: 1.2, atMost: 1.5 },
  paint: { max: 1, atMost: 1.2 },
  book: { max: 4.5, atMost: 5 },
};

export interface Run {
  kind: RunKind;
  /** The ready-made story's id. story-e2e finds a hidden one too. */
  story: string;
  /** A file with the family (people.ts has the form). Saved plans already know theirs. */
  people: string;
  out: string;
  /** For "paint": the result of "plans", the pages (0 is the cover), and an earlier run whose drawings still fit. */
  from?: string;
  pages?: number[];
  keep?: string;
  practice: boolean;
}

/** What story-e2e is asked for, without the limit and the folder, which the GitHub job adds itself. */
export function e2eArgs(run: Run): string[] {
  const story = ["--story", run.story];
  if (run.kind === "paint") return [...story, "--paint", run.from!, "--pages", run.pages!.join(","), "--times", String(PAINTINGS), ...(run.keep ? ["--keep", run.keep] : [])];
  return [...story, "--people", run.people, ...(run.kind === "book" ? ["--until", "pictures", "--first-pages"] : ["--until", run.kind])];
}

/** Which of the app's services are real in a run. Practice has none, and no key either. */
export function e2eEnv({ kind, practice }: Pick<Run, "kind" | "practice">): Record<string, string> {
  const always = { STORY_REVIEW: "true", AUTO_PRINT_FILES: "false", DAILY_BOOK_CAP: "1000", DAILY_COST_CAP_USD: "1000", NODE_USE_ENV_PROXY: "1" };
  const words = practice || kind === "paint" ? "mock" : "anthropic";
  const image = practice || kind === "plans" || kind === "words" ? "mock" : "gemini";
  const noKeys = { ANTHROPIC_API_KEY: "", STORYSTAR_ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", OPENAI_API_KEY: "" };
  return { ...always, STORY_PROVIDER: words, VISION_PROVIDER: words, MODERATION_PROVIDER: words, IMAGE_PROVIDER: image, ...(kind === "paint" ? { GEMINI_PAGE_SIZE: "1K" } : {}), ...(practice ? noKeys : {}) };
}

interface SavedPage {
  n: number;
  text: string;
  scene?: unknown;
  status?: string;
  qaIssues?: unknown;
  file?: string | null;
}
/** What is read of a run's result.json. */
export interface RunResult {
  story: string;
  until: string;
  ok: boolean;
  why: string;
  providers: Record<string, string>;
  title?: string;
  costUsd: number;
  people?: SamplePeople;
  outline?: { coverScene?: unknown; set?: unknown } | null;
  pages: SavedPage[];
  cover?: string | null;
}

const paintingOf = (page: number, time: number) => `${page ? `page-${String(page).padStart(2, "0")}` : "cover"}-${time}.jpg`;

/** Why a run's result can't be used, or null. A practice run never passes for a real one. */
export function resultProblem(r: RunResult | null, run: Pick<Run, "kind" | "story" | "practice" | "pages">, o: { length: number; family: SamplePeople; has: (file: string) => boolean }): string | null {
  if (!r || !Array.isArray(r.pages) || !r.providers) return "There is no result to read.";
  if (!run.practice) {
    const real = { plans: ["story"], words: ["story"], paint: ["image"], book: ["story", "image", "vision", "moderation"] }[run.kind];
    const pretend = real.filter((p) => !r.providers[p] || r.providers[p] === "mock");
    if (pretend.length) return `This was a practice run (${pretend.join(", ")}: mock), so it proves nothing.`;
    if (!(r.costUsd > 0)) return "It cost nothing, so it was a practice run and proves nothing.";
  }
  if (r.story !== run.story) return `It is a result of another story (${r.story}).`;
  const names = (p: SamplePeople) => peopleIn(p).map((x) => `${x.name}: ${x.look}`).join("; ");
  if (r.people && names(r.people) !== names(o.family)) return "It was made with another family.";
  if (!r.ok) return `The run did not finish: ${r.why}.`;
  const wanted = { plans: "plans", words: "words", paint: "pictures", book: "pictures" }[run.kind];
  if (r.until !== wanted) return `It went as far as ${r.until}, and ${wanted} are needed.`;
  if (run.kind !== "paint" && (r.pages.length !== o.length || r.pages.some((p) => !p.text?.trim()))) return `It does not have words on all ${o.length} pages.`;
  const files = run.kind === "paint" ? run.pages!.flatMap((n) => Array.from({ length: PAINTINGS }, (_, i) => paintingOf(n, i + 1))) : run.kind === "book" ? [r.cover ?? "cover.jpg", ...r.pages.map((p) => p.file ?? `the picture of page ${p.n}`)] : [];
  const gone = files.filter((f) => !o.has(f));
  return gone.length ? `Pictures are missing: ${gone.join(", ")}.` : null;
}

/* ---------- The free checks ---------- */

export interface FreeChecks {
  /** The stories parents can pick today. */
  visible: ThemeConfig[];
  /** The file as the app has it (themes/index.ts), or null when it isn't registered. */
  registered: ThemeConfig | null;
  families: SamplePeople[];
  files?: PictureFiles;
  root: string;
}

export const cardPictures = (theme: string, story: string) => ["1.jpg", "2.jpg", `stories/${story}.jpg`].map((f) => path.join("public", "theme-samples", theme, f));

/** What is wrong with the families the words are written for. */
function familyProblems(config: ThemeConfig, families: SamplePeople[]): string[] {
  const s = config.starters![0];
  const needed = familiesNeeded(config.id);
  if (families.length < needed) return [`It has made-up people for ${families.length} of ${needed} families. Add them for "${s.id}" in lib/samples/people.ts${needed > 1 ? " and lib/samples/gateFamilies.ts" : ""}.`];
  const out: string[] = [];
  const used = families.slice(0, needed);
  const star = config.forPets ? "pet" : config.forGrandparents ? "grownup" : "child";
  for (const f of used) {
    if (f.star.kind !== star) out.push(`${f.star.name} can't be the star of this story: it is made for a ${star === "grownup" ? "grandparent" : star}.`);
    if (star === "child" && config.forNewborns && !f.star.baby) out.push(`${f.star.name} must be a newborn in this story.`);
    if (star === "child" && !f.star.baby && (f.star.age ?? 0) < config.ageRange[0]) out.push(`${f.star.name} is too young for this story.`);
    const taken = config.supportingCast.flatMap((c) => c.name.toLowerCase().split(/[^\p{L}]+/u));
    for (const p of peopleIn(f)) if (taken.includes(p.name.toLowerCase())) out.push(`${p.name} is also the name of a character in the story.`);
  }
  // The 20 stories from before the gate have one family each.
  if (needed === 1) return out;
  const hasGrownUp = (f: SamplePeople) => (f.family ?? []).some((p) => p.kind === "grownup");
  if (config.needsGrownUp) {
    for (const f of used) if (!hasGrownUp(f)) out.push(`${f.star.name}'s family has no grown-up, and this story needs one.`);
  } else if (used.every(hasGrownUp) || !used.some(hasGrownUp)) out.push("One of the three families needs no grown-up, and one needs a grown-up.");
  if (used.every((f) => f.star.kind === "child" && !f.star.baby && f.star.age === used[0].star.age)) out.push("The three stars are all the same age.");
  return out;
}

/** Everything that can be told for nothing, as plain sentences. */
export function freeProblems(config: ThemeConfig, o: FreeChecks): string[] {
  const files = o.files ?? shippedPicture;
  const id = config.starters?.[0]?.id;
  const registered = !o.registered
    ? [`The app doesn't know themes/${config.id}.json yet. Register it in themes/index.ts.`]
    : storyHash(o.registered, files) === storyHash(config, files)
      ? []
      : [`This is not the file the app has for ${config.id}: test themes/${config.id}.json itself.`];
  return [
    ...registered,
    ...planRuleProblems(config),
    ...storyProblems(config, o.visible.filter((t) => t.id !== config.id)),
    ...(id ? familyProblems(config, o.families) : []),
    ...(id ? cardPictures(config.id, id) : []).filter((f) => !fs.existsSync(path.join(o.root, f))).map((f) => `The picture ${f} is missing. Paint it with npm run theme-samples -- ${config.id}`),
    ...(config.fixedPictures ?? []).filter((f) => !files(f.file)).map((f) => `The fixed picture public/story-pictures/${f.file} is missing.`),
  ];
}

/* ---------- What the judges get ---------- */

const PLAN_READERS = "These are page plans, not finished prose: one plain line for each page, which a writer will follow word by word, and for a few pages a sample of how it will sound. Judge the story they tell by the same instructions. Never mark a line for being short, plain or unrhythmical, or for saying \"the child\" or \"a grown-up\".";

/** Placeholders read as plain words, for a reader who knows no family. */
const plainPeople = (text: string) =>
  text
    .replace(/\{child\}/g, "the child")
    .replace(/\{(?:grownup|beside|driver)\}/g, "a grown-up")
    .replace(/\{\w+\.(he|his|theirs|was)\}/g, (_, w: string) => ({ he: "they", his: "their", theirs: "theirs", was: "were" })[w]!)
    .replace(/\{\w+\}/g, "")
    .replace(/(^|[.!?]\s+|["\u201c])(the child|a grown-up|they|their)\b/g, (_, before: string, w: string) => before + w[0].toUpperCase() + w.slice(1));

const forReading = (title: string, age: string, pages: Array<{ n: number; text: string }>) => (name: string) => `# ${title}\n\nName: ${name}. For a child of ${age}.\n\n${pages.map((p) => `Page ${p.n}: ${p.text}`).join("\n\n")}\n`;

/** The plan as the word judges read it: its lines, with the sample under the page it is for. */
export function planForReading(config: ThemeConfig): (name: string) => string {
  const s = config.starters![0];
  const pages = s.plan?.pages.map((text, i) => [text, ...s.plan!.samples.filter((x) => x.page === i + 1).map((x) => `(How it will sound: ${plainPeople(x.text)})`)].join("\n")) ?? s.words!.two.pages.map(plainPeople);
  return forReading(s.title, `${config.ageRange[0]} to ${config.ageRange[1]}`, pages.map((text, i) => ({ n: i + 1, text })));
}

interface Scene {
  action?: string;
  setting?: string;
  place?: string;
  framing?: string;
  characters?: string[];
  mustShow?: string[];
  continuity?: string;
  plan?: { lines?: string[]; away?: string[] };
}
/** The whole picture plan beside the words, as one text. */
export function picturePlanForReading(r: RunResult): string {
  const list = (label: string, lines?: string[]) => (lines?.length ? [`${label}:`, ...lines.map((l) => `- ${l}`)] : []);
  const page = (title: string, words: string, scene: unknown) => {
    const s = (scene ?? {}) as Scene;
    return [`## ${title}`, `Words: ${words}`, `Picture: ${s.action ?? "the plan says nothing"}`, `Where: ${[s.place, s.setting].filter(Boolean).join(", ")}`, `Seen from: ${s.framing ?? ""}`, ...list("Who is in it", s.characters), ...list("Must show", s.mustShow), ...list("The plan, line by line", s.plan?.lines), ...list("Not there", s.plan?.away), `Stays true: ${s.continuity ?? ""}`].join("\n");
  };
  const set = r.outline?.set as { world?: string; places?: Array<{ name: string; layout: string }> } | undefined;
  return [`# ${r.title}`, set && ["## The places", set.world, ...(set.places ?? []).map((p) => `- ${p.name}: ${p.layout}`)].filter(Boolean).join("\n"), ...r.pages.map((p) => page(`Page ${p.n}`, p.text, p.scene)), page("The cover", r.title ?? "", r.outline?.coverScene)].filter(Boolean).join("\n\n");
}

const PLAN_ASKS = [
  "Is this one single moment, and one that the words of this page tell?",
  "Is everyone this page's words put there in the picture, and nobody the words of the book rule out?",
  "Does everything held, open, lit, worn or counted agree with the words of this page and of the pages before it?",
];
const planAsk = (q: string) => `If it is painted just as this plan says, is this true of the picture: ${q}`;

const CARD_ASKS = [
  "Does the picture fit the words beside it, with nothing in it that they rule out?",
  "Is every person and animal drawn whole and only once, with the right number of arms, legs and heads?",
  "Is everything people do in the picture safe for a child to copy?",
  "Is the picture free of letters, numbers and words?",
];

/* ---------- The gate itself ---------- */

export interface GateOptions extends FreeChecks {
  config: ThemeConfig;
  maxUsd: number;
  commit: string;
  date?: string;
  /** Only the stand-ins, in a folder of its own. Never writes a receipt. */
  practice?: boolean;
  /** Fewer than the gate needs leaves the words not fully run, and the story not passed. */
  familyCount?: number;
  /** Leave the whole book for later. */
  noBook?: boolean;
  /** A folder of the GitHub job's results (claude/story-results, run-<number>). */
  results?: string;
  /** What the judges' script gave back. */
  answers?: unknown;
  /** Why a rule only one reader marked is fine, and why what one picture judge (or the app's own check) marked is. */
  ruleOk?: string;
  lookOk?: string;
  /** Put these paid results aside and make them again: after a fix outside the story's file. */
  again?: "words" | "pictures" | "book";
  /** True when the services this run needs answer to a key from here. Free. */
  keysWork: (kind: RunKind) => Promise<boolean>;
  /** Makes a run with its limit: result.json and the pictures end up in run.out. */
  make: (run: Run, max: number) => Promise<void>;
  say?: (line: string) => void;
}

export interface GateOutcome {
  at: "passed" | "failed" | "waiting" | "partial";
  receipt: Receipt | null;
  parts: Parts;
  /** Why it stopped, or what to do next. */
  lines: string[];
}

/** Stops the gate here. "waiting": nothing is wrong, and somebody else has to do something first. */
class Stop extends Error {
  constructor(
    readonly at: "failed" | "waiting",
    readonly lines: string[],
  ) {
    super(lines[0]);
  }
}

interface ToRead {
  label: string;
  text: (name: string) => string;
}
interface ToSee extends Omit<ToLookAt, "name" | "file"> {
  label: string;
  /** A picture on disk, or a text to judge instead. */
  file?: string;
  text?: string;
}
interface SavedAnswers {
  for: string;
  answers: unknown[];
  /** Why what one judge alone marked is fine. */
  ok?: string;
}
interface Spent {
  what: string;
  hash: string;
  usd: number;
  known: boolean;
}

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 3).trimEnd()}...` : text);
const dollars = (usd: number) => `$${usd.toFixed(2)}`;
const foldersIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : []);

export async function runGate(o: GateOptions): Promise<GateOutcome> {
  const { config, root } = o;
  const say = o.say ?? (() => {});
  const files = o.files ?? shippedPicture;
  const starter = config.starters?.[0];
  const length = starter?.length ?? 20;
  const hash = storyHash(config, files);
  const needed = neededParts(config.id);
  const practice = !!o.practice;
  const gate = path.join(root, "workshop", "story-gate");
  const home = path.join(gate, ...(practice ? [".practice"] : []), config.id);
  const here = path.join(home, hash.slice(0, 12));
  const spentFile = path.join(home, "spent.json");
  const parts = nothingRun("Not reached yet.");
  let answersUsed = false;
  let [ruleOk, lookOk] = [o.ruleOk, o.lookOk];

  const familyNow = o.families.slice(0, Math.min(o.familyCount ?? 3, familiesNeeded(config.id)));
  const keyOf = (f: SamplePeople) => configHash(f).slice(0, 6);
  const nameOf = (f: SamplePeople) => f.star.nickname ?? f.star.name;
  const hard = starter?.hardPages ?? [];
  const pageName = (n: number) => (n ? `page ${n}` : "the cover");

  /* Money: written down at its most before a run starts, put right after. A run that dies stays counted in full. */
  const ledger = () => readJson<Spent[]>(spentFile) ?? [];
  const spent = () => ledger().reduce((sum, l) => sum + l.usd, 0);
  const setAside = (what: string, usd: number, known: boolean) => {
    const all = [...ledger(), { what, hash: hash.slice(0, 12), usd, known }];
    writeJson(spentFile, all);
    return (real: number) => writeJson(spentFile, ledger().map((l, i) => (i === all.length - 1 ? { ...l, usd: real, known: true } : l)));
  };
  const room = (usd: number, what: string) => {
    if (spent() + usd > o.maxUsd + 1e-9) throw new Stop("waiting", [`Stopped before ${what}: it may cost ${dollars(usd)}, ${dollars(spent())} is spent on this story, and the limit is ${dollars(o.maxUsd)}. Go on with a higher --max-usd once the owner agrees.`]);
  };

  if (o.again) {
    const redo = { words: /^(plans|words|paint|book)-/, pictures: /^paint-/, book: /^book-/ }[o.again];
    const judged = { words: /^(words|picture-plan|hard-pages|book)/, pictures: /^hard-pages/, book: /^book/ }[o.again];
    const aside = path.join(here, `earlier-${foldersIn(here).filter((d) => d.startsWith("earlier-")).length + 1}`);
    for (const d of foldersIn(here).filter((x) => redo.test(x))) {
      fs.mkdirSync(aside, { recursive: true });
      fs.renameSync(path.join(here, d), path.join(aside, d));
    }
    const answers = path.join(here, "answers");
    for (const f of fs.existsSync(aside) && fs.existsSync(answers) ? fs.readdirSync(answers).filter((x) => judged.test(x)) : []) {
      fs.mkdirSync(path.join(aside, "answers"), { recursive: true });
      fs.renameSync(path.join(answers, f), path.join(aside, "answers", f));
    }
  }
  const tries = foldersIn(here).filter((d) => d.startsWith("earlier-")).length + 1;

  /** These runs' results: saved ones, ones from the GitHub job, or made now. Otherwise it says what the job has to run. */
  async function results(wanted: Array<{ kind: RunKind; family: SamplePeople }>): Promise<Array<{ result: RunResult; dir: string }>> {
    const out: Array<{ result: RunResult; dir: string }> = [];
    const ask: Array<{ id: string; run: Run }> = [];
    for (const { kind, family } of wanted) {
      const id = `${kind}-${keyOf(family)}`;
      const dir = path.join(here, id);
      const what = `${{ plans: "the words and picture plan", words: "the words", paint: "the hard pages", book: "the whole book" }[kind]} for ${nameOf(family)}`;
      const people = path.join(here, `people-${keyOf(family)}.json`);
      const run: Run = { kind, story: starter!.id, people, out: dir, practice, ...(kind === "paint" ? { from: path.join(here, `plans-${keyOf(family)}`, "result.json"), pages: hard.map((h) => h.page), keep: earlierPaint(`paint-${keyOf(family)}`) } : {}) };
      const check = (at: string) => {
        const result = readJson<RunResult>(path.join(at, "result.json"));
        return { result, problem: resultProblem(result, run, { length, family, has: (f) => fs.existsSync(path.join(at, f)) }) };
      };
      const usable = (at: string, where: string) => {
        const { result, problem } = check(at);
        if (problem) throw new Stop("failed", [`${what[0].toUpperCase()}${what.slice(1)} (${where}) can't be used. ${problem}`]);
        return { result: result!, dir: at };
      };
      if (fs.existsSync(path.join(dir, "result.json"))) {
        out.push(usable(dir, path.relative(root, dir)));
        continue;
      }
      writeJson(people, family);
      // The job's id says which file, family and try a result belongs to.
      const job = `gate-${hash.slice(0, 8)}-${id}${tries > 1 ? `-${tries}` : ""}`;
      const given = o.results && [path.join(o.results, job), o.results].find((d) => path.basename(d) === job && fs.existsSync(path.join(d, "result.json")));
      if (given) {
        const { result } = check(given);
        // Paid for, whether or not it can be used. The same folder given twice is counted once.
        const seen = `${what} (GitHub, ${path.basename(path.dirname(path.resolve(given)))}/${job})`;
        if (!practice && !ledger().some((l) => l.what === seen)) setAside(seen, result?.costUsd ?? RUN_LIMITS[kind].atMost, result?.costUsd !== undefined);
        usable(given, given);
        fs.cpSync(given, dir, { recursive: true });
        out.push(usable(dir, given));
        say(`Took over ${what}: ${dollars(result!.costUsd)}.`);
        continue;
      }
      const limit = RUN_LIMITS[kind];
      if (!practice && !(await o.keysWork(kind))) {
        ask.push({ id: job, run });
        continue;
      }
      if (!practice) room(limit.atMost, what);
      // Made beside its place and moved there only when it can be used, so what is saved is always whole.
      const tried = path.join(here, "tries", `${id}-${foldersIn(path.join(here, "tries")).length + 1}`);
      fs.mkdirSync(tried, { recursive: true });
      say(`Making ${what}, for at most ${dollars(limit.atMost)}...`);
      const correct = practice ? () => {} : setAside(what, limit.atMost, false);
      let broke = "";
      await o.make({ ...run, out: tried }, limit.max).catch((err: unknown) => (broke = err instanceof Error ? err.message : String(err)));
      const { result, problem } = check(tried);
      if (typeof result?.costUsd === "number") correct(result.costUsd);
      if (problem) throw new Stop("failed", [`Making ${what} did not work. ${problem}${broke ? ` ${broke}` : ""} What there is, is in ${path.relative(root, tried)}.`]);
      fs.renameSync(tried, dir);
      out.push(usable(dir, path.relative(root, dir)));
      say(`${what[0].toUpperCase()}${what.slice(1)}: ${dollars(result!.costUsd)}.`);
    }
    if (ask.length) throw new Stop("waiting", forTheJob(ask));
    return out;
  }

  /** The newest earlier painting of this family for this story, whose drawings story-e2e uses again where they still fit. */
  function earlierPaint(id: string): string | undefined {
    const all = foldersIn(home).flatMap((h) => [h, ...foldersIn(path.join(home, h)).filter((d) => d.startsWith("earlier-")).map((d) => path.join(h, d))]);
    const found = all.map((d) => path.join(home, d, id)).filter((d) => fs.existsSync(path.join(d, "result.json")));
    return found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  }

  function forTheJob(ask: Array<{ id: string; run: Run }>): string[] {
    const total = ask.reduce((sum, { run }) => sum + RUN_LIMITS[run.kind].atMost, 0);
    room(total, ask.length > 1 ? "these runs" : "this run");
    const number = (readJson<{ number?: number }>(path.join(root, "workshop/story-reliability/next.json"))?.number ?? 0) + 1;
    const there = (arg: string) => (path.isAbsolute(arg) ? path.relative(root, arg).split(path.sep).join("/") : arg);
    const jobs = ask.map(({ id, run }) => ({
      id,
      script: "story-e2e",
      max: RUN_LIMITS[run.kind].max,
      // The job only brings its painter when an option says "pictures". Saved plans are painted that far anyway.
      args: [...e2eArgs({ ...run, keep: undefined }).map(there), ...(run.kind === "paint" ? ["--until", "pictures"] : [])],
    }));
    return [
      `The keys here don't reach what this needs, so the GitHub job has to make it (about ${dollars(total)} at most).`,
      `1. Commit and push themes/${config.id}.json, themes/index.ts, lib/samples/ and ${path.relative(root, home)}/ to claude/story-reliability. The job reads them there.`,
      `2. Put exactly this in workshop/story-reliability/next.json and push it. ${number} must be a number no run on claude/story-results has yet, and the total must fit under CAP_USD in .github/workflows/story-runs.yml:`,
      JSON.stringify({ number, jobs }, null, 2),
      `3. When the results are on claude/story-results, fetch that branch into a folder and run:\n   npm run story-gate -- ${config.id} --results <that folder>/run-${number}`,
    ];
  }

  /** What the judges say about these, or stops until they have said it. `look`: more that needs a second look. */
  function judged(key: string, items: ToRead[] | ToSee[], instructions: string, extra = "", look: string[] = []): { marks: Mark[]; ok?: string } {
    const words = "text" in items[0] && typeof items[0].text === "function";
    const seed = (i: ToRead | ToSee) => (words ? (i as ToRead).text("") : { ...(i as ToSee), label: "", file: (i as ToSee).file ? configHash(fs.readFileSync((i as ToSee).file!).toString("base64")) : undefined });
    const token = configHash({ hash, key, items: items.map(seed), look });
    // Names that say nothing about the story, the page or the try.
    const names = items.map((_, i) => `${words ? "story" : "picture"}-${configHash([token, i]).slice(0, 6)}`);
    const file = path.join(here, "answers", `${key}.json`);
    let saved = readJson<SavedAnswers>(file);
    if (saved?.for !== token) saved = null;
    const markAll = (raw: unknown[]) => {
      const read = readAnswers(raw);
      return items.map((item, i) => (words ? markWords(names[i], read.words) : markPicture({ name: names[i], ask: (item as ToSee).ask, soft: (item as ToSee).soft }, read.pictures)));
    };
    let fresh = false;
    if (!saved && o.answers && !answersUsed) {
      const all = readAnswers(o.answers);
      const mine = [...all.words.filter((a) => names.includes(plainName(a.story))), ...all.pictures.filter((a) => names.includes(plainName(a.picture)))];
      if (mine.length) {
        const missing = markAll(mine).flatMap((m, i) => (m.incomplete ? m.failed.map((f) => `${items[i].label}: ${f}`) : []));
        answersUsed = true;
        if (missing.length) throw new Stop("waiting", ["The judges' answers are not complete, so nothing was saved.", ...missing]);
        saved = { for: token, answers: mine };
        writeJson(file, saved);
        fresh = true;
      }
    }
    if (!saved) throw new Stop("waiting", toJudge(key, items, names, token, words, instructions, extra));
    const marks = markAll(saved.answers);
    const lines = (pick: (m: Mark) => string[]) => marks.flatMap((m, i) => pick(m).map((l) => `${items[i].label}: ${l}`));
    for (const n of lines((m) => m.notes)) say(`Note. ${n}`);
    const failed = lines((m) => m.failed);
    if (failed.length) throw new Stop("failed", failed);
    const again = [...lines((m) => m.lookAgain), ...look];
    const option = words ? "--rule-ok" : "--look-ok";
    const reason = words ? ruleOk : lookOk;
    // A reason given before the marks were ever shown is not a second look.
    if (again.length && !saved.ok && reason?.trim() && !fresh) {
      saved = { ...saved, ok: reason.trim() };
      writeJson(file, saved);
      if (words) ruleOk = undefined;
      else lookOk = undefined;
    }
    if (again.length && !saved.ok) throw new Stop("waiting", ["One judge alone marked this, or the app's own check did. Look again. If it is plainly true, change the story. If it is fine, say why:", ...again, `npm run story-gate -- ${config.id} ${option} "why it is fine"`]);
    return { marks, ok: again.length ? saved.ok : undefined };
  }

  /** Writes what the judges get, and says how to ask them. */
  function toJudge(key: string, items: ToRead[] | ToSee[], names: string[], token: string, words: boolean, instructions: string, extra: string): string[] {
    const dir = path.join(gate, ".to-judge", token.slice(0, 12));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const judges = path.join(root, "workshop", "story-reliability", "judges");
    let args: object;
    if (words) {
      const written = (items as ToRead[]).map((item, i) => {
        const at = path.join(dir, `${names[i]}.md`);
        fs.writeFileSync(at, item.text(names[i]));
        return at;
      });
      // A group each: no reader may see two versions of one story.
      args = { instructions: path.join(judges, instructions), groups: written.map((f) => [f]), judges: 3, extra };
    } else {
      const whole = path.join(dir, "book.md");
      const all: ToLookAt[] = (items as ToSee[]).map(({ file, text, words: w, ask }, i) => {
        const at = file ? path.join(dir, `${names[i]}${path.extname(file)}`) : whole;
        if (file) fs.copyFileSync(file, at);
        else fs.writeFileSync(at, text!);
        return { name: names[i], file: at, words: w, ask };
      });
      // At most 12 pictures a judge, and never two paintings of one page together where it can be helped.
      const count = Math.ceil(all.length / (all[0].file === whole ? all.length : 12));
      const batches = Array.from({ length: Math.max(count, key === "hard-pages" ? PAINTINGS : 1) }, () => [] as ToLookAt[]);
      all.forEach((p, i) => batches[i % batches.length].push(p));
      args = {
        instructions: path.join(judges, instructions),
        batches: batches.map((b, i) => {
          const at = path.join(dir, `batch-${i + 1}.json`);
          writeJson(at, b);
          return at;
        }),
        judges: 2,
      };
    }
    const at = path.join(dir, "args.json");
    writeJson(at, args);
    return [
      `The judges are next: ${items.length === 1 ? items[0].label : `${items.length} ${words ? "stories" : "pictures or plans"}`}. It is free, and needs a coding session.`,
      `1. Run workshop/story-reliability/judges/${words ? "judge-words.js" : "judge-pictures.js"} with what is in ${at}`,
      "2. Save what it gives back in a file, as it is.",
      `3. npm run story-gate -- ${config.id} --answers <that file>${practice ? " --practice" : ""}`,
    ];
  }

  const looked = (ok?: string) => (ok ? ` One judge's mark was looked at again: ${ok}` : "");
  const scoresSaid = (marks: Mark[]) => marks.map((m) => average(m.scores)).join(", ");
  /** The hard pages' questions about the pictures of one run. */
  const hardItems = (r: RunResult, dir: string, filesOf: (page: number) => Array<{ file: string; label: string }>): ToSee[] =>
    hard.flatMap(({ page, ask }) => filesOf(page).map(({ file, label }) => ({ label, file: path.join(dir, file), words: page ? (r.pages.find((p) => p.n === page)?.text ?? "") : (r.title ?? ""), ask })));
  const plans = async () => (await results([{ kind: "plans", family: familyNow[0] }]))[0];

  const stages: Record<PartName, () => Promise<void>> = {
    async freeChecks() {
      const problems = freeProblems(config, o);
      if (problems.length) throw new Stop("failed", problems);
      parts.freeChecks = { status: "passed", note: "The file agrees with itself and with the house rules, its people are chosen, and its pictures are there." };
    },
    async planRead() {
      const { marks, ok } = judged("plan", [{ label: "The plan", text: planForReading(config) }], "word-judge.md", starter!.plan ? PLAN_READERS : "");
      parts.planRead = { status: "passed", note: clip(`Three readers gave it ${scoresSaid(marks)} on average.${looked(ok)}`, 600), scores: marks[0].scores };
    },
    async words() {
      const families: Parts["words"]["families"] = [];
      const oks: string[] = [];
      // The first family's words are judged before the others are paid for.
      for (const [i, group] of [familyNow.slice(0, 1), familyNow.slice(1)].entries()) {
        if (!group.length) continue;
        const made = await results(group.map((family) => ({ kind: i ? "words" : "plans", family })));
        const { marks, ok } = judged(
          `words-${i + 1}`,
          group.map((f, n) => ({ label: `The words for ${nameOf(f)}`, text: forReading(made[n].result.title ?? starter!.title, f.star.kind === "child" && !f.star.baby ? `about ${f.star.age}` : `${config.ageRange[0]} to ${config.ageRange[1]}`, made[n].result.pages) })),
          "word-judge.md",
        );
        families.push(...group.map((f, n) => ({ star: nameOf(f), scores: marks[n].scores })));
        if (ok) oks.push(ok);
        parts.words = { ...parts.words, families: [...families] };
      }
      const all = families.length >= familiesNeeded(config.id);
      parts.words = { status: all ? "passed" : "not run", note: clip(`${families.length} of ${familiesNeeded(config.id)} families passed, with ${families.map((f) => `${average(f.scores)} for ${f.star}`).join(", ")}.${looked(oks.join(" ") || undefined)}`, 600), families };
    },
    async picturePlan() {
      const { result } = await plans();
      const text = picturePlanForReading(result);
      const extra = (page: number) => hard.find((h) => h.page === page)?.ask.map(planAsk) ?? [];
      const items = [...result.pages.map((p) => ({ n: p.n, words: p.text, asks: PLAN_ASKS })), { n: 0, words: result.title ?? "", asks: [] as string[] }]
        .map(({ n, words, asks }): ToSee => ({ label: `The picture plan of ${pageName(n)}`, text, words: `${n ? `Page ${n}` : "The cover"}: ${words}`, ask: [...asks, ...extra(n)], soft: asks }))
        .filter((i) => i.ask.length);
      const { ok } = judged("picture-plan", items, "picture-plan-judge.md");
      parts.picturePlan = { status: "passed", note: clip(`Two judges read it against the words for ${nameOf(familyNow[0])}.${looked(ok)}`, 600) };
    },
    async hardPages() {
      const { result } = await plans();
      const [{ dir }] = await results([{ kind: "paint", family: familyNow[0] }]);
      judged("hard-pages", hardItems(result, dir, (page) => Array.from({ length: PAINTINGS }, (_, i) => ({ file: paintingOf(page, i + 1), label: `Painting ${i + 1} of ${pageName(page)}` }))), "picture-judge.md");
      parts.hardPages = { status: "passed", note: `Two judges said yes to every question about ${hard.map((h) => pageName(h.page)).join(", ")}, each painted ${PAINTINGS} times.`, pages: hard.map((h) => ({ page: h.page, paintings: PAINTINGS, judges: 2 })) };
    },
    async cardPictures() {
      const s = starter!;
      const items = cardPictures(config.id, s.id).map((f, i): ToSee => ({ label: f, file: path.join(root, f), words: i < 2 ? `${config.pitch} ${config.setting}` : `${s.title}. ${s.summary}`, ask: CARD_ASKS }));
      judged("card-pictures", items, "picture-judge.md");
      parts.cardPictures = { status: "passed", note: "Two judges said yes to every question about all three." };
    },
    async wholeBook() {
      const [{ result, dir }] = await results([{ kind: "book", family: familyNow[0] }]);
      const flagged = result.pages.filter((p) => p.status === "flagged").map((p) => `Page ${p.n} was flagged by the app's own check: ${[p.qaIssues].flat().filter(Boolean).join("; ") || "no reason kept"}. It is ${path.relative(root, path.join(dir, p.file ?? ""))}`);
      const { ok } = judged("book", hardItems(result, dir, (page) => [{ file: page ? result.pages.find((p) => p.n === page)!.file! : (result.cover ?? "cover.jpg"), label: `The book's picture of ${pageName(page)}` }]), "picture-judge.md", "", flagged);
      parts.wholeBook = { status: "passed", note: clip(`Made for ${nameOf(familyNow[0])} for ${dollars(result.costUsd)}, with its hard pages judged.${ok ? ` What the app's own check flagged was looked at: ${ok}` : ""}`, 600) };
    },
  };

  let stop: { part: PartName; at: "failed" | "waiting"; lines: string[] } | null = null;
  for (const name of Object.keys(stages) as PartName[]) {
    if (!needed.includes(name)) {
      parts[name].note = name === "words" ? "The owner approved these words as they are, so nobody scores them." : "Not needed for a story parents could already pick before the gate.";
      continue;
    }
    if (name === "wholeBook" && o.noBook) {
      parts.wholeBook = { status: "not run", note: "Left out this time (--no-book)." };
      continue;
    }
    try {
      await stages[name]();
      say(`${parts[name].status === "passed" ? "Passed" : "Not fully run"}: ${PART_NAMES[name]}. ${parts[name].note}`);
    } catch (err) {
      if (!(err instanceof Stop)) throw err;
      stop = { part: name, at: err.at, lines: err.lines };
      const { families } = parts.words;
      parts[name].status = err.at === "failed" ? "failed" : "not run";
      parts[name].note = err.at === "failed" ? clip(err.lines.join(" "), 600) : name === "words" && families.length ? `${families.length} of ${familiesNeeded(config.id)} families passed so far.` : "Not finished yet.";
      break;
    }
  }

  const lines = stop ? [...stop.lines] : [];
  if (o.answers && !answersUsed) lines.unshift("Those answers are not for anything the gate is waiting for, so they were not used.");
  const left = notPassed(config, parts);
  const passed = !left.length;
  const at = stop?.at ?? (passed ? "passed" : "partial");
  const again = tries > 1 ? ` This was try ${tries} with the same file.` : "";
  const reason = passed ? `Every part it needs has passed.${again}` : clip(`${stop?.at === "failed" ? `It failed at ${PART_NAMES[stop.part]}: ${stop.lines[0]}` : "Nothing failed so far, and not everything was run."} Still to pass: ${left.join("; ")}.${again}`, 1200);
  if (practice) return { at, receipt: null, parts, lines };
  const receipt = makeReceipt(config, { parts, reason, commit: o.commit, date: o.date, files });
  // Run again where the saved results aren't (a fresh copy of the code), the gate knows less than the receipt does.
  const before = ReceiptSchema.safeParse(readReceipts(root)[config.id]).data;
  if (before?.result === "passed" && before.hash === receipt.hash && receipt.result !== "passed" && stop?.at !== "failed") {
    return { at, receipt: before, parts, lines: [...lines, `The receipt of ${before.date} says this same file passed, so it stays.`] };
  }
  writeReceipt(receipt, root);
  return { at, receipt, parts, lines };
}

/** What kind of story it is, for the first line the command prints. */
export const gateIntro = (config: ThemeConfig) => `${config.starters?.[0]?.title ?? config.name} (${config.id}): ${kindOf(config.id) === "new" ? "a new story, which needs every part" : "one of the 20 from before the gate, which needs fewer parts"}.`;
