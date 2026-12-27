/**
 * "Add your family from photos" on the server, open to every signed-in parent: the permission given
 * and the run it opens, each tapped face's photo check as the parent goes (lib/characters/service.ts
 * checkPhotoBytes, the same paid check and limits as a photo upload), the draft that lets a reload
 * pick up where it left off, and Make, which saves everyone with their checked photos and starts the
 * drawings.
 *
 * Checked crops wait in private storage under the account's prefix until Make moves them to the
 * profiles, or the clean-up (pruneFamilyPhotoRuns) removes them. Nothing here compares faces.
 * Every function takes the signed-in userId (app/family/photos/actions.ts reads it). The money rules
 * are here and in what they call, never in the page: admins are never limited, and everyone else has
 * the daily limit on sorts ("family.run", FAMILY_PHOTOS_RUNS_PER_DAY), and for each photo check the
 * hourly limit, the daily cap, the site's free budget and free allowance (inlineCallRefusal); Make's word
 * checks and drawings have their own (validate*Input, startCharacterSheet). The privacy policy's
 * "Adding your family from photos" (app/privacy/page.tsx #family-photos) describes this: update it
 * with any change to what is sent, kept or for how long.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { log } from "../log";
import { getStorage, keys } from "../storage";
import { hit, nextAllowedAt, recent, DAY, HOUR } from "../rateLimit";
import { BUSY_MESSAGE, isRunning } from "../cost/inlineGuard";
import { freeAllowanceLeft } from "../spending";
import { jobEstimate } from "../spending/hold";
import { LOCK_BUSY } from "../spending/lock";
import { IMAGE_PRICES, PLANNING_IMAGE_PRICE } from "../cost/prices";
import { getVisionProvider, imageProviderChoice } from "../providers/registry";
import { HOUSE_STYLE } from "../schemas/theme";
import type { ChildProfileInput, GrownUpInput, PetInput } from "../schemas/child";
import { checkPhotoBytes, hasHouseCharacter, MAX_PHOTOS, newPhotoId, photoVerdict, startCharacterSheet, storeCheckedPhoto } from "../characters/service";
import { insertChild, insertGrownUp, insertPet, validateChildInput, validateGrownUpInput, validatePetInput, type ProfileLink } from "../children/service";
import { rowProblem, type FamilyRow } from "../children/family";
import { FAMILY_MAX_ROWS, READY_MAX_PEOPLE, type FamilyRowProblem, type FamilySaved, type FamilyState } from "../family";
import {
  CARD_PHOTOS,
  CROP_ID,
  CROP_URL_SECONDS,
  FAMILY_CONSENT_SCOPE,
  FAMILY_CONSENT_VERSION,
  FAMILY_CONSENT_WORDS,
  FAMILY_CROPS_MAX,
  FAMILY_DRAFT_MAX_BYTES,
  FamilyDraftSchema,
  MADE_RECENTLY_MS,
  MakeInputSchema,
  draftNames,
  jsonBytes,
  type CheckCropResult,
  type CheckPlan,
  type CheckSubject,
  type FamilyDraft,
  type MakePerson,
  type PageOffer,
  type ResumeResult,
  type SaveDraftResult,
  type StartRunResult,
} from "./contract";

// ---------------------------------------------------------------- what the server says

export const NOT_OPEN = "This page isn't open yet.";
export const CONSENT_STALE = "This page has changed. Please reload it and tick the box again.";
export const RUNS_LIMIT = "You've started adding your family from photos a lot today. Please try again tomorrow.";
export const RUN_GONE = "This photo sort has ended. Please reload the page to start again.";
export const RUN_TOO_OLD = "This photo sort is too old to check more photos. Make your characters now, or reload the page to start again.";
export const CROPS_FULL = "That's as many photos as one sort can check. Make your characters now, then start again for more.";
export const CROP_SAVE_FAILED = "We couldn't save this photo just now. Please try again in a few minutes.";
export const CROP_UNUSABLE = "One of these photos can't be used any more. Remove it and tap another face.";
export const TOO_MANY_PEOPLE = `Add up to ${FAMILY_MAX_ROWS} family members at a time.`;
export const TOO_MANY_PHOTOS = `Up to ${CARD_PHOTOS} photos for each person.`;
export const PHOTOS_NOT_KEPT = "We couldn't keep these photos. Add a photo on their character page.";
export const BAD_INPUT = "Something was wrong with what we got. Please reload the page and try again.";

/** As the "Add family members" save says it (lib/children/family.ts). */
const FIX_FIELDS = "Nothing was saved yet. Please fix the highlighted fields.";
const DRAWING_NOT_STARTED = "We couldn't start the drawing just now. Please try again in a few minutes.";
/** An open run, or an ended one, is removed this long after its last update (so a Make in progress is never cut short). */
const IDLE_MS = 2 * HOUR;
/** A made run keeps its counts this long. */
const MADE_KEEP_MS = 90 * DAY;
/** Runs one clean-up pass removes. */
const PRUNE_BATCH = 200;
/** How long Start over, Pick up or another round waits for a round of Make of the same run before it goes ahead anyway. */
const RUN_WAIT_MS = 2 * 60_000;

/** Pick up met a run that the final round of Make closed meanwhile: the profiles it made (as openRunForPage's madeIds). */
export type PickUpResult = ResumeResult | { ok: false; message: string; madeIds: string[] };

