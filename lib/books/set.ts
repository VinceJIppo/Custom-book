/**
 * The book's set: how the land looks on every page, the places pages share, the props the story's
 * problem depends on, and the set pictures (each place drawn once with nobody in it) that the pages
 * there match. The art director writes the set (Book.outline.set); the main place's picture is
 * Book.outline.setPlate and the others are with the other reference drawings (lib/books/references.ts).
 * Everything here is plain code apart from reading the set pictures.
 */
import type { Book } from "@prisma/client";
import { getConfig } from "../config";
import { getImageProvider } from "../providers/registry";
import { loadImage } from "../jobs/handlers/characters";
import { SetSheetSchema, type Scene, type SetSheet } from "../schemas/story";
import type { SceneSet } from "../providers/image/types";
import type { StoryContext } from "../providers/story/types";
import { PermanentProviderError, type ImageData } from "../providers/types";
import { referencesOf } from "./references";

/** The main place's set picture: where it is stored and which place it shows, or that the book has none (it has no such place, or it could not be made). */
export type SetPlate = { key: string; placeId: string } | { failed: true };

type OutlineJson = { set?: unknown; setPlate?: unknown } | null;

/** The book's set, or null (books made before sets, or plans without one). */
export function setOf(book: Pick<Book, "outline">): SetSheet | null {
  const raw = (book.outline as OutlineJson)?.set;
  if (!raw) return null;
  const parsed = SetSheetSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The main place's set picture, or null until all the book's reference drawings are settled. */
export function plateOf(book: Pick<Book, "outline">): SetPlate | null {
  const raw = (book.outline as OutlineJson)?.setPlate as Partial<{ key: unknown; placeId: unknown; failed: unknown }> | null | undefined;
  if (!raw || typeof raw !== "object") return null;
  if (raw.failed === true) return { failed: true };
  return typeof raw.key === "string" && raw.key ? { key: raw.key, placeId: typeof raw.placeId === "string" ? raw.placeId : "" } : null;
}

/** How the land looks: the set's world, or for older books the theme's setting and mood. */
export function worldOf(book: Pick<Book, "outline">, ctx: Pick<StoryContext, "theme">): string {
  return setOf(book)?.world || `${ctx.theme.setting} Light and mood: ${ctx.theme.artDirection.mood}.`;
}

const nameRe = (name: string) => {
  const bare = name.trim().replace(/^(a|an|the)\s+/i, "");
  return bare.length < 3 ? null : new RegExp(`\\b${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
};

/** Reference drawings read from storage, by key (the pages of a book attach the same ones). */
const drawings = new Map<string, ImageData>();
const DRAWINGS_KEPT = 32;

/** One of the book's reference drawings, or undefined when it can't be read or the image service can't take it. */
export async function referenceDrawing(key: string): Promise<ImageData | undefined> {
  let image = drawings.get(key);
  if (!image) {
    try {
      image = await loadImage(key);
    } catch (err) {
      // A missing one never stops a page: it is drawn with the words only. Any other storage
      // error fails this try, so the job retries instead of paying for a page that can't match.
      if (err instanceof PermanentProviderError) return undefined;
      throw err;
    }
    drawings.set(key, image);
    if (drawings.size > DRAWINGS_KEPT) drawings.delete(drawings.keys().next().value!);
  }
  // Gemini refuses SVG reference images; the offline mock draws SVG and ignores references.
  const usable = image.mimeType === "image/png" || image.mimeType === "image/jpeg" || image.mimeType === "image/webp";
  return usable || getImageProvider().name === "mock" ? image : undefined;
}

/**
 * What one picture is told about the set. pageNumber is the story page (null for the cover, which
 * gets the land and the set picture but no place, unless the story ships a picture of the cover's own, and only the props its own plan names, so it never gives the problem away).
 * A page in a place with a picture of its own gets that one, indoors too. An indoor page never gets the
 * land line or another place's picture. In a story that travels far from home (theme.journey), only pages
 * at the main place get the land: the faraway places and the cover (one painted before the book was bought
 * too) are drawn from their own descriptions (and a place's own picture), never from the home picture.
 */
export async function sceneSet(book: Pick<Book, "outline">, ctx: Pick<StoryContext, "theme">, scene: Scene, pageNumber: number | null): Promise<SceneSet> {
  const set = setOf(book);
  const coverHasOwn = !!ctx.theme.fixedPictures?.some((f) => f.kind === "place" && f.id === scene.place && f.pages?.includes(0));
  const placeId = pageNumber == null && !coverHasOwn ? "" : (scene.place ?? "");
  const place = placeId ? set?.places.find((p) => p.id === placeId) : undefined;
  const indoor = !!place?.indoor;
  const plate = plateOf(book);
  // Home is the set picture's place (or, with no picture drawn, the place the plan chose for it). With no
  // home known at all, every outdoor page keeps the land as before.
  const homeId = plate && "placeId" in plate && plate.placeId ? plate.placeId : (set?.platePlace ?? "");
  const away = !!ctx.theme.journey && !indoor && (pageNumber == null ? !!set : !!homeId && placeId !== homeId);
  const out: SceneSet = { world: indoor || away ? "" : worldOf(book, ctx), indoor, props: [] };
  // A place people move through lists its spots, left to right (older places have none).
  if (place) out.place = { name: place.name, layout: place.layout, ...(place.spots?.length ? { spots: place.spots.map((sp) => sp.at) } : {}) };
  const words = [scene.action, ...(scene.mustShow ?? []), scene.continuity ?? ""].join(" ");
  for (const prop of set?.props ?? []) {
    // The cover gets only what its own plan names.
    const atPlace = pageNumber != null && !!placeId && prop.place === placeId;
    const named = !!nameRe(prop.name)?.test(words);
    if (!atPlace && !named) continue;
    const here = pageNumber == null || (pageNumber >= prop.fromPage && (prop.untilPage === 0 || pageNumber <= prop.untilPage));
    // A prop that isn't here yet is mentioned only where it belongs, so its spot stays clear.
    if (!here && !atPlace) continue;
    out.props.push({ name: prop.name, look: prop.look, here });
  }
  if (!getConfig().SET_PICTURE) return out;
  const own = place && referencesOf(book).places.find((p) => p.id === place.id);
  const ownImage = own && (await referenceDrawing(own.key));
  if (place && ownImage) out.plate = { image: ownImage, placeName: place.name, same: true };
  else if (plate && "key" in plate && !indoor && !away) {
    const image = await referenceDrawing(plate.key);
    if (image) out.plate = { image, placeName: set?.places.find((p) => p.id === plate.placeId)?.name ?? "the story's main place", same: pageNumber != null && placeId === plate.placeId };
  }
  return out;
}

const sentence = (s: string) => s.trim().replace(/\.+$/, "");

/** The set facts the picture check holds a picture to. */
export function setCheckText(s: SceneSet): string {
  return [
    s.world ? `The land: ${sentence(s.world)}.` : "",
    s.place ? `${s.place.name}: ${sentence(s.place.layout)}.` : "",
    s.place?.spots?.length ? `${s.place.name.charAt(0).toUpperCase()}${s.place.name.slice(1)}, from left to right: ${s.place.spots.map(sentence).join("; ")}.` : "",
    ...s.props.map((p) => (p.here ? `${p.name}: ${sentence(p.look)}.` : `${p.name} is not there yet.`)),
  ]
    .filter(Boolean)
    .join(" ");
}

/** What a parent's edit must leave alone: the land, the place and the props that are here. */
export function keepText(s: SceneSet): string {
  return [s.world, s.place?.layout ?? "", ...s.props.filter((p) => p.here).map((p) => `${p.name}: ${p.look}`)]
    .map((x) => x.trim())
    .filter(Boolean)
    .join("; ")
    .slice(0, 600);
}
