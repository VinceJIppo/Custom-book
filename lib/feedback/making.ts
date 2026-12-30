/**
 * How a book was made, in plain words, from the copy kept with some feedback (./record.ts): what was chosen,
 * the plan, what the checks said, and each page with its words, its picture's plan and what was changed. The
 * admin's page shows it, and `asText` gives the same as plain text to paste somewhere else. A copy can be
 * from an older version of StoryStar, so everything in it is read as something that may be missing.
 */
import { ART_STYLE_LABELS } from "../schemas/theme";
import { READING_LEVEL_RULES } from "../schemas/book";
import { VOICES } from "../schemas/voices";
import { bookStatusLabel } from "../books/statusLabels";
import type { BookRecord, PersonRecord, RecordPage, RecordStep } from "./record";
import { ABOUT_LABELS, KIND_LABELS, pageLabel, type FeedbackAbout, type FeedbackKind } from "./rules";

/** A name and what it says, for a list of facts. */
export type Fact = [name: string, says: string];

export interface MadePage {
  /** Its story page number, 0 for the cover. */
  number: number;
  label: string;
  words: string;
  /** The words as first written, when they were changed since. */
  firstWords?: string;
  picture: string | null;
  /** What its picture was checked for and didn't get right. */
  issues: string[];
  /** The plan for its words and its picture. */
  plan: Fact[];
  /** Each change to it and each step of painting it, in order. */
  history: string[];
}

export interface Check {
  name: string;
  /** How much of the plan came through, or "" when it wasn't measured. */
  match: string;
  overall: string;
  /** What someone who had only heard the words understood. */
  retelling: string;
  /** "Page 4: why it is a problem", the serious ones first. */
  issues: string[];
}

export interface Making {
  title: string;
  state: string;
  chosen: Fact[];
  people: Fact[];
  plan: Fact[];
  checks: Check[];
  /** What didn't match from picture to picture. */
  pictureCheck: string[];
  pages: MadePage[];
  steps: string[];
}

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A value in words: text as it is, a list with commas between, yes or nothing for a switch. */
function say(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (v === true) return "Yes";
  if (Array.isArray(v)) return v.map(say).filter(Boolean).join(", ");
  return "";
}
const facts = (rows: Array<[string, unknown]>): Fact[] => rows.flatMap(([name, v]) => (say(v) ? [[name, say(v)] as Fact] : []));
/** Everything filled in on something, "hair: curly; eyes: brown". */
const looks = (v: unknown): string =>
  Object.entries(obj(v))
    .flatMap(([k, x]) => (say(x) ? [`${k.replace(/([A-Z])/g, " $1").toLowerCase()}: ${say(x)}`] : []))
    .join("; ");
const labelIn = (labels: Record<string, unknown>, key: unknown) => {
  const found = labels[String(key)];
  return typeof found === "string" ? found : say(obj(found).label) || say(key);
};

const STEPS: Record<string, string> = {
  "book.outline": "Planned the story",
  "book.pages": "Wrote the words and edited them",
  "page.revise": "Rewrote words when asked",
  "book.artdirect": "Planned the pictures",
  "book.set": "Drew the place the story happens in",
  "book.batch": "Sent the pictures to the overnight queue",
  "book.batch.poll": "Looked for the overnight pictures",
  "book.cover": "Painted the cover",
  "page.illustrate": "Painted the picture",
  "page.edit": "Changed the picture",
  "book.check": "Compared all the pictures",
  "book.export": "Made the print files",
  "export.validate": "Had the print files checked",
  "character.sheet": "Drew the character",
  "character.bible": "Described the drawing",
};
const DONE: Record<string, string> = { queued: "waiting", running: "under way", failed: "failed", cancelled: "stopped" };

/** "Painted the picture on page 4: 41 seconds, 2 tries, gemini-x." `when` writes its time. */
function stepLine(s: RecordStep, when: (iso: string) => string): string {
  const what = `${STEPS[s.type] ?? s.type}${s.page ? ` for page ${s.page}` : ""}`;
  const how = [
    DONE[s.status],
    s.seconds !== null && (s.seconds < 90 ? `${s.seconds} seconds` : `${Math.round(s.seconds / 60)} minutes`),
    s.tries > 1 && `${s.tries} tries`,
    s.draws && s.draws > 1 && `${s.draws} drawings`,
    s.model,
    s.site && `site version ${s.site}`,
  ].filter(Boolean);
  return `${when(s.at)}: ${what}${how.length ? ` (${how.join(", ")})` : ""}${s.asked ? `. Asked for: ${s.asked}` : ""}${s.error ? `. Error: ${s.error}` : ""}`;
}

