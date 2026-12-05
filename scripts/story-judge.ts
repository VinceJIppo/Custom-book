/**
 * Story judge: compares two scorecard runs story by story with ONE fixed judge, so a change
 * to the writing prompts can't also move the ruler it is measured with.
 *
 *   npx tsx scripts/story-judge.ts --before story-lab/scorecard-before.json --after story-lab/scorecard-after.json
 *
 * For each pair (matched by base story and age) it:
 *  1. scores both stories with this checkout's blind reader and editor (scoreStory), so run it
 *     from the checkout whose judge you want to hold fixed;
 *  2. asks a separate judge model (JUDGE_MODEL, default claude-opus-5-5) which story is better
 *     on a fixed rubric, twice with the order swapped, so position bias cancels out.
 * Needs the scorecard runs to have been made with --parent (they save the plan and the pages).
 * Output: story-lab/judge-<label>.md and .json. Roughly $0.25 per pair.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { CastMemberSnapshot } from "../lib/schemas/child";

type Page = { pageNumber: number; text: string };
interface SavedRow { theme: string; themeId?: string; starterId?: string; age?: number; readingLevel?: string; title: string; outline?: unknown; pages?: Page[]; costUsd: number; error?: string }

const CRITERIA = ["followable", "causeAndEffect", "earnedEnding", "ageFit", "readAloud", "voice", "consistency"] as const;
const Pick = z.enum(["A", "B", "tie"]);
const Verdict = z.object({
  criteria: z.object(Object.fromEntries(CRITERIA.map((c) => [c, Pick])) as Record<(typeof CRITERIA)[number], typeof Pick>),
  overall: Pick,
  reason: z.string(),
});
type Verdict = z.infer<typeof Verdict>;

const JUDGE_SYSTEM = `You judge personalised children's picture books that a parent will read aloud. You compare two versions of the same book: the same child, the same story idea and the same family, written by two different versions of a writing system. Judge only the words on the pages, as a parent and child would hear them.

For each criterion, pick the better story ("A" or "B"), or "tie" when the difference is too small to matter:
- followable: a child of the stated age could follow it on a first hearing and retell what went wrong, what the hero did and how it ended.
- causeAndEffect: each page follows from the one before; nothing important happens without a reason the child can see.
- earnedEnding: the hero solves the problem with their own idea or choice, using something set up earlier, after a try that fails for a clear reason (one failed try is right for very young children).
- ageFit: words, sentence length, number of characters and amount of plot suit the stated age.
- readAloud: it sounds good read aloud: rhythm, warmth, no awkward or stilted lines, no lists of feelings explained.
- voice: it keeps the story's intended voice (described below) instead of drifting into a generic or preachy tone.
- consistency: characters, objects and the world stay the same from page to page; no one appears from nowhere.
Then pick "overall": which book would you rather read to this child at bedtime. Give a short reason (two or three sentences) naming the most important differences.`;

async function main() {
  const { values } = parseArgs({ options: { before: { type: "string" }, after: { type: "string" }, label: { type: "string", default: "" }, "no-score": { type: "boolean", default: false } } });
  if (!values.before || !values.after) throw new Error("Give --before and --after scorecard JSON files.");
  const load = (f: string) => (JSON.parse(fs.readFileSync(f, "utf8")).rows as SavedRow[]).filter((r) => !r.error && r.pages?.length);
  const before = load(values.before);
  const after = load(values.after);

  const { getConfig } = await import("../lib/config");
  const { getStoryProvider } = await import("../lib/providers/registry");
  const { ClaudeJson } = await import("../lib/providers/anthropic/client");
  const { loadBuiltInThemeFiles } = await import("../lib/themes");
  const { BookOptionsSchema } = await import("../lib/schemas/book");
  const { scriptHeroProblem } = await import("../lib/schemas/theme");
  const { voiceFor } = await import("../lib/schemas/voices");
  const cfg = getConfig();
  if (!cfg.ANTHROPIC_API_KEY) throw new Error("No ANTHROPIC_API_KEY: the judge needs the real API.");
  const story = getStoryProvider();
  const judge = new ClaudeJson({ model: process.env.JUDGE_MODEL || "claude-opus-5-5", effort: "high", fallbacks: true, apiKey: cfg.ANTHROPIC_API_KEY });
  const themes = loadBuiltInThemeFiles();

  // The same family the scorecard uses.
  const cast: CastMemberSnapshot[] = [
    { id: "sib", kind: "child", name: "Oliver", age: 3, pronouns: "he", relationship: "sibling", part: "Theo's little brother" },
    { id: "mom", kind: "grownup", name: "Bina", nickname: "Mama", pronouns: "she", relationship: "Mom" },
  ];
  const ctxFor = (r: SavedRow) => {
    const theme = themes.find((t) => t.id === r.themeId)!;
    const starter = (theme.starters ?? []).find((s) => s.id === r.starterId);
    const options = BookOptionsSchema.parse({ length: r.pages!.length, readingLevel: r.readingLevel ?? "4-6", style: theme.artDirection.defaultStyle, trimSize: "square-8.5", includePet: false, includeFriend: false, voice: starter?.voice ?? "quiet-wisdom", cast: cast.map((c) => ({ profileId: c.id, part: c.part })), starterId: starter?.id });
    const child = { id: "score-hero", firstName: "Theo", age: r.age ?? 5, pronouns: "he" as const, favorites: { colors: ["green"], animals: ["otters"], foods: ["pancakes"], activities: ["building forts"] }, friends: [] };
    return { ctx: { child, theme, options, cast }, starter, voice: voiceFor(options) };
  };
  const text = (pages: Page[]) => pages.map((p) => `Page ${p.pageNumber}: ${p.text}`).join("\n");

  let spent = 0;
  interface Result { theme: string; age?: number; titles: { before: string; after: string }; writingCost: { before: number; after: number }; scores: Record<string, { retellingMatch: number; confusing: number; majorIssues: number; issues: string[] }>; overall: string[]; criteria: Record<string, string[]>; reasons: string[] }
  const results: Result[] = [];
  for (const b of before) {
    const a = after.find((x) => x.themeId === b.themeId && x.age === b.age);
    if (!a) continue;
    // The family below has an older child as the hero: a story made for newborns (in an older run) is skipped.
    const theme = themes.find((t) => t.id === b.themeId);
    const problem = theme && scriptHeroProblem(theme);
    if (problem) {
      console.log(`Skipped: ${problem}`);
      continue;
    }
    const { ctx, starter, voice } = ctxFor(b);
    process.stdout.write(`${b.theme} (age ${b.age}) ... `);
    const scores: Record<string, { retellingMatch: number; confusing: number; majorIssues: number; issues: string[] }> = {};
    if (!values["no-score"] && story.scoreStory) {
      for (const [k, r] of [["before", b], ["after", a]] as const) {
        const s = await story.scoreStory(r.outline as never, r.pages!, ctx);
        spent += s.usage.costUsd;
        scores[k] = { retellingMatch: s.value.retellingMatch, confusing: s.value.confusing, majorIssues: s.value.majorIssues, issues: s.value.issues.map((x) => `${x.severity === "minor" ? "minor" : "MAJOR"} p${x.page}: ${x.problem}`) };
      }
    }
    const brief = `The child is ${ctx.child.age}. The story idea the parent chose: "${starter?.title}": ${starter?.idea}\nThe intended voice: ${voice.label}. ${voice.description}`;
    const verdicts: Array<{ order: string; v: Verdict }> = [];
    for (const order of ["before-first", "after-first"] as const) {
      const [first, second] = order === "before-first" ? [b, a] : [a, b];
      const r = await judge.generate({
        label: "judge",
        system: JUDGE_SYSTEM,
        build: () => `${brief}\n\nSTORY A\n${text(first.pages!)}\n\nSTORY B\n${text(second.pages!)}`,
        wire: Verdict,
        schema: Verdict,
        maxTokens: 16000,
      });
      spent += r.usage.costUsd;
      verdicts.push({ order, v: r.value });
    }
    // Convert A/B back to before/after.
    const side = (order: string, p: "A" | "B" | "tie") => (p === "tie" ? "tie" : (order === "before-first") === (p === "A") ? "before" : "after");
    const tally = (pick: (v: Verdict) => "A" | "B" | "tie") => verdicts.map(({ order, v }) => side(order, pick(v)));
    const row: Result = {
      theme: b.theme,
      age: b.age,
      titles: { before: b.title, after: a.title },
      writingCost: { before: b.costUsd, after: a.costUsd },
      scores,
      overall: tally((v) => v.overall),
      criteria: Object.fromEntries(CRITERIA.map((c) => [c, tally((v) => v.criteria[c])])),
      reasons: verdicts.map(({ order, v }) => `${order}: ${v.reason}`),
    };
    results.push(row);
    console.log(`overall ${row.overall.join(" / ")}${scores.before ? `, match ${scores.before.retellingMatch.toFixed(2)} → ${scores.after.retellingMatch.toFixed(2)}, major ${scores.before.majorIssues} → ${scores.after.majorIssues}` : ""}`);
  }

  const count = (who: string) => results.reduce((n, r) => n + r.overall.filter((x: string) => x === who).length, 0);
  const crit = Object.fromEntries(CRITERIA.map((c) => [c, { before: results.reduce((n, r) => n + r.criteria[c].filter((x: string) => x === "before").length, 0), after: results.reduce((n, r) => n + r.criteria[c].filter((x: string) => x === "after").length, 0) }]));
  const summary = { pairs: results.length, overall: { before: count("before"), after: count("after"), tie: count("tie") }, criteria: crit, judgeCostUsd: spent };
  const stamp = values.label || new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(process.cwd(), "story-lab");
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `judge-${stamp}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ summary, results }, null, 2));
  const md = [
    `# Story judge${values.label ? `: ${values.label}` : ""}`,
    "",
    `${results.length} pairs, each judged twice with the order swapped. Overall preference: after ${summary.overall.after}, before ${summary.overall.before}, tie ${summary.overall.tie}. Judge cost $${spent.toFixed(2)}.`,
    "",
    "| Criterion | Prefers after | Prefers before |",
    "|---|---|---|",
    ...CRITERIA.map((c) => `| ${c} | ${crit[c].after} | ${crit[c].before} |`),
    "",
    ...results.flatMap((r) => [
      `## ${r.theme}, age ${r.age}`,
      "",
      `Before: "${r.titles.before}" · After: "${r.titles.after}" · Overall: ${r.overall.join(" / ")}`,
      r.scores.before ? `\nFixed listener and editor: match ${r.scores.before.retellingMatch.toFixed(2)} → ${r.scores.after.retellingMatch.toFixed(2)}, confusing ${r.scores.before.confusing} → ${r.scores.after.confusing}, major ${r.scores.before.majorIssues} → ${r.scores.after.majorIssues}` : "",
      "",
      ...r.reasons.map((x: string) => `- ${x}`),
      "",
    ]),
  ].join("\n");
  fs.writeFileSync(`${base}.md`, md);
  console.log(`\nAfter preferred ${summary.overall.after}, before ${summary.overall.before}, tie ${summary.overall.tie}. Judge cost $${spent.toFixed(2)}.\nWrote ${base}.md and .json`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
