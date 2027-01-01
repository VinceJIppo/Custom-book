/**
 * Pictures that ship with a story (theme.fixedPictures, files in public/story-pictures): a place with nobody in
 * it, or a character the story made up. A book copies them instead of painting its own from words, so the hard
 * ones (the back seat of a car) are right once and for all. Each book gets a copy of its own beside its other
 * reference drawings (lib/books/references.ts), for nothing, and the picture plan is held to them in code.
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { errorMessage, log } from "../log";
import type { StoryContext } from "../providers/story/types";
import type { ImageData } from "../providers/types";
import { DEFAULT_STORY_LENGTH } from "../schemas/book";
import type { CharacterGuide, Scene, SetPlace, SetSheet } from "../schemas/story";
import type { FixedPicture } from "../schemas/theme";
import { getStorage } from "../storage";
import { mentions } from "./appearance";
import { madeUpIn, type References } from "./references";
import { placeId } from "./state";

/** Where the files are, in the website and in the worker: both run the same image from the app's own folder. */
export const shipped = { folder: path.join(process.cwd(), "public", "story-pictures") };

type Ctx = Pick<StoryContext, "theme" | "options">;

/**
 * The chosen story when this book tells it page by page: its plan or its approved words, at its own length. Only
 * then does "page 4" mean the same page in the story's file and in the book.
 */
export function pageByPage(ctx: Ctx) {
  const starter = ctx.options.starterId ? ctx.theme.starters?.find((s) => s.id === ctx.options.starterId) : undefined;
  return starter && (starter.plan || starter.words) && (starter.length ?? DEFAULT_STORY_LENGTH) === ctx.options.length ? starter : undefined;
}

/** The fixed places of this book, those on `pages` only when given (0 is the cover). */
export function fixedPlaces(ctx: Ctx, pages?: number[]): FixedPicture[] {
  const all = (ctx.theme.fixedPictures ?? []).filter((f) => f.kind === "place");
  // Page numbers belong to the theme's first story.
  if (!all.length || pageByPage(ctx)?.id !== ctx.theme.starters?.[0]?.id) return [];
  return all.filter((f) => f.pages?.length && (!pages || f.pages.some((n) => pages.includes(n))));
}

/** The place a story fixes for this page (null is the cover), if it does. */
export const fixedPlaceOn = (ctx: Ctx, page: number | null): FixedPicture | undefined => fixedPlaces(ctx, [page ?? 0])[0];

const asPlace = (f: FixedPicture): SetPlace => ({ id: f.id, name: f.name, indoor: !!f.indoor, layout: f.look, spots: f.spots ?? [] });

/**
 * Holds a picture plan to the story's fixed places, whatever the planner answered: each is in the set with its
 * own look, every page that happens in it says so, and no other page does.
 */
export function bindFixed<A extends { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene; set?: SetSheet }>(art: A, ctx: Ctx): A {
  const fixed = fixedPlaces(ctx);
  if (!fixed.length) return art;
  const ids = new Set(fixed.map((f) => f.id));
  const at = (page: number, scene: Scene): Scene => {
    const place = fixed.find((f) => f.pages!.includes(page))?.id ?? (ids.has(placeId(scene.place ?? "")) ? "" : scene.place);
    return place === scene.place ? scene : { ...scene, place };
  };
  const set = art.set ?? { world: `${ctx.theme.setting} Light and mood: ${ctx.theme.artDirection.mood}.`, places: [], props: [], platePlace: "", states: [] };
  return {
    ...art,
    pages: art.pages.map((p) => ({ ...p, scene: at(p.pageNumber, p.scene) })),
    coverScene: at(0, art.coverScene),
    set: { ...set, places: [...fixed.map(asPlace), ...set.places.filter((p) => !ids.has(placeId(p.id)))] },
  };
}

/** A character with a shipped picture is described the way it is drawn there, whatever the plan wrote. */
export function withFixedLooks(guide: CharacterGuide[], theme: Ctx["theme"]): CharacterGuide[] {
  const fixed = (theme.fixedPictures ?? []).filter((f) => f.kind === "character");
  if (!fixed.length) return guide;
  const names = guide.map((c) => c.name);
  return guide.map((c) => {
    const f = fixed.find((x) => mentions(c.name, x.name, names) || mentions(x.name, c.name, names));
    return f ? { ...c, look: f.look } : c;
  });
}

/** Whose guide entry a shipped character is (withFixedLooks gave it the look), or its own name. */
const guideName = (guide: CharacterGuide[], f: FixedPicture) => guide.find((c) => c.look === f.look)?.name ?? f.name;

/** One shipped picture, small enough to copy from, or null when it is missing or can't be read. */
async function load(f: FixedPicture): Promise<ImageData | null> {
  try {
    const file = await fs.readFile(path.join(shipped.folder, f.file));
    const { data, info } = await sharp(file).resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    return { data, mimeType: "image/jpeg", width: info.width, height: info.height };
  } catch (err) {
    log.error("A picture that ships with a story can't be read: it is painted from its words instead", { file: f.file, err: errorMessage(err) });
    return null;
  }
}

/**
 * Copies the shipped pictures these scenes use, and the book doesn't have yet, into the book's own folder.
 * `job` is in every name, so copies made for new plans are never the ones dropped with the old plans.
 */
export async function copyFixed(o: { ctx: Ctx; guide: CharacterGuide[]; scenes: Scene[]; have: References; folder: string; job: string }): Promise<Pick<References, "places" | "people">> {
  const everyone = o.guide.map((c) => c.name);
  const wanted = (o.ctx.theme.fixedPictures ?? []).flatMap((f) => {
    if (f.kind === "place") return o.scenes.some((s) => s.place === f.id) && !o.have.places.some((p) => p.id === f.id) ? [{ f, name: f.name }] : [];
    const name = guideName(o.guide, f);
    return o.scenes.some((s) => madeUpIn([name], s, everyone).length) && !o.have.people.some((p) => p.name === name) ? [{ f, name }] : [];
  });
  const made: Pick<References, "places" | "people"> = { places: [], people: [] };
  for (const { f, name } of wanted) {
    const image = await load(f);
    if (!image) continue;
    const key = `${o.folder}fixed-${f.id}-${o.job}.jpg`;
    await getStorage().put(key, image.data, image.mimeType);
    if (f.kind === "place") made.places.push({ id: f.id, key, usd: 0 });
    else made.people.push({ name, key, usd: 0 });
  }
  return made;
}