/** Who someone in the story is: their age or kind, and how they were described to the writer. */
function personFact(raw: unknown): Fact | null {
  const p = obj(raw);
  const name = say(p.nickname) || say(p.firstName) || say(p.name);
  if (!name) return null;
  const age = p.newborn ? "a newborn" : typeof p.age === "number" && p.age > 0 ? `age ${p.age}` : "";
  const love = looks(p.favorites);
  return [name, [say(p.relationship) || say(p.species) || (p.kind === "grownup" ? "a grown-up" : ""), age, say(p.about), p.look && `looks: ${say(p.look)}`, love && `loves ${love}`, p.part && `their part: ${say(p.part)}`].filter(Boolean).join("; ")];
}

/** The plan for one page: what had to happen on it, and what its picture had to show. */
function pagePlan(number: number, scene: unknown, beats: unknown[]): Fact[] {
  const beat = obj(beats.find((b) => obj(b).pageNumber === number));
  const s = obj(scene);
  const plan = obj(s.plan);
  return facts([
    ["What had to happen", beat.summary],
    ["Why it follows", beat.causeFromPrevious],
    ["The picture", s.action],
    ["Who is in it", s.characters],
    ["Where", s.setting],
    ["Had to show", list(s.mustShow).map(say).join(". ")],
    ["Stays the same", s.continuity],
    ["Mood", s.mood],
    ["Seen from", s.framing],
    ["Where everyone is", list(plan.lines).map(say).join(" ")],
    ["Not in this picture", plan.away],
  ]);
}

const ISSUE_PAGE = (i: Loose) => (typeof i.page === "number" && i.page > 0 ? `Page ${i.page}: ` : "");

/** `when`: how a time is written. */
export function making(r: BookRecord, when: (iso: string) => string): Making {
  const o = obj(r.options);
  const p = obj(r.plan);
  const setup = obj(p.setup);
  const starter = obj(r.theme.starter);
  const again = obj(o.storyFeedback);
  // The opening's plan replaces the first pages' beats, or every page's in newer books.
  const beats = [...list(setup.pages), ...list(setup.openingPages), ...list(p.pages)];
  const check = obj(p.bookCheck);
  const scenes = obj(p);
  const ROUND: Record<string, string> = { draft: "First draft", rewrite: "Second draft", verse: "In rhyme" };
  const historyOf = (n: number, page?: RecordPage) =>
    [...(page?.changes ?? []).map((c) => ({ at: c.at, line: `${when(c.at)}: ${c.note || "Changed"}` })), ...r.steps.filter((s) => s.page === n).map((s) => ({ at: s.at, line: stepLine({ ...s, page: null }, when) }))]
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((x) => x.line);
  return {
    title: r.title || "Not named yet",
    state: bookStatusLabel(r.status),
    chosen: facts([
      ["Story", say(starter.title) || r.theme.name],
      ["The idea it started from", starter.idea],
      ["Story world", r.theme.name],
      ["Told as", labelIn(VOICES, o.voice)],
      ["Reading level", labelIn(READING_LEVEL_RULES, o.readingLevel)],
      ["Story pages", o.length],
      ["Pictures", labelIn(ART_STYLE_LABELS, r.style)],
      ["What it's about", o.storyAbout],
      ["Lesson", o.lesson],
      ["Their own wishes", o.instructions],
      ["The pet is in it", o.includePet],
      ["Their friend is in it", o.includeFriend],
      ["Asked for a new version", again.note],
      ["Rewrites used", r.storyRewrites || ""],
      ["Picture changes used", r.pictureChanges || ""],
    ]),
    people: [r.star, ...list(r.others)].map(personFact).filter((x): x is Fact => !!x),
    plan: facts([
      ["In one line", p.premise],
      ["How its world works", p.worldRule],
      ["What goes wrong", p.problem],
      ["What they want", p.goal],
      ["Before it starts", setup.homeWorld],
      ["What sets it off", setup.incitingIncident],
      ["Why it matters", setup.whyItMatters],
      ["Why them", setup.whyTheHero],
      ["They decide", setup.decision],
      ...list(p.attempts).map((a, i): [string, unknown] => [`Try ${i + 1}`, [say(obj(a).attempt), say(obj(a).whyItFails)].filter(Boolean).join(" It fails: ")]),
      ["The turning point", p.turningPoint],
      ["How it ends", p.resolution],
      ["The lesson shown", p.lessonShown],
      ["As a child would tell it", list(p.kidSummary).map(say).join(" ")],
      ...list(p.characters).map((c): [string, unknown] => [`${say(obj(c).name)} looks like`, [say(obj(c).species), say(obj(c).look)].filter(Boolean).join(". ")]),
    ]),
    checks: list(p.editorNotes).map((raw) => {
      const c = obj(raw);
      const issues = list(c.issues).map(obj);
      const line = (i: Loose) => `${ISSUE_PAGE(i)}${say(i.problem)}${i.fix ? ` Fix: ${say(i.fix)}` : ""}`;
      return {
        name: `${ROUND[say(c.round)] ?? "Check"}: ${c.verdict === "pass" ? "passed" : "sent back to be fixed"}`,
        match: typeof c.retellingMatch === "number" ? `${Math.round(c.retellingMatch * 100)}% of the plan came through to a first-time listener` : "",
        overall: say(c.overall),
        retelling: say(c.retelling),
        issues: [...issues.filter((i) => i.severity !== "minor").map((i) => `${line(i)} (serious)`), ...issues.filter((i) => i.severity === "minor").map(line)],
      };
    }),
    pictureCheck: [
      ...(check.failed ? [`The check didn't finish: ${say(check.reason)}`] : []),
      ...list(check.breaks).map((b) => {
        const x = obj(b);
        return `${ISSUE_PAGE(x)}${say(x.subject)}: ${say(x.seen)}. Should be: ${say(x.expected)}`;
      }),
      ...(list(check.redrawn).length ? [`Painted again because of it: page ${say(check.redrawn)}`] : []),
    ],
    pages: [
      { number: 0, label: pageLabel(0), words: r.title, picture: r.cover, issues: [], plan: pagePlan(0, scenes.coverScene, []), history: historyOf(0) },
      ...r.pages
        .filter((x) => x.kind === "story" && x.number !== null)
        .map((x) => {
          const first = x.changes[0]?.words;
          const score = x.score === null ? [] : [`Looks like the drawings: ${Math.round(x.score * 100)}%`];
          return {
            number: x.number!,
            label: pageLabel(x.number!),
            words: x.words,
            ...(first && first !== x.words ? { firstWords: first } : {}),
            picture: x.picture,
            issues: x.picture ? [...x.issues, ...score] : [],
            plan: pagePlan(x.number!, x.scene, beats),
            history: historyOf(x.number!, x),
          };
        }),
    ],
    steps: r.steps.map((s) => stepLine(s, when)),
  };
}

