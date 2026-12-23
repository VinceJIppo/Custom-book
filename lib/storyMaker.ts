/**
 * The admin story maker's service (shapes and limits: lib/schemas/storyMaker.ts).
 *
 * An admin describes an idea, picks one of three cards, reads the outline written from it, asks for
 * changes in their own words and saves it as one of their own themes. Each step that writes is a
 * story.draft job (lib/jobs/handlers/storyDraft.ts); whether it is working or failed is read from that
 * job, never stored on the story.
 *
 * Admins skip the app's credit and daily limits, so the story's own limits are the only brakes. They
 * are held here, before anything is paid, and one step at a time: a set of ideas, an outline or a round
 * of changes counts only once its answer is stored. The order is always the same: admins only, the money
 * lock, the free checks, the paid word check, then the save and the job in one transaction.
 */
import crypto from "node:crypto";
import type { GenerationJob, Prisma, StoryProject, Theme } from "@prisma/client";
import { z } from "zod";
import { LOCK_BUSY, withMoneyLock } from "./credits/lock";
import { asCustomTheme, checkThemeText, isThemeAdmin, uniqueSlug } from "./customThemes";
import { db } from "./db";
import { enqueue, retryJob } from "./jobs/queue";
import { moderate } from "./safety/moderate";
import { findProtectedNames } from "./safety/protectedNames";
import { cannotChange, OUT_OF_REACH } from "./books/storyMerge";
import {
  IDEA_MAX,
  IDEA_MIN,
  IdeaSetSchema,
  MAX_CHANGES,
  MAX_IDEA_SETS,
  MAX_OUTLINES,
  NOTE_MAX,
  StoryDraftPayloadSchema,
  StoryFeelSchema,
  StoryVersionSchema,
  StoryVoiceSchema,
  type IdeaSet,
  type StoryDraftPayload,
  type StoryFeel,
  type StoryListItem,
  type StoryStepName,
  type StoryVersion,
  type StoryView,
  type StoryVoice,
} from "./schemas/storyMaker";
import { cleanHeading } from "./schemas/storyText";
import { ThemeConfigSchema, type ThemeConfig } from "./schemas/theme";

type Refusal = { ok: false; message: string };
export type StoryResult = { ok: true; projectId: string } | Refusal;
export type SaveStoryResult = { ok: true; projectId: string; themeId: string } | Refusal;

/** Why anyone but an admin is refused (the pages and actions answer "not found" before this is reached). */
export const STORIES_ADMIN_ONLY = "Only admins can make stories.";
/** The story's last step is still queued or running. */
export const STORY_WORKING = "We're still working on this story. Please wait for that to finish, then try again.";
const STORY_GONE = "We couldn't find that story. It may have been deleted.";
const STORY_MOVED = "This story changed in the meantime, so nothing was saved. Refresh the page, then try again.";
const STORY_UNREADABLE = "This story can't be opened any more. Please start a new one.";
const VERSION_GONE = "We couldn't find that version. Refresh the page, then try again.";
const REPHRASE = "Please say that another way, so it suits a children's book.";
/** What the page says about a version that is the saved theme as the admin edited it. */
const EDITED_BY_HAND = "Your own edits from the theme editor.";

/** Most stories the Themes page lists. */
const LISTED = 50;

const refuse = (message: string): Refusal => ({ ok: false, message });

/** Thrown inside a save when the story or its theme changed after it was read: everything in that save is undone. */
class StoryMovedError extends Error {}

/** Admins only, checked before anything else happens, the money lock included. Then one money decision at a time for this account (lib/credits/lock.ts). */
async function asAdmin<T>(userId: string, fn: () => Promise<T | Refusal>): Promise<T | Refusal> {
  if (!(await isThemeAdmin(userId))) return refuse(STORIES_ADMIN_ONLY);
  return withMoneyLock<T | Refusal>(userId, refuse(LOCK_BUSY), async () => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof StoryMovedError) return refuse(STORY_MOVED);
      throw err;
    }
  });
}

// ---------------------------------------------------------------- what is stored

const IdeaSetsSchema = z.array(IdeaSetSchema);
const VersionsSchema = z.array(StoryVersionSchema);
const ChosenSchema = z.object({ set: z.number().int(), card: z.number().int() });
const json = (value: unknown) => value as Prisma.InputJsonValue;

