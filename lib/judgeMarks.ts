/**
 * The marks a story has to reach, applied to what the judges wrote down (workshop/story-reliability/judges).
 * Used by the story gate (lib/storyGate.ts) and by scripts/judge-marks.ts, so a story is never marked two ways.
 * The marks were settled on stories the owner had approved (workshop/story-reliability/STATUS.md) and don't change.
 * Pure: no database, no files, no AI.
 */
import { z } from "zod";

/** Three readers: 8.5 or more on average, and nobody under 7. */
export const WORD_MARK = { readers: 3, average: 8.5, least: 7 } as const;
/** Two judges look at every picture. */
export const PICTURE_JUDGES = 2;

const WordAnswerSchema = z.object({
  story: z.string().min(1),
  judge: z.number().int(),
  score: z.number().min(1).max(10),
  why: z.string().default(""),
  stops: z.array(z.object({ page: z.number(), sentence: z.string(), why: z.string().default(""), size: z.string().default("small") })),
  rules: z.array(z.object({ page: z.number(), rule: z.string(), sentence: z.string().default("") })),
});
export type WordAnswer = z.infer<typeof WordAnswerSchema>;

const PictureAnswerSchema = z.object({
  picture: z.string().min(1),
  judge: z.number().int(),
  answers: z.array(z.object({ question: z.string(), how: z.string().default(""), answer: z.enum(["yes", "no", "cannot tell"]) })),
  other: z.array(z.string()).default([]),
});
export type PictureAnswer = z.infer<typeof PictureAnswerSchema>;

/** One picture as judge-pictures.js takes it. `soft`: questions one judge alone can't fail (they ask for a second look). */
export interface ToLookAt {
  name: string;
  file: string;
  words: string;
  ask: string[];
  soft?: string[];
}

export interface Mark {
  name: string;
  passed: boolean;
  /** Too few judges answered, or one answered twice: nothing can be said yet, and it is asked again. */
  incomplete: boolean;
  /** Why it failed, as plain sentences. */
  failed: string[];
  /** What one judge alone marked: somebody looks again and says why it is fine, or the story is changed. */
  lookAgain: string[];
  /** Said by a judge and worth reading. It never fails anything. */
  notes: string[];
  /** The readers' scores, in the order of the readers (words only). */
  scores: number[];
}

/** What judge-words.js or judge-pictures.js gave back, also when it was saved with a wrapper around it. */
export function readAnswers(raw: unknown): { words: WordAnswer[]; pictures: PictureAnswer[] } {
  const inside = raw as { result?: unknown; answers?: unknown } | null;
  const list = Array.isArray(raw) ? raw : Array.isArray(inside?.result) ? inside.result : Array.isArray(inside?.answers) ? inside.answers : null;
  if (!list?.length) throw new Error("This file holds no answers. Save what judge-words.js or judge-pictures.js gave back, as it is.");
  const read = <T>(schema: z.ZodType<T>, rows: unknown[]) =>
    rows.map((row, i) => {
      const r = schema.safeParse(row);
      if (!r.success) throw new Error(`Answer ${i + 1} can't be read: ${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`);
      return r.data;
    });
  const pictures = list.filter((x) => x && typeof x === "object" && "picture" in x);
  const words = list.filter((x) => !pictures.includes(x));
  return { words: read(WordAnswerSchema as z.ZodType<WordAnswer>, words), pictures: read(PictureAnswerSchema as z.ZodType<PictureAnswer>, pictures) };
}

/** A judge may write a picture's or story's whole file name where its name was asked for. */
export const plainName = (name: string) => name.trim().split(/[\\/]/).at(-1)!.replace(/\.(md|txt|jpe?g|png)$/i, "").toLowerCase();

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The same sentence, though one reader quoted more of it than the other. */
function sameSentence(a: { page: number; sentence: string }, b: { page: number; sentence: string }): boolean {
  const [x, y] = [wordsOf(a.sentence), wordsOf(b.sentence)];
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!short.length) return a.page === b.page;
  const shared = short.filter((w) => long.includes(w)).length / short.length;
  return a.page === b.page ? shared >= 0.6 : short.length >= 4 && shared === 1 && long.join(" ").includes(short.join(" "));
}

/** The rules in word-judge.md, by words that only that one has: readers never copy a rule quite the same. */
const RULES: Array<[string, RegExp]> = [
  ["a rule for the writer said aloud", /\bwriter|said aloud/i],
  ["one thing with two names", /two names|same thing/i],
  ["something unsafe or unclean to copy", /unsafe|unclean|newborn/i],
  ["a vague ending", /ending|echo/i],
  ["the secret told early", /secret|hint/i],
  ["somebody laughed at", /laughed|sarcas/i],
  ["solved by something other than the child", /grown-up|luck|magic|strength|solve/i],
  ["a reason, joke or lesson explained", /reason|joke|lesson|explain/i],
];
const ruleName = (rule: string) => RULES.find(([, words]) => words.test(rule))?.[0] ?? wordsOf(rule).join(" ");

