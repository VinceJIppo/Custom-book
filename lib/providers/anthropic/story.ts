import { z } from "zod";
import { continuityProblems, petSpeechProblems } from "../../books/continuity";
import { heroIsPet, heroSpecies } from "../../schemas/child";
import type { ArtDirection, ArtInputPage, CheckedDraft, DraftCheckpoint, ManuscriptOptions, ManuscriptResult, PageSurroundings, PlannedStory, StoryContext, StoryIdeasRequest, StoryPlanRequest, StoryProvider, StoryScore, ThemeDraftRequest } from "../story/types";
import type { StoryCard } from "../../schemas/storyMaker";
import {
  cannotChange,
  cardsOf,
  changeNotes,
  changeOf,
  changeProblems,
  ChangeAnswerSchema,
  ideaNotes,
  ideaProblems,
  IdeasAnswerSchema,
  IdeasWireSchema,
  OUT_OF_REACH,
  OutlineAnswerSchema,
  outlineNotes,
  outlineOf,
  outlineProblems,
  outOfReach,
} from "../../books/storyMerge";
import { OUTLINE_SYSTEM_PROMPT, STORY_IDEAS_SYSTEM_PROMPT, storyChangePrompt, storyIdeasPrompt, storyPlanPrompt } from "./storyMakerPrompts";
import type { Effort } from "./client";
import type { StepEffort, StoryStep } from "./effort";
import {
  CharacterBibleSchema,
  EditorReportSchema,
  OutlineSchema,
  SceneSchema,
  BlindReadSchema,
  StorySetupSchema,
  type StorySetup,
  StoryLayoutSchema,
  RawSetSheetSchema,
  RawStateTrackSchema,
  STATE_ASPECTS,
  FACINGS,
  TextZoneSchema,
  list,
  validateStoryPages,
  type CharacterBible,
  type EditorReport,
  type Outline,
  type Scene,
  type SetSheet,
  type StoryPage,
  type StoryPagesResult,
} from "../../schemas/story";
import { note, phrase } from "../../schemas/story";
import { OPENING_LAYOUTS, OPENING_PAGES, OpeningSchema, type Opening } from "../../schemas/opening";
import { isOpeningPage, keepPlan, keepSetup, keepWords } from "../../books/opening";
import { cleanDashes, cleanStoryText, cleanTitle, proseProblems, tooLongAfterEdit, verseProblems, verseShape } from "../../schemas/storyText";
import { ART_STYLES, STORY_BEAT_MAX, ThemeConfigSchema, VIGNETTE_STYLES, babyGrows, babyRides, type ThemeConfig } from "../../schemas/theme";
import type { ProfileSubject } from "../../schemas/child";
import { addCost, afterPaid, costOf, PermanentProviderError, sumUsage, type ImageData, type Usage, type WithUsage } from "../types";
import { ClaudeJson, imageBlock, retryNote, type ClaudeOptions } from "./client";
import { mendSentences } from "../../books/lastRead";
import { newSteps } from "../../books/newSteps";
import { MAX_TOKENS } from "./limits";
import {
  ART_SYSTEM_PROMPT,
  DESCRIBE_CHARACTER_PROMPT,
  DESCRIBE_PET_PROMPT,
  editorSystemPrompt,
  STORY_SYSTEM_PROMPT,
  THEME_SYSTEM_PROMPT,
  SETUP_SYSTEM_PROMPT,
  setupPrompt,
  blindReaderSystemPrompt,
  chosenStarter,
  blindReadPrompt,
  retellingText,
  fullRewritePrompt,
  versifyPrompt,
  PLAN_READ_SYSTEM_PROMPT,
  artDirectionPrompt,
  planReadPrompt,
  approvedLines,
  LAST_MEND_SYSTEM_PROMPT,
  lastMendPrompt,
  lastReadPrompt,
  seamPrompt,
  seamSystemPrompt,
  whatReadSystemPrompt,
  whoReadSystemPrompt,
  planRepairPrompt,
  editorPrompt,
  manuscriptPrompt,
  openingPrompt,
  outlinePrompt,
  approvedWordsPrompt,
  revisePrompt,
  rewritePrompt,
  themePrompt,
  openingPagesFor,
  planWords,
  LOOKS_RULE,
  systemFor,
} from "./storyPrompts";
import { errorMessage, log } from "../../log";
import { findProtectedNames } from "../../safety/protectedNames";
import { setupProblems } from "../../books/setup";
import { budgetProblems, storyBudget } from "../../books/budget";
import { audienceFor } from "../../books/audience";
import { misplacedSpreads, settleLayouts } from "../../books/paginate";
import { carIsNoPlace, carProblems } from "../../books/car";
import { bindFixed, fixedPlaces } from "../../books/fixedPictures";
import { planKept } from "../../books/planKept";
import { applyPlans, placeId, planNames, stateProblems, type PlanNames } from "../../books/state";
import { approvedWords, nothingToWrite, withOpeningWords, withWritten, writtenProblems, type BookWords } from "../../books/approvedWords";
import { callThemFor, familyNameIssues, familyNameNotes, fixFamilyNames, heroCallName, parentNotes } from "../../books/familyNames";
import { ageAllowance, ageIssues, ageNote, newStatedAge, removesAge } from "../../books/ages";

/*
 * Wire schemas sent to the API as structured-output formats. They carry the
 * shape only; lengths and counts are enforced afterwards with the app schemas,
 * and a failed check triggers a retry with feedback.
 */
const WireScene = z.object({
  action: z.string(),
  characters: z.array(z.string()),
  setting: z.string(),
  mood: z.string(),
  framing: z.string(),
  mustShow: z.array(z.string()),
  continuity: z.string(),
  place: z.string(),
});
/**
 * The book's set: the land, the places pages share (with their spots, left to right), the props the
 * problem depends on, the set picture's place, and the continuity plan (states, lib/books/state.ts).
 */
const WireSet = z.object({
  world: z.string(),
  places: z.array(z.object({ id: z.string(), name: z.string(), indoor: z.boolean(), layout: z.string(), spots: z.array(z.object({ id: z.string(), at: z.string() })) })),
  props: z.array(z.object({ name: z.string(), look: z.string(), place: z.string(), fromPage: z.number().int(), untilPage: z.number().int() })),
  platePlace: z.string(),
  states: z.array(
    z.object({
      subject: z.string(),
      aspect: z.enum(STATE_ASPECTS),
      steps: z.array(z.object({ page: z.number().int(), spot: z.string(), facing: z.enum(FACINGS), value: z.string(), because: z.string() })),
    }),
  ),
});
const WireOutline = z.object({
  title: z.string(),
  premise: z.string(),
  worldRule: z.string(),
  problem: z.string(),
  goal: z.string(),
  attempts: z.array(z.object({ attempt: z.string(), whyItFails: z.string() })),
  turningPoint: z.string(),
  resolution: z.string(),
  lessonShown: z.string(),
  kidSummary: z.array(z.string()),
  setups: z.array(z.object({ item: z.string(), setUpOnPage: z.number().int(), paysOffOnPage: z.number().int() })),
  continuity: z.array(z.object({ fact: z.string(), fromPage: z.number().int(), toPage: z.number().int() })),
  characters: z.array(z.object({ name: z.string(), species: z.string(), look: z.string() })),
  endingEcho: z.string(),
  pages: z.array(
    z.object({
      pageNumber: z.number().int(),
      beat: z.string(),
      summary: z.string(),
      causeFromPrevious: z.string(),
      characters: z.array(z.string()),
      visualState: z.string(),
    }),
  ),
});
const WireBeat = z.object({
  pageNumber: z.number().int(),
  beat: z.string(),
  summary: z.string(),
  causeFromPrevious: z.string(),
  characters: z.array(z.string()),
  visualState: z.string(),
});
const WireSetup = z.object({
  homeWorld: z.string(),
  heroWant: z.string(),
  innerNeed: z.string(),
  incitingIncident: z.string(),
  whyItMatters: z.string(),
  whyTheHero: z.string(),
  decision: z.string(),
  journeyStartsOnPage: z.number().int(),
  plants: z.array(z.string()),
  openingPages: z.array(WireBeat),
  pages: z.array(WireBeat),
});
const WireBlind = z.object({
  whatTheHeroWanted: z.string(),
  whatWentWrong: z.string(),
  whyItWentWrong: z.string(),
  tries: z.array(z.object({ what: z.string(), whyItFailed: z.string() })),
  howItWasSolved: z.string(),
  howItEnded: z.string(),
  confusing: z.array(z.object({ page: z.number().int(), question: z.string() })),
});
const WireManuscript = z.object({
  pages: z.array(z.object({ pageNumber: z.number().int(), text: z.string() })),
  dedication: z.string(),
  backCoverBlurb: z.string(),
});
const ManuscriptSchema = z.object({
  pages: z.array(z.object({ pageNumber: z.number().int().min(1), text: z.string().min(1).max(900) })).min(4).max(30),
  dedication: z.string().min(2).max(300),
  backCoverBlurb: z.string().min(10).max(500),
});
type Manuscript = z.infer<typeof ManuscriptSchema>;
/** A whole-story rewrite or the verse version: an empty dedication or blurb means "keep the current one". */
const RedraftSchema = ManuscriptSchema.extend({ dedication: z.string().max(300), backCoverBlurb: z.string().max(500) });
/** Only the pages a rewrite changes; empty dedication/blurb mean "keep". */
const WirePatch = z.object({
  pages: z.array(z.object({ pageNumber: z.number().int(), text: z.string() })),
  dedication: z.string(),
  backCoverBlurb: z.string(),
});
const PatchSchema = z.object({
  pages: z.array(z.object({ pageNumber: z.number().int().min(1), text: z.string().min(1).max(900) })).max(30),
  dedication: z.string().max(300),
  backCoverBlurb: z.string().max(500),
});
type Patch = z.infer<typeof PatchSchema>;
const WireWords = z.object({ words: z.array(z.object({ page: z.number().int(), sentence: z.string(), word: z.string(), means: z.string(), clear: z.boolean() })) });
const WireSentences = z.object({ sentences: z.array(z.object({ page: z.number().int(), sentence: z.string(), kind: z.enum(["fine", "explains", "stumbles", "untrue", "stray"]), why: z.string() })) });
const WireMends = z.object({ mends: z.array(z.object({ page: z.number().int(), sentence: z.string(), better: z.string(), cut: z.boolean() })) });
const WireSeams = z.object({ sentences: z.array(z.object({ page: z.number().int(), sentence: z.string(), says: z.string(), fits: z.boolean(), better: z.string(), cut: z.boolean() })) });
const WireEditor = z.object({
  verdict: z.enum(["pass", "revise"]),
  overall: z.string(),
  retellingMatch: z.number(),
  issues: z.array(z.object({ page: z.number().int(), problem: z.string(), fix: z.string(), severity: z.enum(["major", "minor"]) })),
});
/** The set comes first, so the plan (places, spots and states) is written before the scenes that follow it. */
const WireArt = z.object({
  set: WireSet,
  storySummary: z.string(),
  pages: z.array(
    z.object({
      pageNumber: z.number().int(),
      scene: WireScene,
      layout: z.enum(["fullBleed", "imageTop", "spread", "textSpot"]),
      textZone: z.enum(["top", "bottom", "left", "right"]),
    }),
  ),
  coverScene: WireScene,
  props: z.array(z.object({ name: z.string() })),
});
/** The start of a book that isn't bought yet: the plan comes first, then the words, then how they are painted. */
const WireOpening = z.object({
  plan: z.string(),
  title: z.string(),
  characters: z.array(z.object({ name: z.string(), species: z.string(), look: z.string() })),
  world: z.string(),
  places: WireSet.shape.places,
  pages: z.array(
    z.object({ pageNumber: z.number().int(), text: z.string(), summary: z.string(), scene: WireScene, layout: z.enum(OPENING_LAYOUTS), textZone: z.enum(["top", "bottom"]) }),
  ),
  promises: z.array(z.string()),
  coverScene: WireScene,
});
/** The picture plan read against the words (readPlan), and its one repair. Page 0 is the cover. */
const WirePlanRead = z.object({ pictures: z.array(z.object({ page: z.number().int(), moment: z.string(), fits: z.boolean(), problem: z.string(), fix: z.string() })) });
const PlanReadSchema = z.object({ pictures: list(z.object({ page: z.number().int().min(0), moment: note(300), fits: z.boolean(), problem: note(300), fix: note(400) }), 80) });

