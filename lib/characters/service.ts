import { randomBytes } from "node:crypto";
import { deleteWithScreenCopy } from "../images/screen";
import { spendProblem } from "../spending";
import { LOCK_BUSY, withMoneyLock } from "../spending/lock";
import { jobEstimate } from "../spending/hold";
import { underDailyCap } from "../books/pages";
import { moderate } from "../safety/moderate";
import { recordFailedInlineSpend, recordInlineSpend } from "../spending/spend";
import { checkCeilingUsd, withCostCeiling } from "../cost/ceiling";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { getStorage, keys } from "../storage";
import { enqueue } from "../jobs/queue";
import { normalizePhoto, PhotoProblem } from "../images/process";
import { getVisionProvider, imageProviderChoice } from "../providers/registry";
import { ArtStyleSchema, HOUSE_STYLE } from "../schemas/theme";
import { CharacterBibleSchema, type BibleKey, type CharacterBible } from "../schemas/story";
import { checkBibleInput } from "./bibleFields";
import { picturePrices } from "../cost/pictures";
import { VISION_CHECK_USD } from "../cost/prices";
import { BUSY_MESSAGE, inlineCallRefusal, oneAtATime } from "../cost/inlineGuard";
import { dailyUsage, heldToDailyLimit } from "../cost/usage";
import { checkFieldsForProtectedNames } from "../safety/protectedNames";
import { log } from "../log";
import { isAdminEmail } from "../admin";
import { whileVisitorWaits } from "../visitorWait";
import { accountBlockOf, giveBackCheck, PHOTO_CHECKS_PAUSED } from "../ai/accountBlocked";
import type { FaceBox, PhotoCheck, PhotoSubject } from "../providers/vision/types";
import type { ImageData } from "../providers/types";
import { isDogSpecies, parseBabyLook, petDescription, profileSubject } from "../schemas/child";
import { dropOutfitDrawings } from "../books/outfitDrawings";
import { forgetDrawing, writtenAboutDrawings } from "../feedback/record";
import { SHEET_NOTE_MAX } from "./limits";
import { chosenDrawingKey, sayWhatChanges } from "./fromDrawing";

export const MAX_PHOTOS = 3;

/** A photo check that stopped for good (refused by the AI service, or far past its cost ceiling). */
export const PHOTO_REFUSED = "We can't use this photo. Please choose a different one.";

/** Newborns have no photos: they are drawn from the parent's description. */
export const NEWBORN_NO_PHOTO = "Newborns are drawn from your description, so no photo is needed.";

/** Said when a described dog's photo isn't clear enough on its own but is kept anyway. */
export const DESCRIBED_PHOTO_NOTE = "added. It isn't the clearest photo, so we'll lean on your description for the details.";

/** What a pet needs before it can be drawn: a photo, or (for a dog) a description. */
export function petNeedsMessage(p: { firstName: string; nickname?: string | null; species?: string | null }): string {
  const name = p.nickname || p.firstName;
  return isDogSpecies(p.species) ? `Add a photo of ${name}, or describe ${name}, first.` : "Add at least one photo first.";
}

/** Photo tips for a child, a grown-up (parent, grandparent...) or the family pet. */
export function photoTips(subject: PhotoSubject = "child") {
  if (subject === "pet") return PET_PHOTO_TIPS;
  return [subject === "grownup" ? "Just this person in the photo, facing the camera." : "Just the child in the photo, facing the camera.", ...PHOTO_TIPS.slice(1)];
}

export const PHOTO_TIPS = [
  "Just the child in the photo, facing the camera.",
  "Bright, even light (near a window works well). No strong shadows.",
  "Face fully visible: no sunglasses, hats pulled low, or hands over the face.",
  "A recent photo, in focus, with the face filling a good part of the frame.",
  "One close-up and one full-body photo give the best likeness.",
];

const PET_PHOTO_TIPS = [
  "Just your pet in the photo, with no people.",
  "The whole animal in view, plus one close-up of the face.",
  "Coat colors and markings clearly visible.",
  PHOTO_TIPS[1],
  "A recent photo, in focus.",
];

/** The character page's main (persimmon) action. */
export type CharacterPagePrimary = "book" | "use" | "draw" | "upload" | "describe" | null;

