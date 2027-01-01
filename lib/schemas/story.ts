import { z } from "zod";

/**
 * Forgiving text for notes and descriptions (editor notes, scene details,
 * story-spine fields): an over-long answer is trimmed at a word boundary
 * instead of failing the whole step. Printed text (page words, title,
 * dedication, blurb) stays strict, because there length really matters.
 */
export function note(max: number, min = 0) {
  const base = min > 0 ? z.string().min(min) : z.string();
  return base.transform((s) => {
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 3);
    const space = cut.lastIndexOf(" ");
    return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}...`;
  });
}

/**
 * A short phrase that reads after a name (a spot, a state's value): an over-long one is cut at its
 * last comma or semicolon, so it stays a whole phrase ("in the middle of the bend, filling nearly all
 * of it"), or else at a word with any dangling little word dropped, never "a strip of dirt on the".
 */
export function phrase(max: number, min = 0) {
  const base = min > 0 ? z.string().min(min) : z.string();
  return base.transform((s) => {
    if (s.length <= max) return s;
    const cut = s.slice(0, max);
    const clause = Math.max(cut.lastIndexOf(", "), cut.lastIndexOf("; "));
    if (clause >= max * 0.4) return cut.slice(0, clause).trimEnd();
    let words = cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).trimEnd();
    for (let guard = 0; guard < 4; guard++) {
      const shorter = words.replace(/[\s,;:]+(a|an|the|of|on|in|at|to|by|with|and|or|but|from|for|into|onto|beside|near|its|their|his|her)$/i, "");
      if (shorter === words) break;
      words = shorter;
    }
    return words.replace(/[\s,;:-]+$/, "");
  });
}

/** A list where extra items beyond `max` are dropped instead of failing. */
export function list<T extends z.ZodType>(item: T, max: number) {
  return z.array(item).transform((a) => a.slice(0, max));
}

/** Layouts a story page may use. Front/back matter layouts are fixed by page kind. */
export const STORY_LAYOUTS = ["fullBleed", "imageTop", "spread", "textSpot"] as const;
export const StoryLayoutSchema = z.enum(STORY_LAYOUTS);
export type StoryLayout = z.infer<typeof StoryLayoutSchema>;

export const ALL_LAYOUTS = [...STORY_LAYOUTS, "title", "dedication", "belongsTo", "theEnd", "endpaper", "drawYourOwn", "ourStory"] as const;
export type Layout = (typeof ALL_LAYOUTS)[number];

/** Where the layout places text. The illustration must leave clean space there. */
export const TEXT_ZONES = ["top", "bottom", "left", "right"] as const;
export const TextZoneSchema = z.enum(TEXT_ZONES);
export type TextZone = z.infer<typeof TextZoneSchema>;

/** One page's plan, worked out in code when the plans are saved (lib/books/state.ts planPages). */
export const PagePlanSchema = z.object({
  /** One line per subject in the picture, e.g. "Theo: on the trail left of the round rock, facing right; rides his small green bike." */
  lines: list(note(800), 16).default([]),
  /** Subjects that are not in this picture at all, e.g. "the small grey bird (flew off)". */
  away: list(note(300), 6).default([]),
  /** What changed since the page before, e.g. "Theo moved right, from ... to ...". */
  changed: list(note(600), 8).default([]),
});
export type PagePlan = z.infer<typeof PagePlanSchema>;

export const SceneSchema = z.object({
  action: note(400, 3),
  characters: list(note(60, 1), 16),
  setting: note(240, 3),
  mood: note(80, 2),
  framing: note(80, 2),
  /** Concrete things the words on this page say that the picture must show (e.g. "the Mayor upside down, balancing on his teapot hat"). */
  mustShow: list(note(200, 2), 6).default([]),
  /** World state that must be visible on this page (e.g. "the whole town is upside down"). */
  continuity: note(300).default(""),
  /** The id of the book's set place this happens in (SetSheet.places), or "" for a spot seen once. Older scenes have none. */
  place: z.string().max(40).default(""),
  /** This page's continuity plan, worked out in code when the plans were saved (lib/books/state.ts). Older scenes have none. */
  plan: PagePlanSchema.optional(),
});
/**
 * A scene. place and plan are optional here so scenes written before them (and hand-made ones) still
 * type-check; place reads as "" and a missing plan means today's pictures.
 */
export type Scene = Omit<z.infer<typeof SceneSchema>, "place" | "plan"> & { place?: string; plan?: PagePlan };

/** A spot in a place where the words put someone, in picture words from the place's viewpoint (left or right of what). */
export const SetSpotSchema = z.object({ id: note(40, 1), at: phrase(200, 3) });

/** One place where two or more pages happen (or an indoor place), with its fixed look from one viewpoint. */
export const SetPlaceSchema = z.object({
  id: note(40, 1),
  name: note(60, 2),
  indoor: z.boolean().default(false),
  /** As long as a shipped picture's own words (FixedPictureSchema look). */
  layout: note(900, 10),
  /** Left to right in the place's viewpoint. Older places have none. */
  spots: list(SetSpotSchema, 6).default([]),
});

/** The kinds of state the continuity plan tracks (lib/books/state.ts). */
export const STATE_ASPECTS = ["where", "moves", "holds", "wears", "state", "count", "sky"] as const;
export type StateAspect = (typeof STATE_ASPECTS)[number];
/** Which way someone faces and heads in a place seen from the side ("" when it does not matter). */
export const FACINGS = ["", "right", "left"] as const;
export type Facing = (typeof FACINGS)[number];

/** One value of a state, from the page whose words cause it until the next step. */
export const StateStepSchema = z.object({
  page: z.number().int().min(1),
  /** where only: a spot id, a place id, "away" (not in the picture) or "" (somewhere seen once, said in value). */
  spot: z.string().max(40).default(""),
  /** where only: the way they face and head; "" when it does not matter. */
  facing: z.enum(FACINGS).default(""),
  /** A short phrase that reads after the subject's name. For where: only extra position or lasting company, or "". */
  value: phrase(240),
  /** A few words copied from this page's words that cause it (a thinking aid; never used to drop a step). */
  because: note(120).default(""),
});
export type StateStep = z.infer<typeof StateStepSchema>;

/** At most this many tracks and steps per track are kept (lib/books/state.ts logs whenever any are cut). */
export const MAX_STATE_TRACKS = 32;
export const MAX_STATE_STEPS = 30;

/** One subject's one kind of state across the book. Steps in page order; the first is how it starts. */
export const StateTrackSchema = z.object({ subject: note(60, 1), aspect: z.enum(STATE_ASPECTS), steps: list(StateStepSchema, MAX_STATE_STEPS) });
export type StateTrack = z.infer<typeof StateTrackSchema>;
/** A track as the art director returned it, before lib/books/state.ts cuts it (so a cut can be logged). */
export const RawStateTrackSchema = StateTrackSchema.extend({ steps: z.array(StateStepSchema) });

/** An object the story's problem depends on: its fixed look, where it sits and the pages it is there. untilPage 0 = it stays. */
export const SetPropSchema = z.object({
  name: note(60, 2),
  look: note(400, 5),
  place: z.string().max(40).default(""),
  fromPage: z.number().int().min(1).default(1),
  untilPage: z.number().int().min(0).default(0),
});
/**
 * The book's set, written by the art director: how the land looks on every page, the places pages
 * share, the props the problem depends on, and the one place drawn once with nobody in it (platePlace).
 */
export const SetSheetSchema = z.object({
  world: note(500, 10),
  /** The planner's own 4 at most, and the ones that ship with the story (lib/books/fixedPictures.ts). */
  places: list(SetPlaceSchema, 10).default([]),
  props: list(SetPropSchema, 4).default([]),
  platePlace: z.string().max(40).default(""),
  /** The book's continuity plan (lib/books/state.ts). Older sets have none. */
  states: list(StateTrackSchema, MAX_STATE_TRACKS).default([]),
});
/** The set as the art director returned it: every state track and step kept, so lib/books/state.ts can log what it cuts. */
export const RawSetSheetSchema = SetSheetSchema.extend({ places: list(SetPlaceSchema, 4).default([]), states: z.array(RawStateTrackSchema).default([]) });
export type SetPlace = z.infer<typeof SetPlaceSchema>;
export type SetSpot = z.infer<typeof SetSpotSchema>;
export type SetProp = z.infer<typeof SetPropSchema>;
export type SetSheet = z.infer<typeof SetSheetSchema>;

export const OutlineBeatSchema = z.object({
  pageNumber: z.number().int().min(1),
  beat: note(80, 2),
  summary: note(400, 5),
  /** How this page follows from the previous one ("because...", "but...", "so..."). */
  causeFromPrevious: note(300).default(""),
  characters: list(note(60, 1), 16),
  /** What the world looks like on this page (carried into the picture). */
  visualState: note(300).default(""),
});

export const SetupPayoffSchema = z.object({
  item: note(120, 2),
  // Left out once the pages were planned again and it can't be told where it went (lib/books/setup.ts).
  setUpOnPage: z.number().int().min(1).optional(),
  paysOffOnPage: z.number().int().min(1).optional(),
});

export const ContinuityFactSchema = z.object({
  fact: note(240, 3),
  fromPage: z.number().int().min(1).optional(),
  toPage: z.number().int().min(1).optional(),
});

/**
 * How one recurring character looks for the WHOLE book. Shared by the writer,
 * editor, illustrator and picture check so a fox stays the same fox and nobody
 * gains or loses glasses, hats or outfits between pages.
 */
export const CharacterGuideSchema = z.object({
  name: note(60, 1),
  /** Exactly what kind of being: "a five-year-old boy", "a small red fox", "a round silver robot". */
  species: note(120, 2),
  /** Fixed appearance: size, colors, clothes, accessories (and what they do NOT wear, e.g. "no glasses"). */
  look: note(300, 3),
});
export type CharacterGuide = z.infer<typeof CharacterGuideSchema>;

/**
 * How the story begins, planned by the setup agent after the spine: the hero's
 * everyday world, what they want, the "One day..." event that disrupts it, why
 * it matters to them, and the moment they decide to act. Pages 1 to
 * journeyStartsOnPage - 1 tell this; the adventure starts on journeyStartsOnPage.
 */
export const StorySetupSchema = z.object({
  /** Who the hero is and their everyday world before anything goes wrong (place, routine, people). */
  homeWorld: note(500, 10),
  /** What the hero loves or wants, shown in the opening so the problem means something. */
  heroWant: note(300, 5),
  /** What the hero will grow in or learn (empty when there's nothing to grow). */
  innerNeed: note(300).default(""),
  /** The "One day..." event that disrupts the everyday world, and what caused it. */
  incitingIncident: note(400, 10),
  /** Why this matters to THIS hero: what they'd lose, who is counting on them. */
  whyItMatters: note(400, 10),
  /** Why the hero (not a grown-up) has to go, and why the easy fix won't work. */
  whyTheHero: note(400, 10),
  /** The moment the hero chooses to act, in their own words or actions. */
  decision: note(300, 5),
  /** The first page of the adventure itself. */
  journeyStartsOnPage: z.number().int().min(2),
  /** Details shown in the opening that matter later (an object, a skill, a promise). */
  plants: list(note(200, 3), 5).default([]),
  /** The opening pages, 1 to journeyStartsOnPage - 1. */
  openingPages: z.array(OutlineBeatSchema).min(1).max(10),
  /**
   * Every page of the story, re-planned so the opening and the adventure fit
   * together (nothing stitched). Older plans have only openingPages.
   */
  pages: z.array(OutlineBeatSchema).max(30).optional(),
});
export type StorySetup = z.infer<typeof StorySetupSchema>;

/**
 * The story spine: decided before any page is written so the story has a
 * cause-and-effect arc. New fields default so books made before this still parse.
 */
export const OutlineSchema = z.object({
  title: z.string().min(2).max(80),
  premise: note(300, 10),
  /** How this world works, stated so readers can follow (e.g. "the bell only rings when everyone laughs together"). */
  worldRule: note(400).default(""),
  /** What is wrong and WHY, in kid logic. */
  problem: note(400).default(""),
  /** What the hero wants. */
  goal: note(300).default(""),
  /** Attempts that fail for a clear reason before the one that works. */
  attempts: list(z.object({ attempt: note(300, 3), whyItFails: note(300, 3) }), 4).default([]),
  turningPoint: note(400).default(""),
  resolution: note(400).default(""),
  /**
   * The whole story in five to seven very short sentences a five-year-old could
   * say back ("Theo wants... But... because... He tries... So..."). The writer
   * must show each one on a page, and the blind reader's retelling is checked against it.
   */
  kidSummary: list(note(200, 3), 8).default([]),
  /** How the lesson is shown through what happens (empty when there is no lesson). */
  lessonShown: note(300).default(""),
  setups: list(SetupPayoffSchema, 8).default([]),
  continuity: list(ContinuityFactSchema, 10).default([]),
  /** Every recurring character's species and fixed look, kept identical on every page. */
  characters: list(CharacterGuideSchema, 16).default([]),
  endingEcho: note(300).default(""),
  pages: z.array(OutlineBeatSchema).min(4).max(30),
  /** How the story begins (added by the setup agent; books made before it have none). */
  setup: StorySetupSchema.optional(),
});
export type Outline = z.infer<typeof OutlineSchema>;

export const StoryPageSchema = z.object({
  pageNumber: z.number().int().min(1),
  text: z.string().min(1).max(900),
  scene: SceneSchema,
  layout: StoryLayoutSchema,
  textZone: TextZoneSchema,
});
export type StoryPage = Omit<z.infer<typeof StoryPageSchema>, "scene"> & { scene: Scene };

export const EditorIssueSchema = z.object({
  page: z.number().int().min(0),
  problem: note(400, 3),
  fix: note(400, 3),
  /** "major": confusing, contradictory or broken (worth a second editor pass). "minor": wording and rhythm polish. */
  severity: z.enum(["major", "minor"]).default("major"),
});
export type EditorIssue = z.infer<typeof EditorIssueSchema>;

export const EditorReportSchema = z.object({
  /** "pass" when the story already works as a whole. */
  verdict: z.enum(["pass", "revise"]),
  /** One or two sentences on how the story reads as a whole. */
  overall: note(600),
  issues: list(EditorIssueSchema, 12),
  /**
   * 0 to 1: how well a reader who never saw the plan retold the story (1 = every
   * part of the kid summary came through). Older reports have none.
   */
  retellingMatch: z.number().min(0).max(1).optional(),
  /** What the blind reader understood, in their words (saved for the scorecard and story lab). */
  retelling: z.string().max(2000).optional(),
  /** Which draft this report is about: "draft", "rewrite" or "verse". */
  round: z.string().max(20).optional(),
});

/**
 * A reader who never saw the plan retells the story from the words alone, like
 * a five-year-old after hearing it read aloud. Gaps between this and the plan
 * are plot holes.
 */
export const BlindReadSchema = z.object({
  whatTheHeroWanted: note(300),
  whatWentWrong: note(300),
  whyItWentWrong: note(300),
  tries: list(z.object({ what: note(200, 2), whyItFailed: note(200) }), 4),
  howItWasSolved: note(300),
  howItEnded: note(300),
  /** Places a listener would be lost: "Why did Pip run away?", with the page. */
  confusing: list(z.object({ page: z.number().int().min(0), question: note(240, 3) }), 10),
});
export type BlindRead = z.infer<typeof BlindReadSchema>;
export type EditorReport = z.infer<typeof EditorReportSchema>;

export const StoryPagesResultSchema = z.object({
  pages: z.array(StoryPageSchema).min(4).max(30),
  dedication: z.string().min(2).max(300),
  backCoverBlurb: z.string().min(10).max(500),
  coverScene: SceneSchema,
  /** The whole story in a short paragraph, given to the illustrator for every page. */
  storySummary: note(1200).default(""),
  /** What the editor pass found (kept for Story Lab and debugging). */
  editorNotes: list(EditorReportSchema, 4).default([]),
  /** What may still be wrong with the finished words, for an admin (Book.outline.wordsNote). */
  wordsNote: z.array(z.string()).optional(),
  /** The book's set (world, places, props, set picture place), made with the picture plans. */
  set: SetSheetSchema.optional(),
});
export type StoryPagesResult = Omit<z.infer<typeof StoryPagesResultSchema>, "pages" | "coverScene"> & { pages: StoryPage[]; coverScene: Scene };

export type BibleKey = "hair" | "eyes" | "skinTone" | "faceShape" | "glasses" | "freckles" | "signatureOutfit" | "otherDetails";

/**
 * How long each character detail may be: the cut point for what the AI writes, and the limit on what
 * a parent types on the character page (lib/characters/bibleFields.ts), so the form never takes more
 * than is kept.
 */
export const BIBLE_LIMITS: Record<BibleKey, number> = {
  hair: 200,
  eyes: 100,
  skinTone: 100,
  faceShape: 120,
  glasses: 100,
  freckles: 120,
  signatureOutfit: 240,
  otherDetails: 300,
};

export const CharacterBibleSchema = z.object({
  hair: note(BIBLE_LIMITS.hair, 2),
  eyes: note(BIBLE_LIMITS.eyes, 2),
  skinTone: note(BIBLE_LIMITS.skinTone, 2),
  faceShape: note(BIBLE_LIMITS.faceShape, 2),
  glasses: note(BIBLE_LIMITS.glasses),
  freckles: note(BIBLE_LIMITS.freckles),
  signatureOutfit: note(BIBLE_LIMITS.signatureOutfit, 2),
  otherDetails: note(BIBLE_LIMITS.otherDetails).default(""),
});
export type CharacterBible = z.infer<typeof CharacterBibleSchema>;

/**
 * A pet's bible uses the same fields (so nothing else changes), each meaning an animal's trait:
 * hair is the coat, skinTone the nose, faceShape the head and ears, freckles the markings and
 * signatureOutfit the collar. glasses is always "none", so it has no label.
 */
export const PET_BIBLE_LABELS: Record<Exclude<keyof CharacterBible, "glasses">, { label: string; hint: string }> = {
  hair: { label: "Coat", hint: "colors, length and texture" },
  eyes: { label: "Eyes", hint: "color" },
  skinTone: { label: "Nose", hint: "color" },
  faceShape: { label: "Head and ears", hint: "shape and muzzle" },
  freckles: { label: "Markings", hint: "and where they are, or \"none\"" },
  signatureOutfit: { label: "Collar", hint: "or \"none\"" },
  otherDetails: { label: "Other details", hint: "breed look, size and tail" },
};

/** A pet's bible in one line for the artist, e.g. "coat: short golden fur; eyes: brown; nose: black; ...". */
export function petBibleText(b: CharacterBible): string {
  return [
    `coat: ${b.hair}`,
    `eyes: ${b.eyes}`,
    `nose: ${b.skinTone}`,
    `head and ears: ${b.faceShape}`,
    `markings: ${b.freckles || "none"}`,
    `collar: ${b.signatureOutfit || "none"}`,
    b.otherDetails,
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * Checks a set of generated pages against the requested story length.
 * Returns plain-English problems (empty when valid). Used to trigger a retry.
 */
export function validateStoryPages(pages: StoryPage[], expected: number): string[] {
  const problems: string[] = [];
  if (pages.length !== expected) problems.push(`Expected exactly ${expected} pages but got ${pages.length}.`);
  const numbers = pages.map((p) => p.pageNumber).sort((a, b) => a - b);
  numbers.forEach((n, i) => {
    if (n !== i + 1) problems.push(`Page numbers must run 1..${expected} in order without gaps (found ${n} at position ${i + 1}).`);
  });
  const spreads = pages.filter((p) => p.layout === "spread").length;
  if (spreads > 2) problems.push(`At most 2 pages may use the "spread" layout (found ${spreads}).`);
  return [...new Set(problems)].slice(0, 5);
}