// ---------------------------------------------------------------- one thing at a time for each run

/**
 * A round of Make and Start over of the same run, one after the other (in this server process; the
 * status guards in the database hold across processes). Start over never deletes the crops a round
 * is moving, and Pick up or Start over after the final round sees what it made.
 */
const runQueues = new Map<string, Promise<void>>();

/** Resolves when `p` settles or after `ms`, whichever comes first (the timer never outlives it). */
function within(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(t);
      resolve();
    };
    p.then(done, done);
  });
}

/** Runs `fn` once what this run is already doing has ended (at most RUN_WAIT_MS later), and holds the run until `fn` ends. */
async function inRunQueue<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const before = runQueues.get(runId);
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  const tail = before ? before.then(() => mine) : mine;
  runQueues.set(runId, tail);
  try {
    if (before) await within(before, RUN_WAIT_MS);
    return await fn();
  } finally {
    release();
    if (runQueues.get(runId) === tail) runQueues.delete(runId);
  }
}

/** Waits for what this run is doing now (a round of Make), at most RUN_WAIT_MS. */
async function runSettled(runId: string): Promise<void> {
  const busy = runQueues.get(runId);
  if (busy) await within(busy, RUN_WAIT_MS);
}

// ---------------------------------------------------------------- the permission box and the run

/** sha256 hex of the words, UTF-8 (node:crypto). */
export function consentHash(words: string = FAMILY_CONSENT_WORDS): string {
  return createHash("sha256").update(words, "utf8").digest("hex");
}

/** Records the permission, word for word, and opens a run under it. Ticking the box again starts another. */
export async function startFamilyPhotoRun(userId: string, version: string): Promise<StartRunResult> {
  // The page's code holds the old version: ticking again in the same page can't help, so it asks for a reload.
  if (version !== FAMILY_CONSENT_VERSION) return { ok: false, message: CONSENT_STALE };
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) return { ok: false, message: NOT_OPEN };
  const cfg = getConfig();
  if (!isAdminEmail(user.email) && !(await hit("family.run", userId, cfg.FAMILY_PHOTOS_RUNS_PER_DAY, DAY))) return { ok: false, message: RUNS_LIMIT };
  const run = await db.$transaction(async (tx) => {
    const consent = await tx.consentRecord.create({ data: { userId, scope: FAMILY_CONSENT_SCOPE, version, textHash: consentHash(), wording: FAMILY_CONSENT_WORDS } });
    return tx.familyPhotoRun.create({ data: { userId, consentId: consent.id, expiresAt: new Date(Date.now() + cfg.FAMILY_PHOTOS_RUN_HOURS * HOUR) } });
  });
  return { ok: true, runId: run.id };
}

// ---------------------------------------------------------------- the plan (checks left, drawings covered)

/** Pure: how many drawings fit, each needing `perDrawingUsd` (at least 0.01) of balance - held, each then holding `holdUsd`. At most READY_MAX_PEOPLE. */
export function drawingsCoveredFor(balanceUsd: number, heldUsd: number, perDrawingUsd: number, holdUsd: number): number {
  const need = Math.max(perDrawingUsd, 0.01);
  let n = 0;
  while (n < READY_MAX_PEOPLE && balanceUsd - heldUsd - n * holdUsd >= need - 1e-9) n++;
  return n;
}

/**
 * Photo checks this account may still start this hour, when the next one is allowed (from the rate
 * events, never guessed), and how many drawings the free allowance covers. Admins and the mock checker have
 * no check limit; admins and paying customers have no drawings limit.
 */
export async function familyPhotoPlan(userId: string): Promise<CheckPlan> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  const admin = !!user && isAdminEmail(user.email);
  const cfg = getConfig();
  let checksLeft: number | null = null;
  let nextCheckAt: string | null = null;
  if (!admin && getVisionProvider().name !== "mock") {
    const used = await recent("photo.check", userId, HOUR);
    checksLeft = Math.max(0, cfg.PHOTO_CHECKS_PER_HOUR - used);
    nextCheckAt = (await nextAllowedAt("photo.check", userId, cfg.PHOTO_CHECKS_PER_HOUR, HOUR))?.toISOString() ?? null;
  }
  let drawingsCovered: number | null = null;
  const left = user ? await freeAllowanceLeft(user) : null;
  if (left !== null) {
    // Priced as the character page does (lib/characters/service.ts); the free budget and the daily cap
    // aren't modelled: the note says what the free allowance covers, and each drawing still checks everything.
    const perIllustration = (IMAGE_PRICES[imageProviderChoice()] ?? PLANNING_IMAGE_PRICE).perIllustration;
    drawingsCovered = drawingsCoveredFor(left, 0, perIllustration * cfg.CHARACTER_SHEET_OPTIONS, jobEstimate("character.sheet"));
  }
  return { checksLeft, nextCheckAt, drawingsCovered };
}

// ---------------------------------------------------------------- one tapped face's photo check

type CheckFail = Extract<CheckCropResult, { ok: false }>;
const fail = (reason: CheckFail["reason"], message: string, plan: CheckPlan | null): CheckFail => ({ ok: false, reason, message, problems: [], plan });

/** Counts a paid check on the run. updateMany, so a run deleted meanwhile is a no-op, never a throw after a paid check. */
function countCheck(runId: string, refused: boolean) {
  return db.familyPhotoRun.updateMany({ where: { id: runId }, data: { cropsChecked: { increment: 1 }, ...(refused ? { cropsRefused: { increment: 1 } } : {}) } });
}

