import { z } from "zod";
import { ArtStyleSchema, MAX_CAST_CEILING } from "./theme";
import { VoiceIdSchema } from "./voices";

export const STORY_LENGTHS = [12, 16, 20, 24] as const;
export type StoryLength = (typeof STORY_LENGTHS)[number];
/**
 * Story pages in every new book. With the 4 fixed pages (bookplate, dedication, title, The End) a
 * 20-page story fills a 24-page hardcover, Lulu's minimum, so no filler pages are added; the book then
 * closes with one endpaper and StoryStar's "Our story" page (26 printed pages, lib/print/padding.ts).
 * (12 or 16 pages printed with 8 or 4 pattern pages at the back.)
 */
export const DEFAULT_STORY_LENGTH: StoryLength = 20;
export const READING_LEVELS = ["2-4", "4-6", "6-8"] as const;
export const ReadingLevelSchema = z.enum(READING_LEVELS);
export type ReadingLevel = z.infer<typeof ReadingLevelSchema>;

/**
 * How much goes on a page, unless the story's voice says otherwise (lib/schemas/voices.ts). `maxWords`: the most words
 * on a page of prose, whatever the voice; a longer one gets one redraft (wordCap in ./storyText.ts). With 20 words a page, stories for the youngest
 * lost steps a listener needs; with 40 they were too long to sit through.
 */
export const READING_LEVEL_RULES: Record<ReadingLevel, { label: string; rule: string; sentences: [number, number]; maxWords: number | null }> = {
  "2-4": { label: "Ages 2 to 4", rule: "Two or three short, simple sentences per page (about 15 to 30 words).", sentences: [2, 3], maxWords: 30 },
  "4-6": { label: "Ages 4 to 6", rule: "Two or three short sentences per page.", sentences: [2, 3], maxWords: null },
  "6-8": { label: "Ages 6 to 8", rule: "A short paragraph per page (three to five sentences).", sentences: [3, 5], maxWords: null },
};

/** A pet's own book is read aloud to the family's children: pitched at the oldest level, which suits a longer story. */
export const PET_STAR_READING_LEVEL: ReadingLevel = "6-8";
/** A grandparent's own book is read aloud to the grandkids, at the oldest level too. */
export const GRANDPARENT_STAR_READING_LEVEL: ReadingLevel = "6-8";

export function readingLevelForAge(age: number): ReadingLevel {
  if (age < 4) return "2-4";
  if (age < 6) return "4-6";
  return "6-8";
}

export const TrimSizeSchema = z.enum(["square-8.5", "portrait-8.5x11", "portrait-8x10"]);
/** Sizes offered for new books (each has a print product). */
export const OFFERED_TRIM_SIZES = ["square-8.5", "portrait-8.5x11"] as const;
export type TrimSizeId = z.infer<typeof TrimSizeSchema>;

/** "now": pictures start right away. "overnight": Google's batch service, about half price, ready within a day. */
export const PictureSpeedSchema = z.enum(["now", "overnight"]);
export type PictureSpeed = z.infer<typeof PictureSpeedSchema>;

export const BookOptionsSchema = z.object({
  length: z.coerce
    .number()
    .int()
    .refine((n): n is StoryLength => (STORY_LENGTHS as readonly number[]).includes(n), "Story length must be 12, 16, 20 or 24 pages"),
  readingLevel: ReadingLevelSchema,
  style: ArtStyleSchema,
  /** Story voice. Optional only so books made before voices existed still parse (they read as "classic"). */
  voice: VoiceIdSchema.optional(),
  trimSize: TrimSizeSchema,
  includePet: z.boolean(),
  includeFriend: z.boolean(),
  lesson: z.string().trim().max(120).optional(),
  dedication: z.string().trim().max(300).optional(),
  /** Free-text extra instructions from the parent. Moderated and checked for protected names. */
  instructions: z.string().trim().max(500).optional(),
  /** Other people in the story (grown-ups or other children), each with an optional note about their part. */
  cast: z
    .array(z.object({ profileId: z.string().min(1), part: z.string().trim().max(300).optional() }))
    // Each story says how many it has room for (lib/books/service.ts checks it); this is the most any story takes.
    .max(MAX_CAST_CEILING, `Choose up to ${MAX_CAST_CEILING} other people`)
    .optional(),
  /** Who the story centers on: the child (default) or one of the cast. */
  spotlightId: z.string().optional(),
  /** What the story is about, in the parent's words (a parent's job, a family secret, a life moment...). */
  storyAbout: z.string().trim().max(400).optional(),
  /** What the family dreams of for the baby, a page each, in a story with pages for them (ApprovedWordsSchema in theme.ts). */
  dreams: z.array(z.string().trim().min(2, "Say a little more about each dream").max(60, "Keep each dream under 60 letters")).max(6).optional(),
  /** When the pictures are drawn. Optional so older books parse (they read as "now"). */
  pictureSpeed: PictureSpeedSchema.optional(),
  /** False: the pictures start without anyone reading the words first (lib/books/readFirst.ts). No form sets it. */
  readFirst: z.boolean().optional(),
  /** One of the theme's ready-made story ideas, or none for a brand-new story. */
  starterId: z.string().regex(/^[a-z0-9-]+$/).optional(),
  /** The parent's notes on the previous draft when they asked for the whole story to be rewritten. */
  storyFeedback: z
    .object({ note: z.string().trim().max(600), previousTitle: z.string().max(120).optional(), previousSummary: z.string().max(1500).optional() })
    .optional(),
});
export type BookOptions = z.infer<typeof BookOptionsSchema>;
