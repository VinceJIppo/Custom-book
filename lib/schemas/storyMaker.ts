/**
 * The admin story maker (/themes/stories): what one story in progress holds, and its limits.
 * An admin describes an idea, picks one of three cards, shapes the outline in their own words and saves
 * it as one of their own themes. Every version holds the complete story file (ThemeConfig), so what the
 * admin approves is exactly what is saved. The steps that write run in the background (story.draft).
 * Pure: no database and no provider imports, so pages, the service and both writers share it.
 */
import { z } from "zod";
import { ThemeConfigSchema } from "./theme";
import { HOUSE_VOICES } from "./storyRules";

/** Rounds of changes for a story; three fresh ones each time it is saved. */
export const MAX_CHANGES = 3;
/** Sets of three ideas for a story, the first one included. */
export const MAX_IDEA_SETS = 3;
/** First outlines for a story (choosing another card writes a new one). */
export const MAX_OUTLINES = 3;
/** Pages of every story made here. */
export const STORY_MAKER_PAGES = 20;
export const IDEA_MIN = 10;
export const IDEA_MAX = 1000;
export const NOTE_MAX = 600;
/** Steps in a row that may fail before the story rests for TRY_REST_MS: every try is paid for. */
export const MAX_TRIES = 3;
export const TRY_REST_MS = 3600_000;

export const StoryVoiceSchema = z.enum(HOUSE_VOICES);
export type StoryVoice = z.infer<typeof StoryVoiceSchema>;

export const STORY_FEELS = ["surprise", "cozy", "adventure"] as const;
export const StoryFeelSchema = z.enum(STORY_FEELS);
export type StoryFeel = z.infer<typeof StoryFeelSchema>;
export const STORY_FEEL_LABELS: Record<StoryFeel, string> = { surprise: "Surprise me", cozy: "Cozy and everyday", adventure: "Big adventure" };
/** One line on what each feel means, as the writer is told it (IDEA_FEEL in storyMakerPrompts.ts). */
export const STORY_FEEL_LINES: Record<StoryFeel, string> = {
  surprise: "One cozy story, one adventure and one that is neither.",
  cozy: "Close to home, with a small wish or a small puzzle. No mission and no danger.",
  adventure: "A mission, a race against the clock and one tense moment that ends well.",
};

/** One idea, as its card shows it. `plot` is for the outline writer and is not shown. */
export const StoryCardSchema = z.object({
  title: z.string().min(2).max(60),
  summary: z.string().min(10).max(200),
  trait: z.string().min(2).max(24),
  whimsy: z.number().int().min(1).max(5),
  /** One line on what makes it fun. */
  fun: z.string().min(5).max(160),
  plot: z.string().min(40).max(800),
});
export type StoryCard = z.infer<typeof StoryCardSchema>;

/** Three ideas shown together, with the note that asked for them (null for the first set). */
export const IdeaSetSchema = z.object({ note: z.string().max(NOTE_MAX).nullable(), cards: z.array(StoryCardSchema).length(3) });
export type IdeaSet = z.infer<typeof IdeaSetSchema>;

export const StoryVersionSchema = z.object({
  /** outline: the first writing of a card. change: a round of changes. saved: the saved theme as edited by hand. */
  kind: z.enum(["outline", "change", "saved"]),
  /** The version it was made from (its place in the list): the one a change was asked of, or the saved one a hand edit was made to. */
  from: z.number().int().optional(),
  /** The admin's own words that asked for it (null for a first outline or a hand edit). */
  note: z.string().max(NOTE_MAX).nullable(),
  /** One sentence on what changed. */
  changed: z.string().max(300).nullable(),
  /** Page numbers whose planned line changed, and whose sample changed, since the version before. */
  changedPages: z.array(z.number().int()).default([]),
  changedSamples: z.array(z.number().int()).default([]),
  /** Everything else that changed (a rule taken out, a new note, a character), one plain line each, found by code. */
  alsoChanged: z.array(z.string().max(400)).max(40).default([]),
  /** Things for the admin to check, in plain words. */
  check: z.array(z.string().max(300)).max(6).default([]),
  /** The complete story file. */
  theme: ThemeConfigSchema,
  /** When it arrived (ISO). */
  at: z.string(),
});
export type StoryVersion = z.infer<typeof StoryVersionSchema>;