/**
 * Checks one cut-out face (or dog) with the same paid check as a photo upload, and keeps it in the
 * run's private storage when it passes. A refused crop is never stored.
 */
export async function checkFamilyCrop(userId: string, runId: string, subject: CheckSubject, bytes: Buffer): Promise<CheckCropResult> {
  const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, include: { consent: { select: { version: true } } } });
  if (!run || run.status !== "open") return fail("run", RUN_GONE, null);
  if (run.consent.version !== FAMILY_CONSENT_VERSION) return fail("run", CONSENT_STALE, null);
  if (run.expiresAt <= new Date()) return fail("run", RUN_TOO_OLD, null);
  if ((await db.familyPhotoCrop.count({ where: { runId } })) >= FAMILY_CROPS_MAX) return fail("full", CROPS_FULL, null);
  // Another paid call of this account is running: answered before any rate event is written, so the
  // check queue's retries don't spend the hourly budget.
  if (isRunning(userId)) return fail("busy", BUSY_MESSAGE, null);

  const cropId = newPhotoId();
  const r = await checkPhotoBytes(userId, bytes, subject, { runId });
  if (!r.ok) {
    // The checker was called (and paid): counted on the run. Not when photo checks are paused on our
    // side ("unavailable": StoryStar's AI account was refused): nothing was checked or charged.
    if (r.reason === "refused" || r.reason === "failed") await countCheck(runId, r.reason === "refused");
    return fail(r.reason, r.message, await familyPhotoPlan(userId));
  }
  // Strict for dogs too: a described dog's gentler check is for the family screen, not here.
  const v = photoVerdict(r.check, subject, false);
  if (!v.ok) {
    await countCheck(runId, true);
    return { ok: false, reason: "refused", message: v.message, problems: v.problems, ...(v.crop ? { crop: v.crop } : {}), plan: await familyPhotoPlan(userId) };
  }

  const storage = getStorage();
  const key = keys.familyCrop(userId, runId, cropId);
  try {
    await storage.put(key, r.photo.data, r.photo.mimeType);
  } catch (err) {
    log.error("Family photos: crop could not be stored", { runId, err: String(err) });
    return fail("failed", CROP_SAVE_FAILED, await familyPhotoPlan(userId));
  }
  try {
    await db.familyPhotoCrop.create({
      data: { id: cropId, runId, storageKey: key, subject: subject === "pet" ? "pet" : "person", ok: true, relaxedOk: !!r.check.relaxedOk, faces: r.check.faces, width: r.photo.width, height: r.photo.height },
    });
  } catch {
    // The run was deleted meanwhile (clean-up, account deletion).
    await storage.delete(key).catch(() => undefined);
    return fail("run", RUN_GONE, null);
  }
  // Also dates the run's last update. Only while it is still open: Start over in another tab ends it.
  const counted = await db.familyPhotoRun.updateMany({ where: { id: runId, status: "open" }, data: { cropsChecked: { increment: 1 } } });
  if (counted.count === 0) {
    await storage.delete(key).catch(() => undefined);
    await db.familyPhotoCrop.deleteMany({ where: { id: cropId, runId } }).catch(() => undefined);
    return fail("run", RUN_GONE, null);
  }
  return { ok: true, cropId, plan: await familyPhotoPlan(userId) };
}

/** Lets go of a checked crop that left its card (Leave out, an Undo that ran out). A crop already made into a photo stays. */
export async function dropFamilyCrop(userId: string, runId: string, cropId: string): Promise<void> {
  if (!CROP_ID.test(cropId)) return;
  const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, select: { id: true } });
  if (!run) return;
  const row = await db.familyPhotoCrop.findFirst({ where: { id: cropId, runId } });
  if (!row) return;
  if (await db.childPhoto.findUnique({ where: { id: cropId }, select: { id: true } })) return;
  await getStorage().delete(row.storageKey);
  await db.familyPhotoCrop.deleteMany({ where: { id: cropId, runId } });
}

// ---------------------------------------------------------------- the draft, and picking up where the parent left off

/** Keeps the names, chips and checked photos typed so far, so a reload can pick them up. */
export async function saveFamilyDraft(userId: string, runId: string, draft: unknown): Promise<SaveDraftResult> {
  const parsed = FamilyDraftSchema.safeParse(draft);
  // Measured in UTF-8 bytes, as the browser measures it (never .length, which counts UTF-16 units).
  if (!parsed.success || jsonBytes(parsed.data) > FAMILY_DRAFT_MAX_BYTES) return { ok: false, message: BAD_INPUT, gone: false };
  const saved = await db.familyPhotoRun.updateMany({
    where: { id: runId, userId, status: "open", expiresAt: { gt: new Date() } },
    data: { draft: parsed.data as Prisma.InputJsonValue, ...parsed.data.stats },
  });
  return saved.count === 0 ? { ok: false, message: RUN_GONE, gone: true } : { ok: true };
}

type OpenRun = { id: string; status: string; expiresAt: Date; draft: Prisma.JsonValue; consentId: string; consent: { version: string } };

