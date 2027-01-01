/**
 * Reads the judges' answers and says which stories or pictures passed, and why not. Free.
 *
 *   npx tsx scripts/judge-marks.ts answers.json [--ask pictures.json]
 *
 * answers.json: what judge-words.js or judge-pictures.js gave back, as it is.
 * --ask: the file the picture judges were given ([{ name, ask: [...] }]), so a question nobody answered is noticed.
 */
import fs from "node:fs";
import { parseArgs } from "node:util";
import { average, markPicture, markWords, plainName, readAnswers, type Mark, type ToLookAt } from "../lib/judgeMarks";

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { ask: { type: "string" } } });
  if (positionals.length !== 1) throw new Error("Pass the file with the judges' answers.");
  const json = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
  const { words, pictures } = readAnswers(json(positionals[0]));
  const asked: Array<Pick<ToLookAt, "name" | "ask" | "soft">> | null = values.ask ? json(values.ask) : null;
  const names = (all: string[]) => [...new Map(all.map((n) => [plainName(n), n])).values()].sort();
  const marks: Mark[] = [...names(words.map((a) => a.story)).map((n) => markWords(n, words)), ...(asked ?? names(pictures.map((a) => a.picture)).map((name) => ({ name }))).map((p) => markPicture(p, pictures))];
  for (const m of marks) {
    const scores = m.scores.length ? ` ${m.scores.join(", ")} (average ${average(m.scores)})` : "";
    console.log(`${m.incomplete ? "NOT JUDGED" : m.passed ? "PASS" : m.failed.length ? "FAIL" : "LOOK AGAIN"} ${m.name}${scores}`);
    for (const line of [...m.failed, ...m.lookAgain.map((l) => `Look again: ${l}`), ...m.notes.map((n) => `Note: ${n}`)]) console.log(`  ${line}`);
  }
  console.log(`${marks.filter((m) => m.passed).length} of ${marks.length} passed.`);
  process.exitCode = marks.every((m) => m.passed) ? 0 : 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 2;
}