/**
 * Picks the character page's one persimmon button: the book once there's a character; else the single
 * drawing waiting to be used; else drawing; else what's missing first (photos, or a newborn's
 * description). None while a drawing is on its way (there's nothing to click) or while several
 * options wait to be picked (each has its own button).
 */
export function characterPagePrimary(s: {
  approved: boolean;
  generating: boolean;
  /** How many options the newest drawing waiting to be used has; null when none is waiting. */
  waitingOptions: number | null;
  canDraw: boolean;
  newborn: boolean;
  /** A newborn's description is complete (always true for everyone else). */
  hasLook: boolean;
  photos: number;
}): CharacterPagePrimary {
  if (s.approved) return "book";
  if (s.generating) return null;
  if (s.waitingOptions !== null) return s.waitingOptions === 1 ? "use" : null;
  if (s.canDraw) return "draw";
  if (s.newborn) return s.hasLook ? null : "describe";
  return s.photos === 0 ? "upload" : null;
}

async function ownedChild(userId: string, childId: string) {
  return db.childProfile.findFirst({ where: { id: childId, userId } });
}

/** `detail` is the technical reason, shown only to admins. `note`: a described dog's photo kept under the gentler check. */
export type PhotoResult =
  | { ok: true; photoId: string; note?: string }
  /** crop: where the main face is (fractions), when cropping to it would likely fix the photo. unavailable: photo checks are paused (the AI service refused StoryStar's account). */
  | { ok: false; message: string; problems: string[]; detail?: string; crop?: FaceBox; unavailable?: true };

/**
 * Adds one photo: requires guardian consent (not for a pet), normalizes it (HEIC, rotation,
 * strips all metadata including GPS), checks for exactly one clear face (for a pet: one
 * animal and no people), and stores it encrypted. Photos that fail the check are never
 * stored. A newborn takes no photos at all: they are drawn from the parent's description.
 */
export async function addPhoto(userId: string, childId: string, file: Buffer, consent: boolean): Promise<PhotoResult> {
  const child = await ownedChild(userId, childId);
  if (!child) return { ok: false, message: "We couldn't find that profile.", problems: [] };
  const profile = profileSubject(child);
  if (profile === "newborn") return { ok: false, message: NEWBORN_NO_PHOTO, problems: [] };
  const subject: PhotoSubject = profile;
  const grownUp = subject === "grownup";
  const pet = subject === "pet";
  // A pet's photo needs no permission box; its check refuses any photo with a person in it.
  if (!pet && !consent && !child.guardianConsentAt) {
    return {
      ok: false,
      message: grownUp ? "Please confirm these are photos of you, or that this person has given you permission." : "Please confirm you are this child's parent or legal guardian, or have permission from their parent or legal guardian.",
      problems: [],
    };
  }
  const count = await db.childPhoto.count({ where: { childId } });
  if (count >= MAX_PHOTOS) return { ok: false, message: `You can upload up to ${MAX_PHOTOS} photos. Remove one first.`, problems: [] };

  const r = await checkPhotoBytes(userId, file, subject, { childId });
  if (!r.ok) return { ok: false, message: r.message, problems: [], ...(r.detail ? { detail: r.detail } : {}), ...(r.reason === "unavailable" ? { unavailable: true as const } : {}) };
  // A described dog's photo only has to show an animal and no people: the description fills in the rest.
  const v = photoVerdict(r.check, subject, !!petDescription(child));
  if (!v.ok) return { ok: false, message: v.message, crop: v.crop, problems: v.problems };

  const s = await storeCheckedPhoto(userId, childId, r.photo, r.check.faces);
  if (!s.ok) return { ok: false, message: s.message, problems: [], detail: s.detail };
  if (!pet && !child.guardianConsentAt) await db.childProfile.update({ where: { id: childId }, data: { guardianConsentAt: new Date() } });
  return v.lenient ? { ok: true, photoId: s.photoId, note: DESCRIBED_PHOTO_NOTE } : { ok: true, photoId: s.photoId };
}

