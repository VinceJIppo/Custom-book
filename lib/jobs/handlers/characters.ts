import { storeFaceCopy } from "../../images/face";
import { deleteWithScreenCopy, hasFaceCopy, storeScreenCopy } from "../../images/screen";
import type { GenerationJob, Prisma } from "@prisma/client";
import { db } from "../../db";
import { getStorage, keys } from "../../storage";
import { getImageProvider, getStoryProvider } from "../../providers/registry";
import { MockStoryProvider } from "../../providers/story/mock";
import { afterPaid, PermanentProviderError, type ImageData } from "../../providers/types";
import { toReference } from "../../images/process";
import { getConfig } from "../../config";
import type { ArtStyle } from "../../schemas/theme";
import { babyLookText, dogLookText, isDogSpecies, parseBabyLook, petDescription, profileSubject } from "../../schemas/child";
import type { JobOutcome } from "../types";
import { chosenDrawingKey, outfitWord } from "../../characters/fromDrawing";

function extFor(mime: string) {
  return mime === "image/svg+xml" ? "svg" : mime === "image/jpeg" ? "jpg" : "png";
}

export async function loadImage(key: string): Promise<ImageData> {
  const obj = await getStorage().get(key);
  if (!obj) throw new PermanentProviderError(`Stored image is missing (${key.split("/").pop()})`);
  const sharp = (await import("sharp")).default;
  if (obj.meta.contentType === "image/svg+xml") return { data: obj.data, mimeType: obj.meta.contentType, width: 1024, height: 1024 };
  const m = await sharp(obj.data).metadata();
  return { data: obj.data, mimeType: obj.meta.contentType, width: m.width ?? 0, height: m.height ?? 0 };
}

async function loadSheet(job: GenerationJob) {
  const sheetId = (job.payload as { sheetId?: string }).sheetId;
  const sheet = sheetId ? await db.characterSheet.findUnique({ where: { id: sheetId }, include: { child: { include: { photos: true } } } }) : null;
  if (!sheet) throw new PermanentProviderError("Character sheet no longer exists");
  return sheet;
}

/**
 * Draws N character options from the person's (or pet's) photos. Raw photos are used only here.
 * A newborn has no photos: the baby is drawn from the parent's description alone. A dog is drawn
 * from its description when there's no photo; with photos, the description goes along to fill in
 * what the photos don't show. Anyone else whose photos are gone (deleted once the character was
 * chosen, by default) is drawn again from the chosen drawing, with the parent's changes.
 */
export async function sheetHandler(job: GenerationJob): Promise<JobOutcome> {
  const sheet = await loadSheet(job);
  // The newest photo this drawing is made from: approving it later deletes only photos up to this one.
  const photosAt = sheet.child.photos.length ? new Date(Math.max(...sheet.child.photos.map((p) => p.createdAt.getTime()))) : null;
  const subject = profileSubject(sheet.child);
  // Newborn was ticked or unticked while this waited: it would be drawn as the wrong one, so it stops before anything is paid.
  if ((subject === "newborn") !== sheet.newborn) throw new PermanentProviderError("Newborn was changed while this waited to be drawn. Please draw again.");
  let photos: ImageData[] = [];
  let description: string | undefined;
  // No photos left (they're deleted once a character is chosen, by default): the chosen drawing stands in for them.
  let drawing: { key: string; image: ImageData } | null = null;
  if (subject === "newborn") {
    const look = parseBabyLook(sheet.child.babyLook);
    if (!look) throw new PermanentProviderError(`Describe how ${sheet.child.nickname || sheet.child.firstName} looks first.`);
    description = babyLookText(look);
  } else {
    photos = await Promise.all(sheet.child.photos.map((p) => loadImage(p.storageKey).then(toReference)));
    const dog = subject === "pet" ? petDescription(sheet.child) : null;
    if (dog) description = dogLookText(dog);
    const key = !photos.length && !dog ? await chosenDrawingKey(sheet.childId, sheet.style) : null;
    if (key) {
      // The photos went while this waited (the drawing was chosen, or a photo or the description removed):
      // with nothing to change it would only be a paid copy of the chosen drawing, so it stops before paying.
      if (!sheet.note?.trim() && !sheet.outfit?.trim()) {
        throw new PermanentProviderError(`The photos were removed while this waited. Say what should change, or choose ${outfitWord(subject === "pet")}, then draw again.`);
      }
      drawing = { key, image: await loadImage(key).then(asReference) };
    } else if (!photos.length && !dog) {
      const name = sheet.child.nickname || sheet.child.firstName;
      throw new PermanentProviderError(subject === "pet" && isDogSpecies(sheet.child.species) ? `Nothing to draw ${name} from. Add a photo or describe ${name}, then try again.` : "No photos to draw from. Add a photo and try again.");
    }
  }
  // Drawing again with the parent's changes: the latest drawing of this character goes along, so the
  // new try keeps what was right in it and changes only what was asked. Drawn from the chosen drawing,
  // that drawing alone is the character (as the page says): a try still waiting to be picked isn't sent,
  // so the picture never has two versions to choose between.
  const previous = sheet.note && !drawing ? await latestDrawing(sheet) : null;
  const { value, usage } = await getImageProvider().generateCharacterSheet({
    note: sheet.note ?? undefined,
    previous,
    drawing: drawing?.image ?? null,
    subject,
    photos,
    description,
    species: subject === "pet" ? (sheet.child.species ?? undefined) : undefined,
    style: sheet.style as ArtStyle,
    outfit: sheet.outfit ?? undefined,
    hairLength: subject === "grownup" ? (sheet.child.hairLength ?? undefined) : undefined,
    pronouns: subject === "grownup" ? sheet.child.pronouns : undefined,
    count: getConfig().CHARACTER_SHEET_OPTIONS,
    // Each new try starts from the next prompt variant (a different expression, pose or outfit color).
    firstVariant: Math.max(0, sheet.round - 1),
  });
  // From here a failure (storage, the save) still carries the drawing's cost, so it is charged.
  return afterPaid(usage, async () => {
    const imageKeys: string[] = [];
    for (const [i, img] of value.entries()) {
      const key = keys.sheetImage(sheet.child.userId, sheet.childId, sheet.id, i, extFor(img.mimeType));
      await getStorage().put(key, img.data, img.mimeType);
      // A light copy for the character pages (lib/images/screen.ts), and the face for the round previews.
      await storeScreenCopy(key, img.data);
      await storeFaceCopy(key, img.data);
      imageKeys.push(key);
    }
    const saved = await db.characterSheet.updateMany({
      where: { id: sheet.id },
      data: { imageKeys: imageKeys as unknown as Prisma.InputJsonValue, status: "draft", costUsd: usage.costUsd, error: null, photosAt },
    });
    if (saved.count === 0) {
      // The person (or the whole account) was deleted while this was drawn: remove what was just
      // stored, and still report the cost so it's charged.
      for (const key of imageKeys) await deleteWithScreenCopy(key);
      return { usage, result: { options: 0, gone: true } };
    }
    return { usage, result: { options: imageKeys.length } };
  });
}

