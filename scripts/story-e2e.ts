/**
 * One story from start to finish, on the same path as a customer's book: its made-up people
 * (lib/samples/people.ts) are drawn, the words are written and checked, the book is approved, then the
 * picture plans, the pictures, their checks and the whole-book look (lib/samples/storyRun.ts). Needs a fresh
 * local database (npm run db:push && npm run db:seed). Free with the stand-in providers.
 *
 *   npx tsx scripts/story-e2e.ts --story telling-the-moon --until plans --max 2 --out out/moon
 *
 * --story  the ready-made story's id, or its file's name. Hidden stories too: parents still can't see them
 * --theme  an older copy of the story's file in themes/, used in its place for this run only, to compare old with new
 * --until  words | plans | pictures
 * --max    start no new work once this many dollars are spent (the job under way still finishes)
 * --first-pages  the cover and pages 1 and 2 are made first, as before a parent buys, and the book around them
 * --people a json file with another made-up family for the story: { star, family, dedication } as in people.ts
 * --keep   an earlier run's --out folder: its drawings of people, places, clothes and made-up characters (and
 *          first pages that aren't chosen) are copied for $0, unless what is asked for changed since
 * --words  an earlier result.json: keeps its words and family, and only plans the pictures again
 * --plans-again with --words: its picture plan is kept too, and only gets the app's read and mend of the plan
 * --read-again  with --words: the words get the app's last read first, which may mend single sentences
 * --paint  a result.json saved with --until plans: keeps its words, family and picture plans and paints only
 *          --pages (0,5,9: 0 is the cover), each --times (2), from the same drawings of people, places and
 *          clothes a whole book copies, and no others. With --first-pages (the result needs them too) the cover and pages 1
 *          and 2 are painted as before buying, and the other drawings are matched to them
 *
 * The --out folder gets result.json (with every prompt sent to the painter), the pictures, and the drawings
 * themselves, with drawings.json saying what each one is.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import { parseArgs } from "node:util";

const read = (file?: string) => (file ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined);

async function main() {
  const { values } = parseArgs({ options: { story: { type: "string" }, theme: { type: "string" }, until: { type: "string", default: "plans" }, max: { type: "string", default: "2" }, out: { type: "string" }, "first-pages": { type: "boolean" }, people: { type: "string" }, keep: { type: "string" }, paint: { type: "string" }, words: { type: "string" }, "read-again": { type: "boolean" }, "plans-again": { type: "boolean" }, pages: { type: "string", default: "" }, times: { type: "string", default: "2" } } });
  if (!values.story || !values.out) throw new Error("Pass --story <id> and --out <folder>.");
  if (values.paint) {
    // The words and plans are saved ones: the real writer would be paid for a whole new story that is then thrown away.
    const real = process.env.STORY_PROVIDER === "anthropic" || process.env.VISION_PROVIDER === "anthropic";
    if (real && process.env.IMAGE_PROVIDER === "mock") throw new Error("--paint with the real checks and the practice painter would test nothing. Turn the real painter on.");
    process.env.STORY_PROVIDER = "mock";
  }
  if (values.theme) {
    const { BUILT_IN_THEME_FILES } = await import("../themes");
    const older = read(values.theme);
    if (!BUILT_IN_THEME_FILES[`${older.id}.json`]) throw new Error(`There is no themes/${older.id}.json for --theme to stand in for.`);
    BUILT_IN_THEME_FILES[`${older.id}.json`] = older;
  }
  // After the settings are read: these read them as they load.
  const { runStory } = await import("../lib/samples/storyRun");
  const { db } = await import("../lib/db");
  const r = await runStory({
    story: values.story,
    until: values.until,
    max: Number(values.max),
    out: values.out,
    firstPages: values["first-pages"],
    people: read(values.people),
    paint: read(values.paint),
    words: read(values.words),
    readAgain: values["read-again"],
    plansAgain: values["plans-again"],
    keep: values.keep,
    pages: values.pages.split(",").filter(Boolean).map(Number),
    times: Number(values.times),
  });
  console.log(`${r.story}: ${r.why}, ${r.pages.length} pages, $${r.costUsd.toFixed(3)}, ${r.seconds}s`);
  await db.$disconnect();
  process.exit(r.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