/** What checkPhotoBytes found: the normalized photo and the checker's answer, or why there is no answer. */
export type PhotoBytesResult =
  | { ok: true; photo: ImageData; check: PhotoCheck }
  /** unavailable: the AI service refused StoryStar's own account (lib/ai/accountBlocked.ts): not charged, and no "try again" until it's fixed. */
  | { ok: false; reason: "unreadable" | "busy" | "hourly" | "daily" | "allowance" | "refused" | "failed" | "unavailable"; message: string; detail?: string };

/** Photos one account may send to be read in an hour, checked or not: three times its hourly photo checks (60 by default). Admins aren't limited, as with every photo limit. */
export const photoReadsPerHour = () => 3 * getConfig().PHOTO_CHECKS_PER_HOUR;
/** Said when an account has sent more photos to read than that. */
export const TOO_MANY_PHOTOS = "You've sent a lot of photos in the last hour. Please wait a little, then try again.";

// When each account's photos were read in the last hour (this website process; it is the only one).
const reads = new Map<string, number[]>();

/**
 * Takes one of the account's photo reads for this hour, or says there's none left. Reading a photo
 * is free for the parent, but a big HEIC one costs the website seconds of work, and the hourly
 * limit on photo checks only counts photos that could be read. Kept in memory, so it costs nothing.
 */
export function takePhotoRead(userId: string, now = Date.now()): boolean {
  const recent = (reads.get(userId) ?? []).filter((t) => t > now - 3600_000);
  if (recent.length >= photoReadsPerHour()) {
    reads.set(userId, recent);
    return false;
  }
  recent.push(now);
  // Bounded: an account whose hour has passed is dropped once there are many.
  if (!reads.has(userId) && reads.size >= 10_000) for (const [k, v] of reads) if (!v.some((t) => t > now - 3600_000)) reads.delete(k);
  reads.set(userId, recent);
  return true;
}

async function isAdminAccount(userId: string): Promise<boolean> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return !!u && isAdminEmail(u.email);
}

/** Forgets every account's photo reads (tests). */
export function forgetPhotoReads() {
  reads.clear();
}

/**
 * The check half of addPhoto, shared by every stored photo: the account's photo reads
 * (takePhotoRead), normalizePhoto, then (vision provider not "mock") inlineCallRefusal("photo.check"),
 * then oneAtATime(withCostCeiling(checkPhoto)), then the spend recorded on success or failure with `payload`.
 */
export async function checkPhotoBytes(userId: string, bytes: Buffer, subject: PhotoSubject, payload: Record<string, string>): Promise<PhotoBytesResult> {
  // The account is looked up only once it is past the limit.
  if (!takePhotoRead(userId) && !(await isAdminAccount(userId))) return { ok: false, reason: "hourly", message: TOO_MANY_PHOTOS };
  let photo: ImageData;
  try {
    photo = await normalizePhoto(bytes);
  } catch (err) {
    if (err instanceof PhotoProblem) return { ok: false, reason: "unreadable", message: err.message };
    log.warn("Photo could not be read", { err });
    return { ok: false, reason: "unreadable", message: "We couldn't read that file as a photo. Please try a JPG, PNG or HEIC." };
  }

  // A paid check: within the account's hourly limit, daily cap and free allowance, one at a time.
  const vision = getVisionProvider();
  const checkUsd = VISION_CHECK_USD[vision.name] ?? 0.03;
  if (vision.name !== "mock") {
    const refusal = await inlineCallRefusal(userId, "photo.check", checkUsd);
    // "unfunded" is the word checks' allowance and can't happen for photos: treated as the free allowance.
    if (refusal) return { ok: false, reason: refusal.reason === "unfunded" ? "allowance" : refusal.reason, message: refusal.message };
  }
  let check;
  try {
    // At most COST_CEILING_FACTOR times a check's usual cost, and room for one full try more, before a new try (lib/cost/ceiling.ts).
    // The parent waits for this check: the shorter time limits (lib/visitorWait.ts).
    check = await whileVisitorWaits(() => oneAtATime(userId, () => withCostCeiling("photo.check", checkCeilingUsd(vision.model, checkUsd), () => vision.checkPhoto(photo, subject))));
    if (!check) return { ok: false, reason: "busy", message: BUSY_MESSAGE };
  } catch (err) {
    const detail = `Photo check (vision provider): ${String(err).slice(0, 300)}`;
    const block = accountBlockOf(err);
    if (block) {
      // StoryStar's own account was refused (the key, credits, the spend limit): nothing the parent did,
      // and trying again won't help until it's fixed. Not charged, and the check doesn't count toward
      // the hour's limit. The admins were told (lib/ai/accountBlocked.ts). An earlier try of this check
      // that got an answer (bad JSON, say) was billed, and is charged like any failed check's.
      await recordFailedInlineSpend(userId, "photo.check", err, { payload });
      await giveBackCheck("photo.check", userId);
      log.warn("Photo check paused: the AI service refused StoryStar's account", { ...payload, reason: block.reason, requestId: block.requestId });
      return { ok: false, reason: "unavailable", message: PHOTO_CHECKS_PAUSED, detail: `AI service account blocked (${block.reason}). ${detail}` };
    }
    // The failed check still cost money: charged like any other.
    await recordFailedInlineSpend(userId, "photo.check", err, { payload });
    if ((err as { permanent?: boolean }).permanent) {
      // A final answer for this photo (the AI service won't look at it, or the check ran far too
      // long): checking the same photo again would get the same, and cost money each time.
      log.warn("Photo check stopped for good", { ...payload, err: String(err) });
      return { ok: false, reason: "refused", message: PHOTO_REFUSED, detail };
    }
    log.error("Photo check failed", { ...payload, err: String(err) });
    return { ok: false, reason: "failed", message: "We couldn't check this photo just now. Please try again in a few minutes.", detail };
  }
  await recordInlineSpend(userId, "photo.check", check.usage, { payload });
  return { ok: true, photo, check: check.value };
}

