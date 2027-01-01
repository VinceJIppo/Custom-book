/**
 * A story's receipt: what was tested on its file, and what came out (themes/receipts/<theme id>.json). Parents
 * can only be shown a story whose receipt says "passed" for its file exactly as it is now. tests/story-receipts.test.ts
 * and the build (scripts/check-receipts.ts) both stop without one, so the site that is up stays up.
 * The story gate writes them (lib/storyGate.ts). No database and no provider imports: the build runs this first.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { configHash } from "./configHash";
import { PICTURE_JUDGES, scoreProblem } from "./judgeMarks";
import { ThemeConfigSchema, type ThemeConfig } from "./schemas/theme";
import { BUILT_IN_THEME_FILES } from "../themes";

/**
 * The 20 stories parents could already pick on 2027-01-01, before there was a gate. Only these may be shown with
 * a receipt that says "parked". Never add one: a new story passes the gate.
 */
export const LIVE_BEFORE_THE_GATE: readonly string[] = [
  "best-seat-in-the-house",
  "breezy-autumn-street",
  "cottage-hens",
  "first-big-snow",
  "frosty-winter-evening",
  "giant-who-flipped-the-board",
  "hearthlight",
  "kettle-lane",
  "littlest-hat",
  "low-tide-shore",
  "misty-woods",
  "paddock-by-the-brook",
  "pinecone-pond",
  "plumtree-castle",
  "red-rock-loop",
  "sunny-classroom",
  "telling-the-moon",
  "welcome-little-one",
  "where-is-big-cup",
  "wishing-garden",
];

const part = { status: z.enum(["passed", "failed", "not run"]), note: z.string().min(2).max(600) };
const scores = z.array(z.number().min(1).max(10));
const PartsSchema = z.strictObject({
  freeChecks: z.strictObject(part),
  planRead: z.strictObject({ ...part, scores: scores.optional() }),
  words: z.strictObject({ ...part, families: z.array(z.strictObject({ star: z.string().min(1), scores })) }),
  picturePlan: z.strictObject(part),
  hardPages: z.strictObject({ ...part, pages: z.array(z.strictObject({ page: z.number().int().min(0).max(24), paintings: z.number().int().min(0), judges: z.number().int().min(0) })) }),
  cardPictures: z.strictObject(part),
  wholeBook: z.strictObject(part),
});
export type Parts = z.infer<typeof PartsSchema>;
export type PartName = keyof Parts;

export const PART_NAMES: Record<PartName, string> = {
  freeChecks: "the free checks",
  planRead: "the plan read by the word judges",
  words: "real words read by the word judges",
  picturePlan: "the picture plan read against the words",
  hardPages: "the hard pages painted and judged",
  cardPictures: "the card pictures judged",
  wholeBook: "one whole book",
};

export const ReceiptSchema = z.strictObject({
  /** The theme's id: the file is themes/<story>.json. */
  story: z.string().regex(/^[a-z0-9-]+$/),
  /** "live": one of the 20 from before the gate, which needs fewer parts. */
  kind: z.enum(["live", "new"]),
  /** Which file was tested (storyHash). */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  result: z.enum(["passed", "parked", "partial"]),
  /** The app's code it was tested with. */
  commit: z.string().regex(/^([0-9a-f]{7,40}|unknown)$/),
  date: z.iso.date(),
  /** In one or two plain sentences. */
  reason: z.string().min(2).max(1200),
  parts: PartsSchema,
});
export type Receipt = z.infer<typeof ReceiptSchema>;

/** Reads a picture that ships with a story by its file name, or null when it isn't there. */
export type PictureFiles = (file: string) => Buffer | null;
export const shippedPicture: PictureFiles = (file) => {
  const at = path.join(process.cwd(), "public", "story-pictures", file);
  return fs.existsSync(at) ? fs.readFileSync(at) : null;
};