/** A saved picture plan to read and mend in place of making a new one. Only the story runs set it (lib/samples/storyRun.ts). */
export const savedPlan: { art: Omit<ArtDirection, "set"> & { set: SetSheet } | null } = { art: null };
const WirePlanRepair = z.object({ scenes: z.array(z.object({ page: z.number().int(), scene: WireScene })), states: WireSet.shape.states });
const PlanRepairSchema = z.object({ scenes: list(z.object({ page: z.number().int().min(0), scene: SceneSchema }), 8), states: z.array(RawStateTrackSchema).default([]) });
const ArtSchema = z.object({
  pages: z.array(z.object({ pageNumber: z.number().int().min(1), scene: SceneSchema, layout: StoryLayoutSchema, textZone: TextZoneSchema })).min(4).max(30),
  storySummary: note(1200, 20),
  coverScene: SceneSchema,
  props: z.array(z.object({ name: z.string() })).default([]),
  // Every state track and step is kept here; lib/books/state.ts cuts and logs when the plans are saved.
  set: RawSetSheetSchema.optional(),
});

type Art = z.infer<typeof ArtSchema>;

/** Page numbers must run 1..n exactly. */
function numberingProblems(pages: Array<{ pageNumber: number }>, n: number): string[] {
  if (pages.length !== n) return [`Return exactly ${n} pages (you returned ${pages.length}).`];
  const bad = pages.map((p) => p.pageNumber).sort((a, b) => a - b).some((num, i) => num !== i + 1);
  return bad ? [`Number the pages 1 to ${n} in order, without gaps.`] : [];
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pictures that show a prop or character before the words could be speaking of it. The first
 * mention is taken from the manuscript itself, not from the plan, and from its loosest form (see
 * propNamings), so a story that says "a rock" on page 3 and "the round rock" on page 14 may show
 * the rock from page 3.
 */
export function earlyPropProblems(
  pages: Array<{ pageNumber: number; scene: Scene }>,
  manuscript: Array<{ pageNumber: number; text: string }>,
  props: Array<{ name: string }>,
): string[] {
  const problems: string[] = [];
  for (const { name } of props) {
    const clean = bareName(name);
    if (clean.length < 3) continue;
    const re = new RegExp(`\\b${escapeRegExp(clean)}\\b`, "i");
    const { loose, full } = propNamings(clean, manuscript);
    const first = loose ?? full;
    if (!first) continue;
    for (const p of pages) {
      if (p.pageNumber >= first) continue;
      // "no helmet" or "without the bike" says it is not there.
      const pictured = [p.scene.action, p.scene.continuity, ...p.scene.mustShow, ...p.scene.characters]
        .join(" ")
        .replace(new RegExp(`\\b(no|without|not|never)\\s+((a|an|the|his|her|their|its|any)\\s+)?${escapeRegExp(clean)}\\b`, "gi"), "");
      if (re.test(pictured)) problems.push(`Page ${p.pageNumber}'s picture shows "${clean}", but the words only bring it in on page ${first}. Remove it from page ${p.pageNumber}'s action, mustShow, continuity and characters.`);
    }
  }
  return problems.slice(0, 10);
}

/** A place id as the app keeps it: lowercase words joined by dashes (lib/books/state.ts). */
export { placeId };

/** A prop's name as the words would use it, without a leading "a", "an" or "the". */
function bareName(name: string): string {
  return name.trim().replace(/^(a|an|the)\s+/i, "");
}

/**
 * Where the words first speak of a prop: `full` is the first page naming it in full ("round
 * rock"), `loose` the first page naming its last word ("rock", or "rocks"), which is where the
 * words could first be speaking of it. loose is never after full.
 */
function propNamings(name: string, manuscript: Array<{ pageNumber: number; text: string }>): { loose?: number; full?: number } {
  const clean = bareName(name);
  if (clean.length < 3) return {};
  const firstMatching = (re: RegExp) => manuscript.filter((p) => re.test(p.text)).map((p) => p.pageNumber).sort((a, b) => a - b)[0];
  const full = firstMatching(new RegExp(`\\b${escapeRegExp(clean)}\\b`, "i"));
  const head = clean.split(/\s+/).pop()!.replace(/[^\p{L}\p{N}'-]/gu, "");
  const loose = head.length >= 3 && head !== clean ? firstMatching(new RegExp(`\\b${escapeRegExp(head)}(s|es)?\\b`, "i")) : full;
  return { loose: loose ?? full, full };
}

/**
 * When a prop arrives: the art director's page, held between the first page whose words could be
 * speaking of it (its last word) and the first page naming it in full. Kept as planned when the
 * words never name it.
 */
export function propArrival(name: string, planned: number, manuscript: Array<{ pageNumber: number; text: string }>): number {
  const { loose, full } = propNamings(name, manuscript);
  let page = planned;
  if (full !== undefined && page > full) page = full;
  if (loose !== undefined && page < loose) page = loose;
  return page;
}

/**
 * Set problems worth one more try: a scene or the set picture naming a place that isn't listed,
 * and a set prop shown before the words bring it in. Whatever is left is cleaned up by normalizeSet.
 */
export function setProblems(
  a: { pages: Array<{ pageNumber: number; scene: Scene }>; set?: SetSheet },
  manuscript: Array<{ pageNumber: number; text: string }>,
  /** Pages whose picture is painted already: their scenes can't change. */
  kept: ReadonlySet<number> = new Set(),
): string[] {
  if (!a.set) return [];
  const ids = new Set(a.set.places.map((p) => placeId(p.id)).filter(Boolean));
  const listed = a.set.places.map((p) => p.id).join(", ") || "none";
  const unknown = (raw: string) => !!raw.trim() && !ids.has(placeId(raw));
  const problems = a.pages
    .filter((pg) => unknown(pg.scene.place ?? ""))
    .map((pg) => `Page ${pg.pageNumber}'s place "${pg.scene.place}" is not one of your places (${listed}).`)
    .slice(0, 10);
  if (unknown(a.set.platePlace)) problems.push(`The platePlace "${a.set.platePlace}" is not one of your places (${listed}).`);
  return [...problems, ...earlyPropProblems(a.pages.filter((p) => !kept.has(p.pageNumber)), manuscript, a.set.props.map((p) => ({ name: bareName(p.name) })))];
}

/**
 * Cleans up the art director's set in plain code: place ids become lowercase-with-dashes and
 * unique; a scene place that isn't listed becomes ""; a missing or indoor platePlace becomes the
 * outdoor place most scenes use (or "" when there is none); each prop's fromPage is held to the
 * words (propArrival).
 */
export function normalizeSet<A extends { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene; set?: SetSheet }>(
  art: A,
  manuscript: Array<{ pageNumber: number; text: string }>,
): A {
  const set = art.set;
  const finalIds = new Set<string>();
  const byRaw = new Map<string, string>();
  const places = (set?.places ?? []).map((p) => {
    const base = placeId(p.id) || placeId(p.name) || "place";
    let id = base;
    for (let i = 2; finalIds.has(id); i++) id = `${base.slice(0, 36)}-${i}`;
    finalIds.add(id);
    if (!byRaw.has(placeId(p.id))) byRaw.set(placeId(p.id), id);
    return { ...p, id };
  });
  const known = (raw: string | undefined) => {
    const slug = placeId(raw ?? "");
    return slug ? (byRaw.get(slug) ?? (finalIds.has(slug) ? slug : "")) : "";
  };
  const pages = art.pages.map((p) => ({ ...p, scene: { ...p.scene, place: known(p.scene.place) } }));
  const coverScene = { ...art.coverScene, place: known(art.coverScene.place) };
  if (!set) return { ...art, pages, coverScene };
  const indoor = new Set(places.filter((p) => p.indoor).map((p) => p.id));
  let platePlace = known(set.platePlace);
  if (!platePlace || indoor.has(platePlace)) {
    const uses = new Map<string, number>();
    for (const p of pages) if (p.scene.place) uses.set(p.scene.place, (uses.get(p.scene.place) ?? 0) + 1);
    let most = 0;
    platePlace = "";
    for (const pl of places) {
      const n = uses.get(pl.id) ?? 0;
      if (!pl.indoor && n > most) {
        platePlace = pl.id;
        most = n;
      }
    }
  }
  const props = set.props.map((p) => ({ ...p, place: known(p.place), fromPage: propArrival(p.name, p.fromPage, manuscript) }));
  return { ...art, pages, coverScene, set: { ...set, places, props, platePlace } };
}

/** Applies a rewrite that returns only changed pages. */
function applyPatch(m: Manuscript, patch: Patch): Manuscript {
  const changed = new Map(patch.pages.map((p) => [p.pageNumber, p.text]));
  return {
    pages: m.pages.map((p) => ({ pageNumber: p.pageNumber, text: changed.get(p.pageNumber) ?? p.text })),
    dedication: patch.dedication.trim() || m.dedication,
    backCoverBlurb: patch.backCoverBlurb.trim() || m.backCoverBlurb,
  };
}

/** The printed words tidied: no long dashes, and `fix` (the family-name net, lib/books/familyNames.ts) on every part. */
function cleanManuscript(m: Manuscript, fix: (text: string) => string): Manuscript {
  return { pages: m.pages.map((p) => ({ ...p, text: fix(cleanStoryText(p.text)) })), dedication: fix(cleanDashes(m.dedication)), backCoverBlurb: fix(cleanDashes(m.backCoverBlurb)) };
}

const WireRevision = z.object({ text: z.string() });
const WireBible = z.object({
  hair: z.string(),
  eyes: z.string(),
  skinTone: z.string(),
  faceShape: z.string(),
  glasses: z.string(),
  freckles: z.string(),
  signatureOutfit: z.string(),
  otherDetails: z.string(),
});
const WireTheme = z.object({
  id: z.string(),
  name: z.string(),
  genre: z.string(),
  ageRange: z.array(z.number().int()),
  pitch: z.string(),
  setting: z.string(),
  supportingCast: z.array(z.object({ name: z.string(), role: z.string(), look: z.string() })),
  storyBeats: z.array(z.string()),
  powerIdeas: z.string(),
  artDirection: z.object({ defaultStyle: z.enum(ART_STYLES), palette: z.array(z.string()), mood: z.string() }),
  contentRules: z.array(z.string()),
});

/**
 * A drafted theme as the app keeps it. A story beat a few words too long is cut to a whole phrase
 * here, before the draft is checked: refusing it would mean paying, and the admin waiting, for a
 * second draft. What an admin types in the editor stays strict (ThemeConfigSchema).
 */
const BEAT = phrase(STORY_BEAT_MAX);
const DraftedThemeSchema = z.preprocess((raw) => {
  const beats = (raw as { storyBeats?: unknown } | null)?.storyBeats;
  return Array.isArray(beats) ? { ...(raw as object), storyBeats: beats.map((b) => (typeof b === "string" ? BEAT.parse(b) : b)) } : raw;
}, ThemeConfigSchema);

/** Named made-up characters in a plan: everyone in the character guide who isn't the hero or one of the real people. */
export function madeUpCharacters(o: Pick<Outline, "characters">, ctx: StoryContext): string[] {
  const real = [ctx.child.firstName, ctx.child.nickname, ...(ctx.cast ?? []).flatMap((c) => [c.name, c.nickname, callThemFor(c, ctx.cast ?? [])])]
    .filter((x): x is string => !!x && !!x.trim())
    .map((x) => new RegExp(`\\b${escapeRegExp(x.trim())}\\b`, "i"));
  return o.characters.map((c) => c.name).filter((name) => !real.some((re) => re.test(name)));
}

/** A plan with more named made-up characters than the story budget allows for this age. */
export function helperProblems(o: Pick<Outline, "characters">, ctx: StoryContext): string[] {
  const allowed = storyBudget(ctx.options.length, ctx.options.readingLevel).helpers;
  const extra = madeUpCharacters(o, ctx);
  if (extra.length <= allowed) return [];
  return [
    `This plan names ${extra.length} made-up characters (${extra.join(", ")}), but the story budget allows at most ${allowed} for this age. Keep only the ${allowed === 1 ? "one" : "ones"} the solution needs and leave the others out of the story completely (no cameos), giving their jobs to the hero or a character you keep.`,
  ];
}

/**
 * The opening plan sometimes lists every page of the book in openingPages, not just the opening.
 * Its pages field already holds the whole book, so keep pages 1 to k there instead of paying for
 * a retry. Anything else wrong with the opening is still caught by setupProblems.
 */
export function trimOpeningPages(k: number) {
  return (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v;
    const o = v as { openingPages?: unknown };
    if (!Array.isArray(o.openingPages) || o.openingPages.length <= k) return v;
    const kept = o.openingPages.filter((p) => typeof (p as { pageNumber?: unknown } | null)?.pageNumber === "number" && (p as { pageNumber: number }).pageNumber <= k);
    return kept.length ? { ...o, openingPages: kept } : v;
  };
}

export class AnthropicStoryProvider implements StoryProvider {
  readonly name = "anthropic";
  private readonly claude: ClaudeJson;

  private readonly effort: Effort;
  private readonly stepEffort: StepEffort;
  private readonly finalRead: boolean;
  /** One try only, for the reads a book can do without; null when they are off. */
  private readonly planReader: ClaudeJson | null;
  private readonly lastReader: ClaudeJson | null;

  constructor(opts: ClaudeOptions & { stepEffort?: StepEffort; finalRead?: boolean; planRead?: boolean; lastRead?: boolean }) {
    this.claude = new ClaudeJson(opts);
    this.planReader = opts.planRead ? new ClaudeJson({ ...opts, maxAttempts: 1 }) : null;
    this.lastReader = opts.lastRead ? new ClaudeJson({ ...opts, maxAttempts: 1 }) : null;
    this.effort = opts.effort;
    this.stepEffort = opts.stepEffort ?? {};
    this.finalRead = opts.finalRead ?? true;
  }

  /** A step's effort: the STORY_STEP_EFFORT override when there is one, else today's level (undefined = STORY_EFFORT). */
  private effortFor(step: StoryStep, today?: Effort): Effort | undefined {
    return this.stepEffort[step] ?? today;
  }

  /** The title, cover and first pages of a book that isn't bought yet: one call, and at most one more when code finds a slip. */
  async writeOpening(ctx: StoryContext): Promise<WithUsage<Opening>> {
    const notes = parentNotes(ctx);
    const fix = (t: string) => fixFamilyNames(t, ctx, notes);
    const ageAllow = ageAllowance(ctx, { growingBaby: babyGrows(ctx) });
    const heroName = heroCallName(ctx.child);
    // Approved words are kept as they are (lib/books/approvedWords.ts), whatever comes back.
    const approved = approvedWords(ctx);
    const wordsOf = <P extends { pageNumber: number; text: string }>(pages: P[]): P[] => {
      const clean = pages.map((p) => ({ ...p, text: fix(cleanStoryText(p.text)) }));
      return approved ? withOpeningWords(approved, clean) : clean;
    };
    const res = await this.claude.generate({
      label: "opening",
      system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
      build: (p) => openingPrompt(ctx, p),
      wire: WireOpening,
      schema: OpeningSchema,
      extraCheck: (o) => numberingProblems(o.pages, OPENING_PAGES),
      softCheck: (o) => {
        const pages = wordsOf(o.pages);
        const empty = o.pages.filter((p) => !p.scene.mustShow.length).map((p) => p.pageNumber);
        return [
          ...verseProblems(pages, ctx.options.voice, ctx.options.readingLevel),
          ...(approved ? [] : proseProblems(pages, ctx.options.voice, ctx.options.readingLevel)),
          ...familyNameNotes(pages, ctx, notes),
          ...ageIssues(pages, ageAllow).map((i) => `${i.problem} ${i.fix}`),
          ...(heroIsPet(ctx.child) ? petSpeechProblems(pages, heroName, heroSpecies(ctx.child)).map((i) => `${i.problem} ${i.fix}`) : []),
          ...(empty.length ? [`List mustShow details for pages ${empty.join(", ")}.`] : []),
        ];
      },
      maxTokens: MAX_TOKENS.opening,
      effort: this.effortFor("opening", this.lightEffort),
    });
    const o = res.value;
    const pages = wordsOf([...o.pages].sort((a, b) => a.pageNumber - b.pageNumber));
    // The same tidying as a whole book's plans: place ids as one kind of word, and layouts the look can print.
    const set = normalizeSet({ pages, coverScene: o.coverScene, set: { world: o.world, places: o.places, props: [], platePlace: "", states: [] } }, pages);
    return {
      usage: res.usage,
      value: { ...o, title: cleanTitle(fixFamilyNames(o.title, ctx, notes, { title: true })), pages: settleLayouts(set.pages, ctx.options.style), coverScene: set.coverScene, places: set.set.places },
    };
  }

  async generateOutline(ctx: StoryContext): Promise<WithUsage<Outline>> {
    const n = ctx.options.length;
    const res = await this.claude.generate({
      label: "outline",
      system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
      build: (p) => outlinePrompt(ctx, p),
      // Every plan gets full thinking: a weak plan can't be fixed by later steps.
      effort: this.effortFor("outline"),
      wire: WireOutline,
      schema: OutlineSchema,
      extraCheck: (o) => {
        const problems = numberingProblems(o.pages, n);
        if (!o.worldRule.trim() || !o.problem.trim() || !o.goal.trim()) problems.push("Fill in worldRule, problem and goal: the story needs them to make sense.");
        if (o.attempts.length < 1) problems.push("Plan at least one attempt that fails for a clear reason before the solution.");
        else problems.push(...budgetProblems(o.attempts.length, n, ctx.options.readingLevel, chosenStarter(ctx)?.tries));
        const aud = audienceFor(ctx.options.readingLevel);
        if (o.kidSummary.length < aud.summaryMin) problems.push(`Write kidSummary: the whole story in ${aud.summary} ${aud.listener} could say back.`);
        const missingLinks = o.pages.filter((pg) => pg.pageNumber > 1 && !pg.causeFromPrevious.trim()).map((pg) => pg.pageNumber);
        if (missingLinks.length) problems.push(`Give causeFromPrevious for pages ${missingLinks.join(", ")}: how each follows from the page before.`);
        const badSetups = o.setups.filter((x) => (x.setUpOnPage ?? 0) > (x.paysOffOnPage ?? Infinity)).map((x) => x.item);
        if (badSetups.length) problems.push(`Set these up before they pay off: ${badSetups.join(", ")}.`);
        return problems;
      },
      // Toddler books allow one made-up character: a crowded plan gets one more try, then is accepted.
      softCheck: (o) => (ctx.options.readingLevel === "2-4" ? helperProblems(o, ctx) : []),
      maxTokens: MAX_TOKENS.outline,
    });
    // The title and premise are shown and printed, so the family-name net runs on them too (never trimming a common-word name from a title: "Dad Will Fix It").
    const notes = parentNotes(ctx);
    const outline = { ...res.value, title: cleanTitle(fixFamilyNames(res.value.title, ctx, notes, { title: true })), premise: fixFamilyNames(res.value.premise, ctx, notes) };
    return { ...res, value: keepPlan(outline, ctx.opening) };
  }

  /**
   * The setup agent: plans the opening pages (the hero's everyday world, the
   * "One day..." disruption, why it matters to them and their decision to go) so
   * the journey has a reason before the adventure starts.
   */
  async planSetup(outline: Outline, ctx: StoryContext): Promise<WithUsage<StorySetup>> {
    const n = ctx.options.length;
    const k = openingPagesFor(ctx);
    const res = await this.claude.generate({
      label: "setup",
      system: SETUP_SYSTEM_PROMPT,
      build: (p) => setupPrompt(ctx, outline, p),
      wire: WireSetup,
      schema: z.preprocess(trimOpeningPages(k), StorySetupSchema) as z.ZodType<StorySetup>,
      extraCheck: (s) => setupProblems(s, n, k),
      maxTokens: MAX_TOKENS.setup,
      effort: this.effortFor("setup"),
    });
    return { ...res, value: keepSetup(res.value, ctx.opening) };
  }

  /** Editing steps think a little less than planning and writing: same quality, much faster. */
  private get lightEffort(): Effort {
    const order: Effort[] = ["low", "medium", "high", "xhigh", "max"];
    return order.indexOf(this.effort) < order.indexOf("medium") ? this.effort : "medium";
  }

  /**
   * Writes the words in stages, like an author, an editor and a first-time listener:
   * 1. the whole manuscript, in plain prose even for rhyming books (logic first);
   * 2. a blind reader who never sees the plan retells it, then the editor compares
   *    that retelling with the plan, so gaps the editor would fill in still get caught;
   * 3. after serious problems, the WHOLE story is rewritten (no patched seams), then
   *    read blind and edited again; minor notes get a light polish;
   * 4. rhyming voices: the checked prose is turned into verse, which is read blind
   *    and edited once more;
   * 5. words changed after serious problems are read blind and edited one last time (FINAL_READ), and the
   *    best draft is kept, not the latest. What is still wrong gets one more targeted rewrite, and a note
   *    for an admin (wordsNote). Nothing here ever fails the book.
   * 6. prose is read aloud once more, and single sentences that would make a listener stop are mended (LAST_READ).
   * Progress is saved after every stage, and after every check, so a retry never pays twice.
   */
  async writeManuscript(outline: Outline, ctx: StoryContext, opts: ManuscriptOptions = {}): Promise<WithUsage<ManuscriptResult>> {
    const usages: Usage[] = [];
    try {
      return await this.writeManuscriptSteps(outline, ctx, opts, usages);
    } catch (err) {
      // A later step (or a save) that fails still owes the steps that already finished.
      throw addCost(err, usages);
    }
  }

  /** The stages of writeManuscript. `usages` collects only the calls that returned. */
  private async writeManuscriptSteps(outline: Outline, ctx: StoryContext, opts: ManuscriptOptions, usages: Usage[]): Promise<WithUsage<ManuscriptResult>> {
    const n = ctx.options.length;
    // "Mom Jess" becomes "Mom" in every printed word, unless the parent's own notes use it.
    const notes = parentNotes(ctx);
    const fix = (t: string) => fixFamilyNames(t, ctx, notes);
    // Nobody's age in years in the words (lib/books/ages.ts), unless the parent's own notes ask for one.
    const ageAllow = ageAllowance(ctx, { growingBaby: babyGrows(ctx) });
    // Pages the family saw before buying the book are finished (lib/books/opening.ts): put back after every
    // stage, and nothing is asked of them.
    const tidy = (m: Manuscript): Manuscript => {
      const clean = cleanManuscript(m, fix);
      return { ...clean, pages: keepWords(clean.pages, ctx.opening) };
    };
    const open = <P extends { pageNumber: number }>(pages: P[]) => pages.filter((p) => !isOpeningPage(ctx.opening, p.pageNumber));
    const agesIn = (m: Pick<Manuscript, "pages" | "backCoverBlurb">) => ageIssues([...open(m.pages), { pageNumber: 0, text: m.backCoverBlurb, label: "The back cover" }], ageAllow);
    const run = async <T>(r: Promise<WithUsage<T>>) => {
      const out = await r;
      usages.push(out.usage);
      return out.value;
    };
    // Rhyming books are written and checked as prose, then put into verse.
    const inVerse = !!verseShape(ctx.options.voice, ctx.options.readingLevel);
    const proseCtx: StoryContext = inVerse ? { ...ctx, forVerse: ctx.options.voice, options: { ...ctx.options, voice: "classic" } } : ctx;
    // Page-shape checks: verse line limits, and the word cap for a page of prose (not prose on its way to verse).
    const verse = (pages: Array<{ pageNumber: number; text: string }>, c: StoryContext) => [
      ...verseProblems(open(pages), c.options.voice, c.options.readingLevel),
      ...(c.forVerse ? [] : proseProblems(open(pages), c.options.voice, c.options.readingLevel)),
    ];
    const resume = opts.resume && opts.resume.pages.length === n ? opts.resume : null;
    // A story whose words are approved as they are is never written, read blind or edited: only a family's own dreams and requests are.
    const approved = approvedWords(ctx);
    if (approved) return this.keepApprovedWords(approved, ctx, resume, opts, usages, fix, (m) => agesIn(m).map((i) => `${i.problem} ${i.fix}`));
    let manuscript: Manuscript = resume ? { pages: keepWords(resume.pages, ctx.opening), dedication: resume.dedication, backCoverBlurb: resume.backCoverBlurb } : (null as unknown as Manuscript);
    const editorNotes: EditorReport[] = resume ? [...resume.editorNotes] : [];
    // Every draft an editor has judged, so the best one can be kept (its report has the same round).
    const finalRead = this.finalRead && newSteps(ctx.theme);
    const drafts: CheckedDraft[] = finalRead && resume?.drafts ? [...resume.drafts] : [];
    let wordsNote: string[] = resume?.wordsNote ?? [];
    // Older checkpoints: "reviewed" was the old name for after the first rewrite.
    let stage: DraftCheckpoint["stage"] = resume?.stage === "reviewed" ? "rewritten" : (resume?.stage ?? "written");
    const save = async (at: DraftCheckpoint["stage"]) => opts.save?.({ stage: at, ...manuscript, editorNotes, ...(drafts.length ? { drafts } : {}), ...(wordsNote.length ? { wordsNote } : {}) });
    const numbering = (m: Manuscript) => numberingProblems(m.pages, n);

    if (!resume) {
      await opts.onStage?.("writing");
      manuscript = tidy(
        await run(
          this.claude.generate({
            label: "manuscript",
            system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
            build: (p) => [manuscriptPrompt(proseCtx, outline, p), inVerse ? "Write it in clear, warm storytelling prose (no rhyme): it will be put into verse once the story is checked." : ""].filter(Boolean).join("\n"),
            wire: WireManuscript,
            schema: ManuscriptSchema,
            extraCheck: numbering,
            softCheck: (m) => verse(m.pages, proseCtx),
            maxTokens: MAX_TOKENS.manuscript,
            effort: this.effortFor("manuscript"),
          }),
        ),
      );
      await save("written");
    }

    const heroName = heroCallName(ctx.child);
    // Plain-code continuity slips (new glasses mid-adventure, a fox called a puppy) always count as major.
    // A parent called by first name in the telling is a minor issue: it only ever costs a polish.
    // So do words the story's page plan can't do without (lib/books/planKept.ts).
    const mustSay = planWords(ctx);
    const planSlips = (m: Manuscript) => planKept(mustSay, m.pages, ctx.opening?.pages.length);
    const slipsIn = (m: Manuscript): EditorReport["issues"] => {
      // A pet star talking in words is a slip too (the story's own rules say it never does).
      const petTalk = heroIsPet(ctx.child) ? petSpeechProblems(m.pages, heroName, heroSpecies(ctx.child)) : [];
      const settled = (x: { page: number }) => isOpeningPage(ctx.opening, x.page);
      return [...planSlips(m), ...[...continuityProblems(m.pages, outline, heroName, ctx.appearance?.hero), ...petTalk].filter((x) => !settled(x)).map((x) => ({ ...x, severity: "major" as const }))];
    };
    const withSlips = (r: EditorReport): EditorReport => {
      const slips = slipsIn(manuscript);
      const names = familyNameIssues(open(manuscript.pages), ctx, notes);
      // A stated age ("Lucy, who was three") is a minor issue too: only ever a polish. It comes after the
      // editor's own notes, so a book that says ages on many pages never pushes them out.
      const ages = agesIn(manuscript);
      const all = [...slips, ...names];
      return all.length || ages.length ? { ...r, verdict: "revise", issues: [...all, ...r.issues, ...ages].slice(0, 12) } : r;
    };
    /** A first-time listener retells it, then the editor compares that with the plan. Not asked again when an earlier try of this job paid for it. */
    const read = async (c: StoryContext, round: string): Promise<EditorReport> => {
      const paid = editorNotes.find((r) => r.round === round);
      if (paid) return paid;
      const blind = await run(
        this.claude.generate({
          label: "blind reader",
          system: blindReaderSystemPrompt(c.options.readingLevel),
          build: () => blindReadPrompt(c, manuscript.pages),
          wire: WireBlind,
          schema: BlindReadSchema,
          maxTokens: MAX_TOKENS.blindReader,
          effort: this.effortFor("blind", this.lightEffort),
        }),
      );
      const report = await run(
        this.claude.generate({
          label: "editor",
          system: editorSystemPrompt(c.options.readingLevel, c.theme),
          build: () => editorPrompt(c, outline, manuscript.pages, blind),
          wire: WireEditor,
          schema: EditorReportSchema,
          maxTokens: MAX_TOKENS.editor,
          effort: this.effortFor("editor", this.lightEffort),
        }),
      );
      const full = withSlips({ ...report, issues: report.issues.filter((i) => !isOpeningPage(ctx.opening, i.page)), retelling: retellingText(blind).slice(0, 2000), round });
      editorNotes.push(full);
      if (finalRead) drafts.push({ round, ...manuscript });
      return full;
    };
    const check = async (c: StoryContext, round: string): Promise<EditorReport> => {
      const report = await read(c, round);
      await save(stage);
      return report;
    };
    const patch = async (report: EditorReport, mode: "rewrite" | "polish", c: StoryContext, effort?: Effort) => {
      const p = await run(
        this.claude.generate({
          label: mode,
          system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
          build: (problems) => rewritePrompt(c, outline, manuscript.pages, report.issues, problems, mode),
          wire: WirePatch,
          schema: PatchSchema,
          extraCheck: (x) => {
            const bad = x.pages.filter((pg) => pg.pageNumber < 1 || pg.pageNumber > n).map((pg) => pg.pageNumber);
            return bad.length ? [`Only pages 1 to ${n} exist (you returned ${bad.join(", ")}).`] : [];
          },
          // A name the net will remove anyway costs no retry: only what is left after it counts.
          softCheck: (x) => {
            const patched = applyPatch(manuscript, x);
            const pages = patched.pages;
            return [...verse(pages, c), ...familyNameNotes(open(pages).map((pg) => ({ ...pg, text: fix(pg.text) })), ctx, notes), ...agesIn(patched).map((i) => `${i.problem} ${i.fix}`)];
          },
          maxTokens: MAX_TOKENS.patch,
          effort: this.effortFor(mode, effort ?? (mode === "polish" ? this.lightEffort : undefined)),
        }),
      );
      manuscript = tidy(applyPatch(manuscript, p));
    };
    /** After serious problems the whole story is written again, so fixes flow from page to page. */
    const rewriteAll = async (report: EditorReport, c: StoryContext) => {
      const m = await run(
        this.claude.generate({
          label: "full rewrite",
          system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
          build: (problems) => fullRewritePrompt(c, outline, manuscript.pages, report.issues, problems),
          wire: WireManuscript,
          schema: RedraftSchema,
          extraCheck: numbering,
          softCheck: (x) => verse(x.pages, c),
          maxTokens: MAX_TOKENS.fullRewrite,
          effort: this.effortFor("fullRewrite"),
        }),
      );
      manuscript = tidy({ pages: m.pages, dedication: m.dedication || manuscript.dedication, backCoverBlurb: m.backCoverBlurb || manuscript.backCoverBlurb });
    };
    const needsWork = (r: EditorReport) => r.verdict === "revise" && r.issues.length > 0;
    const serious = (r: EditorReport) => (r.verdict === "revise" ? r.issues.filter((i) => i.severity !== "minor") : []);
    const hasMajor = (r: EditorReport) => serious(r).length > 0;

    /** The best of these judged drafts: fewest serious problems, then the best retelling, then fewest problems. A later draft wins a tie. */
    const bestOf = (rounds: string[]): { draft: CheckedDraft; report: EditorReport } | null => {
      const judged = drafts.flatMap((draft) => {
        const report = rounds.includes(draft.round) ? editorNotes.find((r) => r.round === draft.round) : undefined;
        return report ? [{ draft, report }] : [];
      });
      const order = (a: EditorReport, b: EditorReport) => serious(a).length - serious(b).length || (b.retellingMatch ?? 0) - (a.retellingMatch ?? 0) || a.issues.length - b.issues.length;
      return judged.reverse().sort((a, b) => order(a.report, b.report))[0] ?? null;
    };
    const noteOf = (i: EditorReport["issues"][number]) => (new RegExp(`^(By )?page ${i.page}\\b`, "i").test(i.problem) ? i.problem : `${i.page ? `Page ${i.page}` : "Whole story"}: ${i.problem}`);
    const wordsOf = ({ pages, dedication, backCoverBlurb }: Manuscript): Manuscript => ({ pages, dedication, backCoverBlurb });
    /** An extra step the book can do without: when it fails, the words stay as they are, and what it cost still counts. */
    const extra = async <T>(what: string, step: () => Promise<T>): Promise<T | null> => {
      try {
        return await step();
      } catch (err) {
        const cost = costOf(err);
        if (cost) usages.push(cost);
        log.warn(`${what} failed, so the words stay as they were`, { err: errorMessage(err) });
        return null;
      }
    };
    /**
     * A patch after serious problems was never read by anyone, so the words are read once more, the best draft
     * is kept, and what is still wrong in it gets one targeted rewrite, held to the free checks only. Everything
     * this goes by is in the saved reports, so a retry (and a draft saved before this step existed) knows where
     * it was.
     */
    const finish = async (c: StoryContext, rounds: string[]) => {
      const last = editorNotes.filter((r) => rounds.includes(r.round ?? "")).at(-1);
      // The report the last patch answered, and the words it was about.
      const judged = bestOf(rounds) ?? (last ? { draft: null, report: last } : null);
      if (finalRead && judged && needsWork(judged.report) && (hasMajor(judged.report) || editorNotes.some((r) => r.round === "rewrite"))) {
        await opts.onStage?.("polishing");
        const again = await extra("The last reading", () => read(c, "final"));
        // Saved outside the step that may fail: a book deleted meanwhile still stops here.
        if (again) await save(stage);
        const kept = again ? (bestOf([...rounds, "final"]) ?? { draft: null, report: again }) : judged;
        if (again && kept.draft) manuscript = wordsOf(kept.draft);
        const before = manuscript;
        const slips = slipsIn(kept.draft ? wordsOf(kept.draft) : before);
        if (again && hasMajor(kept.report)) {
          await extra("The last rewrite", () => patch(kept.report, "rewrite", c, this.lightEffort));
          // Nobody reads this one: words with more slips than before are not kept.
          if (slipsIn(manuscript).length > slips.length) manuscript = before;
        }
        const text = (m: Manuscript, page: number) => m.pages.filter((p) => !page || p.pageNumber === page).map((p) => p.text).join("\n");
        wordsNote = serious(kept.report)
          // What plain code found is looked for again below.
          .filter((i) => !slips.some((x) => x.problem === i.problem))
          .map((i) => `${noteOf(i)}${again && text(before, i.page) === text(manuscript, i.page) ? "" : " (Changed since, and not read again.)"}`);
      }
      wordsNote = [...wordsNote, ...(finalRead ? slipsIn : planSlips)(manuscript).map(noteOf)];
      await save("done");
    };
    const PROSE = ["draft", "rewrite"];
    /**
     * The finished words are read aloud once more by someone who never saw the plan and only says where they stopped.
     * Then just those sentences are mended, never one the story's maker approved as it sounds. Whatever goes wrong
     * here leaves the words as they are.
     */
    const lastRead = async () => {
      if (!this.lastReader || !newSteps(ctx.theme)) return;
      await opts.onStage?.("polishing");
      const faults = (pages: Manuscript["pages"]) => {
        const m = { ...manuscript, pages };
        return slipsIn(m).length + verse(pages, proseCtx).length + familyNameIssues(open(pages), ctx, notes).length + agesIn(m).length;
      };
      const ask = <T>(label: string, system: string, content: string, wire: z.ZodType<T>, effort: Effort) =>
        extra<T>(`The ${label}`, () => run(this.lastReader!.generate({ label, system, build: () => content, wire, schema: wire, maxTokens: MAX_TOKENS.lastRead, effort: this.effortFor("lastRead", effort) })));
      const words = lastReadPrompt(ctx, manuscript.pages);
      const [who, what] = await Promise.all([
        ask("last read (who)", whoReadSystemPrompt(ctx.options.readingLevel), words, WireWords, this.lightEffort),
        ask("last read (what)", whatReadSystemPrompt(ctx.options.readingLevel), words, WireSentences, this.lightEffort),
      ]);
      const unclear = (who?.words ?? []).filter((w) => !w.clear).map((w) => ({ page: w.page, sentence: w.sentence, question: `"${w.word}" isn't clear when it is heard. It seems to mean: ${w.means}.` }));
      const rough = (what?.sentences ?? []).filter((s) => s.kind !== "fine").map((s) => ({ page: s.page, sentence: s.sentence, question: `It ${s.kind === "stray" ? "is stray" : s.kind === "untrue" ? "isn't true" : s.kind}: ${s.why}` }));
      const stops = [...rough, ...unclear]
        .filter((s, i, all) => all.findIndex((x) => x.page === s.page && x.sentence.trim() === s.sentence.trim()) === i)
        .filter((s) => !isOpeningPage(ctx.opening, s.page) && manuscript.pages.some((p) => p.pageNumber === s.page && p.text.includes(s.sentence.trim())))
        .slice(0, 14);
      if (stops.length) {
        const answer = await ask("last mend", LAST_MEND_SYSTEM_PROMPT, lastMendPrompt(ctx, outline, manuscript.pages, stops), WireMends, this.lightEffort);
        const mends = stops.flatMap((s) => {
          const m = answer?.mends.find((x) => x.page === s.page && x.sentence.trim() === s.sentence.trim());
          return m && (m.cut || m.better.trim()) ? [{ page: s.page, sentence: s.sentence, problem: s.question, better: m.cut ? "" : cleanStoryText(m.better) }] : [];
        });
        const { pages, done } = mendSentences(manuscript.pages, mends, (before, after) => faults(after) > faults(before), approvedLines(ctx));
        const before = manuscript.pages;
        manuscript = tidy({ ...manuscript, pages });
        // The mended pages are heard once more as whole pages, and only their own sentences are put right.
        const changed = manuscript.pages.filter((p) => p.text !== before.find((b) => b.pageNumber === p.pageNumber)?.text).map((p) => p.pageNumber);
        const heard = changed.length ? await ask("last look", seamSystemPrompt(ctx.options.readingLevel), seamPrompt(before, manuscript.pages, changed), WireSeams, this.lightEffort) : null;
        const seams = mendSentences(
          manuscript.pages,
          (heard?.sentences ?? []).filter((s) => !s.fits && changed.includes(s.page) && (s.cut || s.better.trim())).map((s) => ({ page: s.page, sentence: s.sentence, problem: `It no longer fits its page: ${s.says}`, better: s.cut ? "" : cleanStoryText(s.better) })),
          (b, after) => faults(after) > faults(b),
          approvedLines(ctx),
        );
        manuscript = tidy({ ...manuscript, pages: seams.pages });
        // Kept with the editor's notes, for finding causes.
        editorNotes.push({
          round: "last",
          verdict: "revise",
          overall: `The last read stopped at ${stops.length}, and ${done.length} were mended.`,
          issues: stops.map((s) => ({ page: s.page, problem: `${s.question} "${s.sentence}"`.slice(0, 400), fix: (done.find((d) => d.page === s.page && d.sentence === s.sentence)?.better ?? "Left as it was.").slice(0, 400) || "Left out.", severity: "minor" as const })).concat(seams.done.map((d) => ({ page: d.page, problem: `${d.problem} "${d.sentence}"`.slice(0, 400), fix: d.better.slice(0, 400) || "Left out.", severity: "minor" as const }))),
        });
      }
      await save("read");
    };

    if (stage === "written") {
      await opts.onStage?.("editing");
      const first = await check(proseCtx, "draft");
      if (needsWork(first) && hasMajor(first)) {
        await rewriteAll(first, proseCtx);
        stage = "rewritten";
      } else {
        if (needsWork(first)) await patch(first, "polish", proseCtx);
        stage = "polished";
      }
      await save(stage);
    }
    if (stage === "rewritten") {
      // Every rewrite is read blind and edited again.
      await opts.onStage?.("polishing");
      const second = await check(proseCtx, "rewrite");
      // A rewrite that came out worse than the draft it replaced is dropped: that draft is mended instead.
      const best = bestOf(PROSE);
      if (best) manuscript = wordsOf(best.draft);
      const base = best?.report ?? second;
      if (needsWork(base)) await patch(base, hasMajor(base) ? "rewrite" : "polish", proseCtx);
      stage = "polished";
      await save(stage);
    }
    if (stage === "polished") {
      if (!inVerse) {
        await finish(proseCtx, PROSE);
        await lastRead();
        return this.finishManuscript(ctx, manuscript, editorNotes, usages, fix, wordsNote);
      }
      await opts.onStage?.("polishing");
      const v = await run(
        this.claude.generate({
          label: "verse",
          system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
          build: (problems) => versifyPrompt(ctx, outline, manuscript.pages, problems),
          wire: WireManuscript,
          schema: RedraftSchema,
          extraCheck: numbering,
          softCheck: (x) => verse(x.pages, ctx),
          maxTokens: MAX_TOKENS.verse,
          effort: this.effortFor("verse"),
        }),
      );
      manuscript = tidy({ pages: v.pages, dedication: manuscript.dedication, backCoverBlurb: v.backCoverBlurb || manuscript.backCoverBlurb });
      stage = "versified";
      await save(stage);
    }
    if (stage === "versified") {
      // The verse is read blind too: rhyme must not have changed what happens.
      const third = await check(ctx, "verse");
      if (needsWork(third)) {
        await patch(third, hasMajor(third) ? "rewrite" : "polish", ctx);
        stage = "verseEdited";
        await save(stage);
      }
      await finish(ctx, ["verse"]);
    } else if (stage === "verseEdited") await finish(ctx, ["verse"]);
    // A retry, or words kept from before, that were written and edited but not read for the last time.
    if (stage === "done" && !inVerse) await lastRead();
    return this.finishManuscript(ctx, manuscript, editorNotes, usages, fix, wordsNote);
  }

  /**
   * A book of approved words (lib/books/approvedWords.ts): the words with the family's names in. The writer is
   * asked only for the pages that must be new, and only those pages change, whatever it sends back.
   */
  private async keepApprovedWords(all: BookWords, ctx: StoryContext, resume: DraftCheckpoint | null, opts: ManuscriptOptions, usages: Usage[], fix: (text: string) => string, ageNotes: (m: Manuscript) => string[]): Promise<WithUsage<ManuscriptResult>> {
    // The first pages the family saw before buying the book are finished, as everywhere else.
    const words: BookWords = { ...all, pages: keepWords(all.pages, ctx.opening) };
    const base: Manuscript = { pages: words.pages, dedication: words.dedication, backCoverBlurb: words.backCoverBlurb };
    let manuscript: Manuscript = resume?.stage === "done" ? { pages: resume.pages, dedication: resume.dedication, backCoverBlurb: resume.backCoverBlurb } : base;
    if (resume?.stage !== "done" && !nothingToWrite(words)) {
      await opts.onStage?.("writing");
      const tidy = (p: Patch) => p.pages.map((x) => ({ ...x, text: cleanStoryText(x.text) }));
      const withPatch = (p: Patch): Manuscript => cleanManuscript({ ...applyPatch(base, { ...p, pages: [] }), pages: keepWords(withWritten(words, tidy(p)), ctx.opening) }, fix);
      const out = await this.claude.generate({
        label: "approved words",
        system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
        build: (problems) => approvedWordsPrompt(ctx, words, problems),
        wire: WirePatch,
        schema: PatchSchema,
        extraCheck: (p) => writtenProblems(words, tidy(p)).must,
        softCheck: (p) => {
          const m = withPatch(p);
          return [...writtenProblems(words, tidy(p)).should, ...familyNameNotes(m.pages, ctx, parentNotes(ctx)), ...ageNotes(m)];
        },
        maxTokens: MAX_TOKENS.patch,
        effort: this.effortFor("manuscript"),
      });
      usages.push(out.usage);
      manuscript = withPatch(out.value);
    }
    await opts.save?.({ stage: "done", ...manuscript, editorNotes: [] });
    return this.finishManuscript(ctx, manuscript, [], usages, fix);
  }

  /**
   * Scores finished words for the story scorecard: a fresh blind read, then the
   * editor's comparison with the plan. Doesn't change anything.
   */
  async scoreStory(outline: Outline, pages: Array<{ pageNumber: number; text: string }>, ctx: StoryContext): Promise<WithUsage<StoryScore>> {
    // The judges keep a fixed level (never STORY_STEP_EFFORT), so scores stay comparable across runs.
    const blind = await this.claude.generate({ label: "score: blind reader", system: blindReaderSystemPrompt(ctx.options.readingLevel), build: () => blindReadPrompt(ctx, pages), wire: WireBlind, schema: BlindReadSchema, maxTokens: MAX_TOKENS.blindReader, effort: this.lightEffort });
    const report = await afterPaid(blind.usage, () =>
      this.claude.generate({ label: "score: editor", system: editorSystemPrompt(ctx.options.readingLevel, ctx.theme), build: () => editorPrompt(ctx, outline, pages, blind.value), wire: WireEditor, schema: EditorReportSchema, maxTokens: MAX_TOKENS.editor, effort: this.lightEffort }),
    );
    return {
      value: {
        retellingMatch: report.value.retellingMatch ?? 0,
        confusing: blind.value.confusing.length,
        majorIssues: report.value.issues.filter((i) => i.severity !== "minor").length,
        retelling: retellingText(blind.value),
        issues: report.value.issues,
      },
      usage: sumUsage(this.name, [blind.usage, report.usage]),
    };
  }

  /**
   * The finished words. `fix` (the family-name net) runs once more here because a draft resumed at
   * stage "done" skips every stage above; it is idempotent. The parent's own dedication is never touched.
   */
  private finishManuscript(ctx: StoryContext, m: Manuscript, editorNotes: EditorReport[], usages: Usage[], fix: (text: string) => string, wordsNote: string[] = []): WithUsage<ManuscriptResult> {
    return {
      value: { pages: keepWords(m.pages.map((p) => ({ ...p, text: fix(p.text) })), ctx.opening), dedication: ctx.options.dedication || fix(m.dedication), backCoverBlurb: fix(m.backCoverBlurb), editorNotes, ...(wordsNote.length ? { wordsNote } : {}) },
      usage: sumUsage(this.name, usages),
    };
  }

  /** The words, then the picture plans (used when parents don't review the story first). */
  async generatePages(outline: Outline, ctx: StoryContext, opts: ManuscriptOptions = {}): Promise<WithUsage<StoryPagesResult>> {
    const n = ctx.options.length;
    // writeManuscript's own failures already carry what its steps cost.
    const written = await this.writeManuscript(outline, ctx, opts);
    const spent: Usage[] = [written.usage];
    // From here a failure (the picture plans, or the check below) still owes the words and the plans.
    return afterPaid(spent, async () => {
      const art = await this.directArt(outline, written.value.pages, ctx);
      spent.push(art.usage);
      const textByPage = new Map(written.value.pages.map((p) => [p.pageNumber, p.text]));
      const pages: StoryPage[] = art.value.pages
        .sort((a, b) => a.pageNumber - b.pageNumber)
        .map((p) => ({ pageNumber: p.pageNumber, text: textByPage.get(p.pageNumber) ?? "", scene: { ...p.scene, place: p.scene.place ?? "" }, layout: p.layout, textZone: p.textZone }));
      const problems = validateStoryPages(pages, n);
      if (problems.length) throw new Error(`The story pages didn't line up: ${problems.join(" ")}`);
      return {
        value: {
          pages,
          dedication: written.value.dedication,
          backCoverBlurb: written.value.backCoverBlurb,
          coverScene: { ...art.value.coverScene, place: art.value.coverScene.place ?? "" },
          storySummary: art.value.storySummary,
          editorNotes: written.value.editorNotes,
          ...(written.value.wordsNote ? { wordsNote: written.value.wordsNote } : {}),
          set: art.value.set,
        },
        usage: sumUsage(this.name, [written.usage, art.usage]),
      };
    });
  }

  /** Picture plans for the words as they now stand (also used after a parent edits the story). */
  async directArt(outline: Outline, pages: ArtInputPage[], ctx: StoryContext): Promise<WithUsage<ArtDirection>> {
    const n = ctx.options.length;
    const manuscriptPages = pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text }));
    const fixedLayouts = pages.flatMap((p) => (p.fixedLayout && p.layout && p.textZone ? [{ pageNumber: p.pageNumber, layout: p.layout, textZone: p.textZone }] : []));
    // The vignette looks print every page the same way (words above one small picture), so layouts are set below, not checked.
    const vignette = VIGNETTE_STYLES.has(ctx.options.style);
    // Pages painted before the book was bought are kept as they are, whatever comes back for them (keepPainted
    // in lib/books/preview.ts): nothing is asked again because of their scenes.
    const kept = new Set(ctx.painted?.pages ?? []);
    const open = <P extends { pageNumber: number }>(all: P[]) => all.filter((p) => !kept.has(p.pageNumber));
    // A misplaced spread is worth one more try, but never a failed book: settleLayouts below makes it one page.
    const spreadNotes = (pages: Array<{ pageNumber: number; layout: string }>) =>
      vignette
        ? []
        : misplacedSpreads(pages).map((p) => `The spread on page ${p} would start on a right-hand page and be cut down to one page. Use another layout there, or move the spread to a page where it starts on the left.`);
    /** What code can see is wrong with a plan. The places that ship with the story are put in first, so nothing is asked about them. */
    const slipsOf = (raw: Art): string[] => {
      const a = bindFixed(raw, ctx);
      return [...new Set([...(babyRides(ctx) ? carProblems(a, fixedPlaces(ctx)) : []), ...earlyPropProblems(open(a.pages), manuscriptPages, a.props), ...setProblems(a, manuscriptPages, kept), ...stateProblems(a.set, a.pages, manuscriptPages, planNames(ctx, outline.characters, a.set), kept)])];
    };
    /** Code tidies whatever the one extra try left (unknown places, the set picture's place, when each prop arrives). */
    const tidy = (raw: Art): Art => {
      const bound = bindFixed(raw, ctx);
      return normalizeSet(babyRides(ctx) ? carIsNoPlace(bound, fixedPlaces(ctx)) : bound, manuscriptPages);
    };
    const names = (a: Art) => planNames(ctx, outline.characters, a.set);
    const toRead = { ctx, pages: manuscriptPages, kept: new Set([...kept, ...(ctx.painted?.cover ? [0] : [])]), tidy, slipsOf, names };
    if (savedPlan.art) {
      const again = await this.readPlan(tidy({ ...savedPlan.art, props: savedPlan.art.set.props } as Art), toRead);
      return { usage: sumUsage(this.name, again.usages), value: { pages: settleLayouts(again.value.pages, ctx.options.style), coverScene: again.value.coverScene, storySummary: again.value.storySummary, set: again.value.set } };
    }
    const res = await this.claude.generate({
      label: "art direction",
      system: systemFor(ctx.theme, ART_SYSTEM_PROMPT),
      effort: this.effortFor("art", this.lightEffort),
      build: (p) => artDirectionPrompt(ctx, outline, manuscriptPages, p, fixedLayouts),
      wire: WireArt,
      schema: ArtSchema,
      extraCheck: (a) => {
        const problems = numberingProblems(a.pages, n);
        if (!vignette) {
          const spreads = a.pages.filter((pg) => pg.layout === "spread").length;
          if (spreads > 2) problems.push(`Use at most 2 spreads (you used ${spreads}).`);
        }
        const empty = open(a.pages).filter((pg) => pg.scene.mustShow.length === 0).map((pg) => pg.pageNumber);
        if (empty.length) problems.push(`List mustShow details for pages ${empty.join(", ")}.`);
        return problems;
      },
      // The plan's problems share this one extra try; code settles everything else (lib/books/state.ts).
      softCheck: (raw) => slipsOf(raw).concat(spreadNotes(raw.pages)),
      maxTokens: MAX_TOKENS.artDirection,
    });
    const art = await this.readPlan(tidy(res.value), toRead);
    return { usage: art.usages.length ? sumUsage(this.name, [res.usage, ...art.usages]) : res.usage, value: { pages: settleLayouts(art.value.pages, ctx.options.style), coverScene: art.value.coverScene, storySummary: art.value.storySummary, set: art.value.set } };
  }

  /**
   * The whole picture plan read once against the words before anything is painted (PLAN_READ), and the pages
   * with a problem mended once. The book never fails because of it: whatever goes wrong, and a mend that
   * breaks something code can see, leaves the plan as it was. What it cost always counts.
   */
  private async readPlan(art: Art, o: { ctx: StoryContext; pages: Array<{ pageNumber: number; text: string }>; kept: ReadonlySet<number>; tidy: (a: Art) => Art; slipsOf: (a: Art) => string[]; names: (a: Art) => PlanNames }): Promise<{ value: Art; usages: Usage[] }> {
    const reader = newSteps(o.ctx.theme) ? this.planReader : null;
    const usages: Usage[] = [];
    if (!reader) return { value: art, usages };
    try {
      const effort = this.effortFor("planRead", this.lightEffort);
      // What each painter will be told from the states, as the app works it out when the plan is saved.
      const told = new Map(applyPlans(art as Art & { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene }, o.pages, o.names(art)).pages.map((p) => [p.pageNumber, (p.scene as Scene).plan?.lines ?? []]));
      const read = await reader.generate({
        label: "plan read",
        system: PLAN_READ_SYSTEM_PROMPT,
        effort,
        build: () => planReadPrompt(o.ctx, art, o.pages, o.kept, told),
        wire: WirePlanRead,
        schema: PlanReadSchema,
        maxTokens: MAX_TOKENS.planRead,
      });
      usages.push(read.usage);
      // Pictures painted before the book was bought stay as they are (keepPainted in lib/books/preview.ts).
      const there = new Set([0, ...art.pages.map((p) => p.pageNumber)]);
      const problems = read.value.pictures.filter((p) => !p.fits && p.problem && there.has(p.page) && !o.kept.has(p.page)).slice(0, 12);
      if (!problems.length) return { value: art, usages };
      const repair = await reader.generate({
        label: "plan repair",
        system: ART_SYSTEM_PROMPT,
        effort,
        build: () => planRepairPrompt(o.ctx, art, o.pages, o.kept, problems, told),
        wire: WirePlanRepair,
        schema: PlanRepairSchema,
        maxTokens: MAX_TOKENS.planRepair,
      });
      usages.push(repair.usage);
      const named = new Set(problems.map((p) => p.page));
      const mended = new Map(repair.value.scenes.filter((s) => named.has(s.page) && s.scene.mustShow.length > 0).map((s) => [s.page, s.scene]));
      const sameTrack = (a: { subject: string; aspect: string }, b: { subject: string; aspect: string }) => a.aspect === b.aspect && a.subject.trim().toLowerCase() === b.subject.trim().toLowerCase();
      // Only tracks the plan already has, with something in them: a mend never takes one away.
      const tracks = repair.value.states.filter((t) => t.steps.length > 0);
      const value = o.tidy({
        ...art,
        pages: art.pages.map((p) => ({ ...p, scene: mended.get(p.pageNumber) ?? p.scene })),
        coverScene: mended.get(0) ?? art.coverScene,
        ...(art.set ? { set: { ...art.set, states: art.set.states.map((t) => tracks.find((x) => sameTrack(x, t)) ?? t) } } : {}),
      });
      const worse = o.slipsOf(value).length > o.slipsOf(art).length;
      log.info("The picture plan was read against the words", { problems: problems.length, mended: worse ? 0 : mended.size });
      return { value: worse ? art : value, usages };
    } catch (err) {
      const cost = costOf(err);
      if (cost) usages.push(cost);
      log.warn("Reading the picture plan failed, so it stays as it was", { err: errorMessage(err) });
      return { value: art, usages };
    }
  }

  /** Rewrites the chosen pages from the parent's note; returns only pages that changed. */
  async revisePages(outline: Outline, pages: Array<{ pageNumber: number; text: string }>, target: number[], instruction: string, ctx: StoryContext): Promise<WithUsage<{ pages: Array<{ pageNumber: number; text: string }> }>> {
    const n = ctx.options.length;
    const wanted = new Set(target);
    // The parent's note once, for the range as a whole (never copied onto every page as an editor's problem).
    const edit = { from: Math.min(...target), to: Math.max(...target), note: instruction };
    // The parent's note counts as their own words: "We call her Mom Jess" keeps that name. The current page text never does.
    const notes = parentNotes(ctx, instruction);
    const fix = (t: string) => fixFamilyNames(t, ctx, notes);
    const ageAllow = ageAllowance(ctx, { extra: instruction, growingBaby: babyGrows(ctx) });
    const res = await this.claude.generate({
      label: "rewrite pages",
      system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
      build: (problems) => rewritePrompt(ctx, outline, pages, [], problems, "parent", edit),
      effort: this.effortFor("revisePages"),
      wire: WirePatch,
      schema: PatchSchema,
      extraCheck: (x) => {
        const bad = x.pages.filter((pg) => pg.pageNumber < 1 || pg.pageNumber > n).map((pg) => pg.pageNumber);
        return bad.length ? [`Only pages 1 to ${n} exist (you returned ${bad.join(", ")}).`] : [];
      },
      softCheck: (x) => {
        const mine = x.pages.filter((pg) => wanted.has(pg.pageNumber));
        return [
          ...verseProblems(mine, ctx.options.voice, ctx.options.readingLevel),
          ...mine.flatMap((pg) => {
            const long = tooLongAfterEdit(pg.text, pages.find((o) => o.pageNumber === pg.pageNumber)?.text ?? "", ctx.options.voice, ctx.options.readingLevel);
            return long ? [`Page ${pg.pageNumber} ${long}`] : [];
          }),
          ...familyNameNotes(mine.map((pg) => ({ ...pg, text: fix(pg.text) })), ctx, notes),
          // The parent's note may ask for an age ("say she's turning six"); otherwise nobody's age is said,
          // except one a page already said before this change (a parent may have asked for it earlier),
          // unless this note asks to take an age out.
          ...mine.flatMap((pg) => {
            const added = newStatedAge(pg.text, pages.find((o) => o.pageNumber === pg.pageNumber)?.text ?? "", ageAllow, removesAge(instruction));
            return added ? [ageNote(`Page ${pg.pageNumber}`, added)] : [];
          }),
        ];
      },
      maxTokens: MAX_TOKENS.revisePages,
    });
    const changed = res.value.pages.filter((pg) => wanted.has(pg.pageNumber)).map((pg) => ({ pageNumber: pg.pageNumber, text: fix(cleanStoryText(pg.text)) }));
    return { usage: res.usage, value: { pages: changed } };
  }

  async reviseText(page: { text: string; scene: Scene | null }, instruction: string, ctx: StoryContext, around: PageSurroundings = {}): Promise<WithUsage<{ text: string }>> {
    const notes = parentNotes(ctx, instruction);
    const ageAllow = ageAllowance(ctx, { extra: instruction, growingBaby: babyGrows(ctx) });
    const fix = (t: string) => fixFamilyNames(t, ctx, notes);
    const res = await this.claude.generate({
      label: "revise",
      system: systemFor(ctx.theme, STORY_SYSTEM_PROMPT),
      build: (p) => revisePrompt(page.text, page.scene?.action ?? null, instruction, ctx, around) + retryNote(p),
      wire: WireRevision,
      schema: z.object({ text: z.string().min(1).max(900) }),
      softCheck: (r) => [
        ...((long) => (long ? [`The new text ${long}`] : []))(tooLongAfterEdit(r.text, page.text, ctx.options.voice, ctx.options.readingLevel)),
        ...familyNameNotes([{ pageNumber: 0, text: fix(r.text) }], ctx, notes),
        // Nobody's age, unless the parent's note asks for it or the page already said that one before
        // this change (and this note doesn't ask to take an age out).
        ...((added) => (added ? [ageNote("The new text", added)] : []))(newStatedAge(r.text, page.text, ageAllow, removesAge(instruction))),
      ],
      maxTokens: MAX_TOKENS.revise,
      effort: this.effortFor("reviseText"),
    });
    return { ...res, value: { text: fix(cleanStoryText(res.value.text)) } };
  }

  describeCharacter(sheet: ImageData, subject?: ProfileSubject): Promise<WithUsage<CharacterBible>> {
    const prompt = subject === "pet" ? DESCRIBE_PET_PROMPT : DESCRIBE_CHARACTER_PROMPT;
    return this.claude.generate({
      label: "describeCharacter",
      system: STORY_SYSTEM_PROMPT.replace(LOOKS_RULE, ""),
      build: (p) => [imageBlock(sheet), { type: "text", text: prompt + retryNote(p) }],
      wire: WireBible,
      schema: CharacterBibleSchema,
      maxTokens: MAX_TOKENS.describeCharacter,
    });
  }

  /** Story maker: three ideas that differ in kind, checked against the other stories and every card shown before. */
  async suggestStories(req: StoryIdeasRequest): Promise<WithUsage<{ cards: StoryCard[] }>> {
    const res = await this.storyMakerStep({
      label: "suggestStories",
      system: STORY_IDEAS_SYSTEM_PROMPT,
      prompt: (p, last) => storyIdeasPrompt(req, p, last),
      wire: IdeasWireSchema,
      schema: IdeasAnswerSchema,
      hard: (a) => ideaProblems(a.cards, req),
      soft: (a) => ideaNotes(a.cards, req),
      maxTokens: MAX_TOKENS.suggestStories,
    });
    return { usage: res.usage, value: { cards: cardsOf(res.value) } };
  }

  /**
   * Story maker: a card's first outline with its complete story file, or (with `change`) only what the
   * admin's note changes, merged onto the story as it stands. Code, not the model, sets the id, title,
   * summary, trait, voice and art style (lib/books/storyMerge.ts).
   */
  async planStory(req: StoryPlanRequest): Promise<WithUsage<PlannedStory>> {
    if (req.change) return this.changeStory({ ...req, change: req.change });
    const res = await this.storyMakerStep({
      label: "planStory",
      system: OUTLINE_SYSTEM_PROMPT,
      prompt: (p, last) => storyPlanPrompt(req, p, last),
      wire: OutlineAnswerSchema,
      schema: OutlineAnswerSchema,
      hard: (a) => outlineProblems(req, a),
      soft: (a) => outlineNotes(req, a),
      maxTokens: MAX_TOKENS.planStory,
    });
    return { usage: res.usage, value: outlineOf(req, res.value) };
  }

  /** A round of changes. A story that can't take one, or a note about what never changes here, is refused in plain words. */
  private async changeStory(req: StoryPlanRequest & { change: NonNullable<StoryPlanRequest["change"]> }): Promise<WithUsage<PlannedStory>> {
    const { current } = req.change;
    const refused = cannotChange(current);
    if (refused) throw new PermanentProviderError(refused);
    const res = await this.storyMakerStep({
      label: "planStory change",
      system: OUTLINE_SYSTEM_PROMPT,
      prompt: (p, last) => storyChangePrompt(req, p, last),
      wire: ChangeAnswerSchema,
      schema: ChangeAnswerSchema,
      hard: (a) => changeProblems(req, current, a),
      soft: (a) => changeNotes(current, a),
      maxTokens: MAX_TOKENS.planStory,
    });
    // The answer was paid for, so the refusal carries what it cost.
    if (outOfReach(current, res.value)) throw addCost(new PermanentProviderError(OUT_OF_REACH), res.usage);
    return { usage: res.usage, value: changeOf(current, res.value) };
  }

  /**
   * One step of the story maker, so that a small slip never costs a whole answer. A new try is shown the
   * last answer and mends only what was wrong with it. And the first answer that kept every hard rule is
   * held on to: when the tries after it (for a `soft` fault) fail, or the step's cost ceiling stops them,
   * it is used, with what every try cost.
   */
  private async storyMakerStep<T>(step: {
    label: string;
    system: string;
    prompt: (problems?: string[], last?: T) => string;
    wire: z.ZodType;
    schema: z.ZodType<T>;
    hard: (answer: T) => string[];
    soft: (answer: T) => string[];
    maxTokens: number;
  }): Promise<WithUsage<T>> {
    let last: { answer: T; problems: string[] } | undefined;
    let kept: { answer: T } | undefined;
    try {
      return await this.claude.generate({
        label: step.label,
        system: step.system,
        // A try that couldn't be read (cut off, say) leaves the answer before it to mend, with its own problems.
        build: (problems) => step.prompt(problems && [...new Set([...problems, ...(last?.problems ?? [])])], last?.answer),
        wire: step.wire,
        schema: step.schema,
        extraCheck: (answer) => {
          last = { answer, problems: step.hard(answer) };
          if (!last.problems.length) kept ??= { answer };
          return last.problems;
        },
        softCheck: (answer) => {
          last = { answer, problems: step.soft(answer) };
          return last.problems;
        },
        maxTokens: step.maxTokens,
        effort: this.effortFor("theme"),
      });
    } catch (err) {
      const usage = costOf(err);
      if (!kept || !usage) throw err;
      log.warn(`${step.label}: the tries after a good answer failed, so it is used`, { err: errorMessage(err) });
      return { value: kept.answer, usage };
    }
  }

  draftTheme(req: ThemeDraftRequest): Promise<WithUsage<ThemeConfig>> {
    return this.claude.generate({
      label: "draftTheme",
      system: THEME_SYSTEM_PROMPT,
      build: (p) => themePrompt(req, p),
      wire: WireTheme,
      schema: DraftedThemeSchema as unknown as z.ZodType<ThemeConfig>,
      extraCheck: (t) => {
        // The model must never put protected characters into an original theme.
        const text = JSON.stringify(t);
        const hits = findProtectedNames(text);
        return hits.length ? [`Remove ${hits.map((h) => h.name).join(", ")}: use only original characters and places.`] : [];
      },
      maxTokens: MAX_TOKENS.draftTheme,
      effort: this.effortFor("theme"),
    });
  }
}