export type PhotoVerdict = { ok: true; lenient: boolean } | { ok: false; message: string; problems: string[]; crop?: FaceBox };

/** addPhoto's pass rule, unchanged: a described dog may pass on relaxedOk. */
export function photoVerdict(check: PhotoCheck, subject: PhotoSubject, describedDog: boolean): PhotoVerdict {
  const pet = subject === "pet";
  const lenient = pet && !check.ok && !!check.relaxedOk && describedDog;
  if (check.ok || lenient) return { ok: true, lenient };
  const crop = check.cropWouldHelp && check.mainFace ? check.mainFace : undefined;
  const who = pet ? "your pet" : subject === "grownup" ? "this person" : "the child";
  return {
    ok: false,
    message: crop ? (pet ? "Let's crop this photo to just your pet." : "Let's crop this photo to the main face.") : "This photo won't give a good likeness.",
    crop,
    problems: check.problems.length ? check.problems : [`Please try a clearer photo of just ${who}.`],
  };
}

/** A new photo id: 32 lowercase hex characters (crypto.randomBytes(16)). */
export function newPhotoId(): string {
  return randomBytes(16).toString("hex");
}

export type StoredPhoto = { ok: true; photoId: string } | { ok: false; message: string; detail: string };

const PHOTO_NOT_SAVED = "We couldn't save this photo just now. Please try again in a few minutes.";

/**
 * Stores a checked photo for a profile: the object first, then the ChildPhoto row with `id`
 * (or a new one), so no "pending" row can ever be left behind.
 */
export async function storeCheckedPhoto(userId: string, childId: string, photo: ImageData, faces: number | null, id?: string): Promise<StoredPhoto> {
  const photoId = id ?? newPhotoId();
  const key = keys.photo(userId, childId, photoId);
  try {
    await getStorage().put(key, photo.data, photo.mimeType);
  } catch (err) {
    log.error("Photo could not be stored", { childId, err: String(err) });
    return { ok: false, message: PHOTO_NOT_SAVED, detail: `Photo storage: ${String(err).slice(0, 300)}` };
  }
  try {
    await db.childPhoto.create({ data: { id: photoId, childId, storageKey: key, width: photo.width, height: photo.height, faces } });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      const row = await db.childPhoto.findUnique({ where: { id: photoId }, select: { childId: true } });
      // A retried Make: this photo is already this profile's.
      if (row?.childId === childId) return { ok: true, photoId };
      // One crop id sent for two people (two rounds at once, or a tampered request): the object just put
      // under this child's prefix goes; the other row's object is a different key.
      await getStorage().delete(key).catch(() => undefined);
      return { ok: false, message: PHOTO_NOT_SAVED, detail: "Photo storage: this photo id belongs to another profile" };
    }
    await getStorage().delete(key).catch(() => undefined);
    throw err;
  }
  return { ok: true, photoId };
}

