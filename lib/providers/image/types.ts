import type { ArtStyle } from "../../schemas/theme";
import type { CharacterBible, Layout, Scene, TextZone } from "../../schemas/story";
import type { ImageData, Usage, WithUsage } from "../types";

export interface IllustrationRequest {
  /** Approved Character Sheet image. Never raw photos. Null when no sheet is approved yet. */
  characterRef: ImageData | null;
  /** When characterRef has the hero in this page's clothes and the parent left a note: in their usual ones, which it may ask for. */
  heroUsual?: ImageData;
  bible: CharacterBible | null;
  childName: string;
  scene: Scene;
  style: ArtStyle;
  /** width / height */
  aspect: number;
  /** Final print size in pixels; adapters pick the output resolution from it. */
  targetPx?: { widthPx: number; heightPx: number };
  /** Where the layout will put text; the art must leave this area clean. */
  textZone: TextZone | null;
  /** The page layout ("spread" pictures cross the fold between two pages). */
  layout?: Layout;
  palette: string[];
  /** Human label for mocks and logs, e.g. "Page 4". */
  label: string;
  /** Optional parent note, e.g. "make him smile". */
  note?: string;
  /** The story's own yes or no questions for this page (starter.hardPages): the finished picture must pass each one. */
  ask?: string[];
  /** How to draw this page so that it passes them (starter.hardPages show). */
  show?: string;
  /** The whole story, so each picture fits its place in it. */
  story?: StoryContextForArt;
  /** Other real people in this picture, each drawn from their own character sheet (sent after the hero's) or description. */
  cast?: CastRef[];
  /** On a page with more people than character drawings fit: everyone else's drawings in one picture. */
  lineup?: CastLineup;
  /** False when this page's scene leaves the hero out (or its plan sends them away): never counted among the people in it. */
  heroInPicture?: boolean;
  /** The hero is a newborn baby: always held or lying down, never standing, walking or sitting up alone. */
  heroNewborn?: boolean;
  /** A newborn hero in a story that follows the first year (lib/schemas/theme.ts babyGrows): drawn growing as each scene says. */
  heroGrows?: boolean;
  /** The hero is a baby in this story and older on their character sheet (playsBaby): only their colors come from it. */
  heroOlderNow?: boolean;
  /** A newborn hero in a story with a drive in it (babyRides): may be buckled in a car seat too. */
  heroRides?: boolean;
  /** The hero is the family's pet (a story made for pets): its kind of animal, always drawn as that real animal. */
  heroSpecies?: string;
  /** The hero is a grandparent (a story made for grandparents): always drawn as the grown-up on their sheet. */
  heroGrownUp?: boolean;
  /** What the hero's earlier drawing had that the current one doesn't, when the book was made with it (lib/books/realLooks.ts). */
  heroRetiredLook?: string;
  /** "set": the book's set picture (one place drawn once with nobody in it); otherwise a page or the cover. */
  kind?: "page" | "set";
  /** The book's land, this page's place and props, and the set picture to match (lib/books/set.ts). Older requests have none. */
  set?: SceneSet;
  /**
   * A whole-book check's correction for this redraw (lib/jobs/handlers/bookCheck.ts). It agrees with
   * this page's plan (scene.plan, which reaches the prompt with the scene) and is never the parent's note.
   */
  fix?: string;
}

/** What one picture is told about the book's set (lib/books/set.ts sceneSet). */
export interface SceneSet {
  /** How the land looks on every page, in color words ("" indoors). */
  world: string;
  /** The page happens in an indoor place: no land line, and no set picture but the place's own. */
  indoor: boolean;
  /** The set place this page happens in, with its fixed look and its spots' "at" texts, left to right (older places have none). */
  place?: { name: string; layout: string; spots?: string[] };
  /** Props the problem depends on that belong here; here is false when the words haven't brought it in yet (or it has gone). */
  props: Array<{ name: string; look: string; here: boolean }>;
  /** The set picture, attached after every other image. same: this page happens in that very place (never the cover). */
  plate?: { image: ImageData; placeName: string; same: boolean };
  /** The set picture only: the light of the first page in its place, from the continuity plan's sky. */
  sky?: string;
  /**
   * The set picture only, when a prop blocks the way through a side-on place: a flat grey layout sketch of
   * where the way, the prop and its gap go (lib/books/sketch.ts), attached after every other image.
   */
  sketch?: { image: ImageData; prop: string; gap: boolean };
  /** The set picture only: a page already painted in its place (a book's first pages, lib/books/preview.ts), for it to match. */
  painted?: ImageData;
}