/** A person and each set of drawings of them. */
export function drawingFacts(r: PersonRecord, when: (iso: string) => string): { who: Fact[]; drawings: Array<{ name: string; facts: Fact[]; pictures: string[]; chosen: number | null }>; steps: string[] } {
  const { person: p } = r;
  return {
    who: facts([
      ["Name", p.nickname || p.name],
      ["Who", say(p.relationship) || say(p.species) || (p.newborn ? "a newborn" : p.age > 0 ? `age ${p.age}` : "")],
      ["Looks, in their words", p.look],
      ["Hair length", p.hairLength],
      ["Looks they picked", looks(p.babyLook) || looks(p.petLook)],
    ]),
    drawings: r.drawings.map((d) => ({
      name: `${labelIn(ART_STYLE_LABELS, d.style)} (try ${d.round})`,
      facts: facts([
        ["Drawn", when(d.at)],
        ["State", { generating: "being drawn", draft: "waiting for one to be picked", approved: "picked", rejected: "not picked", failed: "failed" }[d.status] ?? d.status],
        ["Asked for", d.note],
        ["How the illustrator was told they look", looks(d.described)],
        ["Error", d.error],
      ]),
      pictures: d.pictures,
      chosen: d.chosen,
    })),
    steps: r.steps.map((s) => stepLine(s, when)),
  };
}

const block = (title: string, lines: string[]) => (lines.length ? [`## ${title}`, ...lines, ""] : []);
const row = ([name, says]: Fact) => `${name}: ${says}`;

/** What was said and everything above, as plain text to paste into a chat. */
export function asText(f: { kind: string; about: string; message: string; storyPage: number | null; device: string }, r: BookRecord, when: (iso: string) => string): string {
  const m = making(r, when);
  return [
    `# ${m.title}`,
    "",
    ...block("What the tester said", [`${KIND_LABELS[f.kind as FeedbackKind] ?? f.kind}, about: ${ABOUT_LABELS[f.about as FeedbackAbout] ?? f.about}${f.storyPage === null ? "" : ` (${pageLabel(f.storyPage)})`}`, f.message, ...(f.device ? [`Using: ${f.device}`] : [])]),
    ...block("The book then", [`${m.state}, copied ${when(r.at)}, started ${when(r.startedAt)}${r.sample ? ". One of our sample books" : ""}`]),
    ...block("What was chosen", m.chosen.map(row)),
    ...block("Who is in it", m.people.map(row)),
    ...block("The plan", m.plan.map(row)),
    ...m.checks.flatMap((c) => block(`Story check. ${c.name}`, [c.match, c.overall, c.retelling && `What a first-time listener understood: ${c.retelling}`, ...c.issues.map((i) => `- ${i}`)].filter(Boolean))),
    ...block("Check of all the pictures", m.pictureCheck.map((x) => `- ${x}`)),
    ...m.pages.flatMap((p) =>
      block(p.label, [p.words, ...(p.firstWords ? [`First written as: ${p.firstWords}`] : []), ...p.plan.map(row), ...p.issues.map((i) => `Picture check: ${i}`), ...p.history.map((h) => `- ${h}`)]),
    ),
    ...block("Every step", m.steps.map((s) => `- ${s}`)),
  ]
    .join("\n")
    .trim();
}