export async function deletePhoto(userId: string, photoId: string) {
  const photo = await db.childPhoto.findFirst({ where: { id: photoId, child: { userId } } });
  if (!photo) return false;
  await getStorage().delete(photo.storageKey);
  await db.childPhoto.delete({ where: { id: photo.id } });
  return true;
}

export async function deleteAllPhotos(childId: string) {
  const photos = await db.childPhoto.findMany({ where: { childId } });
  for (const p of photos) await getStorage().delete(p.storageKey);
  await db.childPhoto.deleteMany({ where: { childId } });
  return photos.length;
}

/** Deletes the photos created at or before `at` (every photo when `at` is null). Returns how many. */
export async function deletePhotosUpTo(childId: string, at: Date | null): Promise<number> {
  if (at === null) return deleteAllPhotos(childId);
  const photos = await db.childPhoto.findMany({ where: { childId, createdAt: { lte: at } }, select: { id: true, storageKey: true } });
  for (const p of photos) await getStorage().delete(p.storageKey);
  await db.childPhoto.deleteMany({ where: { id: { in: photos.map((p) => p.id) } } });
  return photos.length;
}

export function sheetOptionCost(count = getConfig().CHARACTER_SHEET_OPTIONS) {
  return Math.round(count * picturePrices(imageProviderChoice()).perSheetOption * 100) / 100;
}

/**
 * What must be left of an account's free drawings before another try starts: as much as is set aside for each
 * drawing while it is made (lib/spending/hold.ts). Character drawings are always the same size, so this doesn't
 * follow the size the book's pages are drawn at.
 */
export function sheetRoomUsd(): number {
  return jobEstimate("character.sheet") * getConfig().CHARACTER_SHEET_OPTIONS;
}

/**
 * Only the drawings of who the profile is now: a newborn's are drawn from the parent's description,
 * everyone else's from photos. Ticking or unticking newborn starts the character afresh, with its own
 * tries; the other drawings stay for books made earlier and come back if the box is changed back.
 */
export const SAME_SUBJECT = { OR: [{ newborn: true, child: { newborn: true } }, { newborn: false, child: { newborn: false } }] } satisfies Prisma.CharacterSheetWhereInput;

export type StartSheetResult = { ok: true; sheetId: string } | { ok: false; message: string };

/** True when this person has a character in the house style, or one is being drawn or waiting to be picked. */
export async function hasHouseCharacter(childId: string) {
  return (await db.characterSheet.count({ where: { childId, style: HOUSE_STYLE, status: { in: ["generating", "draft", "approved"] }, ...SAME_SUBJECT } })) > 0;
}

/** What a drawing starts from: the style, an optional outfit and, when drawing again, what should change. */
export interface StartSheetInput {
  style: string;
  outfit?: string;
  /** Drawing again: what should change ("curlier hair, add freckles"). The latest drawing is sent along. */
  note?: string;
}

export { SHEET_NOTE_MAX };

export async function startCharacterSheet(userId: string, childId: string, input: StartSheetInput): Promise<StartSheetResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as StartSheetResult, () => startCharacterSheetLocked(userId, childId, input));
}

