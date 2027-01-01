/**
 * One story from start to finish on the same path as a customer's book, for scripts/story-e2e.ts: its made-up
 * people (people.ts) are drawn, the words are written and checked, the book is approved, then the picture plans,
 * the pictures, their checks and the whole-book look. Never used by the site: it needs a database of its own.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import type { Book, Page, Prisma } from "@prisma/client";
import { drawnFrom, readOpening } from "../books/opening";
import { approveStory } from "../books/pictures";
import { PREVIEW_PICTURES, pageOf, previewOf, queuePreviewPictures, whatFits } from "../books/preview";
import { setOf } from "../books/set";
import { db } from "../db";
import { bookGuide } from "../jobs/handlers/illustrate";
import { enqueue } from "../jobs/queue";
import { drainQueue } from "../jobs/runner";
import { savedPlan } from "../providers/anthropic/story";
import { activeProviderNames } from "../providers/registry";
import { BabyLookSchema, babyLookText } from "../schemas/child";
import type { Opening } from "../schemas/opening";
import type { CharacterGuide, Scene, SetSheet, StoryLayout, TextZone } from "../schemas/story";
import { getStorage } from "../storage";
import { loadBuiltInThemeFiles, syncBuiltInThemes } from "../themes";
import { storyOf } from "./index";
import { stopWatching, watchPainter } from "./drawings";
import { makeSample } from "./make";
import { peopleIn, SAMPLE_PEOPLE, type SamplePeople } from "./people";
import { familyShown, shownIn, type Shown } from "./shown";
import { sampleState } from "./state";

export interface StoryRun {
  /** The ready-made story's id, or its file's name. A hidden story works too. */
  story: string;
  until: string;
  /** Start no new work once this many dollars are spent (the job under way still finishes). */
  max: number;
  out: string;
  /** Make the cover and pages 1 and 2 first, as before buying, and the book around them. */
  firstPages?: boolean;
  /** Another made-up family for the story, as in people.ts. */
  people?: unknown;
  /** A saved result: its words and picture plans are kept and only `pages` are painted, each `times`. */
  paint?: SavedRun;
  /** A saved result: its words are kept as they are and its picture plans are made anew. */
  words?: SavedRun;
  /** With `words`: they get the app's last read first, which may mend single sentences. */
  readAgain?: boolean;
  /** With `words`: its picture plan is kept too, and only gets the app's read and mend of the plan. */
  plansAgain?: boolean;
  /** 0 is the cover. */
  pages?: number[];
  times?: number;
  /** An earlier run's folder: whatever it drew that would be asked for in just the same way is used again for nothing. */
  keep?: string;
}