export interface CastRef {
  /** The name used in the story, e.g. "Mama". */
  name: string;
  /** Who they are, e.g. "Oliver's mom" or "Oliver's dog". */
  label: string;
  /** A grown-up, a child or the family's pet (older requests have none). */
  kind?: "child" | "grownup" | "pet";
  /** A newborn baby (kind "child"). */
  newborn?: boolean;
  /** Someone the story made up, whose one drawing for the book is sent (lib/books/references.ts). */
  madeUp?: boolean;
  /** Pets: what kind of animal, e.g. "golden retriever". */
  species?: string;
  image: ImageData | null;
  /** When they are drawn in this page's clothes and the parent left a note: them in their usual ones, which it may ask for. */
  usual?: ImageData;
  /** The same in words, for someone in the family lineup. */
  usualOutfit?: string;
  bible: CharacterBible | null;
  look?: string;
  /** e.g. "hair length: long hair that falls well past the shoulders"; overrides the sheet and photos. */
  hairLength?: string;
  /** What their earlier drawing had that the current one doesn't, when the book was made with it (lib/books/realLooks.ts). */
  retiredLook?: string;
  /** Drawn from the family lineup (one picture of several people's drawings): their number in it, from 1. */
  lineupSlot?: number;
  /** Their approved drawing, for building the lineup (never sent on its own). */
  lineupSheet?: ImageData;
  /** The name under their drawing in the lineup: a grown-up's role too ("Bina (Mom)"), as the page may call them by it. */
  lineupName?: string;
  /** This page's plan keeps them out of the picture ("Not in this picture at all"): never counted among the people in it. */
  away?: boolean;
}

/** Someone else's approved drawing sent with an edit, so the edit can draw them exactly (attached after the hero's sheet). */
export interface EditCastRef {
  name: string;
  /** Who they are, e.g. "Uncle to the grandchildren, a grown-up". */
  label: string;
  image: ImageData;
  /** When `image` has them in this page's clothes: them in their usual ones (CastRef.usual). */
  usual?: ImageData;
  /** A grown-up, a child or the family's pet; a newborn baby; a pet's kind of animal. */
  kind?: "child" | "grownup" | "pet";
  newborn?: boolean;
  species?: string;
}

/** One picture holding the drawings of everyone on a crowded page past the drawings sent one by one (lib/images/lineup.ts). */
export interface CastLineup {
  image: ImageData;
  /** In tile order: left to right, then top to bottom. */
  names: string[];
  columns: number;
  rows: number;
}

/**
 * Reference images in the order adapters attach them: the hero's sheet, then each cast member's, then
 * the family lineup, then anyone in their usual clothes, and the set picture last.
 */
export function referenceImages(req: Pick<IllustrationRequest, "characterRef" | "heroUsual" | "cast" | "set" | "lineup">): ImageData[] {
  return [req.characterRef, ...(req.cast ?? []).map((c) => c.image), req.lineup?.image, ...usualImages(req), req.set?.plate?.image, req.set?.sketch?.image, req.set?.painted].filter((x): x is ImageData => !!x);
}

/** The hero in their usual clothes, then each of the others with a drawing of their own (someone in the family lineup has none). */
const usualImages = (req: { heroUsual?: ImageData; cast?: Array<{ image: ImageData | null; usual?: ImageData }> }) => [req.heroUsual, ...(req.cast ?? []).map((c) => (c.image ? c.usual : undefined))].filter((x): x is ImageData => !!x);

export interface StoryContextForArt {
  /** The whole story in a few sentences. */
  summary: string;
  /** The words printed on this page (for meaning; never drawn as text). */
  pageText: string;
  /** What the previous and next pages show, for continuity. */
  previousMoment?: string;
  nextMoment?: string;
  /** How each recurring character in this picture looks for the whole book ("Pip is a small red fox: ..."). */
  characters?: string[];
}

export interface CharacterSheetRequest {
  /** Raw photos of the person or pet. Only ever sent for character sheets. Empty for a newborn, a dog drawn from `description`, and the made-up people in a sample book. */
  photos: ImageData[];
  /**
   * A child (keep their age), a grown-up, a newborn baby (no photos) or the family pet. "character": someone
   * the story made up, of any kind, drawn from `description` for the pages to copy (lib/books/references.ts).
   */
  subject?: "child" | "grownup" | "newborn" | "pet" | "character";
  /** How they look, in words: a newborn's (babyLookText), a described dog's (dogLookText) or a made-up person's (lib/samples/people.ts), drawn from alone when there are no photos. */
  description?: string;
  /** A pet: what kind of animal, e.g. "dog" or "golden retriever puppy". */
  species?: string;
  style: ArtStyle;
  outfit?: string;
  /** A grown-up woman's chosen hair length (key of HAIR_LENGTHS). */
  hairLength?: string;
  /** A grown-up's pronouns ("she", "he" or "they"), so the default outfit suits them. */
  pronouns?: string;
  count: number;
  /** "1K" for a drawing only the pages copy. One a parent chooses is drawn larger. */
  size?: "1K";
  /** Which prompt variant the first drawing uses, so each new try is a different take (default 0). */
  firstVariant?: number;
  /** Drawing again: what the parent asked to change ("curlier hair, add freckles"). */
  note?: string;
  /** Drawing again: the latest drawing of this character, attached after the photos, to keep what is right in it. */
  previous?: ImageData | null;
  /**
   * Drawing again once the photos are gone (deleted when the character was chosen, the default): the chosen
   * character drawing, sent in place of the photos, so the new try is the same character with only the changes.
   */
  drawing?: ImageData | null;
  /** A drawing only the pages copy: a page already painted with this character (or these clothes) in it (a book's first pages, lib/books/preview.ts), for it to match. */
  painted?: ImageData | null;
}