async function startCharacterSheetLocked(userId: string, childId: string, input: StartSheetInput): Promise<StartSheetResult> {
  const child = await ownedChild(userId, childId);
  if (!child) return { ok: false, message: "Child not found." };
  const style = ArtStyleSchema.safeParse(input.style);
  if (!style.success) return { ok: false, message: "Please pick an art style." };
  const outfit = input.outfit?.trim().slice(0, 160) || undefined;
  const note = input.note?.trim().slice(0, SHEET_NOTE_MAX) || undefined;
  if (outfit || note) {
    const hit = checkFieldsForProtectedNames({ outfit, note });
    if (hit) return { ok: false, message: hit.match.message };
  }
  // A newborn is drawn from the parent's description (no photos); everyone else from their photos.
  const newborn = profileSubject(child) === "newborn";
  if (newborn) {
    if (!parseBabyLook(child.babyLook)) return { ok: false, message: `Describe how ${child.nickname || child.firstName} looks first.` };
  } else if ((await db.childPhoto.count({ where: { childId } })) === 0 && !petDescription(child)) {
    // A dog can be drawn from the parent's description when there's no photo. Anyone else with no photos
    // left (they're deleted once a character is chosen, by default) is drawn again from that chosen
    // drawing: the same character with the parent's changes, so there must be a change to make.
    if (!(await chosenDrawingKey(childId, style.data))) return { ok: false, message: child.kind === "pet" ? petNeedsMessage(child) : "Add at least one photo first." };
    if (!note && !outfit) return { ok: false, message: sayWhatChanges(child.kind === "pet") };
  }

  // As many tries as the parent likes: within the free allowance and the daily cap.
  const cfg = getConfig();
  const credit = await spendProblem(userId, sheetRoomUsd());
  if (credit) return { ok: false, message: credit };
  if (await db.characterSheet.count({ where: { childId, status: "generating" } })) {
    return { ok: false, message: "This character is already being drawn. Give it a minute." };
  }
  // Admins are charged but never held to the daily limit.
  const today = await dailyUsage(userId);
  if (today.costUsd + sheetOptionCost() > cfg.DAILY_COST_CAP_USD && (await heldToDailyLimit(userId))) {
    return { ok: false, message: `This would go over today's generation budget of $${cfg.DAILY_COST_CAP_USD.toFixed(2)}.` };
  }
  // The (paid) word check only after the free checks above: one check for the outfit and the note together.
  if (outfit || note) {
    const mod = await moderate([outfit, note].filter(Boolean).join(". "), { userId });
    if (!mod.ok) return { ok: false, message: mod.message ?? (note ? "Please describe the changes differently." : "Please describe the outfit differently.") };
  }

  // "Try N" on the page counts every try ever made (of the baby, or from photos).
  const madeBefore = await db.characterSheet.count({ where: { childId, style: style.data, status: { not: "failed" }, newborn } });
  const sheet = await db.$transaction(async (tx) => {
    const s = await tx.characterSheet.create({
      data: { childId, style: style.data, outfit: outfit ?? null, note: note ?? null, round: madeBefore + 1, newborn, status: "generating", imageKeys: [] as unknown as Prisma.InputJsonValue },
    });
    await enqueue("character.sheet", { sheetId: s.id }, { userId, childId, maxAttempts: 2 }, tx);
    return s;
  });
  return { ok: true, sheetId: sheet.id };
}

export type ApproveSheetResult = { ok: true; deletedPhotos: number } | { ok: false; message: string };

/** What the locked part decided, and the storage it leaves to clean up once the lock is released (none for a repeat click). */
type ApproveClaim =
  | { ok: false; message: string }
  | { ok: true; cleanup: { childId: string; unchosenKeys: string[]; passedOverKeys: string[]; deleteOriginals: boolean; photosAt: Date | null } | null };

/**
 * Approves one option: it becomes the child's character for this style, the
 * Character Bible is generated from it, and the original photos are deleted
 * when the parent has that option on (the default).
 */
export async function approveSheetOption(userId: string, sheetId: string, index: number): Promise<ApproveSheetResult> {
  // One money decision at a time for this account (lib/spending/lock.ts): approving queues a paid description.
  const claim = await withMoneyLock<ApproveClaim>(userId, { ok: false, message: LOCK_BUSY }, () => claimSheetOption(userId, sheetId, index));
  if (!claim.ok) return claim;
  const c = claim.cleanup;
  if (!c) return { ok: true, deletedPhotos: 0 };
  // The clean-up is slow storage work with no money decision in it, so it runs after the lock is released.
  // Unchosen options and the earlier tries' drawings are no longer needed (they still count as tries).
  // What a tester wrote about stays with their feedback.
  const writtenAbout = await writtenAboutDrawings(c.childId);
  for (const key of [...c.unchosenKeys, ...c.passedOverKeys]) if (!writtenAbout.has(key)) await deleteWithScreenCopy(key);
  // Only the photos this drawing was made from: one added while it was being drawn stays.
  return { ok: true, deletedPhotos: c.deleteOriginals ? await deletePhotosUpTo(c.childId, c.photosAt) : 0 };
}