/** The run's draft when the run can be picked up (open, unexpired, current permission, a valid draft), else null. */
function pickUpDraft(run: OpenRun | null, now: Date): FamilyDraft | null {
  if (!run || run.status !== "open" || run.expiresAt <= now || run.consent.version !== FAMILY_CONSENT_VERSION) return null;
  // Checked here, never with a Json-null filter in the query (SQLite and Postgres differ there).
  if (run.draft === null) return null;
  const d = FamilyDraftSchema.safeParse(run.draft);
  return d.success ? d.data : null;
}

/** What /family/photos offers when it opens: a sort to pick up, or the characters just made. */
export async function openRunForPage(userId: string): Promise<PageOffer> {
  const now = new Date();
  const run = await db.familyPhotoRun.findFirst({
    where: { userId, status: "open", expiresAt: { gt: now } },
    orderBy: { updatedAt: "desc" },
    include: { consent: { select: { version: true } } },
  });
  const draft = pickUpDraft(run, now);
  if (run && draft && draft.cards.length) return { resume: { runId: run.id, names: draftNames(draft) }, madeIds: [] };
  const made = await db.familyPhotoRun.findFirst({
    where: { userId, status: "made", updatedAt: { gt: new Date(now.getTime() - MADE_RECENTLY_MS) } },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });
  if (!made) return { resume: null, madeIds: [] };
  return { resume: null, madeIds: await madeIdsOf(userId, made.id) };
}

/** The profiles a run made, oldest first, at most READY_MAX_PEOPLE ("See your characters"). */
async function madeIdsOf(userId: string, runId: string): Promise<string[]> {
  const profiles = await db.childProfile.findMany({ where: { userId, familyRunId: runId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: READY_MAX_PEOPLE, select: { id: true } });
  return profiles.map((p) => p.id);
}

/** What a profile made by an earlier round is at now, for "Saved so far" (nothing is started here). */
async function madeOutcome(p: { id: string; newborn: boolean }): Promise<FamilySaved["photo"]> {
  if (await hasHouseCharacter(p.id)) return "drawing";
  if (p.newborn) return "notStarted";
  return (await db.childPhoto.count({ where: { childId: p.id } })) > 0 ? "added" : "none";
}

/**
 * The draft with every card an earlier round of Make already made marked as saved: a reload can come
 * before the round's saved ids reach the draft, and such a card must never be shown as unsaved or
 * sent again under another name.
 */
async function withMadeCards(userId: string, runId: string, draft: FamilyDraft): Promise<FamilyDraft> {
  const profiles = await db.childProfile.findMany({
    where: { userId, familyRunId: runId, familySlot: { in: draft.cards.map((c) => c.key) } },
    select: { id: true, familySlot: true, firstName: true, kind: true, newborn: true },
  });
  if (!profiles.length) return draft;
  const bySlot = new Map(profiles.map((p) => [p.familySlot!, p]));
  const saved = [...draft.saved];
  for (const c of draft.cards) {
    const p = bySlot.get(c.key);
    if (!p || saved.some((s) => s.key === c.key)) continue;
    saved.push({ key: c.key, id: p.id, name: p.firstName.slice(0, 40), kind: p.kind as FamilySaved["kind"], ...(p.newborn ? { newborn: true } : {}), photo: await madeOutcome(p) });
  }
  return { ...draft, cards: draft.cards.map((c) => (bySlot.has(c.key) ? { ...c, savedId: bySlot.get(c.key)!.id } : c)), saved: saved.slice(0, READY_MAX_PEOPLE) };
}

/**
 * Where each crop's photo is now: the profile's photo when an earlier round of Make moved it (the
 * staged object is gone then), else the staged crop. Ids with neither are left out.
 */
async function cropKeys(userId: string, runId: string, cropIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!cropIds.length) return out;
  const moved = await db.childPhoto.findMany({ where: { id: { in: cropIds }, child: { userId } }, select: { id: true, storageKey: true } });
  for (const p of moved) out.set(p.id, p.storageKey);
  const staged = await db.familyPhotoCrop.findMany({ where: { id: { in: cropIds.filter((id) => !out.has(id)) }, runId }, select: { id: true, storageKey: true } });
  for (const c of staged) out.set(c.id, c.storageKey);
  return out;
}

async function signAll(found: Map<string, string>): Promise<Record<string, string>> {
  const storage = getStorage();
  const urls: Record<string, string> = {};
  for (const [id, key] of found) urls[id] = await storage.signedUrl(key, CROP_URL_SECONDS);
  return urls;
}

/**
 * Pick up: the draft, with a short-lived link to each checked photo still there (picks whose photo is
 * gone are dropped) and the cards earlier rounds made marked as saved. A round of Make running now
 * finishes first; a run its final round closed answers with the profiles it made.
 */
export async function resumeFamilyRun(userId: string, runId: string): Promise<PickUpResult> {
  await runSettled(runId);
  const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, include: { consent: { select: { version: true } } } });
  const open = pickUpDraft(run, new Date());
  if (!open) {
    const madeIds = run?.status === "made" ? await madeIdsOf(userId, runId) : [];
    return madeIds.length ? { ok: false, message: RUN_GONE, madeIds } : { ok: false, message: RUN_GONE };
  }
  const draft = await withMadeCards(userId, runId, open);
  const found = await cropKeys(userId, runId, draft.cards.flatMap((c) => c.picks.map((p) => p.cropId)));
  const kept: FamilyDraft = { ...draft, cards: draft.cards.map((c) => ({ ...c, picks: c.picks.filter((p) => found.has(p.cropId)) })) };
  return { ok: true, draft: kept, urls: await signAll(found), plan: await familyPhotoPlan(userId) };
}

