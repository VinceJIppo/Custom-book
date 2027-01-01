/**
 * One story from start to finish on the same path as a customer's book, for scripts/story-e2e.ts: its made-up
 * people (people.ts) are drawn, the words are written and checked, the book is approved, then the picture plans,
 * the pictures, their checks and the whole-book look. Never used by the site: it needs a database of its own.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { approveStory } from "../books/pictures";
import { db } from "../db";
import { enqueue } from "../jobs/queue";
import { drainQueue } from "../jobs/runner";
import { activeProviderNames } from "../providers/registry";
import { BabyLookSchema, babyLookText } from "../schemas/child";
import { getStorage } from "../storage";
import { loadBuiltInThemeFiles, syncBuiltInThemes } from "../themes";
import { storyOf } from "./index";
import { makeSample } from "./make";
import { peopleIn, SAMPLE_PEOPLE, type SamplePeople } from "./people";
import { sampleState } from "./state";

export interface StoryRun {
  /** The ready-made story's id, or its file's name. A hidden story works too. */
  story: string;
  until: string;
  /** Start no new work once this many dollars are spent (the job under way still finishes). */
  max: number;
  out: string;
  /** Another made-up family for the story, as in people.ts. */
  people?: unknown;
  /** A saved result: its words and picture plans are kept and only `pages` are painted, each `times`. */
  paint?: SavedRun;
  pages?: number[];
  times?: number;
}

/** What is read back from a result.json. */
export interface SavedRun {
  story: string;
  title: string;
  outline: object;
  /** Who the words were written for (results saved before families could be passed have none: people.ts). */
  people?: unknown;
  pages: Array<{ n: number; text: string; scene: object; layout: string; textZone: string }>;
}

const PersonSchema = z
  .strictObject({
    kind: z.enum(["child", "grownup", "pet"]),
    name: z.string().min(1).max(40),
    nickname: z.string().min(1).max(40).optional(),
    relationship: z.string().min(1).max(40).optional(),
    age: z.number().int().min(0).max(17).optional(),
    baby: BabyLookSchema.optional(),
    species: z.string().min(1).max(60).optional(),
    pronouns: z.enum(["she", "he", "they"]),
    look: z.string().min(10).max(240).optional(),
    about: z.string().max(300).optional(),
  })
  // A newborn is drawn from their choices, as in people.ts.
  .refine((p) => p.look || p.baby, { path: ["look"], message: "say how they look" })
  .refine((p) => p.kind !== "child" || p.baby || p.age, { path: ["age"], message: "a child needs an age" })
  .transform((p) => ({ ...p, look: p.baby ? babyLookText(p.baby) : p.look! }));
const FamilySchema = z.strictObject({ star: PersonSchema, family: z.array(PersonSchema).max(14).optional(), dedication: z.string().min(2).max(200) });

/** A made-up family from a file, in the shape of an entry of people.ts, or why it can't be used. */
export function familyFrom(raw: unknown): SamplePeople {
  const parsed = FamilySchema.safeParse(raw);
  if (!parsed.success) throw new Error(`That family can't be used: ${parsed.error.issues.map((i) => `${i.path.join(".") || "the file"}: ${i.message}`).join("; ")}.`);
  const looks = peopleIn(parsed.data).map((p) => p.look);
  if (new Set(looks).size < looks.length) throw new Error("That family can't be used: two of them look the same.");
  return parsed.data;
}

/** The story's id. A theme file's name works too: red-rock-loop holds the story eyes-on-the-twisty-tree. */
export function storyIdFrom(name: string): string {
  const inFile = loadBuiltInThemeFiles().find((t) => t.id === name)?.starters ?? [];
  const id = inFile.length && !inFile.some((x) => x.id === name) ? inFile[0].id : name;
  if (!storyOf(id, { hidden: true })) throw new Error(`There is no story called ${name} in themes/.`);
  return id;
}

/** Runs the story as far as `until`, and returns what result.json holds. */
export async function runStory(o: StoryRun) {
  const story = storyIdFrom(o.story);
  const from = o.paint ?? null;
  const chosen = o.pages ?? [];
  const times = o.times ?? 2;
  if (from && (from.story !== story || !chosen.length)) throw new Error("--paint needs --pages and a result of the same story.");
  if (from?.people && o.people) throw new Error("The saved words were written for their own family, so --people can't change it.");
  const until = (from ? "pictures" : o.until) as "words" | "plans" | "pictures";
  if (!["words", "plans", "pictures"].includes(until)) throw new Error("--until is words, plans or pictures.");
  const family = from?.people ?? o.people;
  const people = family ? familyFrom(family) : SAMPLE_PEOPLE[story];
  if (!people) throw new Error(`${story} has no made-up people yet. Add them to lib/samples/people.ts, or pass --people <json file>.`);
  const before = SAMPLE_PEOPLE[story];
  // The jobs that make the book look its people up by the story.
  SAMPLE_PEOPLE[story] = people;
  try {
    return await run(o, { story, from, chosen, times, until, people });
  } finally {
    if (before) SAMPLE_PEOPLE[story] = before;
    else delete SAMPLE_PEOPLE[story];
  }
}

