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
 * of changes counts only once its answer is stored. A step that fails is paid for all the same, so after
 * MAX_TRIES of them in a row the story rests for a while. The order is always the same: admins only, the
 * money lock, the free checks, the paid word check, then the save and the job in one transaction.
 *
 * A version is known by its place in the list, so places never move under a page that is open: hand edits
 * made in the theme editor are stored as a version of their own whenever a step starts, and once more when
 * its answer comes, and that answer always goes last. Only a second story saved out of the same idea takes
 * its versions with it (saveStory), and a page that showed them before is refused (movedOn).
 */
import crypto from "node:crypto";
import type { GenerationJob, Prisma, StoryProject, Theme } from "@prisma/client";
import { z } from "zod";
import { LOCK_BUSY, withMoneyLock } from "./credits/lock";
import { asCustomTheme, checkThemeText, isThemeAdmin, uniqueSlug } from "./customThemes";
import { db } from "./db";
import { enqueue, retryJob } from "./jobs/queue";
import { CostCeilingError } from "./providers/types";
import { alwaysBlockedIn, blockedWordMessage } from "./safety/blockedWords";
import { moderate } from "./safety/moderate";
import { findProtectedNames, matchedWordsMessage } from "./safety/protectedNames";
import { cannotChange, OUT_OF_REACH } from "./books/storyMerge";
import { firstOutline, isAnotherStory, lineOf, seenOf, storyPlaces } from "./storyPage";
import {
  IDEA_MAX,
  IDEA_MIN,
  IdeaSetSchema,
  MAX_CHANGES,
  MAX_IDEA_SETS,
  MAX_OUTLINES,
  MAX_TRIES,
  NOTE_MAX,
  StoryDraftPayloadSchema,
  StoryFeelSchema,
  StoryVersionSchema,
  StoryVoiceSchema,
  TRY_REST_MS,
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
const NOTHING_TO_TRY = "There's nothing to try again here. Refresh the page to see where this story is.";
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

type StoryJob = Pick<GenerationJob, "id" | "status" | "payload" | "error" | "createdAt" | "finishedAt">;
const JOB_FIELDS = { id: true, status: true, payload: true, error: true, createdAt: true, finishedAt: true } as const;
const isLive = (job: Pick<GenerationJob, "status"> | null | undefined) => job?.status === "queued" || job?.status === "running";

async function jobOf(project: Pick<StoryProject, "jobId">): Promise<StoryJob | null> {
  return project.jobId ? db.generationJob.findUnique({ where: { id: project.jobId }, select: JOB_FIELDS }) : null;
}

/** The story's last step, when it failed without storing an answer. */
const failedStep = (project: Pick<StoryProject, "savedJobId">, job: StoryJob | null | undefined): StoryJob | null => (job?.status === "failed" && project.savedJobId !== job.id ? job : null);

/** What a job was asked to do, or undefined when that can't be read. */
const askedIn = (job: Pick<StoryJob, "payload"> | null | undefined): StoryDraftPayload | undefined => StoryDraftPayloadSchema.safeParse(job?.payload).data;

/**
 * Why nothing more can be written for this story just now, in plain words, or null when it can: its last
 * MAX_TRIES steps all failed, the latest less than TRY_REST_MS ago. Every one of them was paid for.
 */
function restProblem(project: Pick<StoryProject, "savedJobId" | "tries">, job: StoryJob | null | undefined): string | null {
  const failed = failedStep(project, job);
  const left = failed?.finishedAt && project.tries >= MAX_TRIES ? failed.finishedAt.getTime() + TRY_REST_MS - Date.now() : 0;
  if (left <= 0) return null;
  const minutes = Math.ceil(left / 60_000);
  const wait = minutes > 55 ? "about an hour" : minutes === 1 ? "1 minute" : `${minutes} minutes`;
  return `That didn't work ${MAX_TRIES} times in a row, and each try costs a little. You can try again in ${wait}.`;
}

const FAILED: Record<StoryStepName, string> = {
  ideas: "We couldn't come up with ideas just now. It didn't use up one of your sets of ideas.",
  outline: "We couldn't write that outline just now. It didn't use up one of your outlines.",
  change: "We couldn't make that change just now. It didn't use up one of your changes.",
};

/** How a job stopped by its cost ceiling reads (lib/cost/ceiling.ts), and what to ask for instead. */
const STOPPED_FOR_COST = new CostCeilingError("", 0, 0).message;
const ASK_FOR_LESS: Record<StoryStepName, string> = {
  ideas: "Try again, or ask for something simpler.",
  outline: "Try again, or pick another idea.",
  change: "Ask for less at a time, such as one or two pages.",
};

/** What didn't work, in plain words, and what to do about it unless the story rests (`resting`). The job's own error is for the logs and never reaches the page. */
function problemFor(step: StoryStepName | null, error: string | null, resting: boolean): string {
  const what = step ? FAILED[step] : "That didn't work just now.";
  const next = (advice: string) => (resting ? "" : ` ${advice}`);
  // What was asked for can never change (rhyme, 12 pages): trying again would only be paid for again.
  if (error?.includes(OUT_OF_REACH)) return `${OUT_OF_REACH} It didn't use up one of your changes.`;
  if (error?.includes(STOPPED_FOR_COST)) return `${what} It was taking much longer than usual, so we stopped it to keep costs down.${next(ASK_FOR_LESS[step ?? "ideas"])}`;
  // Turned down for its words: the same words again may well end the same way.
  if (/declined/i.test(error ?? "")) return `${what}${next(`Try again, or ${step === "outline" ? "pick another idea" : "say it in different words"}.`)}`;
  return `${what}${next("Please try again.")}`;
}

/** Working, failed or ready, read from the story's job. A job that is gone, or whose answer is already stored, leaves the story ready. */
function whereItIs(project: Pick<StoryProject, "savedJobId" | "tries">, job: StoryJob | null | undefined): Pick<StoryView, "state" | "step" | "problem" | "asked" | "canTryAgain" | "resting"> {
  const live = isLive(job);
  if (!job || !(live || failedStep(project, job))) return { state: "ready", step: null, problem: null, asked: null, canTryAgain: false, resting: null };
  const payload = askedIn(job);
  const step = payload?.step ?? null;
  const asked = payload && "note" in payload ? payload.note : null;
  if (live) return { state: "working", step, problem: null, asked, canTryAgain: false, resting: null };
  const resting = restProblem(project, job);
  return { state: "failed", step, problem: problemFor(step, job.error, !!resting), asked, canTryAgain: !resting && !job.error?.includes(OUT_OF_REACH), resting };
}

/** A story as it was read: its job, what it holds, and the theme it was saved as (`versions`, `keep` and `themeVersion`: withHandEdits). */
interface OpenStory extends WithHandEdits {
  project: StoryProject;
  job: StoryJob | null;
  ideaSets: IdeaSet[];
  theme: Theme | null;
}

/** A story this admin may work on now, with what it holds, or why not. Free: nothing here is paid. */
async function openStory(userId: string, projectId: string): Promise<OpenStory | { problem: string }> {
  const project = await db.storyProject.findFirst({ where: { id: projectId, userId } });
  if (!project) return { problem: STORY_GONE };
  const job = await jobOf(project);
  if (isLive(job)) return { problem: STORY_WORKING };
  const ideaSets = readIdeaSets(project);
  const versions = readVersions(project);
  if (!ideaSets || !versions) return { problem: STORY_UNREADABLE };
  const theme = await savedThemeOf(project);
  return { project, job, ideaSets, theme, ...withHandEdits(project, versions, theme) };
}

/** The same for a step that writes: refused too while the story rests. */
async function openForStep(userId: string, projectId: string): Promise<OpenStory | { problem: string }> {
  const found = await openStory(userId, projectId);
  if ("problem" in found) return found;
  const problem = restProblem(found.project, found.job);
  return problem ? { problem } : found;
}

/**
 * Saves changes to a story as it was read. Its updatedAt must not have moved (a delete, or another
 * save), or the whole transaction is undone, the job queued in it included.
 */
async function updateStory(tx: Prisma.TransactionClient, project: StoryProject, data: Prisma.StoryProjectUpdateManyMutationInput) {
  const r = await tx.storyProject.updateMany({ where: { id: project.id, userId: project.userId, updatedAt: project.updatedAt }, data });
  if (r.count !== 1) throw new StoryMovedError();
}

/** What every step saves as it starts: the hand edits as a version of their own, and one more try (the first one again after a rest). */
async function startStep(tx: Prisma.TransactionClient, { project, theme, keep }: OpenStory, also: Prisma.StoryProjectUpdateManyMutationInput = {}) {
  // Hand edits saved while the note was being checked aren't in what was read, so the step would be paid for on an old copy.
  if (theme && !(await tx.theme.count({ where: { id: theme.id, updatedAt: theme.updatedAt } }))) throw new StoryMovedError();
  await updateStory(tx, project, { ...keep(), ...also, tries: project.tries >= MAX_TRIES ? 1 : project.tries + 1 });
}

/** Queues a step as the story's job, in one transaction with what it saves. */
async function queueStep(found: OpenStory, payload: StoryDraftPayload): Promise<StoryResult> {
  const { id: projectId, userId } = found.project;
  await db.$transaction(async (tx) => {
    const job = await enqueue("story.draft", payload, { userId }, tx);
    await startStep(tx, found, { jobId: job.id });
  });
  return { ok: true, projectId };
}

// ---------------------------------------------------------------- what the admin types

/** Typed text without the spaces around it. A browser sends each line break as two characters, which would count twice. */
const tidy = (raw: string | undefined) => (raw ?? "").replace(/\r\n?/g, "\n").trim();

/** The free checks of what was typed: a word no book uses, or a protected name. Each says which word it is. */
function freeProblem(text: string): string | null {
  const [name] = findProtectedNames(text);
  return blockedWordMessage(text) ?? (name ? matchedWordsMessage(name) : null);
}

/** The same over every part of a story being saved, with every place each word is in, so one change can put it all right. */
function wordsInStory(theme: ThemeConfig): string | null {
  const found = new Map<string, Set<string>>();
  for (const { where, text } of storyPlaces(theme)) {
    for (const message of [...alwaysBlockedIn(text).map((word) => blockedWordMessage(word)!), ...findProtectedNames(text).map(matchedWordsMessage)]) found.set(message, (found.get(message) ?? new Set()).add(where));
  }
  if (!found.size) return null;
  const places = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0]);
  return `${[...found].map(([message, where]) => `${message} You'll find it ${places([...where])}.`).join(" ")} Ask for a change, then save again.`;
}

