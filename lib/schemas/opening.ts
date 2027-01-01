import { z } from "zod";
import { CharacterGuideSchema, SceneSchema, SetPlaceSchema, TextZoneSchema, list, note } from "./story";

/** How many story pages a parent sees, with the cover, before buying the book (lib/books/preview.ts). */
export const OPENING_PAGES = 2;

/** The layouts these pages may have: one page each, so never a picture across two. */
export const OPENING_LAYOUTS = ["fullBleed", "imageTop", "textSpot"] as const;

export const OpeningPageSchema = z.object({
  pageNumber: z.number().int().min(1).max(OPENING_PAGES),
  text: z.string().min(1).max(900),
  /** What happens on the page, for the plan of the whole book. */
  summary: note(400, 5),
  scene: SceneSchema,
  layout: z.enum(OPENING_LAYOUTS),
  textZone: TextZoneSchema,
});

/**
 * The start of a book, written in one go before it is bought: its title, its cover and its first pages,
 * with what the rest needs to follow on from them. Once the book is bought the whole story is written
 * around it (StoryContext.opening), and these pages stay word for word as the parent saw them.
 */
export const OpeningSchema = z.object({
  title: z.string().min(2).max(80),
  /** The whole story in a few sentences. The parent never sees it. */
  plan: note(1200, 20),
  /** What these pages and pictures settle that the rest must keep ("Theo carries a red lantern"). */
  promises: list(note(200, 3), 8).default([]),
  /** Everyone in these pictures, with their fixed look. */
  characters: list(CharacterGuideSchema, 20),
  /** How the land looks on every page. */
  world: note(500, 10),
  /** Two of the writer's own, and any that ship with the story (lib/books/fixedPictures.ts). */
  places: list(SetPlaceSchema, 5).default([]),
  coverScene: SceneSchema,
  pages: z.array(OpeningPageSchema).length(OPENING_PAGES),
  /** Added once they are painted: what a picture ("cover", "page1", "page2") still gets wrong of its story's own questions. */
  notes: z.record(z.string(), z.array(z.string())).optional(),
});
export type Opening = z.infer<typeof OpeningSchema>;
export type OpeningPage = z.infer<typeof OpeningPageSchema>;
