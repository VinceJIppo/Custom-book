/**
 * Writes the receipts of the 20 stories from before the gate by hand (lib/storyReceipts.ts). Free.
 * A new story's receipt is written only by the gate (npm run story-gate).
 *
 *   npm run story-receipt -- --refresh                              after story files changed: every receipt that
 *                                                                   no longer fits becomes "parked", the rest stay
 *   npm run story-receipt -- --story cottage-hens --parked "Why"    park one
 *   npm run story-receipt -- --story cottage-hens --parts hens.json [--reason "..."]
 *
 * --refresh takes --reason "..." too. --parts: what was run, in the form of "parts" in a receipt (parts left out
 * were not run). It says "passed" only when every part this story needs did, and "parked" otherwise.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { builtInStories, kindOf, makeReceipt, notPassed, nothingRun, readReceipts, refreshedReceipts, writeReceipt, type Parts } from "../lib/storyReceipts";

function main() {
  const { values } = parseArgs({ options: { story: { type: "string" }, parked: { type: "string" }, parts: { type: "string" }, reason: { type: "string" }, refresh: { type: "boolean" } } });
  const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
  const stories = builtInStories();
  if (values.refresh) {
    const { write, left } = refreshedReceipts(stories, readReceipts(), { commit, reason: values.reason });
    for (const r of write) {
      writeReceipt(r);
      console.log(`${r.story}: ${r.result}. ${r.reason}`);
    }
    console.log(`${write.length} receipts written. The others still fit their story.`);
    if (left.length) throw new Error(["These need the story gate:", ...left].join("\n"));
    return;
  }
  const config = stories.find((t) => t.id === values.story || t.starters?.some((s) => s.id === values.story));
  if (!config) throw new Error("Pass --refresh, or --story <id> of a story in themes/.");
  if (kindOf(config.id) === "new") throw new Error(`${config.id} is a new story: its receipt comes from npm run story-gate -- ${config.id}`);
  if (!values.parked === !values.parts) throw new Error('Pass --parked "why", or --parts <file.json>.');
  const none = nothingRun("Not run.");
  const parts: Parts = values.parts ? { ...none, ...JSON.parse(fs.readFileSync(values.parts, "utf8")) } : none;
  const left = notPassed(config, parts);
  const reason = values.parked ?? values.reason ?? (left.length ? `Not passed yet. ${left.join("; ")}.` : "Every part it needs has passed.");
  const receipt = makeReceipt(config, { parts, reason, commit, parked: !!values.parked });
  console.log(`${writeReceipt(receipt)}: ${receipt.result}. ${receipt.reason}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