/** Fresh links for checked photos (the old ones last 5 to 10 minutes). Only this account's open or made run. */
export async function familyCropUrls(userId: string, runId: string, cropIds: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(cropIds.filter((id) => typeof id === "string" && CROP_ID.test(id)))].slice(0, FAMILY_CROPS_MAX);
  if (!ids.length) return {};
  const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId, status: { in: ["open", "made"] } }, select: { id: true } });
  if (!run) return {};
  return signAll(await cropKeys(userId, runId, ids));
}

/**
 * Start over: the run ends, then its checked photos go (the clean-up removes the run later). A round of
 * Make of this run that is running now finishes first, so its crops are never deleted while they are
 * moved; when that round closed the run, nothing is deleted and the profiles it made are returned.
 */
export async function deleteFamilyRun(userId: string, runId: string): Promise<{ madeIds: string[] }> {
  return inRunQueue(runId, async () => {
    const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, select: { status: true } });
    if (run?.status === "made") return { madeIds: await madeIdsOf(userId, runId) };
    // Ended first: a check that finishes after this finds the run ended and deletes its own crop, and
    // one that finished before has its crop deleted below.
    const ended = await db.familyPhotoRun.updateMany({ where: { id: runId, userId, status: "open" }, data: { status: "ended", draft: Prisma.DbNull, expiresAt: new Date() } });
    if (ended.count === 0) return { madeIds: [] };
    const storage = getStorage();
    // Twice, as deleteChildEverything does: an object written while the first pass ran goes in the second.
    await storage.deletePrefix(keys.familyRun(userId, runId));
    await storage.deletePrefix(keys.familyRun(userId, runId));
    await db.familyPhotoCrop.deleteMany({ where: { runId } });
    return { madeIds: [] };
  });
}

/**
 * The sort ends with nobody left to make: after a Make that kept it open (someone was held back for
 * the hourly check limit, or a later round stopped), the last card still to make was left out. The
 * run is closed as the final round closes it (closeRun), so the next visit
 * says who was made instead of offering to pick up only people already made. Only an open run of this
 * account that made someone is closed; a run that made nobody, or one ended or gone, is left as it is.
 * A round of Make of this run that is running now finishes first. The profiles it made, or [].
 */
export async function closeFamilyRun(userId: string, runId: string): Promise<{ madeIds: string[] }> {
  return inRunQueue(runId, async () => {
    const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, select: { status: true, peopleMade: true } });
    if (!run || run.peopleMade === 0 || (run.status !== "open" && run.status !== "made")) return { madeIds: [] };
    if (run.status === "open") await closeRun(userId, runId);
    return { madeIds: await madeIdsOf(userId, runId) };
  });
}

// ---------------------------------------------------------------- Make

type Checked ={ person: MakePerson; child?: ChildProfileInput; grownUp?: GrownUpInput; pet?: PetInput };

const isNewborn = (p: MakePerson) => p.kind === "child" && !!p.newborn;
const isP2002 = (err: unknown) => (err as { code?: string }).code === "P2002";

/** Checks one person as the family screen does (names, protected names, the paid word checks of typed words). */
async function validatePerson(userId: string, p: MakePerson): Promise<{ ok: true; checked: Checked } | { ok: false; problem: FamilyRowProblem }> {
  const row: FamilyRow = { key: p.slot, kind: p.kind, firstName: p.firstName, relationship: p.relationship, pronouns: p.pronouns, species: p.species, age: p.age === undefined ? undefined : String(p.age) };
  if (p.kind === "child") {
    const v = isNewborn(p)
      ? await validateChildInput({ firstName: p.firstName, age: 0, pronouns: p.pronouns, newborn: true, babyLook: p.babyLook, favorites: {}, friends: [] }, userId)
      : await validateChildInput({ firstName: p.firstName, age: p.age, pronouns: p.pronouns, newborn: false, favorites: {}, friends: [] }, userId);
    return v.ok ? { ok: true, checked: { person: p, child: v.data } } : { ok: false, problem: rowProblem(row, v) };
  }
  if (p.kind === "grownup") {
    const v = await validateGrownUpInput({ firstName: p.firstName, relationship: p.relationship, pronouns: p.pronouns }, userId);
    return v.ok ? { ok: true, checked: { person: p, grownUp: v.data } } : { ok: false, problem: rowProblem(row, v) };
  }
  const v = await validatePetInput({ firstName: p.firstName, species: p.species ?? "Dog", describe: false }, userId);
  return v.ok ? { ok: true, checked: { person: p, pet: v.data } } : { ok: false, problem: rowProblem(row, v) };
}

/**
 * The crops of the people about to be made: each once in the request, checked and staged in this run,
 * the right kind, and not used yet. One already moved to this very card (an identical round sent at
 * the same moment got there first) is fine: that round made the person too.
 */
