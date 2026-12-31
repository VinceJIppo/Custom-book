/**
 * One step of a real story in the admin story maker, run outside the app (on GitHub: .github/workflows/story-trial.yml).
 * It drives the same service the screens use, with the real writer and the real word checks, so the answers,
 * times and costs are what an admin would get. What the story holds is kept in a file between steps.
 *
 *   npx tsx scripts/story-trial.ts <next.json> <folder>
 *
 * next.json: { "number": 1, "step": "ideas", "idea": "...", "voice": "big-hearted", "feel": "surprise" }
 *            { "number": 2, "step": "outline", "set": 0, "card": 1 }
 *            { "number": 3, "step": "change", "version": 0, "note": "..." }
 *            { "number": 4, "step": "book", "version": 1, "hero": { "name": "Theo", "age": 5, "pronouns": "he" } }
 *            { "number": 5, "step": "family", "story": "littlest-hat", "families": [{ "hero": { "name": "Rosie", "pronouns": "she" }, "cast": [...], "dreams": ["A vet"] }] }
 * "family" is a newborn's book from a built-in story: the first family goes the whole way through the app, as a
 * parent's book does up to reading the words, and any others only have their words written.
 * A number already done is not run again. Needs a fresh local database (npm run db:push).
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Prisma } from "@prisma/client";

const number = z.number().int();
const NextSchema = z.discriminatedUnion("step", [
  z.object({ number, step: z.literal("ideas"), idea: z.string(), voice: z.enum(["quiet-wisdom", "big-hearted"]), feel: z.enum(["surprise", "cozy", "adventure"]) }),
  z.object({ number, step: z.literal("more"), note: z.string() }),
  z.object({ number, step: z.literal("outline"), set: number, card: number }),
  z.object({ number, step: z.literal("change"), version: number, note: z.string() }),
  z.object({ number, step: z.literal("book"), version: number, hero: z.object({ name: z.string(), age: number, pronouns: z.enum(["he", "she", "they"]) }) }),
  z.object({
    number,
    step: z.literal("family"),
    story: z.string(),
    families: z
      .array(
        z.object({
          hero: z.object({ name: z.string(), pronouns: z.enum(["he", "she", "they"]) }),
          cast: z.array(z.object({ kind: z.enum(["grownup", "child", "pet"]), name: z.string(), nickname: z.string().optional(), relationship: z.string().optional(), species: z.string().optional(), age: number.optional(), pronouns: z.enum(["he", "she", "they"]) })),
          dreams: z.array(z.string()).default([]),
          instructions: z.string().optional(),
        }),
      )
      .min(1),
  }),
]);

interface State {
  project: Prisma.StoryProjectUncheckedCreateInput | null;
  theme: Prisma.ThemeUncheckedCreateInput | null;
  done: Array<{ number: number; step: string; seconds: number; costUsd: number; problem: string | null }>;
}

const ADMIN = "trial@storystar.local";
process.env.ADMIN_EMAILS = ADMIN;

async function main() {
  const [nextFile, folder] = process.argv.slice(2);
  if (!nextFile || !folder) throw new Error("Say which next.json and which folder.");
  const next = NextSchema.parse(JSON.parse(fs.readFileSync(nextFile, "utf8")));
  const stateFile = path.join(folder, "state.json");
  const state: State = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { project: null, theme: null, done: [] };
  if (state.done.some((d) => d.number === next.number)) throw new Error(`Step ${next.number} is already done. Use the next number.`);

  const { db } = await import("../lib/db");
  const { syncBuiltInThemes } = await import("../lib/themes");
  const { drainQueue } = await import("../lib/jobs/runner");
  const maker = await import("../lib/storyMaker");
  const { withStandIns } = await import("../lib/schemas/storyMaker");
  const { createChild } = await import("../lib/children/service");
  const { createAndStartBook } = await import("../lib/books/service");
  const { plannedLines } = await import("../lib/books/testBook");

  await syncBuiltInThemes(true);
  const user = await db.user.create({ data: { email: ADMIN, ageConfirmedAt: new Date() } });
  if (state.theme && next.step !== "family") await db.theme.create({ data: { ...state.theme, ownerId: user.id } });
  if (state.project && next.step !== "family") await db.storyProject.create({ data: { ...state.project, userId: user.id, jobId: null, savedJobId: null } });
  let id = next.step === "family" ? undefined : (state.project?.id as string | undefined);

  /** Runs what was queued, its automatic tries after a short wait included. */
  const work = async () => {
    for (;;) {
      await drainQueue();
      if (!(await db.generationJob.count({ where: { status: { in: ["queued", "running"] } } }))) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
  const need = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
    if (!r.ok) throw new Error((r as { message?: string }).message ?? "Refused");
    return r as Extract<T, { ok: true }>;
  };

  const start = Date.now();
  let problem: string | null = null;
  /** What was paid for outside a job. */
  let extra = 0;
  const out: string[] = [];
  try {
    if (next.step === "family") {
      const theme = (await db.theme.findMany({ where: { isBuiltIn: true } })).find((t) => t.slug === next.story);
      if (!theme) throw new Error(`No built-in story called ${next.story}.`);
      const [story] = (theme.config as unknown as { starters: Array<{ id: string; voice: string; length?: number }> }).starters;
      const { approvedWords } = await import("../lib/books/approvedWords");
      const { storyContextFor, outlineFor } = await import("../lib/books/context");
      const { getStoryProvider } = await import("../lib/providers/registry");
      const favorites = { colors: [], animals: [], foods: [], activities: [] };
      const babyLook = { hairAmount: "fuzz", hairColor: "brown", eyeColor: "blue-gray", skinTone: "light-olive" } as const;
      let outline: ReturnType<typeof outlineFor> = null;
      for (const [i, family] of next.families.entries()) {
        const child = need(await createChild(user.id, { firstName: family.hero.name, age: 0, newborn: true, babyLook, pronouns: family.hero.pronouns, favorites, friends: [] }));
        const cast = [];
        for (const c of family.cast) {
          const p = await db.childProfile.create({ data: { userId: user.id, kind: c.kind, firstName: c.name, nickname: c.nickname, relationship: c.relationship, species: c.species, pronouns: c.pronouns, age: c.age ?? 0, favorites, friends: [] } });
          cast.push({ profileId: p.id });
        }
        const options = { length: story.length ?? 20, readingLevel: "2-4", style: "painted-whimsy", trimSize: "square-8.5", includePet: false, includeFriend: false, voice: story.voice, starterId: story.id, dreams: family.dreams, instructions: family.instructions, cast };
        const { bookId } = need(await createAndStartBook(user.id, { childId: child.id, themeId: theme.id, options } as Parameters<typeof createAndStartBook>[1]));
        const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
        const ctx = storyContextFor(book);
        const kept = approvedWords(ctx);
        let words: string[];
        let title = kept?.title;
        if (i === 0) {
          await work();
          const made = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: { orderBy: { index: "asc" } } } });
          outline = outlineFor(made);
          words = made.pages.filter((p) => p.kind === "story").map((p) => p.text);
          title = made.title ?? title;
          if (made.status !== "story_review") problem = `The book stopped as "${made.status}".`;
          out.push("The plan it was given, as a child would tell it:", "", ...(outline?.kidSummary ?? []).map((l) => `- ${l}`), "");
        } else {
          // The plan is the same for every family, so only the words are paid for.
          await db.generationJob.deleteMany({ where: { bookId } });
          const written = await getStoryProvider().writeManuscript(outline!, ctx);
          words = written.value.pages.map((p) => p.text);
          extra += written.usage.costUsd;
        }
        out.push(`# ${title}`, "", `*${family.cast.map((c) => c.nickname ?? c.name).join(", ")}. Dreams: ${family.dreams.join(", ") || "none"}.${family.instructions ? ` Notes: ${family.instructions}` : ""}*`, "");
        words.forEach((w, n) => out.push(`${kept?.pages[n]?.text === w ? "" : "(New) "}**${n + 1}.** ${w}`, ""));
      }
    } else if (next.step === "ideas") {
      id = need(await maker.startStory(user.id, next)).projectId;
    } else if (!id) {
      throw new Error("There is no story yet: start with the ideas step.");
    } else if (next.step === "more") {
      need(await maker.moreIdeas(user.id, id, next.note));
    } else if (next.step === "outline") {
      need(await maker.planFromCard(user.id, id, next));
    } else if (next.step === "change") {
      need(await maker.askForChange(user.id, id, next));
    } else {
      const saved = need(await maker.saveStory(user.id, id, next.version));
      const theme = await db.theme.findUniqueOrThrow({ where: { id: saved.themeId } });
      const [story] = (theme.config as unknown as { starters: Array<{ id: string; voice: string }> }).starters;
      const child = need(await createChild(user.id, { firstName: next.hero.name, age: next.hero.age, pronouns: next.hero.pronouns, favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] }));
      // A grown-up and a younger child join in, so the story's family parts are tried too.
      const favorites = { colors: [], animals: [], foods: [], activities: [] };
      const mama = await db.childProfile.create({ data: { userId: user.id, kind: "grownup", firstName: "Mom", nickname: "Mama", relationship: "Mom", pronouns: "she", age: 0, favorites, friends: [] } });
      const oliver = await db.childProfile.create({ data: { userId: user.id, kind: "child", firstName: "Oliver", pronouns: "he", age: 3, favorites, friends: [] } });
      const readingLevel = next.hero.age <= 3 ? "2-4" : next.hero.age <= 5 ? "4-6" : "6-8";
      const options = { length: 20, readingLevel, style: "painted-whimsy", trimSize: "square-8.5", includePet: false, includeFriend: false, voice: story.voice, starterId: story.id, cast: [{ profileId: mama.id }, { profileId: oliver.id }] };
      const book = need(await createAndStartBook(user.id, { childId: child.id, themeId: theme.id, options } as Parameters<typeof createAndStartBook>[1]));
      await work();
      const made = await db.book.findUniqueOrThrow({ where: { id: book.bookId }, include: { pages: { orderBy: { index: "asc" } } } });
      const pages = made.pages.filter((p) => p.kind === "story");
      const planned = plannedLines(made, pages.length);
      out.push(`# ${made.title}`, "");
      pages.forEach((p, i) => out.push(`**${i + 1}.** ${p.text}`, "", `*Planned: ${planned?.[i] ?? "(no plan)"}*`, ""));
      if (made.status !== "story_review") problem = `The book stopped as "${made.status}".`;
    }
    await work();
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  const seconds = Math.round((Date.now() - start) / 1000);

  const view = id ? await maker.storyView(user.id, id) : null;
  problem ??= view?.state === "failed" ? view.problem : null;
  const jobs = await db.generationJob.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
  const costUsd = jobs.reduce((sum, j) => sum + j.costUsd, extra);

  if (view && (next.step === "ideas" || next.step === "more")) {
    (view.ideaSets.at(-1)?.cards ?? []).forEach((c, i) =>
      out.push(`## ${i}. ${c.title}`, "", c.summary, "", `**The fun:** ${c.fun}`, "", `**${c.trait}**, make-believe ${c.whimsy} of 5`, "", `*Hidden plot: ${c.plot}*`, ""),
    );
  } else if (view?.versions.length && next.step !== "book") {
    const v = view.versions.at(-1)!;
    const s = v.theme.starters![0];
    out.push(`# ${s.title}`, "", s.summary ?? "", "", `**${s.trait}**, make-believe ${s.whimsy} of 5. The child decides on page ${s.openingPages}.`, "");
    if (v.note) out.push(`**Asked:** ${v.note}`, "", `**What changed:** ${v.changed}`, "", ...v.alsoChanged.map((l) => `- ${l}`), "");
    out.push("## Things to check", "", ...v.check.map((l) => `- ${withStandIns(l)}`), "", "## Page by page", "");
    s.plan!.pages.forEach((line, i) => {
      const sample = s.plan!.samples.find((x) => x.page === i + 1);
      out.push(`${i + 1}. ${v.changedPages.includes(i + 1) ? "(New) " : ""}${withStandIns(line)}`, ...(sample ? ["", `   > ${withStandIns(sample.text)}`, ""] : []));
    });
    out.push("", "## Notes", "", ...s.plan!.notes.map((l) => `- ${withStandIns(l)}`));
    out.push("", "## Story rules", "", ...v.theme.contentRules.map((l) => `- ${l}`));
    out.push("", "## Family parts", "", ...Object.entries(v.theme.familyParts ?? {}).map(([who, part]) => `- **${who}:** ${part}`));
    out.push("", "## Characters", "", ...v.theme.supportingCast.map((c) => `- **${c.name}**, ${c.role}: ${c.look}`));
    out.push("", "## The world", "", v.theme.setting, "", v.theme.artDirection.mood, "");
  }

  const row = id ? await db.storyProject.findUnique({ where: { id } }) : null;
  if (next.step !== "family") state.project = row as unknown as State["project"];
  if (next.step !== "family") state.theme = (row?.themeId ? await db.theme.findUnique({ where: { id: row.themeId } }) : null) as unknown as State["theme"];
  state.done.push({ number: next.number, step: next.step, seconds, costUsd: Number(costUsd.toFixed(4)), problem });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));

  const total = state.done.reduce((sum, d) => sum + d.costUsd, 0);
  const facts = [`Step ${next.number} (${next.step}): ${seconds} seconds, $${costUsd.toFixed(3)}. So far $${total.toFixed(3)}.`, ...(problem ? [`**Problem:** ${problem}`] : [])];
  const ledger = jobs.map((j) => {
    const took = j.finishedAt && j.startedAt ? `, ${Math.round((j.finishedAt.getTime() - j.startedAt.getTime()) / 1000)}s` : "";
    return `- ${j.type}: ${j.status}, ${j.attempts} tries, $${j.costUsd.toFixed(4)}${took}${j.error ? `, ${j.error.slice(0, 600)}` : ""}`;
  });
  fs.writeFileSync(path.join(folder, `step-${next.number}-${next.step}.md`), [...facts, "", ...ledger, "", "---", "", ...out].join("\n"));
  console.log([...facts, ...ledger].join("\n"));
  process.exit(problem ? 1 : 0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