/** The paid check. Always the last one before a step is queued. */
async function wordProblem(text: string, userId: string): Promise<string | null> {
  const mod = await moderate(text, { userId });
  return mod.ok ? null : (mod.message ?? REPHRASE);
}

/**
 * Why a page that was open for a while can't be used as it stands, or null when it can: hand edits, or a
 * new version, have come since. `seen` is what that page showed (seenOf in lib/storyPage.ts), and the
 * actions always send it: undefined is for a caller with no page.
 */
const movedOn = (versions: StoryVersion[], seen: string | undefined): string | null => (seen === undefined || seen === seenOf(versions) ? null : STORY_MOVED);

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
    const plain = freeProblem(idea);
    if (plain) return refuse(plain);
    // The same idea sent twice, the second one just after the first was saved: the story already on its way.
    const twin = await db.storyProject.findFirst({ where: { userId, idea, voice, feel }, orderBy: { createdAt: "desc" }, select: { id: true, jobId: true } });
    if (twin && isLive(await jobOf(twin))) return { ok: true, projectId: twin.id };
    const problem = await wordProblem(idea, userId);
    if (problem) return refuse(problem);
    const projectId = await db.$transaction(async (tx) => {
      const { id } = await tx.storyProject.create({ data: { userId, idea, voice, feel, tries: 1 } });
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
    const found = await openForStep(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    if (found.ideaSets.length >= MAX_IDEA_SETS) return refuse(`You've had all ${MAX_IDEA_SETS} sets of ideas for this story. Pick one of them, or start a new story.`);
    const problem = note ? (freeProblem(note) ?? (await wordProblem(note, userId))) : null;
    if (problem) return refuse(problem);
    return queueStep(found, { step: "ideas", projectId, note: note || null });
  });
}