/** True when this option is already the child's character: a repeat click on the drawing just chosen. */
async function alreadyChosen(sheetId: string, index: number) {
  const s = await db.characterSheet.findUnique({ where: { id: sheetId }, select: { status: true, selectedIndex: true, child: { select: { activeCharacterSheetId: true } } } });
  return s?.status === "approved" && s.selectedIndex === index && s.child.activeCharacterSheetId === sheetId;
}

async function claimSheetOption(userId: string, sheetId: string, index: number): Promise<ApproveClaim> {
  const gone: ApproveClaim = { ok: false, message: "That drawing can't be used any more." };
  // A repeat click on the option just chosen succeeds again but queues nothing and has nothing left to delete.
  const repeat = async (): Promise<ApproveClaim> => ((await alreadyChosen(sheetId, index)) ? { ok: true, cleanup: null } : gone);
  const sheet = await db.characterSheet.findFirst({ where: { id: sheetId, child: { userId } }, include: { child: true } });
  if (!sheet) return gone;
  if (sheet.status !== "draft") return repeat();
  const imageKeys = sheet.imageKeys as string[];
  if (!Number.isInteger(index) || index < 0 || index >= imageKeys.length) return { ok: false, message: "Pick one of the options." };
  // The description is paid work, but only a few cents, once for each drawing: never refused because the free
  // drawings are nearly used up, or a finished drawing could never star in the book that opens more.
  const money = await underDailyCap(userId, jobEstimate("character.bible"));
  if (money) return { ok: false, message: money };

  // Each try is its own sheet, so the drawings from earlier tries are retired along with any old character
  // (of the same kind: a newborn's drawings and the ones from photos never retire each other).
  const passedOver = await db.characterSheet.findMany({ where: { childId: sheet.childId, style: sheet.style, newborn: sheet.newborn, status: "draft", id: { not: sheet.id } } });
  const claimed = await db.$transaction(async (tx) => {
    // Only a drawing still waiting can be approved, so each drawing queues at most one description.
    const won = await tx.characterSheet.updateMany({ where: { id: sheet.id, status: "draft" }, data: { status: "approved", selectedIndex: index, approvedAt: new Date(), bibleStatus: "pending" } });
    if (won.count !== 1) return false;
    await tx.characterSheet.updateMany({ where: { childId: sheet.childId, style: sheet.style, newborn: sheet.newborn, status: "approved", id: { not: sheet.id } }, data: { status: "rejected" } });
    await tx.characterSheet.updateMany({ where: { id: { in: passedOver.map((s) => s.id) }, status: "draft" }, data: { status: "rejected" } });
    await tx.childProfile.update({ where: { id: sheet.childId }, data: { activeCharacterSheetId: sheet.id } });
    await enqueue("character.bible", { sheetId: sheet.id }, { userId, childId: sheet.childId }, tx);
    return true;
  });
  // Lost to another approval (only possible once a lease has lapsed): nothing queued and nothing deleted here.
  if (!claimed) return repeat();
  return {
    ok: true,
    cleanup: {
      childId: sheet.childId,
      unchosenKeys: imageKeys.filter((_, i) => i !== index),
      passedOverKeys: passedOver.flatMap((s) => s.imageKeys as string[]),
      deleteOriginals: sheet.child.deleteOriginalsAfterApproval,
      photosAt: sheet.photosAt,
    },
  };
}

/**
 * Deletes a character (an approved one, or a set of options not picked yet).
 * Its pictures are erased from storage right away, and so are the drawings books
 * made from it in other clothes. The record stays, marked "deleted", so it still
 * counts toward the character limits (deleting isn't a way to get more tries).
 * Books already made keep their pictures.
 */
