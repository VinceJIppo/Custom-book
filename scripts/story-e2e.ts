/**
 * One live story from start to finish, on the same path as a customer's book: its made-up people
 * (lib/samples/people.ts) are drawn, the words are written and checked, the book is approved, then the
 * picture plans, the pictures, their checks and the whole-book look. Needs a fresh local database
 * (npm run db:push && npm run db:seed). Free with the stand-in providers.
 *
 *   npx tsx scripts/story-e2e.ts --story telling-the-moon --until plans --max 2 --out out/moon
 *
 * --story  the ready-made story's id, or its file's name      --until  words | plans | pictures
 * --max    start no new work once this many dollars are spent (the job under way still finishes)
 * --paint  a result.json saved with --until plans: keeps its words and picture plans and paints only --pages
 *          (5,9,14), each --times (2), from the same drawings of people, places and clothes a whole book copies
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

async function main() {
  const { values } = parseArgs({ options: { story: { type: "string" }, until: { type: "string", default: "plans" }, max: { type: "string", default: "2" }, out: { type: "string" }, paint: { type: "string" }, pages: { type: "string", default: "" }, times: { type: "string", default: "2" } } });
  if (!values.story || !values.out) throw new Error("Pass --story <id> and --out <folder>.");
  // A theme file's name works too: red-rock-loop holds the story eyes-on-the-twisty-tree.
  const { loadBuiltInThemeFiles } = await import("../lib/themes");
  const inFile = loadBuiltInThemeFiles().find((t) => t.id === values.story)?.starters ?? [];
  if (inFile.length && !inFile.some((x) => x.id === values.story)) values.story = inFile[0].id;
  const from = values.paint ? JSON.parse(fs.readFileSync(values.paint, "utf8")) : null;
  const chosen = values.pages.split(",").filter(Boolean).map(Number);
  if (from && (from.story !== values.story || !chosen.length)) throw new Error("--paint needs --pages and a result of the same story.");
  const until = (from ? "pictures" : values.until) as "words" | "plans" | "pictures";
  if (!["words", "plans", "pictures"].includes(until)) throw new Error("--until is words, plans or pictures.");
  const { db } = await import("../lib/db");
  const { syncBuiltInThemes } = await import("../lib/themes");
  const { drainQueue } = await import("../lib/jobs/runner");
  const { makeSample } = await import("../lib/samples/make");
  const { sampleState } = await import("../lib/samples/state");
  const { approveStory } = await import("../lib/books/pictures");
  const { activeProviderNames } = await import("../lib/providers/registry");
  const { getStorage } = await import("../lib/storage");
  const { enqueue } = await import("../lib/jobs/queue");
  const { peopleIn, SAMPLE_PEOPLE } = await import("../lib/samples/people");
  const sharp = (await import("sharp")).default;
  const out = path.resolve(values.out);
  fs.mkdirSync(out, { recursive: true });
  const t0 = Date.now();
  await syncBuiltInThemes(true);
  if (await db.sampleDraft.count({ where: { storyId: values.story } })) throw new Error("This database already holds this story, so the old one would come back. Use a new database.");
  const made = await makeSample(values.story);
  if (!made.ok) throw new Error(made.message);

  const spent = async () => (await db.generationJob.aggregate({ _sum: { costUsd: true } }))._sum.costUsd ?? 0;
  const plansDone = async (bookId?: string) => !!bookId && (await db.generationJob.count({ where: { bookId, type: "book.artdirect", status: "succeeded" } })) > 0;
  const save = async (key: string | null | undefined, name: string) => {
    const o = key && until === "pictures" ? await getStorage().get(key).catch(() => null) : null;
    if (o) fs.writeFileSync(path.join(out, name), await sharp(o.data).resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer());
    return o ? name : null;
  };
  // The practice writer and painter describe everyone as the same child in a yellow T-shirt. The real writer, planner
  // and painter would believe that, so each made-up person is described by their own words instead.
  const names = activeProviderNames();
  const ownLooks = async () => {
    if (names.story !== "mock" && names.image !== "mock") return;
    for (const p of peopleIn(SAMPLE_PEOPLE[values.story!])) {
      const [body, outfit] = p.look.split(/,? wearing /);
      const as = "as described";
      const bible = { hair: body.slice(0, 200), eyes: as, skinTone: as, faceShape: as, glasses: /glasses/.test(body) ? as : "none", freckles: /freckle/.test(body) ? as : "none", signatureOutfit: (outfit ?? "none").slice(0, 240), otherDetails: "" };
      await db.characterSheet.updateMany({ where: { child: { firstName: p.name }, bibleStatus: "ready" }, data: { bible } });
    }
  };
  /** The saved words and plans in place of the practice ones, with only the chosen pages (and no cover) to paint. */
  const putPlans = async (bookId: string) => {
    await db.book.update({ where: { id: bookId }, data: { title: from.title, coverImageKey: "none", outline: { ...from.outline, references: null, setPlate: null } } });
    for (const p of from.pages) await db.page.updateMany({ where: { bookId, storyNumber: p.n }, data: { text: p.text, scene: p.scene, layout: p.layout, textZone: p.textZone, imageStatus: chosen.includes(p.n) ? "pending" : "ready" } });
  };
  let why = "";
  let approved = false;
  let round = 1;
  for (;;) {
    const s = await sampleState(values.story);
    if (from && approved && !s.live.length) {
      const painted = s.book!.pages.filter((x) => chosen.includes(x.storyNumber ?? 0));
      for (const p of painted) await save(p.workingImageKey ?? p.imageKey, `page-${String(p.storyNumber).padStart(2, "0")}-${round}.jpg`);
      if (round++ >= Number(values.times)) why = "pictures done";
      else if ((await spent()) >= Number(values.max)) why = `stopped at $${values.max}`;
      else for (const p of painted) await enqueue("page.illustrate", { pageId: p.id, redraw: true }, { userId: s.book!.userId, bookId: s.book!.id, pageId: p.id });
    } else if (!(from && approved) && s.at === "stopped") why = `stopped: ${s.draft?.problem ?? s.book?.status}`;
    else if (s.at === "finished") why = "finished";
    else if (s.at === "reading" && until === "words") why = "words done";
    else if (until === "plans" && (await plansDone(s.book?.id))) why = "plans done";
    else if ((await spent()) >= Number(values.max)) why = `stopped at $${values.max}`;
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

  const { book } = await sampleState(values.story);
  const pages = [];
  for (const p of (book?.pages ?? []).filter((x) => x.kind === "story").sort((a, b) => a.index - b.index))
    pages.push({ n: p.storyNumber, text: p.text, scene: p.scene, layout: p.layout, textZone: p.textZone, status: p.imageStatus, qaScore: p.qaScore, qaIssues: p.qaIssues, file: await save(p.workingImageKey ?? p.imageKey, `page-${String(p.storyNumber).padStart(2, "0")}.jpg`) });
  const jobs = await db.generationJob.findMany({ orderBy: { createdAt: "asc" } });
  // A second painting that failed would leave the first one saved twice, and one picture would pass as two.
  const ok = (why === "finished" || why === `${until} done`) && !(from && jobs.some((j) => j.type === "page.illustrate" && j.status === "failed"));
  const result = {
    story: values.story,
    until,
    ok,
    why,
    providers: activeProviderNames(),
    title: book?.title,
    costUsd: Number((await spent()).toFixed(4)),
    seconds: Math.round((Date.now() - t0) / 1000),
    outline: book?.outline,
    pages,
    cover: await save(book?.coverImageKey, "cover.jpg"),
    jobs: jobs.map((j) => ({ type: j.type, status: j.status, tries: j.attempts, usd: j.costUsd, seconds: j.startedAt && j.finishedAt ? Math.round((+j.finishedAt - +j.startedAt) / 1000) : null, error: j.error?.slice(0, 300) ?? null })),
  };
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify(result, null, 2));
  console.log(`${values.story}: ${why}, ${pages.length} pages, $${result.costUsd.toFixed(3)}, ${result.seconds}s`);
  await db.$disconnect();
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