/** The images a character drawing sends: up to 4 photos (or the chosen character drawing), then the earlier drawing when drawing again, or a painted page to match. */
export function sheetImages(req: Pick<CharacterSheetRequest, "photos" | "previous" | "drawing" | "painted">): ImageData[] {
  return [...req.photos.slice(0, 4), ...(req.drawing ? [req.drawing] : []), ...(req.previous ? [req.previous] : []), ...(req.painted ? [req.painted] : [])];
}

export interface EditRequest {
  image: ImageData;
  instruction: string;
  characterRef: ImageData | null;
  /** When characterRef has the hero in this page's clothes: in their usual ones, which the change may ask for. */
  heroUsual?: ImageData;
  style: ArtStyle;
  childName: string;
  textZone: TextZone | null;
  targetPx?: { widthPx: number; heightPx: number };
  /** The hero is a newborn baby: an edit keeps them held or lying down, never older. */
  heroNewborn?: boolean;
  /** A newborn hero in a story that follows the first year (lib/schemas/theme.ts babyGrows): drawn growing as each scene says. */
  heroGrows?: boolean;
  /** The hero is a baby in this story and older on their character sheet (playsBaby): only their colors come from it. */
  heroOlderNow?: boolean;
  /** A newborn hero in a story with a drive in it (babyRides): may be buckled in a car seat too. */
  heroRides?: boolean;
  /** The hero is the family's pet (a story made for pets): its kind of animal, always drawn as that real animal. */
  heroSpecies?: string;
  /** The hero is a grandparent (a story made for grandparents): always drawn as the grown-up on their sheet. */
  heroGrownUp?: boolean;
  /** The land, the place and the props that must stay as they are (lib/books/set.ts keepText). */
  keep?: string;
  /** Other people's drawings the change needs (someone to add, or to draw like their drawing), after the hero's sheet. */
  cast?: EditCastRef[];
  /** Anyone else in the picture who is in other clothes than usual: what they usually wear, which the change may ask for. */
  others?: Array<{ name: string; usualOutfit: string }>;
}

/** The images an edit sends: the picture being changed, the hero's sheet, each other person's drawing, then anyone in their usual clothes. */
export function editImages(input: Pick<EditRequest, "image" | "characterRef" | "heroUsual" | "cast">): ImageData[] {
  return [input.image, ...(input.characterRef ? [input.characterRef] : []), ...(input.cast ?? []).map((c) => c.image), ...usualImages(input)];
}

export interface ImageProvider {
  readonly name: string;
  readonly model: string;
  generateCharacterSheet(input: CharacterSheetRequest): Promise<WithUsage<ImageData[]>>;
  generateIllustration(req: IllustrationRequest): Promise<WithUsage<ImageData>>;
  editIllustration(input: EditRequest): Promise<WithUsage<ImageData>>;
}

/** One picture in an overnight batch. The key comes back with its result. */
export interface BatchItem {
  key: string;
  req: IllustrationRequest;
}

export type BatchState = "pending" | "running" | "succeeded" | "failed" | "expired" | "cancelled";

export interface BatchResult {
  key: string;
  image?: WithUsage<ImageData>;
  /** What the picture cost, when its image went to `onImage` (or wasn't decoded) instead of coming back here. */
  usage?: Usage;
  error?: string;
}

/** How to read a finished batch (getIllustrationBatch). */
export interface BatchReadOptions {
  /**
   * Each picture, one at a time as soon as it is decoded, instead of all of them together in the
   * results (a book's pictures at once take hundreds of MB on a machine the website shares). Its
   * results then carry each picture's usage, not its image. A provider may ignore this and return
   * images in the results as before.
   */
  onImage?: (key: string, image: WithUsage<ImageData>) => Promise<void>;
  /** false: no picture is decoded; the results carry only each picture's usage (for a look at the state or the cost). */
  images?: boolean;
}

/**
 * Image services with a cheaper, slower batch queue (Gemini Batch Mode: half
 * price, done within 24 hours). A submit may be split into several batches.
 */
export interface BatchImageProvider {
  submitIllustrationBatch(items: BatchItem[], label: string): Promise<string[]>;
  getIllustrationBatch(name: string, opts?: BatchReadOptions): Promise<{ state: BatchState; results?: BatchResult[] }>;
  /** Stops a batch and deletes it at the provider (used when its book or account is deleted). Best effort. */
  cancelIllustrationBatch?(name: string): Promise<void>;
}

export function supportsBatch(p: ImageProvider): p is ImageProvider & BatchImageProvider {
  const b = p as Partial<BatchImageProvider>;
  return typeof b.submitIllustrationBatch === "function" && typeof b.getIllustrationBatch === "function";
}