/**
 * A short code for everything a book of this story is made from: its file as the app reads it, and the pictures
 * that ship with it. Whether parents can see it, and its place in their list, are left out: both have to change
 * after the gate has passed it, and neither changes a book.
 */
export function storyHash(config: ThemeConfig, files: PictureFiles = shippedPicture): string {
  const pictures = (config.fixedPictures ?? []).map(({ file }) => {
    const data = files(file);
    return [file, data ? crypto.createHash("sha256").update(data).digest("hex") : "missing"];
  });
  return configHash({ story: { ...config, hidden: undefined, houseOrder: undefined }, pictures });
}

export const kindOf = (id: string): Receipt["kind"] => (LIVE_BEFORE_THE_GATE.includes(id) ? "live" : "new");

/** The parts that must have passed before parents may be shown this story. */
export function neededParts(id: string): PartName[] {
  if (kindOf(id) === "new") return Object.keys(PART_NAMES) as PartName[];
  // The Littlest Hat's words are the owner's own, approved as they are, so nobody scores them.
  return id === "littlest-hat" ? ["freeChecks", "picturePlan", "hardPages"] : ["freeChecks", "words", "picturePlan", "hardPages"];
}
/** With how many families a story's words are written for real. */
export const familiesNeeded = (id: string) => (kindOf(id) === "live" ? 1 : 3);
/** How often each hard page is painted. */
export const PAINTINGS = 2;

/** What a receipt still lacks to say "passed": a part, or what a part that says "passed" has to show for it. */
export function notPassed(config: ThemeConfig, parts: Parts): string[] {
  const needed = neededParts(config.id);
  const out = needed.filter((p) => parts[p].status !== "passed").map((p) => `${PART_NAMES[p]}: ${parts[p].status}`);
  const says = (p: PartName) => needed.includes(p) && parts[p].status === "passed";
  if (says("planRead")) {
    const low = scoreProblem(parts.planRead.scores ?? []);
    if (low) out.push(`${PART_NAMES.planRead}: ${low}`);
  }
  if (says("words")) {
    const { families } = parts.words;
    if (families.length < familiesNeeded(config.id)) out.push(`${PART_NAMES.words}: ${families.length} of ${familiesNeeded(config.id)} families`);
    for (const f of families) {
      const low = scoreProblem(f.scores);
      if (low) out.push(`${PART_NAMES.words}, for ${f.star}: ${low}`);
    }
  }
  if (says("hardPages")) {
    const hard = config.starters?.[0]?.hardPages ?? [];
    if (!hard.length) out.push(`${PART_NAMES.hardPages}: the story names none`);
    for (const { page } of hard) {
      const done = parts.hardPages.pages.find((p) => p.page === page);
      if (!done || done.paintings < PAINTINGS || done.judges < PICTURE_JUDGES) out.push(`${PART_NAMES.hardPages}: ${page ? `page ${page}` : "the cover"} needs ${PAINTINGS} paintings and ${PICTURE_JUDGES} judges`);
    }
  }
  return out;
}

/** Every part not run, each for the same reason. */
export const nothingRun = (note: string): Parts => ({
  freeChecks: { status: "not run", note },
  planRead: { status: "not run", note },
  words: { status: "not run", note, families: [] },
  picturePlan: { status: "not run", note },
  hardPages: { status: "not run", note, pages: [] },
  cardPictures: { status: "not run", note },
  wholeBook: { status: "not run", note },
});

/** A receipt for the file as it is now. It says "passed" only when it did: otherwise "parked" for one of the 20, and "partial" for a new story. */
export function makeReceipt(config: ThemeConfig, o: { parts: Parts; reason: string; commit: string; date?: string; files?: PictureFiles; parked?: boolean }): Receipt {
  const kind = kindOf(config.id);
  const passed = !o.parked && !notPassed(config, o.parts).length;
  return ReceiptSchema.parse({
    story: config.id,
    kind,
    hash: storyHash(config, o.files),
    result: passed ? "passed" : kind === "live" ? "parked" : "partial",
    commit: o.commit,
    date: o.date ?? new Date().toISOString().slice(0, 10),
    reason: o.reason,
    parts: o.parts,
  });
}