/** The stored sets of cards, or null when they can't be read (never a shorter list: a card is known by its place). */
export function readIdeaSets(project: Pick<StoryProject, "ideaSets">): IdeaSet[] | null {
  return IdeaSetsSchema.safeParse(project.ideaSets).data ?? null;
}

/** The stored versions, or null when they can't be read (never a shorter list: a version is known by its place). */
export function readVersions(project: Pick<StoryProject, "versions">): StoryVersion[] | null {
  return VersionsSchema.safeParse(project.versions).data ?? null;
}

/** The card the latest outline was written from. */
export function readChosen(project: Pick<StoryProject, "chosen">): { set: number; card: number } | null {
  return ChosenSchema.safeParse(project.chosen).data ?? null;
}

/** The sets of cards as they are stored, checked first. */
export const ideaSetsJson = (sets: IdeaSet[]) => json(IdeaSetsSchema.parse(sets));
/** The versions as they are stored, checked first. */
export const versionsJson = (versions: StoryVersion[]) => json(VersionsSchema.parse(versions));

/** What stands at a place the browser sent, or undefined for anything that isn't one of the list's places. */
const placeIn = <T>(list: T[] | undefined, place: number): T | undefined => (list && Number.isInteger(place) ? list[place] : undefined);

/** The card at a place, or undefined when there is none. */
export const cardAt = (sets: IdeaSet[], pick: { set: number; card: number }) => placeIn(placeIn(sets, pick.set)?.cards, pick.card);

/**
 * A short code for a theme as it is stored: a different one means the theme was edited since. It doesn't
 * depend on the order of the fields, because the live database gives them back in an order of its own.
 */
export function configHash(config: unknown): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (!v || typeof v !== "object") return v;
    const fields = Object.entries(v).filter(([, x]) => x !== undefined);
    return Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]));
  };
  return crypto.createHash("sha256").update(JSON.stringify(sorted(config))).digest("hex");
}

// ---------------------------------------------------------------- the step under way

type StoryJob = Pick<GenerationJob, "id" | "status" | "payload" | "error">;
const JOB_FIELDS = { id: true, status: true, payload: true, error: true } as const;
const isLive = (job: Pick<GenerationJob, "status"> | null | undefined) => job?.status === "queued" || job?.status === "running";

async function jobOf(project: Pick<StoryProject, "jobId">): Promise<StoryJob | null> {
  return project.jobId ? db.generationJob.findUnique({ where: { id: project.jobId }, select: JOB_FIELDS }) : null;
}

const FAILED: Record<StoryStepName, string> = {
  ideas: "We couldn't come up with ideas just now. It didn't use up one of your sets of ideas.",
  outline: "We couldn't write that outline just now. It didn't use up one of your outlines.",
  change: "We couldn't make that change just now. It didn't use up one of your changes.",
};

/** What didn't work, in plain words. The job's own error is for the logs and never reaches the page. */
function problemFor(step: StoryStepName | null, error: string | null): string {
  const what = step ? FAILED[step] : "That didn't work just now.";
  // What was asked for can never change (rhyme, 12 pages): trying again would only be paid for again.
  if (error?.includes(OUT_OF_REACH)) return `${OUT_OF_REACH} It didn't use up one of your changes.`;
  // Turned down for its words: the same words again may well end the same way.
  if (/declined/i.test(error ?? "")) return `${what} Try again, or ${step === "outline" ? "pick another idea" : "say it in different words"}.`;
  return `${what} Please try again.`;
}

/** Working, failed or ready, read from the story's job. A job that is gone, or whose answer is already stored, leaves the story ready. */
function whereItIs(project: Pick<StoryProject, "savedJobId">, job: StoryJob | null | undefined): Pick<StoryView, "state" | "step" | "problem" | "asked" | "canTryAgain"> {
  const live = isLive(job);
  if (!job || !(live || (job.status === "failed" && project.savedJobId !== job.id))) return { state: "ready", step: null, problem: null, asked: null, canTryAgain: false };
  const payload = StoryDraftPayloadSchema.safeParse(job.payload).data;
  const step = payload?.step ?? null;
  const asked = payload && "note" in payload ? payload.note : null;
  if (live) return { state: "working", step, problem: null, asked, canTryAgain: false };
  return { state: "failed", step, problem: problemFor(step, job.error), asked, canTryAgain: !job.error?.includes(OUT_OF_REACH) };
}