/** Queues the first outline of a card (set and card are places in ideaSets). */
export async function planFromCard(userId: string, projectId: string, pick: { set: number; card: number }): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const found = await openForStep(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    if (found.project.outlinesUsed >= MAX_OUTLINES) return refuse(`You've had all ${MAX_OUTLINES} outlines for this story. Ask for changes to one of them, or start a new story.`);
    // Only the card's place comes from the browser: its words are the stored ones.
    if (!cardAt(found.ideaSets, pick)) return refuse("We couldn't find that idea. Refresh the page, then try again.");
    return queueStep(found, { step: "outline", projectId, set: pick.set, card: pick.card });
  });
}

/** Why a version can't be changed page by page, in plain words, or null when it can. The story's page asks too, so it never shows a box that would be refused. */
export function changeProblem(theme: ThemeConfig): string | null {
  return theme.starters && theme.starters.length > 1 ? "This version has more than one story in it. Pick an earlier one." : cannotChange(theme);
}

/** Queues a round of changes to a version (its place in the view's versions), in the admin's own words. `seen`: what the page showed. */
export async function askForChange(userId: string, projectId: string, input: { version: number; note: string; seen?: string }): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const note = tidy(input.note);
    if (!note) return refuse("Tell us what you'd like to change.");
    if (note.length > NOTE_MAX) return refuse(tooLong(NOTE_MAX));
    const found = await openForStep(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    if (found.project.changesUsed >= MAX_CHANGES) return refuse(`You've used all ${MAX_CHANGES} changes. Save the story to get ${MAX_CHANGES} more.`);
    const moved = movedOn(found.versions, input.seen);
    if (moved) return refuse(`${moved} Copy your words first, because refreshing empties the box.`);
    const picked = placeIn(found.versions, input.version);
    if (!picked) return refuse(VERSION_GONE);
    const cannot = changeProblem(picked.theme);
    if (cannot) return refuse(cannot);
    const problem = freeProblem(note) ?? (await wordProblem(note, userId));
    if (problem) return refuse(problem);
    return queueStep(found, { step: "change", projectId, version: input.version, note });
  });
}