async function unusableCrops(runId: string, people: MakePerson[], todo: MakePerson[]): Promise<string[]> {
  const seen = new Map<string, number>();
  for (const p of people) for (const id of p.cropIds) seen.set(id, (seen.get(id) ?? 0) + 1);
  const ids = todo.flatMap((p) => p.cropIds);
  const rows = ids.length ? await db.familyPhotoCrop.findMany({ where: { id: { in: ids }, runId }, select: { id: true, ok: true, subject: true } }) : [];
  const moved = ids.length ? await db.childPhoto.findMany({ where: { id: { in: ids } }, select: { id: true, child: { select: { familyRunId: true, familySlot: true } } } }) : [];
  const movedTo = new Map(moved.map((m) => [m.id, m.child.familyRunId === runId ? m.child.familySlot : null]));
  const bad: string[] = [];
  for (const p of todo) {
    const want = p.kind === "pet" ? "pet" : "person";
    const ok =
      (!isNewborn(p) || p.cropIds.length === 0) &&
      p.cropIds.every((id) => {
        if (seen.get(id) !== 1) return false;
        if (movedTo.has(id)) return movedTo.get(id) === p.slot;
        const row = rows.find((r) => r.id === id);
        return !!row && row.ok && row.subject === want;
      });
    if (!ok) bad.push(p.slot);
  }
  return bad;
}

const isP2025 = (err: unknown) => (err as { code?: string }).code === "P2025";

/** A profile this run made: its own name and kind are what the round reports. */
type Made = { id: string; firstName: string; kind: string; newborn: boolean };

/**
 * Saves the people not made yet, all together, each tied to the permission, the run and its card.
 * The run's count goes first, and only while the run is open (else P2025 and nothing is saved): Start
 * over, the clean-up or a final round that closed the run can't leave profiles under it.
 */
async function insertAll(userId: string, run: { id: string; consentId: string }, todo: Checked[], now: Date): Promise<Made[]> {
  const [, ...created] = await db.$transaction([
    db.familyPhotoRun.update({ where: { id: run.id, status: "open" }, data: { peopleMade: { increment: todo.length } }, select: { id: true } }),
    ...todo.map((c) => {
      const p = c.person;
      const link: ProfileLink = {
        consentRecordId: run.consentId,
        familyRunId: run.id,
        familySlot: p.slot,
        // The permission covers a child's or grown-up's photos: a pet and a newborn have none.
        guardianConsentAt: p.kind !== "pet" && !isNewborn(p) && p.cropIds.length > 0 ? now : null,
      };
      return c.child ? insertChild(userId, c.child, link) : c.pet ? insertPet(userId, c.pet, link) : insertGrownUp(userId, c.grownUp!, link);
    }),
  ]);
  return created.map((m) => ({ id: m.id, firstName: m.firstName, kind: m.kind, newborn: m.newborn }));
}

/** Moves a person's checked crops to their profile, in order (the first is the main photo). No paid check runs here. */
async function moveCrops(userId: string, runId: string, slot: string, childId: string, cropIds: string[]) {
  const storage = getStorage();
  for (const cropId of cropIds) {
    const existing = await db.childPhoto.findUnique({ where: { id: cropId }, select: { childId: true } });
    // Moved by an earlier try of this round: kept when it is this person's.
    if (existing) continue;
    if ((await db.childPhoto.count({ where: { childId } })) >= MAX_PHOTOS) continue;
    const row = await db.familyPhotoCrop.findFirst({ where: { id: cropId, runId } });
    if (!row) continue;
    const obj = await storage.get(row.storageKey);
    if (!obj) continue;
    const s = await storeCheckedPhoto(userId, childId, { data: obj.data, mimeType: obj.meta.contentType, width: row.width, height: row.height }, row.faces, cropId);
    // The crop row stays until the final round (it keeps a retried round's checks honest); links then use the photo's own key.
    if (s.ok) await storage.delete(row.storageKey).catch(() => undefined);
    else log.warn("Family photos: photo not kept", { runId, slot, detail: s.detail });
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts one person's drawing. A drawing that an identical call started at the same moment counts as started. */
async function startDrawing(userId: string, childId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    let r = await startCharacterSheet(userId, childId, { style: HOUSE_STYLE });
    if (!r.ok && r.message === LOCK_BUSY) {
      await wait(1000);
      if (await hasHouseCharacter(childId)) return { ok: true };
      r = await startCharacterSheet(userId, childId, { style: HOUSE_STYLE });
    }
    if (r.ok) return { ok: true };
    // Two identical calls at once: the other one started it ("This character is already being drawn" is not news).
    if (await hasHouseCharacter(childId)) return { ok: true };
    return { ok: false, message: r.message };
  } catch (err) {
    log.error("Family photos: starting a drawing failed", { childId, err: String(err) });
    return { ok: false, message: DRAWING_NOT_STARTED };
  }
}

/** What happened to one person once their photos were moved: drawing, added (photo kept, drawing not started), none, fix... */
async function outcome(userId: string, p: MakePerson, m: Made): Promise<Pick<FamilySaved, "photo" | "note">> {
  // A retry starts nothing new.
  if (await hasHouseCharacter(m.id)) return { photo: "drawing" };
  if (m.newborn) {
    const d = await startDrawing(userId, m.id);
    return d.ok ? { photo: "drawing" } : { photo: "notStarted", note: d.message };
  }
  if ((await db.childPhoto.count({ where: { childId: m.id } })) > 0) {
    const d = await startDrawing(userId, m.id);
    return d.ok ? { photo: "drawing" } : { photo: "added", note: d.message };
  }
  return p.cropIds.length ? { photo: "fix", note: PHOTOS_NOT_KEPT } : { photo: "none" };
}

/**
 * Moves everyone's photos, then starts the drawings one at a time, in request order. Each person is
 * reported as their profile is (a card made by an earlier round keeps the name it was made with).
 */
async function finish(userId: string, runId: string, people: MakePerson[], made: Map<string, Made>): Promise<FamilySaved[]> {
  for (const p of people) await moveCrops(userId, runId, p.slot, made.get(p.slot)!.id, p.cropIds);
  const saved: FamilySaved[] = [];
  for (const p of people) {
    const m = made.get(p.slot)!;
    const o = await outcome(userId, p, m);
    saved.push({ key: p.slot, id: m.id, name: m.firstName, kind: m.kind as FamilySaved["kind"], ...(m.newborn ? { newborn: true } : {}), photo: o.photo, ...(o.note ? { note: o.note } : {}) });
  }
  return saved;
}

async function madeSlots(userId: string, runId: string, slots: string[]): Promise<Map<string, Made>> {
  const made = await db.childProfile.findMany({ where: { userId, familyRunId: runId, familySlot: { in: slots } }, select: { id: true, familySlot: true, firstName: true, kind: true, newborn: true } });
  return new Map(made.map(({ familySlot, ...m }) => [familySlot!, m]));
}

const GONE: FamilyState = { ok: false, message: RUN_GONE, rows: {} };

/** A run the final round closed: the same outcomes when every slot was made (nothing new is made), else gone. */
async function madeAgain(userId: string, runId: string, people: MakePerson[]): Promise<FamilyState> {
  const made = await madeSlots(userId, runId, people.map((p) => p.slot));
  if (made.size !== people.length) return GONE;
  return { ok: true, saved: await finish(userId, runId, people, made) };
}

/** The run is no longer open where it was a moment ago: made by an identical final round, else gone (Start over, the clean-up). */
async function noLongerOpen(userId: string, runId: string, people: MakePerson[]): Promise<FamilyState> {
  const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, select: { status: true } });
  return run?.status === "made" ? madeAgain(userId, runId, people) : GONE;
}