/** A story this admin may work on now, with what it holds, or why not. Free: nothing here is paid. */
async function openStory(userId: string, projectId: string): Promise<{ project: StoryProject; ideaSets: IdeaSet[]; versions: StoryVersion[] } | { problem: string }> {
  const project = await db.storyProject.findFirst({ where: { id: projectId, userId } });
  if (!project) return { problem: STORY_GONE };
  if (isLive(await jobOf(project))) return { problem: STORY_WORKING };
  const ideaSets = readIdeaSets(project);
  const versions = readVersions(project);
  return ideaSets && versions ? { project, ideaSets, versions } : { problem: STORY_UNREADABLE };
}

/**
 * Saves changes to a story as it was read. Its updatedAt must not have moved (a delete, or another
 * save), or the whole transaction is undone, the job queued in it included.
 */
async function updateStory(tx: Prisma.TransactionClient, project: StoryProject, data: Prisma.StoryProjectUpdateManyMutationInput) {
  const r = await tx.storyProject.updateMany({ where: { id: project.id, userId: project.userId, updatedAt: project.updatedAt }, data });
  if (r.count !== 1) throw new StoryMovedError();
}

/** Queues a step as the story's job, with anything else the step saves, in one transaction. */
async function queueStep(project: StoryProject, payload: StoryDraftPayload, also: Prisma.StoryProjectUpdateManyMutationInput = {}): Promise<StoryResult> {
  await db.$transaction(async (tx) => {
    const job = await enqueue("story.draft", payload, { userId: project.userId }, tx);
    await updateStory(tx, project, { ...also, jobId: job.id });
  });
  return { ok: true, projectId: project.id };
}

// ---------------------------------------------------------------- what the admin types

/** Typed text without the spaces around it. A browser sends each line break as two characters, which would count twice. */
const tidy = (raw: string | undefined) => (raw ?? "").replace(/\r\n?/g, "\n").trim();

/** The free check: a protected name. */
const nameProblem = (text: string): string | null => findProtectedNames(text)[0]?.message ?? null;

/** The paid check. Always the last one before a step is queued. */
async function wordProblem(text: string, userId: string): Promise<string | null> {
  const mod = await moderate(text, { userId });
  return mod.ok ? null : (mod.message ?? REPHRASE);
}

const tooLong = (max: number) => `Please keep it to ${max.toLocaleString("en-US")} characters.`;

// ---------------------------------------------------------------- the steps

/** Starts a story from an idea and queues its first three cards. */
export async function startStory(userId: string, input: { idea: string; voice: StoryVoice; feel: StoryFeel }): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const idea = tidy(input.idea);
    if (idea.length < IDEA_MIN) return refuse("Tell us a little more: a sentence or two about the story.");
    if (idea.length > IDEA_MAX) return refuse(tooLong(IDEA_MAX));
    const voice = StoryVoiceSchema.safeParse(input.voice).data;
    if (!voice) return refuse("Choose a voice for the story.");
    const feel = StoryFeelSchema.safeParse(input.feel).data;
    if (!feel) return refuse("Choose how the story should feel.");
    const named = nameProblem(idea);
    if (named) return refuse(named);
    // The same idea sent twice, the second one just after the first was saved: the story already on its way.
    const twin = await db.storyProject.findFirst({ where: { userId, idea, voice, feel }, orderBy: { createdAt: "desc" }, select: { id: true, jobId: true } });
    if (twin && isLive(await jobOf(twin))) return { ok: true, projectId: twin.id };
    const problem = await wordProblem(idea, userId);
    if (problem) return refuse(problem);
    const projectId = await db.$transaction(async (tx) => {
      const { id } = await tx.storyProject.create({ data: { userId, idea, voice, feel } });
      const payload: StoryDraftPayload = { step: "ideas", projectId: id, note: null };
      const job = await enqueue("story.draft", payload, { userId }, tx);
      await tx.storyProject.update({ where: { id }, data: { jobId: job.id } });
      return id;
    });
    return { ok: true, projectId };
  });
}