/**
 * Where a change starts when it is tried again: from the version it was asked of, or from the hand edits
 * made to that version since, while the theme still has them. Edits that were there already when it was
 * asked are left out, as they were then, and so are edits that leave nothing to change page by page.
 */
function startsFrom({ versions, themeVersion }: Pick<WithHandEdits, "versions" | "themeVersion">, version: number, asked: Date): number {
  const inTheme = themeVersion === null ? [] : lineOf(versions, themeVersion);
  let at = version;
  versions.forEach((v, i) => {
    if (v.kind === "saved" && v.from === at && v.at > asked.toISOString() && inTheme.includes(i) && !changeProblem(v.theme)) at = i;
  });
  return at;
}

/** Puts a failed step back in the queue, with the same note. */
export async function tryStoryAgain(userId: string, projectId: string): Promise<StoryResult> {
  return asAdmin<StoryResult>(userId, async () => {
    const found = await openForStep(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    const job = failedStep(found.project, found.job);
    if (!job) return refuse(NOTHING_TO_TRY);
    if (job.error?.includes(OUT_OF_REACH)) return refuse(OUT_OF_REACH);
    const payload = askedIn(job);
    await db.$transaction(async (tx) => {
      if (payload?.step === "change") {
        const version = startsFrom(found, payload.version, job.createdAt);
        await tx.generationJob.updateMany({ where: { id: job.id, status: "failed" }, data: { payload: { ...payload, version } } });
      }
      await startStep(tx, found);
    });
    return (await retryJob(job.id, userId)).count ? { ok: true, projectId } : refuse(NOTHING_TO_TRY);
  });
}

// ---------------------------------------------------------------- the saved theme

/** The theme this story was saved as, while it still exists and is still this admin's. */
export async function savedThemeOf(project: Pick<StoryProject, "themeId" | "userId">): Promise<Theme | null> {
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

interface WithHandEdits {
  /** The versions as the page shows them. */
  versions: StoryVersion[];
  /** What stores the hand edits among them for real. */
  keep: () => Prisma.StoryProjectUpdateManyMutationInput;
  /** The version the saved theme is right now, or null when there is none, or when it can't be told. */
  themeVersion: number | null;
}

/**
 * The versions as the page shows them: the stored ones and, when the saved theme was edited by hand since
 * it was saved, that theme as it stands now as one more at the end. Nothing is written here. `keep()` is
 * what stores that one for real, in the same write as whatever comes next (a step that starts, its answer,
 * a save), so the number the page showed for it stays right and no hand edit is ever written over; the
 * theme then counts as last saved from it. It is empty when there is no hand edit, or the theme can't be
 * read any more.
 */
export function withHandEdits(project: StoryProject, stored: StoryVersion[], theme: Theme | null): WithHandEdits {
  const hash = theme && configHash(theme.config);
  const edited = hash !== null && hash !== project.savedHash;
  const config = theme && edited ? ThemeConfigSchema.safeParse(theme.config).data : undefined;
  // A theme edited by hand that can't be read is none of the versions.
  if (!theme || !config) return { versions: stored, keep: () => ({}), themeVersion: theme && !edited ? project.savedVersion : null };
  const edits: StoryVersion = {
    kind: "saved",
    ...(project.savedVersion === null ? {} : { from: project.savedVersion }),
    alsoChanged: [],
    note: null,
    changed: EDITED_BY_HAND,
    ...planChanges(stored[project.savedVersion ?? -1]?.theme, config),
    check: [],
    theme: config,
    at: theme.updatedAt.toISOString(),
  };
  const versions = [...stored, edits];
  return { versions, keep: () => ({ versions: versionsJson(versions), savedVersion: stored.length, savedHash: hash }), themeVersion: stored.length };
}

/** Two words that a reader would call the same, whatever the letter case. False when either is missing. */
export const sameWords = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The place of the card a version was written from: its first outline still has the card's own title and
 * trait. For one that has neither, the card of the latest outline (`chosen`).
 */
export function cardPlaceOf(versions: StoryVersion[], version: number, ideaSets: IdeaSet[], chosen: { set: number; card: number } | null): { set: number; card: number } | null {
  const s = versions[firstOutline(versions, version)]?.theme.starters?.[0];
  const cards = ideaSets.flatMap(({ cards }, set) => cards.map(({ title, trait }, card) => ({ set, card, title, trait })));
  const written = cards.find((c) => sameWords(c.title, s?.title)) ?? cards.find((c) => sameWords(c.trait, s?.trait));
  return written ? { set: written.set, card: written.card } : chosen;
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

/** Some of the versions as a list of their own (`places`, in order), each still knowing which one it was made from. */
const onlyThese = (versions: StoryVersion[], places: number[]): StoryVersion[] =>
  places.map((i) => {
    const { from, ...version } = versions[i];
    return { ...version, ...(from === undefined ? {} : { from: places.indexOf(from) }) };
  });

/**
 * Two stories from one idea: the version being saved comes from another first outline than the saved one,
 * so its outline and every version made from it move to a story of their own, with the same idea and cards,
 * and with `saved` as its theme. The limits don't start over: only the changes do, as after any save. The
 * first story keeps its theme and everything else, and its versions move up. A change that failed goes with
 * the version it was asked of, so its note and "Try again" stay on the right story.
 */
async function moveOut(tx: Prisma.TransactionClient, found: OpenStory, version: number, saved: { themeId: string; savedHash: string }): Promise<string> {
  const { project, versions, ideaSets, keep } = found;
  const outline = firstOutline(versions, version);
  const places = versions.map((_, i) => i);
  const own = places.filter((i) => firstOutline(versions, i) === outline);
  const rest = places.filter((i) => !own.includes(i));
  const chosen = readChosen(project);
  const cardOf = (at: number) => cardPlaceOf(versions, at, ideaSets, chosen) ?? undefined;
  const job = failedStep(project, found.job);
  const asked = askedIn(job);
  const change = job && asked?.step === "change" ? asked : null;
  const goes = !!change && own.includes(change.version);
  const { id } = await tx.storyProject.create({
    data: {
      userId: project.userId,
      idea: project.idea,
      voice: project.voice,
      feel: project.feel,
      ideaSets: ideaSetsJson(ideaSets),
      chosen: cardOf(outline),
      versions: versionsJson(onlyThese(versions, own)),
      outlinesUsed: project.outlinesUsed,
      ...saved,
      savedVersion: own.indexOf(version),
      ...(goes ? { jobId: project.jobId, tries: project.tries } : {}),
    },
  });
  await updateStory(tx, project, {
    ...keep(),
    versions: versionsJson(onlyThese(versions, rest)),
    chosen: cardOf(rest.findLast((i) => versions[i].kind === "outline") ?? rest[0]),
    savedVersion: rest.indexOf(found.themeVersion ?? project.savedVersion!),
    ...(goes ? { jobId: null, tries: 0 } : {}),
  });
  if (change) {
    const payload: StoryDraftPayload = { ...change, projectId: goes ? id : project.id, version: (goes ? own : rest).indexOf(change.version) };
    await tx.generationJob.updateMany({ where: { id: job!.id, status: "failed" }, data: { payload } });
  }
  return id;
}

/**
 * Saves a version as the admin's own theme: the one it was saved as before, or a new one, also for another
 * story from the same idea (moveOut), and then `projectId` is that story's own. `seen`: what the page showed.
 */
export async function saveStory(userId: string, projectId: string, version: number, seen?: string): Promise<SaveStoryResult> {
  return asAdmin<SaveStoryResult>(userId, async () => {
    const found = await openStory(userId, projectId);
    if ("problem" in found) return refuse(found.problem);
    const { project, versions, keep } = found;
    const moved = movedOn(versions, seen);
    if (moved) return refuse(moved);
    const picked = placeIn(versions, version);
    if (!picked) return refuse(VERSION_GONE);
    const another = isAnotherStory({ versions, theme: found.theme, savedVersion: project.savedVersion }, version);
    const theme = another ? null : found.theme;
    const name = nameFor(picked.theme, versions);
    // The theme's own short name is new. The story's (its starter's id) stays: books look their story up by it.
    const slug = theme?.slug ?? (await uniqueSlug(name, userId));
    const parsed = ThemeConfigSchema.safeParse(asCustomTheme(picked.theme, { id: slug, name }));
    if (!parsed.success) return refuse("We couldn't save this version. Try another one.");
    const config = parsed.data;
    const problem = wordsInStory(config) ?? (await checkThemeText(config, userId))?.message;
    if (problem) return refuse(problem);
    const savedHash = configHash(config);
    const saved = await db.$transaction(async (tx) => {
      const data = { name, config: json(config) };
      if (theme) {
        // Only over the theme as it was read: an edit saved in another window during the word check isn't written over.
        const r = await tx.theme.updateMany({ where: { id: theme.id, ownerId: userId, isBuiltIn: false, updatedAt: theme.updatedAt }, data });
        if (r.count !== 1) throw new StoryMovedError();
      }
      const themeId = theme?.id ?? (await tx.theme.create({ data: { ...data, slug, ownerId: userId, isBuiltIn: false } })).id;
      if (another) return { projectId: await moveOut(tx, found, version, { themeId, savedHash }), themeId };
      await updateStory(tx, project, { ...keep(), themeId, savedVersion: version, savedHash, changesUsed: 0 });
      return { projectId, themeId };
    });
    return { ok: true, ...saved };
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
  const { versions: shown, themeVersion }: Pick<WithHandEdits, "versions" | "themeVersion"> = versions ? withHandEdits(project, versions, theme) : { versions: [], themeVersion: null };
  const at = whereItIs(project, job);
  const asked = at.state === "ready" ? undefined : askedIn(job);
  const change = asked?.step === "change" && placeIn(shown, asked.version) ? asked : null;
  // The one the writer is working from now, or the one "Try again" would start from.
  const askedOf = change && (at.state === "failed" ? startsFrom({ versions: shown, themeVersion }, change.version, job!.createdAt) : change.version);
  return {
    id: project.id,
    idea: project.idea,
    voice: StoryVoiceSchema.parse(project.voice),
    feel: StoryFeelSchema.parse(project.feel),
    ...at,
    askedOf,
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
    select: { id: true, idea: true, ideaSets: true, versions: true, jobId: true, savedJobId: true, tries: true, themeId: true, updatedAt: true },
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

/** The story a saved theme came from, if it was made in the story maker, and the version that theme is now, when it can be told. */
export async function storyForTheme(userId: string, themeId: string): Promise<{ projectId: string; version: number | null } | null> {
  if (!themeId || !(await isThemeAdmin(userId))) return null;
  const project = await db.storyProject.findFirst({ where: { userId, themeId }, orderBy: { updatedAt: "desc" } });
  if (!project) return null;
  const versions = readVersions(project);
  return { projectId: project.id, version: versions && withHandEdits(project, versions, await savedThemeOf(project)).themeVersion };
}