/**
 * The latest earlier drawing of the same character (same style, and drawn the same way: from photos or
 * as a newborn): the chosen one of an approved try, else the first of a try waiting to be picked. Null
 * when there is none or it can't be read.
 */
async function latestDrawing(sheet: { id: string; childId: string; style: string; newborn: boolean; createdAt: Date }): Promise<ImageData | null> {
  const earlier = await db.characterSheet.findFirst({
    where: { childId: sheet.childId, style: sheet.style, newborn: sheet.newborn, status: { in: ["approved", "draft"] }, id: { not: sheet.id }, createdAt: { lte: sheet.createdAt } },
    orderBy: { createdAt: "desc" },
  });
  const keys = (earlier?.imageKeys as string[] | null) ?? [];
  const key = keys[earlier?.status === "approved" ? (earlier.selectedIndex ?? 0) : 0];
  if (!key) return null;
  try {
    const img = await loadImage(key);
    // Placeholder (SVG) art from the offline mode can't be sent to an image service.
    return img.mimeType === "image/svg+xml" ? null : await toReference(img);
  } catch {
    return null;
  }
}

/** A drawing to send to an image service: placeholder (SVG) art from the offline mode is turned into a picture first. */
async function asReference(img: ImageData): Promise<ImageData> {
  if (img.mimeType !== "image/svg+xml") return toReference(img);
  const sharp = (await import("sharp")).default;
  const { data, info } = await sharp(img.data).png().toBuffer({ resolveWithObject: true });
  return toReference({ data, mimeType: "image/png", width: info.width, height: info.height });
}

/** Describes the approved character in a fixed format the parent can correct. */
export async function bibleHandler(job: GenerationJob): Promise<JobOutcome> {
  const sheet = await loadSheet(job);
  if (sheet.selectedIndex == null) throw new PermanentProviderError("No option selected");
  const key = (sheet.imageKeys as string[])[sheet.selectedIndex];
  const image = await loadImage(key);
  // The chosen drawing is the one the round previews show: if its face couldn't be made when it was
  // stored (storage was down for a moment, or an older version of the site stored it), it is made now.
  if (!(await hasFaceCopy(key))) await storeFaceCopy(key, image.data);
  // Placeholder (SVG) art can't be read by a vision model; describe it with the mock.
  const provider = image.mimeType === "image/svg+xml" ? new MockStoryProvider() : getStoryProvider();
  const { value, usage } = await provider.describeCharacter(await toReference(image), profileSubject(sheet.child));
  // Never overwrite corrections the parent already saved.
  await db.characterSheet.updateMany({
    where: { id: sheet.id, bibleStatus: { not: "ready" } },
    data: { bible: value as unknown as Prisma.InputJsonValue, bibleStatus: "ready" },
  });
  return { usage };
}