/** Queues another set of three ideas, with an optional note ("more adventurous"). */
export async function moreIdeas(userId: string, projectId: string, rawNote?: string): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const note = tidy(rawNote);
    if (note.length > NOTE_MAX) return refuse(tooLong(NOTE_MAX));
    const found = await openStory(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    if (found.ideaSets.length >= MAX_IDEA_SETS) return refuse(`You've had all ${MAX_IDEA_SETS} sets of ideas for this story. Pick one of them, or start a new story.`);
    const problem = note ? (nameProblem(note) ?? (await wordProblem(note, userId))) : null;
    if (problem) return refuse(problem);
    return queueStep(found.project, { step: "ideas", projectId, note: note || null });
  });
}

/** Queues the first outline of a card (set and card are places in ideaSets). */
export async function planFromCard(userId: string, projectId: string, pick: { set: number; card: number }): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const found = await openStory(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    if (found.project.outlinesUsed >= MAX_OUTLINES) return refuse(`You've had all ${MAX_OUTLINES} outlines for this story. Ask for changes to one of them, or start a new story.`);
    // Only the card's place comes from the browser: its words are the stored ones.
    if (!cardAt(found.ideaSets, pick)) return refuse("We couldn't find that idea. Refresh the page, then try again.");
    return queueStep(found.project, { step: "outline", projectId, set: pick.set, card: pick.card });
  });
}

/** Why a version can't be changed page by page, in plain words, or null when it can. The story's page asks too, so it never shows a box that would be refused. */
export function changeProblem(theme: ThemeConfig): string | null {
  return theme.starters && theme.starters.length > 1 ? "This version has more than one story in it. Pick an earlier one." : cannotChange(theme);
}

/** Queues a round of changes to a version (its place in the view's versions), in the admin's own words. */
export async function askForChange(userId: string, projectId: string, input: { version: number; note: string }): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const note = tidy(input.note);
    if (!note) return refuse("Tell us what you'd like to change.");
    if (note.length > NOTE_MAX) return refuse(tooLong(NOTE_MAX));
    const found = await openStory(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    if (found.project.changesUsed >= MAX_CHANGES) return refuse(`You've used all ${MAX_CHANGES} changes. Save the story to get ${MAX_CHANGES} more.`);
    const { versions, keep } = withHandEdits(found.project, found.versions, await savedThemeOf(found.project));
    const picked = placeIn(versions, input.version);
    if (!picked) return refuse(VERSION_GONE);
    const cannot = changeProblem(picked.theme);
    if (cannot) return refuse(cannot);
    const problem = nameProblem(note) ?? (await wordProblem(note, userId));
    if (problem) return refuse(problem);
    return queueStep(found.project, { step: "change", projectId, version: input.version, note }, keep());
  });
}

/** Puts a failed step back in the queue, with the same note. */
export async function tryStoryAgain(userId: string, projectId: string): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const project = await db.storyProject.findFirst({ where: { id: projectId, userId }, select: { jobId: true } });
    if (!project) return refuse(STORY_GONE);
    if (project.jobId && (await retryJob(project.jobId, userId)).count) return { ok: true, projectId };
    return refuse(isLive(await jobOf(project)) ? STORY_WORKING : "There's nothing to try again here. Refresh the page to see where this story is.");
  });
}

// ---------------------------------------------------------------- the saved theme

/** The theme this story was saved as, while it still exists and is still this admin's. */
async function savedThemeOf(project: Pick<StoryProject, "themeId" | "userId">): Promise<Theme | null> {
  return project.themeId ? db.theme.findFirst({ where: { id: project.themeId, ownerId: project.userId, isBuiltIn: false } }) : null;
}


/** The pages whose planned line, and whose sample, are not the same in both. */
function planChanges(before: ThemeConfig | undefined, after: ThemeConfig): Pick<StoryVersion, "changedPages" | "changedSamples"> {
  const [a, b] = [before, after].map((t) => t?.starters?.[0]?.plan);
  if (!a || !b) return { changedPages: [], changedSamples: [] };
  return {
    changedPages: b.pages.flatMap((line, i) => (line === a.pages[i] ? [] : [i + 1])),
    changedSamples: b.samples.filter((s) => !a.samples.some((x) => x.page === s.page && x.text === s.text)).map((s) => s.page),
  };
}

/**
 * The versions as the page shows them: the stored ones and, when the saved theme was edited by hand since
 * it was saved, that theme as it stands now as one more at the end. Nothing is written here. `keep()` is
 * what stores that one for real, in the same transaction as the change or save that comes next, so the
 * number the page showed for it stays right and no hand edit is ever written over; the theme then counts
 * as last saved from it. It is empty when there is no hand edit, or the theme can't be read any more.
 */