/** Why parents may not be shown these stories, as plain sentences (empty when they may). Hidden stories need no receipt. */
export function receiptProblems(configs: ThemeConfig[], receipts: Record<string, unknown>, files: PictureFiles = shippedPicture): string[] {
  return configs
    .filter((c) => !c.hidden)
    .flatMap((c) => {
      const say = (problem: string) => [`${c.starters?.[0]?.title ?? c.name} (themes/${c.id}.json) ${problem}`];
      if (!(c.id in receipts)) return say("has no receipt, and parents can see it.");
      const read = ReceiptSchema.safeParse(receipts[c.id]);
      if (!read.success) return say(`has a receipt that can't be read: ${read.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}.`);
      const r = read.data;
      if (r.story !== c.id) return say(`has the receipt of another story (${r.story}).`);
      if (r.kind !== kindOf(c.id)) return say(r.kind === "live" ? "is a new story, and its receipt counts it among the 20 from before the gate." : "is one of the 20 from before the gate, and its receipt calls it new.");
      if (r.hash !== storyHash(c, files)) return say(`has changed since its receipt of ${r.date}.`);
      if (r.result === "parked") return r.kind === "live" ? [] : say("is parked. Only the 20 stories from before the gate may be shown while parked.");
      if (r.result === "partial") return say("has not been through the whole gate yet.");
      const left = notPassed(c, r.parts);
      return left.length ? say(`has a receipt that says "passed" when it did not (${left.join("; ")}).`) : [];
    });
}

/* ---------- The files themselves ---------- */

export const RECEIPTS = path.join("themes", "receipts");
export const receiptFile = (id: string, root = process.cwd()) => path.join(root, RECEIPTS, `${id}.json`);

/** Every receipt there is, by story. One that isn't JSON is null, which no check accepts. */
export function readReceipts(root = process.cwd()): Record<string, unknown> {
  const dir = path.join(root, RECEIPTS);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  return Object.fromEntries(
    names.map((f) => {
      try {
        return [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as unknown];
      } catch {
        return [f.slice(0, -5), null];
      }
    }),
  );
}

export function writeReceipt(receipt: Receipt, root = process.cwd()): string {
  const file = receiptFile(receipt.story, root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(receipt, null, 2)}\n`);
  return file;
}

/** Every built-in story's file, read without the database that lib/themes.ts brings along. */
export const builtInStories = (): ThemeConfig[] => Object.values(BUILT_IN_THEME_FILES).map((f) => ThemeConfigSchema.parse(f));

/**
 * The receipts to write after story files changed, for the 20 stories from before the gate: the same receipt for a
 * file that is still the same, and "parked" for one that isn't or has none. `left`: what this can't put right.
 */
export function refreshedReceipts(configs: ThemeConfig[], receipts: Record<string, unknown>, o: { commit: string; reason?: string; files?: PictureFiles; date?: string }): { write: Receipt[]; left: string[] } {
  const files = o.files ?? shippedPicture;
  const wrong = configs.filter((c) => receiptProblems([c], receipts, files).length);
  const write = wrong
    .filter((c) => kindOf(c.id) === "live")
    .map((c) => {
      const old = ReceiptSchema.safeParse(receipts[c.id]).data;
      const reason = o.reason ?? (old?.result === "passed" ? `Changed since it passed on ${old.date}, and not tested again yet.` : (old?.reason ?? "Not tested yet."));
      return makeReceipt(c, { parts: nothingRun("Not tested yet, as the story is now."), reason, commit: o.commit, date: o.date, files, parked: true });
    });
  return { write, left: wrong.filter((c) => kindOf(c.id) === "new").flatMap((c) => receiptProblems([c], receipts, files)) };
}
