/**
 * The gate a new story passes before parents may see it (lib/storyGate.ts). README.md has the steps, under
 * "Add a story made in the story maker". Run it again after every step: it goes on from where it was.
 *
 *   npm run story-gate -- <story id or themes/<id>.json> --max-usd 10
 *
 * --max-usd <n>        what this story may cost in all, over every run of the gate (default 10)
 * --results <folder>   what the GitHub job made: run-<number> of the branch claude/story-results
 * --answers <file>     what judge-words.js or judge-pictures.js gave back
 * --rule-ok "why"      a rule that only one reader marked is fine after a second look
 * --look-ok "why"      the same for what one picture judge, or the app's own check, marked
 * --again <part>       words, pictures or book: set those results aside and make them again (after a fix outside the file)
 * --families <n>       words for fewer than three families, and --no-book: no whole book. Neither is a pass.
 * --practice           only the free stand-ins, kept apart. It never writes a receipt.
 *
 * Exit code: 0 passed, 1 failed, 2 something has to be done first, 3 nothing failed but not everything was run.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { gateFamilies } from "../lib/samples/gateFamilies";
import { ThemeConfigSchema } from "../lib/schemas/theme";
import { e2eArgs, e2eEnv, gateIntro, runGate, type Run, type RunKind } from "../lib/storyGate";
import { builtInStories } from "../lib/storyReceipts";

const root = process.cwd();

/** The one place that starts story-e2e, each time with a new database of its own. */
async function make(run: Run, max: number) {
  const name = `gate-${Date.now().toString(36)}`;
  const env = { ...process.env, ...e2eEnv(run), DATABASE_URL: `file:${path.join(root, "prisma", ".data", `${name}.db`)}`, STORAGE_LOCAL_DIR: path.join(root, ".data", `storage-${name}`) };
  fs.mkdirSync(path.join(root, "prisma", ".data"), { recursive: true });
  const log = fs.openSync(path.join(run.out, "log.txt"), "a");
  const go = (...args: string[]) => spawnSync("npx", args, { cwd: root, env, stdio: ["ignore", log, log], timeout: 110 * 60_000 }).status === 0;
  try {
    if (!go("prisma", "db", "push", "--skip-generate") || !go("tsx", "prisma/seed.ts")) {
      fs.writeFileSync(path.join(run.out, "result.json"), '{"costUsd":0}');
      throw new Error("The run's own database could not be made, so nothing was spent. See log.txt.");
    }
    if (!go("tsx", "scripts/story-e2e.ts", ...e2eArgs(run), "--max", String(max), "--out", run.out)) throw new Error("See log.txt.");
  } finally {
    fs.closeSync(log);
  }
}

/** Listing the models is free, and says whether the key works from here. In a process of its own, so the proxy of a coding session is used. */
function answers(url: string, header: string, key: string | undefined): boolean {
  if (!key) return false;
  const ask = "fetch(process.env.ASK_URL,{headers:{[process.env.ASK_HEADER]:process.env.ASK_KEY,'anthropic-version':'2023-06-01'},signal:AbortSignal.timeout(20000)}).then((r)=>process.exit(r.status===200?0:1),()=>process.exit(1))";
  return spawnSync(process.execPath, ["-e", ask], { env: { ...process.env, NODE_USE_ENV_PROXY: "1", ASK_URL: url, ASK_HEADER: header, ASK_KEY: key }, stdio: "ignore" }).status === 0;
}
const known = new Map<string, boolean>();
const once = (name: string, ask: () => boolean) => known.get(name) ?? known.set(name, ask()).get(name)!;
const writer = () => once("writer", () => answers("https://api.anthropic.com/v1/models", "x-api-key", process.env.ANTHROPIC_API_KEY || process.env.STORYSTAR_ANTHROPIC_API_KEY));
const painter = () => once("painter", () => answers("https://generativelanguage.googleapis.com/v1beta/models", "x-goog-api-key", process.env.GEMINI_API_KEY));
const keysWork = async (kind: RunKind) => (kind === "paint" || writer()) && (kind === "plans" || kind === "words" || painter());

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "max-usd": { type: "string", default: "10" }, results: { type: "string" }, answers: { type: "string" }, "rule-ok": { type: "string" }, "look-ok": { type: "string" }, again: { type: "string" }, families: { type: "string", default: "3" }, "no-book": { type: "boolean" }, practice: { type: "boolean" } },
  });
  const [named] = positionals;
  if (positionals.length !== 1) throw new Error("Pass one story: npm run story-gate -- <story id or file> --max-usd 10");
  const maxUsd = Number(values["max-usd"]);
  const familyCount = Number(values.families);
  if (!(maxUsd > 0)) throw new Error("--max-usd is a number of dollars.");
  if (![1, 2, 3].includes(familyCount)) throw new Error("--families is 1, 2 or 3.");
  if (values.again && !["words", "pictures", "book"].includes(values.again)) throw new Error("--again is words, pictures or book.");
  if (values.results && !fs.existsSync(values.results)) throw new Error(`There is no folder ${values.results}`);

  const stories = builtInStories();
  const file = [named, path.join("themes", `${named}.json`)].find((f) => f.endsWith(".json") && fs.existsSync(f));
  const found = stories.find((t) => t.id === named || t.starters?.some((s) => s.id === named));
  if (!file && !found) throw new Error(`There is no story called ${named} in themes/.`);
  const parsed = ThemeConfigSchema.safeParse(file ? JSON.parse(fs.readFileSync(file, "utf8")) : found);
  if (!parsed.success) throw new Error(`${file} is not a story the app can read, so there is nothing to write a receipt for:\n${parsed.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  const config = parsed.data;
  console.log(gateIntro(config));
  const r = await runGate({
    root,
    config,
    visible: stories.filter((t) => !t.hidden),
    registered: stories.find((t) => t.id === config.id) ?? null,
    families: gateFamilies(config.starters?.[0]?.id ?? ""),
    maxUsd,
    familyCount,
    noBook: values["no-book"],
    practice: values.practice,
    results: values.results,
    answers: values.answers ? JSON.parse(fs.readFileSync(values.answers, "utf8")) : undefined,
    ruleOk: values["rule-ok"],
    lookOk: values["look-ok"],
    again: values.again as "words" | "pictures" | "book" | undefined,
    commit: execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim(),
    keysWork,
    make,
    say: (line) => console.log(line),
  });
  console.log(["", { passed: "PASSED.", failed: "FAILED. Change the story, or what made it, and run the gate again.", waiting: "NOT FINISHED.", partial: "NOT A PASS: nothing failed, and not everything was run." }[r.at], ...r.lines].join("\n"));
  console.log(r.receipt ? `\nReceipt: themes/receipts/${config.id}.json says ${r.receipt.result}. Commit it with the story.` : "\nPractice only: no receipt was written.");
  process.exitCode = { passed: 0, failed: 1, waiting: 2, partial: 3 }[r.at];
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