export async function deleteCharacterSheet(userId: string, sheetId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const sheet = await db.characterSheet.findFirst({ where: { id: sheetId, child: { userId } }, include: { child: true } });
  if (!sheet || sheet.status === "deleted") return { ok: false, message: "That character was not found." };
  if (sheet.status === "generating") return { ok: false, message: "This character is still being drawn. Delete it once it's done." };
  for (const key of sheet.imageKeys as string[]) await deleteWithScreenCopy(key);
  await dropOutfitDrawings(userId, [sheet.id]);
  await db.$transaction(async (tx) => {
    await tx.characterSheet.update({
      where: { id: sheet.id },
      data: { status: "deleted", imageKeys: [] as unknown as Prisma.InputJsonValue, selectedIndex: null, bible: Prisma.DbNull, bibleStatus: "none" },
    });
    // A tester's feedback may hold a copy of how this one was described.
    await forgetDrawing(tx, sheet.childId, sheet.id);
    // Only this character's description: another drawing of the same person may be waiting for its own.
    const queued = await tx.generationJob.findMany({ where: { type: "character.bible", status: "queued", childId: sheet.childId }, select: { id: true, payload: true } });
    const mine = queued.filter((j) => (j.payload as { sheetId?: string } | null)?.sheetId === sheet.id).map((j) => j.id);
    if (mine.length) await tx.generationJob.updateMany({ where: { id: { in: mine }, status: "queued" }, data: { status: "cancelled" } });
    if (sheet.child.activeCharacterSheetId === sheet.id) {
      // Fall back to the newest remaining approved character in another style, if any (of who they are now).
      const next = await tx.characterSheet.findFirst({ where: { childId: sheet.childId, status: "approved", newborn: sheet.child.newborn, id: { not: sheet.id } }, orderBy: { approvedAt: "desc" } });
      await tx.childProfile.update({ where: { id: sheet.childId }, data: { activeCharacterSheetId: next?.id ?? null } });
    }
  });
  await dropOutfitDrawings(userId, [sheet.id]);
  return { ok: true };
}

export type SaveBibleResult = { ok: true; bible: CharacterBible } | { ok: false; message: string; field?: BibleKey };

/**
 * A parent's fixes to a character's details (the words sent with the drawing for every picture).
 * Checked field by field and kept exactly as typed (trimmed): a field that's too long is refused by
 * name, never cut. Pictures drawn from now on use them; the drawing itself never changes.
 */
export async function saveBible(userId: string, sheetId: string, raw: Partial<Record<BibleKey, string>>): Promise<SaveBibleResult> {
  const sheet = await db.characterSheet.findFirst({ where: { id: sheetId, child: { userId }, status: "approved" }, include: { child: true } });
  if (!sheet) return { ok: false, message: "Character not found." };
  const subject = profileSubject(sheet.child);
  const checked = checkBibleInput(raw, { pet: subject === "pet", newborn: subject === "newborn" });
  if (!checked.ok) return { ok: false, message: checked.message, field: checked.field };
  const text = Object.values(checked.bible).join(". ");
  const hit = checkFieldsForProtectedNames({ bible: text });
  if (hit) return { ok: false, message: hit.match.message };
  const mod = await moderate(text, { userId });
  if (!mod.ok) return { ok: false, message: mod.message ?? "Please rephrase." };
  await db.characterSheet.update({ where: { id: sheet.id }, data: { bible: checked.bible as unknown as Prisma.InputJsonValue, bibleStatus: "ready" } });
  return { ok: true, bible: checked.bible };
}

export async function setDeleteOriginals(userId: string, childId: string, value: boolean) {
  await db.childProfile.updateMany({ where: { id: childId, userId }, data: { deleteOriginalsAfterApproval: value } });
}

/** The approved character for a child in a style (of who they are now: a newborn, or drawn from photos), with its selected image key. */
export async function approvedSheetFor(childId: string, style: string) {
  const sheet = await db.characterSheet.findFirst({ where: { childId, style, status: "approved", ...SAME_SUBJECT }, orderBy: { approvedAt: "desc" } });
  if (!sheet || sheet.selectedIndex == null) return null;
  const key = (sheet.imageKeys as string[])[sheet.selectedIndex];
  const bible = sheet.bible ? CharacterBibleSchema.safeParse(sheet.bible) : null;
  return { sheet, imageKey: key, bible: bible?.success ? (bible.data as CharacterBible) : null };
}

export async function approvedStyles(childId: string): Promise<string[]> {
  const rows = await db.characterSheet.findMany({ where: { childId, status: "approved", ...SAME_SUBJECT }, select: { style: true } });
  return [...new Set(rows.map((r) => r.style))];
}