/** What is read back from a result.json. */
export interface SavedRun {
  story: string;
  title: string;
  outline: object;
  /** Who the words were written for (results saved before families could be passed have none: people.ts). */
  people?: unknown;
  /** The cover and first pages made before the book, when it was run with them. */
  opening?: unknown;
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
  const kept = o.words ?? null;
  if (kept && (from || kept.story !== story || !kept.pages?.length)) throw new Error("--words needs a result of the same story, and can't go with --paint.");
  if (kept && !o.readAgain && o.until === "words") throw new Error("--words keeps the words, so there is nothing to do until the words are done. Or pass --read-again.");
  if (o.plansAgain && (!kept || o.readAgain || o.until !== "plans" || !kept.pages.every((p) => p.scene) || !(kept.outline as { set?: unknown }).set)) throw new Error("--plans-again needs --words with a result that has picture plans, and --until plans.");
  if (kept && !!o.firstPages !== !!readOpening(kept.opening)) throw new Error("The saved words were made with first pages and --first-pages is missing, or the other way round.");
  if (kept?.people && o.people) throw new Error("The saved words were written for their own family, so --people can't change it.");
  const chosen = o.pages ?? [];
  const times = o.times ?? 2;
  if (from && (from.story !== story || !chosen.length)) throw new Error("--paint needs --pages and a result of the same story.");
  const missing = from ? chosen.filter((n) => n !== 0 && !from.pages.some((p) => p.n === n)) : [];
  if (missing.length) throw new Error(`--pages: the saved result has no page ${missing.join(" or ")}.`);
  if (from && o.firstPages && !readOpening(from.opening)) throw new Error("The saved result has no first pages. Save one with --first-pages to paint from.");
  if (from?.people && o.people) throw new Error("The saved words were written for their own family, so --people can't change it.");
  const until = (from ? "pictures" : o.until) as "words" | "plans" | "pictures";
  if (!["words", "plans", "pictures"].includes(until)) throw new Error("--until is words, plans or pictures.");
  const family = (from ?? kept)?.people ?? o.people;
  const people = family ? familyFrom(family) : SAMPLE_PEOPLE[story];
  if (!people) throw new Error(`${story} has no made-up people yet. Add them to lib/samples/people.ts, or pass --people <json file>.`);
  if (o.keep && until !== "pictures") throw new Error("--keep is for runs that paint: --until pictures, or --paint.");
  if (o.plansAgain) {
    const own = (x: unknown) => ({ ...(x as Scene), plan: undefined });
    const outline = kept!.outline as { set: SetSheet; coverScene: Scene; storySummary?: string };
    savedPlan.art = { set: outline.set, coverScene: own(outline.coverScene), storySummary: outline.storySummary ?? "", pages: kept!.pages.map((p) => ({ pageNumber: p.n, scene: own(p.scene), layout: p.layout as StoryLayout, textZone: p.textZone as TextZone })) };
  }
  const before = SAMPLE_PEOPLE[story];
  // The jobs that make the book look its people up by the story.
  SAMPLE_PEOPLE[story] = people;
  try {
    return await run(o, { story, from, chosen, times, until, people });
  } finally {
    savedPlan.art = null;
    stopWatching();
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
  const names = activeProviderNames();
  const painting = until === "pictures" || names.image !== "mock";
  const first = o.firstPages && from ? readOpening(from.opening) : null;
  let round = 1;
  const family = from && familyInPictures(from, people, chosen, first);
  const draft = async () => (await sampleState(story)).book;
  const watch = painting
    ? watchPainter({
        out,
        keep: o.keep,
        nameOf: async (description) => {
          const book = await draft();
          return (book && bookGuide(book).find((c) => `${c.species}: ${c.look}` === description)?.name) ?? "someone in the story";
        },
        person: (look) => {
          const p = peopleIn(people).find((x) => x.look === look);
          return { name: p?.name ?? "someone", shown: !p || !family || family.has(p.name) };
        },
        // The first pages are the drawings every other drawing is matched to. A chosen one is what this run is for.
        firstPage: (n) => (!o.firstPages || n > 2 ? undefined : chosen.includes(n) ? "new" : "keep"),
        round: () => round,
      })
    : null;
  const made = await makeSample(story, undefined, { hidden: true });
  if (!made.ok) throw new Error(made.message);

  const spent = async () => (await db.generationJob.aggregate({ _sum: { costUsd: true } }))._sum.costUsd ?? 0;
  const plansDone = async (bookId?: string) => !!bookId && (await db.generationJob.count({ where: { bookId, type: "book.artdirect", status: "succeeded" } })) > 0;
  const save = async (key: string | null | undefined, name: string) => {
    const pic = key && painting ? await getStorage().get(key).catch(() => null) : null;
    if (pic) fs.writeFileSync(path.join(out, name), await sharp(pic.data).resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer());
    return pic ? name : null;
  };
  // The practice writer and painter describe everyone as the same child in a yellow T-shirt. The real writer, planner
  // and painter would believe that, so each made-up person is described by their own words instead.
  const ownLooks = async () => {
    if (names.story !== "mock" && names.image !== "mock") return;
    for (const p of peopleIn(people)) {
      const [body, outfit] = p.look.split(/,? wearing /);
      const as = "as described";
      const bible = { hair: body.slice(0, 200), eyes: as, skinTone: as, faceShape: as, glasses: /glasses/.test(body) ? as : "none", freckles: /freckle/.test(body) ? as : "none", signatureOutfit: (outfit ?? "none").slice(0, 240), otherDetails: "" };
      await db.characterSheet.updateMany({ where: { child: { firstName: p.name }, bibleStatus: "ready" }, data: { bible } });
    }
  };
  /** The cover and pages 1 and 2, made before the rest as they are before a parent buys (lib/books/preview.ts). The book waits for them. */
  const startOpening = (book: Book) =>
    db.$transaction(async (tx) => {
      const ids = { userId: book.userId, bookId: book.id };
      const saved = (from ?? o.words) && readOpening((from ?? o.words)!.opening);
      await tx.generationJob.updateMany({ where: { bookId: book.id, type: "book.outline", status: "queued" }, data: { runAfter: new Date(t0 + 7 * 86_400_000) } });
      await tx.bookPreview.create({ data: { bookId: book.id, drawnFrom: drawnFrom(book), ...(saved ? { title: saved.title, opening: saved } : {}) } });
      if (saved) await queuePreviewPictures(tx, ids);
      else await enqueue("preview.words", {}, { ...ids, maxAttempts: 2 }, tx);
    });
  /** The first pages' pictures put in a painted book, as a bought book gets them. Which ones it got (0 is the cover). */
  const putOpening = async (book: Book) => {
    const row = await db.bookPreview.findUnique({ where: { bookId: book.id } });
    const fits = row && whatFits(book, row, from!.pages.map((p) => ({ pageNumber: p.n, text: p.text })));
    if (fits?.cover) await db.book.update({ where: { id: book.id }, data: { coverImageKey: fits.cover } });
    for (const [n, picture] of fits?.pages ?? []) await db.page.updateMany({ where: { bookId: book.id, storyNumber: n }, data: { ...picture, imageStatus: "ready" } });
    return new Set([...(fits?.cover ? [0] : []), ...(fits?.pages.keys() ?? [])]);
  };
  /**
   * The saved words as a finished draft, before the book has any: the steps that plan and write find their work done
   * and ask for nothing, so the picture plans are the first thing paid for.
   */
  const putWords = async (book: Book) => {
    const { set: _, setPlate: _p, references: _r, coverScene: _c, artText: _a, storySummary: _s, editorNotes, wordsNote, ...plan } = o.words!.outline as Record<string, unknown>;
    const draft = { stage: o.readAgain ? "done" : "read", pages: o.words!.pages.map((p) => ({ pageNumber: p.n, text: p.text })), dedication: people.dedication, backCoverBlurb: "", editorNotes: editorNotes ?? [], ...(wordsNote ? { wordsNote } : {}) };
    await db.book.update({ where: { id: book.id }, data: { title: o.words!.title, outline: { ...plan, draft } as Prisma.InputJsonValue } });
  };
  /** The saved words and plans in place of the practice ones, with only the chosen pages to paint. */
  const putPlans = async (book: Book) => {
    await db.book.update({ where: { id: book.id }, data: { title: from!.title, coverImageKey: "none", outline: { ...from!.outline, references: null, setPlate: null } } });
    for (const p of from!.pages) await db.page.updateMany({ where: { bookId: book.id, storyNumber: p.n }, data: { text: p.text, scene: p.scene, layout: p.layout, textZone: p.textZone, imageStatus: chosen.includes(p.n) ? "pending" : "ready" } });
    bought = await putOpening(book);
    // Only what the chosen pages copy is drawn. The rest counts as given up on, which the painter of a page never hears of.
    const now = (await draft())!;
    const shown = shownIn(now, chosen.filter((n) => !bought.has(n)));
    const unseen = [...shown.family].filter((name) => !family!.has(name));
    if (unseen.length) throw new Error(`The chosen pages also show ${unseen.join(" and ")}, who was not drawn. Nothing was painted from it.`);
    await db.book.update({ where: { id: book.id }, data: { outline: { ...(now.outline as object), references: { skipped: shown.skip.map((id) => ({ id })) } } } });
  };
  /** The book is approved with a stand-in for its cover. A chosen cover is painted after the drawings it copies, also when no page is. */
  const wantCover = async (book: Book) => {
    if (!chosen.includes(0) || bought.has(0)) return;
    await db.book.update({ where: { id: book.id }, data: { coverImageKey: null } });
    const pages = chosen.some((n) => n > 0 && !bought.has(n));
    if (!pages) await enqueue(setOf({ outline: from!.outline as Book["outline"] }) ? "book.set" : "book.cover", {}, { userId: book.userId, bookId: book.id });
  };
  /** Every chosen picture once more, each the way it was painted the first time. */
  const paintAgain = async (book: Book & { pages: Page[] }) => {
    const ids = { userId: book.userId, bookId: book.id };
    for (const n of chosen) {
      const page = book.pages.find((p) => p.storyNumber === n);
      if (bought.has(n)) {
        const which = PREVIEW_PICTURES.find((w) => (pageOf(w) ?? 0) === n)!;
        await db.bookPreview.update({ where: { bookId: book.id }, data: { [`${which}Key`]: null } });
        await queuePreviewPictures(db, ids, [which]);
      } else if (n === 0) await enqueue("book.cover", { redraw: true }, ids);
      else if (page) await enqueue("page.illustrate", { pageId: page.id, redraw: true }, { ...ids, pageId: page.id });
    }
  };
  const fileOf = (n: number) => (n ? `page-${String(n).padStart(2, "0")}` : "cover");
  /** The chosen pictures the book was "bought" with (putOpening). */
  let bought = new Set<number>();
  let opening: "none" | "making" | "made" = "none";
  let why = "";
  let approved = false;
  let put = false;
  for (;;) {
    const s = await sampleState(story);
    if (from && approved && !s.live.length) {
      if (round > 1 && bought.size) await putOpening(s.book!);
      const book = (await sampleState(story)).book!;
      for (const n of chosen) {
        const p = book.pages.find((x) => x.storyNumber === n);
        await save(n ? (p?.workingImageKey ?? p?.imageKey) : book.coverImageKey, `${fileOf(n)}-${round}.jpg`);
      }
      if (round++ >= times) why = "pictures done";
      else if ((await spent()) >= o.max) why = `stopped at $${o.max}`;
      else await paintAgain(book);
    } else if (!(from && approved) && s.at === "stopped") why = `stopped: ${s.draft?.problem ?? s.book?.status}`;
    else if (!from && s.at === "finished") why = "finished";
    else if (s.at === "reading" && until === "words") why = "words done";
    else if (until === "plans" && (await plansDone(s.book?.id))) why = "plans done";
    else if ((await spent()) >= o.max) why = `stopped at $${o.max}`;
    else if (Date.now() - t0 > 90 * 60_000) why = "stopped after 90 minutes";
    // A new book has just been started (or, to paint, its practice words are written): its first pages come before the rest.
    if (!why && o.firstPages && opening === "none" && s.book && (!from || s.at === "reading")) {
      await startOpening(s.book);
      opening = "making";
    } else if (!why && opening === "making") {
      const state = (await previewOf(s.book!.id))?.state;
      if (state === "ready") {
        opening = "made";
        await db.generationJob.updateMany({ where: { bookId: s.book!.id, type: "book.outline", status: "queued" }, data: { runAfter: new Date() } });
      } else if (state !== "making") why = "stopped: the first pages could not be made";
    }
    if (why) break;
    if (o.words && s.book && !put) {
      await putWords(s.book);
      put = true;
    }
    if (s.at === "reading" && !approved && opening !== "making") {
      if (from) await putPlans(s.book!);
      const ok = await approveStory(s.book!.userId, s.book!.id, "now");
      if (!ok.ok) throw new Error(`Not approved: ${ok.message}`);
      approved = true;
      if (from) await wantCover(s.book!);
    }
    const worked = await drainQueue({ maxJobs: 1 });
    await ownLooks();
    if (!worked) await new Promise((r) => setTimeout(r, 2000));
  }

  const { book } = await sampleState(story);
  const pages: Array<{ n: number | null; text: string | null } & Record<string, unknown>> = [];
  for (const p of (book?.pages ?? []).filter((x) => x.kind === "story").sort((a, b) => a.index - b.index))
    pages.push({ n: p.storyNumber, text: p.text, scene: p.scene, layout: p.layout, textZone: p.textZone, status: p.imageStatus, qaScore: p.qaScore, qaIssues: p.qaIssues, file: await save(p.workingImageKey ?? p.imageKey, `${fileOf(p.storyNumber!)}.jpg`) });
  const row = book && (await db.bookPreview.findUnique({ where: { bookId: book.id } }));
  const seen = readOpening(row?.opening);
  const jobs = await db.generationJob.findMany({ orderBy: { createdAt: "asc" } });
  // Kept words that came out different would be judged as the wrong story.
  const changed = o.words && !o.readAgain && why === `${until} done` ? o.words.pages.filter((p) => pages.find((x) => x.n === p.n)?.text !== p.text).map((p) => p.n) : [];
  if (changed.length) why = `stopped: the kept words changed on page ${changed.join(", ")}`;
  // A second painting that failed would leave the first one saved twice, and one picture would pass as two.
  const ok = (why === "finished" || why === `${until} done`) && !(from && jobs.some((j) => ["page.illustrate", "book.cover", "preview.picture"].includes(j.type) && j.status === "failed"));
  const result = {
    story,
    until,
    ok,
    why,
    providers: names,
    title: book?.title,
    people,
    costUsd: Number((await spent()).toFixed(4)),
    seconds: Math.round((Date.now() - t0) / 1000),
    opening: seen && { ...seen, pictures: { cover: await save(row!.coverKey, "first-cover.jpg"), page1: await save(row!.page1WorkingKey ?? row!.page1Key, "first-page-01.jpg"), page2: await save(row!.page2WorkingKey ?? row!.page2Key, "first-page-02.jpg") } },
    /** What the editor still asked for when the words were done. */
    editorNotes: (book?.outline as { editorNotes?: unknown } | null)?.editorNotes ?? [],
    outline: book?.outline,
    pages,
    /** Everything asked of the painter for each page (0 is the cover), in order. What the pages copied is in drawings.json. */
    paintings: watch?.paintings ?? [],
    drawings: (watch?.drawings ?? []).map(({ file, kind, name, from, usd }) => ({ file, kind, name, from, usd })),
    cover: await save(book?.coverImageKey, "cover.jpg"),
    jobs: jobs.map((j) => ({ type: j.type, status: j.status, tries: j.attempts, usd: j.costUsd, seconds: j.startedAt && j.finishedAt ? Math.round((+j.finishedAt - +j.startedAt) / 1000) : null, error: j.error?.slice(0, 300) ?? null })),
  };
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify(result, null, 2));
  return result;
}

/** Everyone in the family the pictures of this run show, worked out from the saved plans before anyone is drawn. */
function familyInPictures(from: SavedRun, people: SamplePeople, chosen: number[], first: Opening | null): Set<string> {
  const outline = from.outline as { coverScene?: unknown; characters?: CharacterGuide[] };
  const pages: Shown[] = from.pages.filter((p) => chosen.includes(p.n)).map((p) => ({ page: p.n, text: p.text, scene: p.scene }));
  if (chosen.includes(0)) pages.push({ page: 0, text: "", scene: outline.coverScene });
  const shown = familyShown(people, pages, outline.characters ?? []);
  // All three first pages are painted, chosen or not: the other drawings are matched to them.
  if (first) for (const name of familyShown(people, [{ page: 0, text: "", scene: first.coverScene }, ...first.pages.map((p) => ({ page: p.pageNumber, text: p.text, scene: p.scene }))], first.characters)) shown.add(name);
  return shown;
}
