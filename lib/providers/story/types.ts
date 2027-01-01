import type { CastMemberSnapshot, ChildSnapshot, ProfileSubject } from "../../schemas/child";
import type { BookOptions } from "../../schemas/book";
import type { ThemeConfig } from "../../schemas/theme";
import type { VoiceId } from "../../schemas/voices";
import type { CharacterBible, EditorReport, Outline, Scene, SetSheet, StoryLayout, StoryPagesResult, StorySetup, TextZone } from "../../schemas/story";
import type { Opening } from "../../schemas/opening";
import type { StoryCard, StoryFeel, StoryVoice } from "../../schemas/storyMaker";
import type { ImageData, WithUsage } from "../types";

export interface StoryContext {
  /** The child the book is for (and its hero, unless options.spotlightId names someone else). */
  child: ChildSnapshot;
  /** Other real people in the story: grown-ups or other children. */
  cast?: CastMemberSnapshot[];
  theme: ThemeConfig;
  options: BookOptions;
  /** Prose that is put into this voice's verse once it is right: it stays short enough to fit (verseShape). */
  forVerse?: VoiceId;
  /** How the real people look, from their approved character sheets (name -> description). */
  appearance?: { hero?: string; people?: Record<string, string> };
  /** The title and first pages the parent saw before buying the book (lib/books/opening.ts): the rest is written around them. */
  opening?: Opening;
  /** Which of the opening's pictures are in this book as they were painted (planning the pictures only). */
  painted?: { cover: boolean; pages: number[] };
}

export interface ManuscriptResult {
  pages: Array<{ pageNumber: number; text: string }>;
  dedication: string;
  backCoverBlurb: string;
  editorNotes: EditorReport[];
  /** What may still be wrong with the finished words, for an admin to look at. Never shown to a parent. */
  wordsNote?: string[];
}

/** A draft an editor has judged: its report is the one of the same round. */
export interface CheckedDraft {
  round: string;
  pages: Array<{ pageNumber: number; text: string }>;
  dedication: string;
  backCoverBlurb: string;
}

/** Progress saved between the stages of writing a manuscript. */
export interface DraftCheckpoint {
  /** The last stage that finished. */
  /** "reviewed" is from older checkpoints (treated like "rewritten"). "polished": prose checked; "versified": rhyming version written; "verseEdited": and its notes answered. "done": written and edited; "read": and its single sentences mended (LAST_READ). */
  stage: "written" | "reviewed" | "rewritten" | "polished" | "versified" | "verseEdited" | "done" | "read";
  pages: Array<{ pageNumber: number; text: string }>;
  dedication: string;
  backCoverBlurb: string;
  editorNotes: EditorReport[];
  /** Every judged draft, so a retry can still keep the best one (FINAL_READ). Older checkpoints have none. */
  drafts?: CheckedDraft[];
  wordsNote?: string[];
}

export interface ManuscriptOptions {
  resume?: DraftCheckpoint | null;
  save?: (cp: DraftCheckpoint) => Promise<void>;
  /** What's happening now, for the progress panel: "writing" | "editing" | "polishing". */
  onStage?: (stage: "writing" | "editing" | "polishing") => Promise<void>;
}

export interface ArtInputPage {
  pageNumber: number;
  text: string;
  /** The current plan, if any (the mock keeps it). */
  scene?: Scene;
  layout?: StoryLayout;
  textZone?: TextZone;
  /** The layout and text position stay as they are (a whole-book redraw): the scene is framed for them. */
  fixedLayout?: boolean;
}

export interface ArtDirection {
  pages: Array<{ pageNumber: number; scene: Scene; layout: StoryLayout; textZone: TextZone }>;
  coverScene: Scene;
  storySummary: string;
  /** The book's set: the land, the shared places, the props and the place drawn once as the set picture. */
  set?: SetSheet;
}

export interface ThemeDraftRequest {
  /** Parent's free text, already moderated and checked for protected names. */
  description: string;
  childAge?: number;
}

/** What the other stories already use, so a new one is different. */
export interface UsedInStories {
  titles: string[];
  traits: string[];
  characters: string[];
}

/** Story maker: three ideas from an admin's description (already checked for words and protected names). */
export interface StoryIdeasRequest {
  idea: string;
  voice: StoryVoice;
  feel: StoryFeel;
  /** The admin's note with "Show new ideas" ("more adventurous"), if any. */
  note: string | null;
  /** Every card shown so far for this story, so none comes back. */
  shown: StoryCard[];
  used: UsedInStories;
}