async function run(o: StoryRun, { story, from, chosen, times, until, people }: { story: string; from: SavedRun | null; chosen: number[]; times: number; until: "words" | "plans" | "pictures"; people: SamplePeople }) {
  const out = path.resolve(o.out);
  fs.mkdirSync(out, { recursive: true });
  const t0 = Date.now();
  await syncBuiltInThemes(true);
  if (await db.sampleDraft.count({ where: { storyId: story } })) throw new Error("This database already holds this story, so the old one would come back. Use a new database.");
  const made = await makeSample(story, undefined, { hidden: true });
  if (!made.ok) throw new Error(made.message);

  const spent = async () => (await db.generationJob.aggregate({ _sum: { costUsd: true } }))._sum.costUsd ?? 0;
  const plansDone = async (bookId?: string) => !!bookId && (await db.generationJob.count({ where: { bookId, type: "book.artdirect", status: "succeeded" } })) > 0;
  const save = async (key: string | null | undefined, name: string) => {
    const pic = key && until === "pictures" ? await getStorage().get(key).catch(() => null) : null;
    if (pic) fs.writeFileSync(path.join(out, name), await sharp(pic.data).resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer());
    return pic ? name : null;
  };
  // The practice writer and painter describe everyone as the same child in a yellow T-shirt. The real writer, planner
  // and painter would believe that, so each made-up person is described by their own words instead.
  const names = activeProviderNames();
  const ownLooks = async () => {
    if (names.story !== "mock" && names.image !== "mock") return;
    for (const p of peopleIn(people)) {
      const [body, outfit] = p.look.split(/,? wearing /);
      const as = "as described";
      const bible = { hair: body.slice(0, 200), eyes: as, skinTone: as, faceShape: as, glasses: /glasses/.test(body) ? as : "none", freckles: /freckle/.test(body) ? as : "none", signatureOutfit: (outfit ?? "none").slice(0, 240), otherDetails: "" };
      await db.characterSheet.updateMany({ where: { child: { firstName: p.name }, bibleStatus: "ready" }, data: { bible } });
    }
  };
  /** The saved words and plans in place of the practice ones, with only the chosen pages (and no cover) to paint. */
  const putPlans = async (bookId: string) => {
    await db.book.update({ where: { id: bookId }, data: { title: from!.title, coverImageKey: "none", outline: { ...from!.outline, references: null, setPlate: null } } });
    for (const p of from!.pages) await db.page.updateMany({ where: { bookId, storyNumber: p.n }, data: { text: p.text, scene: p.scene, layout: p.layout, textZone: p.textZone, imageStatus: chosen.includes(p.n) ? "pending" : "ready" } });
  };
  let why = "";
  let approved = false;
  let round = 1;
  for (;;) {
    const s = await sampleState(story);
    if (from && approved && !s.live.length) {
      const painted = s.book!.pages.filter((x) => chosen.includes(x.storyNumber ?? 0));
      for (const p of painted) await save(p.workingImageKey ?? p.imageKey, `page-${String(p.storyNumber).padStart(2, "0")}-${round}.jpg`);
      if (round++ >= times) why = "pictures done";
      else if ((await spent()) >= o.max) why = `stopped at $${o.max}`;
      else for (const p of painted) await enqueue("page.illustrate", { pageId: p.id, redraw: true }, { userId: s.book!.userId, bookId: s.book!.id, pageId: p.id });
    } else if (!(from && approved) && s.at === "stopped") why = `stopped: ${s.draft?.problem ?? s.book?.status}`;
    else if (s.at === "finished") why = "finished";
    else if (s.at === "reading" && until === "words") why = "words done";
    else if (until === "plans" && (await plansDone(s.book?.id))) why = "plans done";
    else if ((await spent()) >= o.max) why = `stopped at $${o.max}`;
    else if (Date.now() - t0 > 90 * 60_000) why = "stopped after 90 minutes";
    if (why) break;
    if (s.at === "reading" && !approved) {
      if (from) await putPlans(s.book!.id);
      const ok = await approveStory(s.book!.userId, s.book!.id, "now");
      if (!ok.ok) throw new Error(`Not approved: ${ok.message}`);
      approved = true;
    }
    const worked = await drainQueue({ maxJobs: 1 });
    await ownLooks();
    if (!worked) await new Promise((r) => setTimeout(r, 2000));
  }

  const { book } = await sampleState(story);
  const pages = [];
  for (const p of (book?.pages ?? []).filter((x) => x.kind === "story").sort((a, b) => a.index - b.index))
    pages.push({ n: p.storyNumber, text: p.text, scene: p.scene, layout: p.layout, textZone: p.textZone, status: p.imageStatus, qaScore: p.qaScore, qaIssues: p.qaIssues, file: await save(p.workingImageKey ?? p.imageKey, `page-${String(p.storyNumber).padStart(2, "0")}.jpg`) });
  const jobs = await db.generationJob.findMany({ orderBy: { createdAt: "asc" } });
  // A second painting that failed would leave the first one saved twice, and one picture would pass as two.
  const ok = (why === "finished" || why === `${until} done`) && !(from && jobs.some((j) => j.type === "page.illustrate" && j.status === "failed"));
  const result = {
    story,
    until,
    ok,
    why,
    providers: activeProviderNames(),
    title: book?.title,
    people,
    costUsd: Number((await spent()).toFixed(4)),
    seconds: Math.round((Date.now() - t0) / 1000),
    outline: book?.outline,
    pages,
    cover: await save(book?.coverImageKey, "cover.jpg"),
    jobs: jobs.map((j) => ({ type: j.type, status: j.status, tries: j.attempts, usd: j.costUsd, seconds: j.startedAt && j.finishedAt ? Math.round((+j.finishedAt - +j.startedAt) / 1000) : null, error: j.error?.slice(0, 300) ?? null })),
  };
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify(result, null, 2));
  return result;
}
