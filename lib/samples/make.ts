/**
 * Making a story's sample book on the site itself: an admin presses the button once (makeSample) and the
 * worker does the rest, one small job after another ("sample.make", sampleMakeHandler). Each made-up person
 * (people.ts) is drawn from words, then the book is started like any parent's and the usual jobs write, check
 * and paint it. An admin reads the words before the pictures and changes the book the way a parent does
 * (editor.ts). Only one thing differs from a parent's book: nobody pays first. The ones made all at once
 * (makeAllSamples) go straight on to their pictures, and are read when they are finished.
 *
 * Every job looks at what is already there and does what is still missing, so one that runs again after a
 * crash or a restart never draws a person or starts a book twice. Work from an earlier round (the draft's
 * `round`) does nothing.
 */
import crypto from "node:crypto";
import type { CharacterSheet, GenerationJob, Prisma } from "@prisma/client";
import { changesFailedAt } from "../books/missing";
import { createAndStartBook, estimateFor, retryBook } from "../books/service";
import { approveSheetOption } from "../characters/service";
import { deleteChildEverything } from "../children/service";
import { picturePrices } from "../cost/pictures";
import { db } from "../db";
import { storeFaceCopy } from "../images/face";
import { storeScreenCopy } from "../images/screen";
import { enqueue } from "../jobs/queue";
import type { JobOutcome } from "../jobs/types";
import { errorMessage, log } from "../log";
import { getImageProvider, imageProviderChoice } from "../providers/registry";
import { afterPaid, PermanentProviderError, type Usage } from "../providers/types";
import { DEFAULT_STORY_LENGTH, GRANDPARENT_STAR_READING_LEVEL, PET_STAR_READING_LEVEL, readingLevelForAge, type BookOptions, type PictureSpeed } from "../schemas/book";
import { HOUSE_STYLE } from "../schemas/theme";
import { jobEstimate } from "../spending/hold";
import { LOCK_BUSY, SITE_BUSY } from "../spending/lock";
import { getStorage, keys } from "../storage";
import { listThemesForUser } from "../themes";
import { samplesUser } from "./account";
import { allStories, storiesIn, storyOf, type WithHidden } from "./index";
import { drawNext } from "./editor";
import { tellAdminsSampleStopped } from "./notify";
import { peopleIn, SAMPLE_PEOPLE, type SamplePerson } from "./people";
import { redrawing, sampleState, startedStraight, stepIds } from "./state";

export type SampleResult = { ok: true } | { ok: false; message: string };

const NOT_CHOSEN = "The people in this story's sample aren't chosen yet.";
/** How long a job waits for a drawing's details, or for another sample that is being started. */
const WAIT_MS = 15_000;
/** Past this many jobs (an hour of waiting) the round stops, and an admin can try it again. */
const MAX_STEPS = 240;

const newRound = () => crypto.randomBytes(8).toString("hex");

/** What drawing its people and making the book is expected to cost, by the app's own estimates. */
export function sampleEstimateUsd(storyId: string, speed: PictureSpeed = "now"): number {
  const people = SAMPLE_PEOPLE[storyId];
  if (!people) return 0;
  const each = picturePrices(imageProviderChoice()).perSheetOption + jobEstimate("character.bible");
  return estimateFor({ length: (storyOf(storyId)?.starter.length ?? DEFAULT_STORY_LENGTH) as BookOptions["length"] }, { overnight: speed === "overnight" }).totalUsd + peopleIn(people).length * each;
}

/** `straight`: its pictures start at this speed as soon as the words are written, without anyone reading them first. `hidden`: a hidden story may be made. */
type Step = { storyId: string; round: string; step: number; straight?: PictureSpeed; hidden?: boolean };

async function queueStep(userId: string, step: Step, tx: Prisma.TransactionClient = db, delayMs = 0) {
  await enqueue("sample.make", step, { userId, id: `${stepIds(step.round)}${step.step}`, runAfter: new Date(Date.now() + delayMs) }, tx);
}