/** Story maker: a first outline from a card, or a round of changes to an outline (`change`). */
export interface StoryPlanRequest {
  idea: string;
  voice: StoryVoice;
  feel: StoryFeel;
  card: StoryCard;
  /** The note that asked for this card's set ("more adventurous"), if any: it outranks the feel. */
  cardNote?: string | null;
  used: UsedInStories;
  change?: { current: ThemeConfig; note: string; earlierNotes: string[] };
}

/** An outline as the story maker keeps it: the complete story file, already merged and checked. */
export interface PlannedStory {
  theme: ThemeConfig;
  /** One sentence on what changed (null for a first outline). */
  changed: string | null;
  changedPages: number[];
  changedSamples: number[];
  /** Everything else that changed, one plain line each ("A rule was taken out: ..."), found by code. */
  alsoChanged: string[];
  check: string[];
}

/** How well a finished story comes across to a first-time listener (the story scorecard). */
export interface StoryScore {
  /** 0 to 1: how much of the plan's kid summary a listener who never saw the plan retold. */
  retellingMatch: number;
  /** Moments a listening child would be lost. */
  confusing: number;
  /** The editor's serious issues. */
  majorIssues: number;
  retelling: string;
  issues: EditorReport["issues"];
}

/** What a one-page edit can see of the rest of the book: the pages on either side and the character guide. */
export interface PageSurroundings {
  before?: string | null;
  after?: string | null;
  characters?: Array<{ name: string; species: string }>;
}

export interface StoryProvider {
  readonly name: string;
  /** A book's title, cover and first pages with their picture plans, in one go, before the book is bought. */
  writeOpening(ctx: StoryContext): Promise<WithUsage<Opening>>;
  generateOutline(ctx: StoryContext): Promise<WithUsage<Outline>>;
  /** The setup agent: plans the opening pages so the hero has a clear reason to set off. */
  planSetup(outline: Outline, ctx: StoryContext): Promise<WithUsage<StorySetup>>;
  generatePages(outline: Outline, ctx: StoryContext, opts?: ManuscriptOptions): Promise<WithUsage<StoryPagesResult>>;
  /** Rewrites one page from the parent's note; `around` lets it fit the pages on either side. */
  reviseText(page: { text: string; scene: Scene | null }, instruction: string, ctx: StoryContext, around?: PageSurroundings): Promise<WithUsage<{ text: string }>>;
  /** Rewrites some pages of a finished manuscript from the parent's note, keeping them in step with the rest. Returns only changed pages. */
  revisePages(outline: Outline, pages: Array<{ pageNumber: number; text: string }>, target: number[], instruction: string, ctx: StoryContext): Promise<WithUsage<{ pages: Array<{ pageNumber: number; text: string }> }>>;
  /**
   * Writes and edits the words only (no picture plans), saving progress after each
   * stage so a retry picks up where it stopped. Used when parents review the story first.
   */
  writeManuscript(outline: Outline, ctx: StoryContext, opts?: ManuscriptOptions): Promise<WithUsage<ManuscriptResult>>;
  /** Picture plans (scenes, layouts, cover, summary) for the words as they now stand. */
  directArt(outline: Outline, pages: ArtInputPage[], ctx: StoryContext): Promise<WithUsage<ArtDirection>>;
  /** Scorecard only: a fresh blind read and edit of finished words (the offline writer has none). */
  scoreStory?(outline: Outline, pages: Array<{ pageNumber: number; text: string }>, ctx: StoryContext): Promise<WithUsage<StoryScore>>;
  /** subject: whose sheet it is; a pet's bible fields describe the animal (PET_BIBLE_LABELS). */
  describeCharacter(sheet: ImageData, subject?: ProfileSubject): Promise<WithUsage<CharacterBible>>;
  /** Custom Theme Builder: draft a full original theme config from a description. */
  draftTheme(req: ThemeDraftRequest): Promise<WithUsage<ThemeConfig>>;
  /** Story maker: three different ideas. */
  suggestStories(req: StoryIdeasRequest): Promise<WithUsage<{ cards: StoryCard[] }>>;
  /** Story maker: the outline of a card, or the same outline with only what the note asks for changed. */
  planStory(req: StoryPlanRequest): Promise<WithUsage<PlannedStory>>;
}
