/**
 * Does the app's own picture check see a baby's car seat that faces the wrong way? Cuts the contact sheets in
 * workshop/story-reliability/evidence into their pictures, asks checkPage the question in labels.json about each
 * one, as if it were a hard page of The Littlest Hat, and compares the answers with what a person saw. Needs no
 * database. Free with the stand-in providers.
 *
 *   npx tsx scripts/check-tiles.ts --max 1 --out out/tiles
 *
 * --ask  other questions to ask instead, one --ask each (default: the one in labels.json). A picture passes when every one is a yes
 * --max  check no more pictures once this many dollars are spent
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const WIDTH = 480;
const HEIGHT = 322;
const SHEETS = [
  { file: "words-only-outside.jpg", across: 3 },
  { file: "words-only-inside-or-open-door.jpg", across: 3 },
  { file: "with-reference-picture.jpg", across: 2 },
];

interface Tile {
  sheet: string;
  /** Its place on the sheet, from 1: left to right, then the next row. */
  tile: number;
  /** What a person saw. */
  label: string;
  answer: string | null;
  agrees: boolean;
  check?: unknown;
  error?: string;
  costUsd: number;
}

async function main() {
  const { values } = parseArgs({ options: { max: { type: "string", default: "1" }, ask: { type: "string", multiple: true }, out: { type: "string" } } });
  if (!values.out) throw new Error("Pass --out <folder>.");
  const max = Number(values.max);
  if (!(max >= 0)) throw new Error("--max is a number of dollars.");
  const sharp = (await import("sharp")).default;
  const { getVisionProvider } = await import("../lib/providers/registry");
  const { costOf } = await import("../lib/providers/types");
  const folder = path.resolve("workshop/story-reliability/evidence");
  const labels = JSON.parse(fs.readFileSync(path.join(folder, "labels.json"), "utf8")) as { question: string } & Record<string, string[]>;
  const ask = values.ask ?? [labels.question];
  const out = path.resolve(values.out);
  fs.mkdirSync(out, { recursive: true });
  const vision = getVisionProvider();
  const tiles: Tile[] = [];
  let costUsd = 0;
  let stopped = false;
  /** Written after every picture, so a run that is cut off still says what it cost. */
  const save = () => {
    const done = tiles.filter((t) => t.answer);
    const agreed = (label: string) => {
      const of = done.filter((t) => t.label === label);
      return `${of.filter((t) => t.agrees).length} of ${of.length}`;
    };
    const summary = { checked: done.length, agree: done.filter((t) => t.agrees).length, wrongOnesCaught: agreed("no"), rightOnesPassed: agreed("yes") };
    const ok = !stopped && tiles.every((t) => t.answer);
    fs.writeFileSync(path.join(out, "result.json"), JSON.stringify({ ok, stopped, provider: vision.name, model: vision.model, questions: ask, costUsd: Number(costUsd.toFixed(4)), summary, tiles }, null, 2));
    return summary;
  };
  const all = SHEETS.flatMap(({ file, across }) => labels[file].map((label, i) => ({ sheet: file, tile: i + 1, label, left: (i % across) * WIDTH, top: Math.floor(i / across) * HEIGHT })));
  for (const { left, top, ...tile } of all) {
    if (costUsd >= max) {
      stopped = true;
      break;
    }
    const data = await sharp(path.join(folder, tile.sheet)).extract({ left, top, width: WIDTH, height: HEIGHT }).png().toBuffer();
    try {
      const r = await vision.checkPage({
        page: { data, mimeType: "image/png", width: WIDTH, height: HEIGHT },
        sheet: null,
        bible: null,
        childName: "the baby",
        pageText: "You ride home in the car.",
        mustShow: [],
        continuity: "",
        heroNewborn: true,
        heroRides: true,
        ask,
      });
      const asked = r.value.asked ?? [];
      const answer = asked.length ? (asked.find((a) => a.answer !== "yes")?.answer ?? "yes") : null;
      costUsd += r.usage.costUsd;
      // "cannot tell" fails a picture in the app, so here it agrees with a "no".
      tiles.push({ ...tile, answer, agrees: (answer === "yes") === (tile.label === "yes"), check: r.value, costUsd: r.usage.costUsd });
    } catch (err) {
      const usd = costOf(err)?.costUsd ?? 0;
      costUsd += usd;
      tiles.push({ ...tile, answer: null, agrees: false, error: err instanceof Error ? err.message : String(err), costUsd: usd });
    }
    save();
  }
  const s = save();
  console.log(`check-tiles: ${stopped ? `stopped at $${values.max}, ` : ""}${s.checked} pictures, ${s.agree} agree, wrong ones caught ${s.wrongOnesCaught}, right ones passed ${s.rightOnesPassed}, $${costUsd.toFixed(3)}`);
  process.exit(stopped || tiles.some((t) => !t.answer) ? 1 : 0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