/**
 * The final round: the run is closed first, so a check that finishes after this finds it closed and
 * deletes its own crop, and one that finished before has its crop deleted here. The crop rows go only
 * once their files are gone: a made run that still has crop rows is cleaned up by pruneFamilyPhotoRuns.
 */
async function closeRun(userId: string, runId: string) {
  await db.familyPhotoRun.updateMany({ where: { id: runId, status: "open" }, data: { status: "made", draft: Prisma.DbNull } });
  try {
    const storage = getStorage();
    await storage.deletePrefix(keys.familyRun(userId, runId));
    await storage.deletePrefix(keys.familyRun(userId, runId));
    await db.familyPhotoCrop.deleteMany({ where: { runId } });
  } catch (err) {
    log.error("Family photos: clean-up after Make failed", { runId, err: String(err) });
  }
}

/**
 * Make (one round of at most FAMILY_MAX_ROWS people): checks everyone as the family screen does, saves
 * them tied to the permission and the run, moves their checked photos to them and starts the drawings.
 * No paid photo check runs here: only the word checks of typed words, before anything is written.
 * A retried round (same slots) makes nobody twice. The final round closes the run and deletes the
 * unused crops and the draft. Every write that depends on the run asks for it open: a run ended by
 * Start over (or claimed by the clean-up) gets nobody saved under it and is never marked made.
 */