function withHandEdits(project: StoryProject, stored: StoryVersion[], theme: Theme | null): { versions: StoryVersion[]; keep: () => Prisma.StoryProjectUpdateManyMutationInput } {
  const hash = theme && configHash(theme.config);
  const config = theme && hash !== project.savedHash ? ThemeConfigSchema.safeParse(theme.config).data : undefined;
  if (!theme || !config) return { versions: stored, keep: () => ({}) };
  const edited: StoryVersion = {
    kind: "saved",
    alsoChanged: [],
    note: null,
    changed: EDITED_BY_HAND,
    ...planChanges(stored[project.savedVersion ?? -1]?.theme, config),
    check: [],
    theme: config,
    at: theme.updatedAt.toISOString(),
  };
  const versions = [...stored, edited];
  return { versions, keep: () => ({ versions: versionsJson(versions), savedVersion: stored.length, savedHash: hash }) };
}

/**
 * The name a version is saved under: its story's title, unless the admin gave the theme a name of its own
 * in the theme editor (a name on a hand-edited version that was never one of the titles).
 */
function nameFor(theme: ThemeConfig, versions: StoryVersion[]): string {
  const theirs = versions.some((v) => v.kind === "saved" && v.theme.name === theme.name) && !versions.some((v) => v.theme.starters?.[0]?.title === theme.name);
  // Shown as a heading: no commas or dashes, and a capital first letter.
  const title = cleanHeading(theme.starters?.[0]?.title ?? "");
  return theirs || title.length < 2 ? theme.name : title;
}