/** The button: makes the story's sample. A second press while it is being made changes nothing. Only the test scripts pass `hidden`. */
export async function makeSample(storyId: string, straight?: PictureSpeed, { hidden }: WithHidden = {}): Promise<SampleResult> {
  if (!SAMPLE_PEOPLE[storyId] || !storyOf(storyId, { hidden })) return { ok: false, message: NOT_CHOSEN };
  const user = await samplesUser();
  const round = newRound();
  try {
    await db.$transaction(async (tx) => {
      await tx.sampleDraft.create({ data: { storyId, round } });
      await queueStep(user.id, { storyId, round, step: 0, straight, hidden }, tx);
    });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
  return { ok: true };
}

/** The stories whose people are chosen and whose sample was never made. */
export async function samplesToMake(): Promise<string[]> {
  const made = new Set((await db.sampleDraft.findMany({ select: { storyId: true } })).map((d) => d.storyId));
  return allStories().flatMap(({ starter: { id } }) => (SAMPLE_PEOPLE[id] && !made.has(id) ? [id] : []));
}

/**
 * "Make all samples": every one that was never made, each like makeSample. Nobody reads the words of so many
 * books first, so their pictures start by themselves. Customers' books always go before them (claimNext in
 * lib/jobs/queue.ts).
 */
export async function makeAllSamples(speed: PictureSpeed): Promise<SampleResult> {
  for (const storyId of await samplesToMake()) {
    const r = await makeSample(storyId, speed);
    if (!r.ok) return r;
  }
  return { ok: true };
}

/** Queues a new round of an existing draft, once: of two presses only one finds the round it saw. */
async function newRoundOf(storyId: string, seen: string, data: Prisma.SampleDraftUpdateManyMutationInput, straight?: PictureSpeed) {
  const user = await samplesUser();
  const round = newRound();
  await db.$transaction(async (tx) => {
    const claimed = await tx.sampleDraft.updateMany({ where: { storyId, round: seen }, data: { ...data, round, problem: null } });
    if (claimed.count) await queueStep(user.id, { storyId, round, step: 0, straight }, tx);
  });
}

/** "Try again" on one that stopped: it carries on with whatever is there already. */
export async function trySampleAgain(storyId: string): Promise<SampleResult> {
  const state = await sampleState(storyId);
  const { at, draft, book } = state;
  // A finished one has something to try again too: redraws that didn't work.
  const redraws = at === "finished" && !redrawing(state) && !!(await changesFailedAt(book!.id));
  if ((at !== "stopped" && !redraws) || !draft) return { ok: false, message: "This sample hasn't stopped, so there is nothing to try again." };
  if (!book) {
    await newRoundOf(storyId, draft.round, { bookId: null }, await startedStraight(draft.round));
    return { ok: true };
  }
  // Every picture of a book that is "ready" was drawn or given up on by its own job. An overnight batch or a plan that
  // failed on the way there is over: run again, it would draw the same pages a second time. The places and clothes
  // (book.set) are drawn first when no page was painted, and never twice.
  const alone = book.status === "ready";
  if (alone) await db.generationJob.updateMany({ where: { bookId: book.id, status: "failed", type: { in: ["book.batch", "book.batch.poll", "book.artdirect", "book.check"] } }, data: { status: "cancelled" } });
  const r = await retryBook(book.userId, book.id);
  if (!r.ok) return r;
  if (alone) await drawNext(book.userId, book.id);
  return r.retried ? { ok: true } : { ok: false, message: "There was nothing left to try again. Start over to make it from nothing." };
}

/** "Start over": a new sample from nothing. What is published stays up until the new one is published. */
export async function startSampleOver(storyId: string): Promise<SampleResult> {
  if (!SAMPLE_PEOPLE[storyId]) return { ok: false, message: NOT_CHOSEN };
  const { at, draft } = await sampleState(storyId);
  if (!draft || (at !== "finished" && at !== "stopped" && at !== "reading")) return { ok: false, message: "This sample is still being made. Wait until it is finished, then start over." };
  // The job deletes the earlier people and their book: no draft names them any more.
  await newRoundOf(storyId, draft.round, { people: [], bookId: null, toldAt: null });
  return { ok: true };
}

/** Deletes everyone (and their books) that no sample uses any more. Whatever can't go now goes next time. */
async function clearLeftovers(userId: string) {
  // People first: someone added meanwhile is saved together with the draft that names them.
  const everyone = await db.childProfile.findMany({ where: { userId }, select: { id: true } });
  const used = new Set((await db.sampleDraft.findMany({ select: { people: true } })).flatMap((d) => d.people as string[]));
  for (const { id } of everyone) {
    if (used.has(id)) continue;
    try {
      const r = await deleteChildEverything(userId, id);
      if (!r.ok) log.warn("Couldn't delete an earlier sample's people yet", { childId: id });
    } catch (err) {
      log.warn("Couldn't delete an earlier sample's people yet", { childId: id, err: errorMessage(err) });
    }
  }
}

/** Saves the made-up people, each with a drawing still to be made, together with the draft that names them. */
async function addPeople(userId: string, { storyId, round }: Step, people: SamplePerson[]): Promise<string[]> {
  return db.$transaction(async (tx) => {
    const ids: string[] = [];
    for (const p of people) {
      const child = await tx.childProfile.create({
        data: {
          userId,
          kind: p.kind,
          firstName: p.name,
          nickname: p.nickname,
          relationship: p.relationship,
          about: p.about,
          look: p.look,
          age: p.age ?? 0,
          newborn: !!p.baby,
          babyLook: p.baby,
          pronouns: p.pronouns,
          species: p.species,
          favorites: { colors: [], animals: [], foods: [], activities: [] },
          friends: [],
        },
      });
      await tx.characterSheet.create({ data: { childId: child.id, style: HOUSE_STYLE, newborn: !!p.baby, status: "generating", imageKeys: [] } });
      ids.push(child.id);
    }
    const saved = await tx.sampleDraft.updateMany({ where: { storyId, round }, data: { people: ids } });
    if (!saved.count) throw new PermanentProviderError("This sample was started over.");
    return ids;
  });
}

const EXT: Record<string, string> = { "image/svg+xml": "svg", "image/jpeg": "jpg", "image/png": "png" };

/** Draws one person from their words. A picture an interrupted job had already stored is used as it is. */
async function drawPerson(userId: string, person: SamplePerson, sheet: Pick<CharacterSheet, "id" | "childId">): Promise<Usage | undefined> {
  const keyFor = (ext: string) => keys.sheetImage(userId, sheet.childId, sheet.id, 0, ext);
  const save = (key: string, costUsd?: number) => db.characterSheet.update({ where: { id: sheet.id }, data: { imageKeys: [key], status: "draft", error: null, ...(costUsd === undefined ? {} : { costUsd }) } });
  for (const ext of Object.values(EXT)) {
    if (await getStorage().exists(keyFor(ext))) {
      await save(keyFor(ext));
      return undefined;
    }
  }
  // The same three-view sheet a customer's character gets, so every page has the same kind of drawing to follow.
  const { value: drawn, usage } = await getImageProvider().generateCharacterSheet({ photos: [], subject: person.baby ? "newborn" : person.kind, description: person.look, species: person.species, pronouns: person.pronouns, style: HOUSE_STYLE, count: 1 });
  return afterPaid(usage, async () => {
    const [value] = drawn;
    const key = keyFor(EXT[value.mimeType] ?? "png");
    // The copies after it: one whose picture isn't there is deleted again. One a stop leaves out is made later (lib/images).
    await getStorage().put(key, value.data, value.mimeType);
    await storeScreenCopy(key, value.data);
    await storeFaceCopy(key, value.data);
    await save(key, usage.costUsd);
    return usage;
  });
}

/** One step of making a sample: draw the next person, wait for the details of the drawings, or start the book. */
export async function sampleMakeHandler(job: GenerationJob): Promise<JobOutcome> {
  const at = job.payload as unknown as Step;
  const draft = await db.sampleDraft.findUnique({ where: { storyId: at.storyId } });
  if (!draft || draft.round !== at.round || draft.bookId || draft.problem) return { result: { skipped: "nothing left to do" } };
  const { id: userId } = await samplesUser();
  const plan = SAMPLE_PEOPLE[at.storyId];
  if (!plan) throw new PermanentProviderError(NOT_CHOSEN);
  if (at.step >= MAX_STEPS) throw new PermanentProviderError("Drawing the people took too long.");
  const next = { ...at, step: at.step + 1 };
  // Run again after the next step was queued (the worker stopped just before this one was marked done).
  if (await db.generationJob.count({ where: { id: `${stepIds(next.round)}${next.step}` } })) return { result: { skipped: "the next step is queued" } };
  const carryOn = async (did: string, usage?: Usage, delayMs = 0): Promise<JobOutcome> => {
    await afterPaid(usage, () => queueStep(userId, next, db, delayMs));
    return { usage, result: { did } };
  };

  const people = peopleIn(plan);
  let ids = draft.people as string[];
  if (!ids.length) {
    await clearLeftovers(userId);
    ids = await addPeople(userId, at, people);
  }

  for (const [i, childId] of ids.entries()) {
    const sheet = await db.characterSheet.findFirst({ where: { childId, child: { userId } }, orderBy: { createdAt: "desc" } });
    if (!sheet || !people[i]) throw new PermanentProviderError("The people in this sample have changed. Start over to make it from nothing.");
    if (sheet.status === "approved") continue;
    const usage = sheet.status === "draft" ? undefined : await drawPerson(userId, people[i], sheet);
    const chosen = await afterPaid(usage, () => approveSheetOption(userId, sheet.id, 0));
    // Another sample is being started at this moment: this one takes its turn.
    if (!chosen.ok && chosen.message === LOCK_BUSY) return carryOn(`waiting to use ${people[i].name}'s drawing`, usage, WAIT_MS);
    if (!chosen.ok) throw new Error(chosen.message);
    if (usage) return carryOn(`drew ${people[i].name}`, usage);
  }

  // Every page is drawn from these details, so the book waits while a job is still writing them.
  const describing = await db.characterSheet.count({ where: { childId: { in: ids }, bibleStatus: "pending" } });
  if (describing && (await db.generationJob.count({ where: { childId: { in: ids }, type: "character.bible", status: { in: ["queued", "running"] } } }))) return carryOn("waiting for the drawings' details", undefined, WAIT_MS);

  let book = await db.book.findFirst({ where: { userId, childId: ids[0] }, select: { id: true } });
  if (!book) {
    const story = storiesIn(await listThemesForUser(userId), at).find((s) => s.starter.id === at.storyId);
    if (!story) throw new PermanentProviderError("This story isn't offered any more.");
    const r = await createAndStartBook(userId, {
      childId: ids[0],
      themeId: story.theme.id,
      options: {
        length: story.starter.length ?? DEFAULT_STORY_LENGTH,
        readingLevel: plan.star.kind === "pet" ? PET_STAR_READING_LEVEL : plan.star.kind === "grownup" ? GRANDPARENT_STAR_READING_LEVEL : readingLevelForAge(plan.star.age ?? 5),
        style: HOUSE_STYLE,
        voice: story.starter.voice ?? "classic",
        trimSize: "square-8.5",
        includePet: false,
        includeFriend: false,
        starterId: at.storyId,
        pictureSpeed: at.straight ?? "now",
        ...(at.straight ? { readFirst: false } : {}),
        dedication: plan.dedication,
        ...(ids.length > 1 ? { cast: ids.slice(1).map((profileId) => ({ profileId })) } : {}),
      },
    });
    if (!r.ok && (r.message === LOCK_BUSY || r.message === SITE_BUSY)) return carryOn("waiting to start the book", undefined, WAIT_MS);
    if (!r.ok) throw new Error(r.message);
    book = { id: r.bookId };
  }
  await db.sampleDraft.updateMany({ where: { storyId: at.storyId, round: at.round }, data: { bookId: book.id } });
  return { result: { did: "started the book", bookId: book.id } };
}

/** A step failed on every try before there was a book: the page says why, and the admins hear about it. */
export async function sampleMakeGaveUp(job: GenerationJob, err: unknown) {
  const { storyId, round } = job.payload as unknown as Step;
  const problem = errorMessage(err).slice(0, 500);
  const stopped = await db.sampleDraft.updateMany({ where: { storyId, round, bookId: null }, data: { problem } });
  if (stopped.count) await tellAdminsSampleStopped(storyId, `${storyId}:${round}`);
}