export async function makeFamilyFromPhotos(userId: string, runId: string, input: unknown): Promise<FamilyState> {
  const parsed = MakeInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: BAD_INPUT, rows: {} };
  const { roundKey, final, people } = parsed.data;
  if (people.length > FAMILY_MAX_ROWS) return { ok: false, message: TOO_MANY_PEOPLE, rows: {} };
  const tooMany = people.filter((p) => p.cropIds.length > CARD_PHOTOS);
  if (tooMany.length) return { ok: false, message: FIX_FIELDS, rows: Object.fromEntries(tooMany.map((p) => [p.slot, { errors: {}, message: TOO_MANY_PHOTOS }])) };

  const run = await db.familyPhotoRun.findFirst({ where: { id: runId, userId }, include: { consent: { select: { version: true } } } });
  // Ended (Start over) or being cleaned up: gone.
  if (!run || (run.status !== "open" && run.status !== "made")) return GONE;
  if (run.consent.version !== FAMILY_CONSENT_VERSION) return { ok: false, message: CONSENT_STALE, rows: {} };
  log.info("Family photos: make", { runId, roundKey, people: people.length, final });
  const slots = people.map((p) => p.slot);

  // Already made (a repeat of the final round): the same outcomes, and nothing new is made.
  if (run.status === "made") return madeAgain(userId, runId, people);

  // Dates the run's last update, so the clean-up spares it while Make runs. An open run past its time
  // can still be made (only its checks stop).
  const touched = await db.familyPhotoRun.updateMany({ where: { id: runId, status: "open" }, data: { updatedAt: new Date() } });
  if (touched.count === 0) return noLongerOpen(userId, runId, people);

  const before = await madeSlots(userId, runId, slots);
  const todo = people.filter((p) => !before.has(p.slot));

  // Every person not made yet is checked first: if any is wrong, nothing is saved.
  const rows: Record<string, FamilyRowProblem> = {};
  const checked: Checked[] = [];
  for (const p of todo) {
    const v = await validatePerson(userId, p);
    if (v.ok) checked.push(v.checked);
    else rows[p.slot] = v.problem;
  }
  if (Object.keys(rows).length) return { ok: false, message: FIX_FIELDS, rows };
  const bad = await unusableCrops(runId, people, todo);
  if (bad.length) return { ok: false, message: FIX_FIELDS, rows: Object.fromEntries(bad.map((slot) => [slot, { errors: {}, message: CROP_UNUSABLE }])) };

  // From the save to the end of the round, Start over and Pick up of this run wait (inRunQueue).
  return inRunQueue(runId, async () => {
    // An identical round that waited ahead of this one may have made some of them.
    let made = await madeSlots(userId, runId, slots);
    const now = new Date();
    const save = async (list: Checked[]) => {
      const created = await insertAll(userId, run, list, now);
      list.forEach((c, i) => made.set(c.person.slot, created[i]));
    };
    try {
      const missing = checked.filter((c) => !made.has(c.person.slot));
      if (missing.length) await save(missing);
    } catch (err) {
      if (!isP2002(err)) {
        // No longer open, or deleted (its profiles can't point at it): nothing was saved.
        if (isP2025(err) || !(await db.familyPhotoRun.findFirst({ where: { id: runId }, select: { id: true } }))) return noLongerOpen(userId, runId, people);
        throw err;
      }
      // A retry of this round sent at the same moment (another server) made some of them: save only the ones still missing.
      made = await madeSlots(userId, runId, slots);
      const missing = checked.filter((c) => !made.has(c.person.slot));
      try {
        if (missing.length) await save(missing);
      } catch (again) {
        if (isP2002(again)) return { ok: false, message: BUSY_MESSAGE, rows: {} };
        if (isP2025(again)) return noLongerOpen(userId, runId, people);
        throw again;
      }
    }
    if (made.size !== people.length) return GONE;

    const saved = await finish(userId, runId, people, made);
    if (final) await closeRun(userId, runId);
    return { ok: true, saved };
  });
}

// ---------------------------------------------------------------- clean-up (the worker)

/**
 * Removes runs nobody will come back to, with their checked crops: an open run past its time, or an
 * ended one (Start over), 2 hours after its last update; a made run (its counts) after 90 days.
 * Each run is claimed (status "pruning") before anything of it is deleted, with the same conditions,
 * so a Make that touched it after it was read keeps it and its crops; a claimed run that couldn't be
 * finished is finished by the next pass. A made run that still has crop rows (its final round
 * couldn't delete the unused crops) has them deleted 2 hours after its last update; the run stays.
 * Profiles made from a removed run stay, with familyRunId null. Permission records are never removed here.
 */
export async function pruneFamilyPhotoRuns(now = new Date()): Promise<{ open: number; made: number }> {
  const storage = getStorage();
  const idleBefore = new Date(now.getTime() - IDLE_MS);
  const idle = { updatedAt: { lt: idleBefore }, OR: [{ status: "open", expiresAt: { lt: now } }, { status: "ended" }] } satisfies Prisma.FamilyPhotoRunWhereInput;
  const stale = await db.familyPhotoRun.findMany({
    where: { OR: [idle, { status: "pruning" }] },
    orderBy: { expiresAt: "asc" },
    take: PRUNE_BATCH,
    select: { id: true, userId: true, status: true },
  });
  let removed = 0;
  for (const r of stale) {
    try {
      if (r.status !== "pruning") {
        const claimed = await db.familyPhotoRun.updateMany({ where: { id: r.id, ...idle }, data: { status: "pruning" } });
        if (claimed.count === 0) continue;
      }
      await storage.deletePrefix(keys.familyRun(r.userId, r.id));
      await storage.deletePrefix(keys.familyRun(r.userId, r.id));
      removed += (await db.familyPhotoRun.deleteMany({ where: { id: r.id, status: "pruning" } })).count;
    } catch (err) {
      log.error("Family photos: clean-up of a run failed", { runId: r.id, err: String(err) });
    }
  }
  const room = PRUNE_BATCH - stale.length;
  const old = room > 0 ? await db.familyPhotoRun.findMany({ where: { status: "made", createdAt: { lt: new Date(now.getTime() - MADE_KEEP_MS) } }, take: room, select: { id: true, userId: true } }) : [];
  for (const r of old) {
    try {
      await storage.deletePrefix(keys.familyRun(r.userId, r.id));
      await db.familyPhotoRun.deleteMany({ where: { id: r.id } });
    } catch (err) {
      log.error("Family photos: clean-up of a made run failed", { runId: r.id, err: String(err) });
    }
  }
  const left = room - old.length;
  const unclean = left > 0 ? await db.familyPhotoRun.findMany({ where: { status: "made", updatedAt: { lt: idleBefore }, crops: { some: {} } }, take: left, select: { id: true, userId: true } }) : [];
  for (const r of unclean) {
    try {
      await storage.deletePrefix(keys.familyRun(r.userId, r.id));
      await storage.deletePrefix(keys.familyRun(r.userId, r.id));
      await db.familyPhotoCrop.deleteMany({ where: { runId: r.id } });
    } catch (err) {
      log.error("Family photos: clean-up of a made run's crops failed", { runId: r.id, err: String(err) });
    }
  }
  return { open: removed, made: old.length };
}