/** Saves a version as the admin's own theme (a new one, or the one it was saved as before). */
export async function saveStory(userId: string, projectId: string, version: number): Promise<SaveStoryResult> {
  return asAdmin<SaveStoryResult>(userId, async () => {
    const found = await openStory(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    const theme = await savedThemeOf(found.project);
    const { versions, keep } = withHandEdits(found.project, found.versions, theme);
    const picked = placeIn(versions, version);
    if (!picked) return refuse(VERSION_GONE);
    const name = nameFor(picked.theme, versions);
    // The theme's own short name is new. The story's (its starter's id) stays: books look their story up by it.
    const slug = theme?.slug ?? (await uniqueSlug(name, userId));
    const parsed = ThemeConfigSchema.safeParse(asCustomTheme(picked.theme, { id: slug, name }));
    if (!parsed.success) return refuse("We couldn't save this version. Try another one.");
    const config = parsed.data;
    const problem = await checkThemeText(config, userId);
    if (problem) return refuse(problem.message);
    const themeId = await db.$transaction(async (tx) => {
      const data = { name, config: json(config) };
      let id = theme?.id;
      if (theme) {
        // Only over the theme as it was read: an edit saved in another window during the word check isn't written over.
        const r = await tx.theme.updateMany({ where: { id: theme.id, ownerId: userId, isBuiltIn: false, updatedAt: theme.updatedAt }, data });
        if (r.count !== 1) throw new StoryMovedError();
      } else {
        id = (await tx.theme.create({ data: { ...data, slug, ownerId: userId, isBuiltIn: false } })).id;
      }
      await updateStory(tx, found.project, { ...keep(), themeId: id, savedVersion: version, savedHash: configHash(config), changesUsed: 0 });
      return id!;
    });
    return { ok: true, projectId, themeId };
  });
}

/** Deletes a story in progress. A saved theme stays. */
export async function deleteStory(userId: string, projectId: string): Promise<{ ok: boolean; message?: string }> {
  if (!(await isThemeAdmin(userId))) return refuse(STORIES_ADMIN_ONLY);
  const project = await db.storyProject.findFirst({ where: { id: projectId, userId }, select: { id: true, jobId: true } });
  if (!project) return refuse(STORY_GONE);
  const { id, jobId } = project;
  try {
    return await db.$transaction(async (tx) => {
      if (jobId) {
        // A step still waiting its turn is called off. One that has started is already being paid for.
        await tx.generationJob.updateMany({ where: { id: jobId, status: "queued" }, data: { status: "cancelled", finishedAt: new Date() } });
        if (await tx.generationJob.count({ where: { id: jobId, status: "running" } })) return refuse("We're working on this story right now. You can delete it once that's done.");
      }
      // Only with the job just looked at: a step queued a moment ago is never left without its story.
      const gone = await tx.storyProject.deleteMany({ where: { id, userId, jobId } });
      if (!gone.count) throw new StoryMovedError();
      return { ok: true };
    });
  } catch (err) {
    if (err instanceof StoryMovedError) return refuse(STORY_MOVED);
    throw err;
  }
}

// ---------------------------------------------------------------- what the pages read

/** Everything a story's page shows, or null when it isn't this admin's. Reads only. */
export async function storyView(userId: string, projectId: string): Promise<StoryView | null> {
  if (!(await isThemeAdmin(userId))) return null;
  const project = await db.storyProject.findFirst({ where: { id: projectId, userId } });
  if (!project) return null;
  const [job, theme] = await Promise.all([jobOf(project), savedThemeOf(project)]);
  const ideaSets = readIdeaSets(project);
  const versions = readVersions(project);
  // A story that can't be read any more shows what it can, and offers nothing that would be refused.
  const readable = !!ideaSets && !!versions;
  const left = (max: number, used: number) => (readable ? Math.max(0, max - used) : 0);
  const shown = versions ? withHandEdits(project, versions, theme).versions : [];
  const edited = !!versions && shown.length > versions.length;
  // A theme edited by hand that can't be read is none of the versions.
  const themeVersion = !theme || !versions ? null : edited ? versions.length : configHash(theme.config) === project.savedHash ? project.savedVersion : null;
  return {
    id: project.id,
    idea: project.idea,
    voice: StoryVoiceSchema.parse(project.voice),
    feel: StoryFeelSchema.parse(project.feel),
    ...whereItIs(project, job),
    readable,
    ideaSets: ideaSets ?? [],
    ideaSetsLeft: left(MAX_IDEA_SETS, ideaSets?.length ?? 0),
    chosen: readChosen(project),
    outlinesLeft: left(MAX_OUTLINES, project.outlinesUsed),
    versions: shown,
    changesLeft: left(MAX_CHANGES, project.changesUsed),
    theme: theme && { id: theme.id, name: theme.name },
    savedVersion: project.savedVersion,
    themeVersion,
  };
}

/** The start of an idea as a card's title: at most 60 characters, cut between words and never just after a full stop. */
function ideaTitle(idea: string): string {
  const line = cleanHeading(idea.replace(/\s+/g, " "));
  return line.length <= 60 ? line : `${line.slice(0, 57).replace(/\s+\S*$/, "").replace(/[.;:!?]+$/, "")}...`;
}

/** The admin's stories, latest first, for the Themes page. */
export async function listStories(userId: string): Promise<StoryListItem[]> {
  if (!(await isThemeAdmin(userId))) return [];
  const projects = await db.storyProject.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: LISTED,
    select: { id: true, idea: true, ideaSets: true, versions: true, jobId: true, savedJobId: true, themeId: true, updatedAt: true },
  });
  const ids = (list: Array<string | null>) => list.filter((x): x is string => !!x);
  const [jobs, themes] = await Promise.all([
    db.generationJob.findMany({ where: { id: { in: ids(projects.map((p) => p.jobId)) } }, select: JOB_FIELDS }),
    db.theme.findMany({ where: { id: { in: ids(projects.map((p) => p.themeId)) }, ownerId: userId, isBuiltIn: false }, select: { id: true } }),
  ]);
  return projects.map((p) => {
    const { state, step } = whereItIs(p, jobs.find((j) => j.id === p.jobId));
    const versions = readVersions(p);
    const title = cleanHeading(versions?.at(-1)?.theme.starters?.[0]?.title ?? "") || ideaTitle(p.idea);
    const has = versions?.length ? "outline" : readIdeaSets(p)?.length ? "ideas" : null;
    return { id: p.id, title, state, step, has, themeId: themes.some((t) => t.id === p.themeId) ? p.themeId : null, updatedAt: p.updatedAt };
  });
}

/** The story a saved theme came from, if it was made in the story maker. */
export async function storyForTheme(userId: string, themeId: string): Promise<{ projectId: string; version: number | null } | null> {
  if (!themeId || !(await isThemeAdmin(userId))) return null;
  const project = await db.storyProject.findFirst({ where: { userId, themeId }, orderBy: { updatedAt: "desc" }, select: { id: true } });
  return project && { projectId: project.id, version: null };
}