/** The story.draft job's payload. The note stays here, so "Try again" asks for the same thing. */
export const StoryDraftPayloadSchema = z.discriminatedUnion("step", [
  z.object({ step: z.literal("ideas"), projectId: z.string(), note: z.string().nullable() }),
  z.object({ step: z.literal("outline"), projectId: z.string(), set: z.number().int(), card: z.number().int() }),
  z.object({ step: z.literal("change"), projectId: z.string(), version: z.number().int(), note: z.string() }),
]);
export type StoryDraftPayload = z.infer<typeof StoryDraftPayloadSchema>;
export type StoryStepName = StoryDraftPayload["step"];

/** Everything a story's page shows. Working, failed or ready is read from the job, never stored. */
export interface StoryView {
  id: string;
  idea: string;
  voice: StoryVoice;
  feel: StoryFeel;
  state: "working" | "failed" | "ready";
  /** The step under way, or the one that failed. */
  step: StoryStepName | null;
  /** A plain sentence when the last step failed. */
  problem: string | null;
  /** The admin's own words that asked for that step, when it had any. */
  asked: string | null;
  /** The version the change under way, or the one that failed, starts from. */
  askedOf: number | null;
  /** The step failed, and asking for the same thing again might work. */
  canTryAgain: boolean;
  /** Why nothing more can be written for this story just now, in a plain sentence: its steps kept failing. */
  resting: string | null;
  /** False when what the story holds can't be read any more: every step on it would be refused. */
  readable: boolean;
  ideaSets: IdeaSet[];
  ideaSetsLeft: number;
  /** The card the outline was written from. */
  chosen: { set: number; card: number } | null;
  outlinesLeft: number;
  /** Oldest first. Ends with the saved theme as it stands now when it was edited by hand since. */
  versions: StoryVersion[];
  changesLeft: number;
  /** The saved theme, when there is one and it still exists. */
  theme: { id: string; name: string } | null;
  /** The version last saved, if any (its index in versions). */
  savedVersion: number | null;
  /** The version the saved theme is right now: the one last saved, or the hand edits at the end. Null with no saved theme. */
  themeVersion: number | null;
}

/** A story on the Themes page's list. */
export interface StoryListItem {
  id: string;
  /** The outline's title, or the start of the idea before there is one. */
  title: string;
  state: StoryView["state"];
  step: StoryStepName | null;
  /** The furthest it has got: an outline, ideas to pick from, or nothing yet. */
  has: "outline" | "ideas" | null;
  themeId: string | null;
  updatedAt: Date;
}

/** Stand-ins for the page only: a plan says "the child" and "a grown-up", and samples use {child} and {grownup}. */
export const STAND_IN = { child: "Theo", grownup: "Mama" } as const;
/** `grownup: false` leaves a grown-up as one: what happens in a book with no family grown-up in it is never Mama's doing. */
/**
 * The other way round, for words copied from the outline page into the editor: Theo and Mama go back to
 * "the child" and "a grown-up" ({child} and {grownup} in a sample), so no stand-in name reaches a book.
 */
export function fromStandIns(text: string, sample = false): string {
  const put = (name: string, word: string, token: string, s: string) =>
    s.replace(new RegExp(`\\b${name}\\b`, "g"), (_, at: number) => {
      if (sample) return token;
      const startsSentence = /(^|[.!?:]["\u201d]?\s+|["\u201c])$/.test(s.slice(0, at));
      return startsSentence ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    });
  return put(STAND_IN.grownup, "a grown-up", "{grownup}", put(STAND_IN.child, "the child", "{child}", text));
}
export function withStandIns(text: string, { grownup = true }: { grownup?: boolean } = {}): string {
  const child = text.replace(/\{child\}/g, STAND_IN.child).replace(/\b[Tt]he child\b/g, STAND_IN.child);
  return grownup ? child.replace(/\{grownup\}/g, STAND_IN.grownup).replace(/\b(?:[Aa]|[Tt]he) grown-up\b/g, STAND_IN.grownup) : child;
}