/** The answers about one thing, one from each judge, and what is wrong with their number. */
function oneEach<T extends { judge: number }>(answers: T[], wanted: number, who: string): string | null {
  const judges = new Set(answers.map((a) => a.judge));
  if (judges.size !== answers.length) return `The same ${who} answered twice. Ask all ${wanted} again, and save only the new answers.`;
  return judges.size < wanted ? `Only ${judges.size} of ${wanted} ${who}s answered. Ask all ${wanted} again.` : null;
}

const quote = (text: string) => `"${text.length > 90 ? `${text.slice(0, 87).trimEnd()}...` : text}"`;
const mean = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;
export const average = (scores: number[]) => Math.round(mean(scores) * 100) / 100;

/** What is wrong with the scores alone, or null: a receipt's own scores are checked with it too. */
export function scoreProblem(scores: number[]): string | null {
  if (scores.length < WORD_MARK.readers) return `${scores.length} of ${WORD_MARK.readers} readers gave a score.`;
  if (mean(scores) < WORD_MARK.average) return `The readers gave ${average(scores)} on average. It needs ${WORD_MARK.average}.`;
  return Math.min(...scores) < WORD_MARK.least ? `One reader gave ${Math.min(...scores)}. Nobody may give less than ${WORD_MARK.least}.` : null;
}

/** One story's words (or its plan), from every reader's answer about it. */
export function markWords(name: string, all: WordAnswer[]): Mark {
  const mine = all.filter((a) => plainName(a.story) === plainName(name)).sort((a, b) => a.judge - b.judge);
  const scores = mine.map((a) => a.score);
  const missing = oneEach(mine, WORD_MARK.readers, "reader");
  if (missing) return { name, passed: false, incomplete: true, failed: [missing], lookAgain: [], notes: [], scores };
  const failed: string[] = [];
  const lookAgain: string[] = [];
  const notes: string[] = [];
  const low = scoreProblem(scores);
  if (low) failed.push(low);

  const stops = mine.flatMap((a) => a.stops.map((s) => ({ ...s, judge: a.judge })));
  const told = new Set<(typeof stops)[number]>();
  for (const s of stops) {
    if (told.has(s)) continue;
    const same = stops.filter((o) => o === s || sameSentence(o, s));
    same.forEach((o) => told.add(o));
    const line = `page ${s.page}, ${quote(s.sentence)}: ${s.why}`;
    if (new Set(same.map((o) => o.judge)).size > 1) failed.push(`More than one reader stopped at the same sentence: ${line}`);
    else notes.push(`One reader stopped at ${line}`);
  }

  const marked = Map.groupBy(mine.flatMap((a) => a.rules.map((r) => ({ ...r, judge: a.judge }))), (r) => ruleName(r.rule));
  for (const [rule, by] of marked) {
    const where = by.map((r) => `page ${r.page}, ${quote(r.sentence)}`).join("; ");
    if (new Set(by.map((r) => r.judge)).size > 1) failed.push(`More than one reader marked the same rule (${rule}): ${where}`);
    else lookAgain.push(`One reader marked a rule (${rule}): ${where}`);
  }
  return { name, passed: !failed.length && !lookAgain.length, incomplete: false, failed, lookAgain, notes, scores };
}

/** One picture, from both judges' answers about it. Without `ask`, every question either judge answered counts. */
export function markPicture(picture: { name: string; ask?: string[]; soft?: string[] }, all: PictureAnswer[]): Mark {
  const mine = all.filter((a) => plainName(a.picture) === plainName(picture.name)).sort((a, b) => a.judge - b.judge);
  const out: Mark = { name: picture.name, passed: false, incomplete: false, failed: [], lookAgain: [], notes: [], scores: [] };
  const key = (q: string) => wordsOf(q).join(" ");
  const seen = mine.flatMap((a) => a.answers.map((x) => x.question));
  const ask = picture.ask ?? [...new Map(seen.map((q) => [key(q), q])).values()];
  const missing = oneEach(mine, PICTURE_JUDGES, "judge") ?? (ask.length ? null : "No question was asked about it.");
  const unanswered = ask.filter((q) => mine.some((a) => a.answers.filter((x) => key(x.question) === key(q)).length !== 1));
  if (missing || unanswered.length) return { ...out, incomplete: true, failed: [missing ?? `Not every judge answered once: ${quote(unanswered[0])}. Ask both again.`] };
  for (const q of ask) {
    const against = mine.flatMap((a) => a.answers.filter((x) => key(x.question) === key(q) && x.answer !== "yes").map((x) => `judge ${a.judge} says ${x.answer}${x.how ? ` (${x.how})` : ""}`));
    if (!against.length) continue;
    const line = `${q} ${against.join("; ")}`;
    if (against.length === 1 && picture.soft?.some((s) => key(s) === key(q))) out.lookAgain.push(line);
    else out.failed.push(line);
  }
  out.notes = mine.flatMap((a) => a.other.map((o) => `Judge ${a.judge} also saw: ${o}`));
  return { ...out, passed: !out.failed.length && !out.lookAgain.length };
}
