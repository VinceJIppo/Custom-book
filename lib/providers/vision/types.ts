import type { CharacterBible } from "../../schemas/story";
import type { ImageData, WithUsage } from "../types";

export interface PhotoCheck {
  /** Number of human faces visible (for a pet's photo: the number of animals). */
  faces: number;
  /** True when the photo is usable for a character sheet. */
  ok: boolean;
  /** Plain-English problems for the parent, e.g. "The face is partly covered." */
  problems: string[];
  /** Where the main person's face is (for a pet: the whole main animal), as fractions (0 to 1) of the width and height. Used to suggest a crop. */
  mainFace?: FaceBox | null;
  /** True when cropping to the main face (or animal) would likely fix the photo (other faces or people, or a small face). */
  cropWouldHelp?: boolean;
  /**
   * A pet's photo only: good enough when the family also describes the pet (a described dog), whose
   * description fills in the details. An animal is there and nobody else, even if it is blurry, small,
   * partly hidden or next to another animal. People are never allowed: a pet's photo has no permission box.
   */
  relaxedOk?: boolean;
}

/** Whose photo is being checked. Newborns have no photos (they are drawn from a description). */
export type PhotoSubject = "child" | "grownup" | "pet";

export interface FaceBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageCheckInput {
  page: ImageData;
  /** Approved character sheet; null skips the likeness part. */
  sheet: ImageData | null;
  bible: CharacterBible | null;
  childName: string;
  /** The words printed on this page. */
  pageText: string;
  /** Concrete things the words say the picture must show. */
  mustShow: string[];
  /** World state that must be visible (e.g. "the whole town is upside down"). */
  continuity: string;
  /** The hero is a newborn baby: drawn older (a toddler, standing, walking...) counts as drift. */
  heroNewborn?: boolean;
  /** A newborn hero in a story that follows the first year: sitting up and crawling are fine where the scene calls for them. */
  heroGrows?: boolean;
  /** A newborn hero in a story with a drive in it (babyRides): may be buckled in a car seat too. */
  heroRides?: boolean;
  /** The hero is the family's pet: its kind of animal. Drawn upright, with hands or in clothes the scene doesn't give is drift. */
  heroSpecies?: string;
  /** The hero is a grandparent: drawn as a child or a teenager is drift. */
  heroGrownUp?: boolean;
  /**
   * "set": a place drawn with nobody in it; "sheet": a character drawing the pages will copy, of someone in
   * other clothes than on their own drawing (`sheet`), or someone made up (lib/jobs/handlers/set.ts);
   * otherwise a page or the cover.
   */
  subject?: "page" | "set" | "sheet";
  /** What the parent asked for on this picture: never counted as a mistake. */
  parentNote?: string;
  /** This page's plan lines and "<someone> is not in this picture." lines (lib/books/state.ts), each answered yes, no or hidden. */
  plan?: string[];
  /** What the plan says changed since the page before. */
  changed?: string[];
  /** The place's spots from left to right ("In the narrow bend, from left to right: ..."), or "". */
  spotOrder?: string;
  /**
   * A crowded page (drawn with a family lineup): everyone who should be in it and their drawings, so the
   * check can say who is missing, or drawn unlike their drawing (often two people blended into one).
   */
  people?: PeopleCheckInput;
  /** The story's own yes or no questions for this page (starter.hardPages): anything but "yes" fails the picture. */
  ask?: string[];
}

/** One of those questions, answered from the picture alone. "cannot tell" is as bad as "no". */
export interface AskedQuestion {
  question: string;
  answer: "yes" | "no" | "cannot tell";
  /** What in the picture says so, written before the answer. */
  how: string;
}

export interface PeopleCheckInput {
  /** Everyone in the picture, the hero first (when the hero is in it). drawn: false when nobody has a drawing of them to compare. */
  roster: Array<{ name: string; group: "grown-up" | "child" | "pet"; drawn?: boolean }>;
  /** Their drawings (not the hero's sheet, which is sent as the sheet), each with whose it is ("the family lineup: 1 Jude, 2 ..."). */
  refs: Array<{ image: ImageData; caption: string }>;
}

/** Someone on a crowded page who is missing, drawn unlike their drawing, or drawn more than once. */
export interface PersonProblem {
  name: string;
  status: "missing" | "unlike" | "twice";
  /** Where they should be or who is drawn instead, in a few words. */
  seen: string;
}

export interface PageCheck {
  /** 0 to 1: how closely the hero matches the character sheet (null when not checked). */
  likeness: { score: number; issues: string[] } | null;
  /** 0 to 1: how well the picture shows what the words say and keeps the world consistent. */
  story: { score: number; missing: string[] };
  /** Plan lines the picture clearly breaks, each "<line> (the picture shows: <seen>)". Missing means none (older checkers). */
  plan?: string[];
  /** A crowded page: who is missing or drawn unlike their drawing (never the hero, whose likeness is checked above). Asked only with `people`. */
  people?: PersonProblem[];
  /** The page's own questions, each answered, in the order they were asked. Only with `ask`. */
  asked?: AskedQuestion[];
  ok: boolean;
}

/** The page's own questions this picture did not pass. */
export const failedAsks = (check: Pick<PageCheck, "asked">): AskedQuestion[] => (check.asked ?? []).filter((a) => a.answer !== "yes");

/** What a whole-book check can find wrong with a page. */
export const BREAK_KINDS = ["where", "heading", "present", "moves", "holds", "count", "size", "wears", "state", "sky"] as const;
export type BreakKind = (typeof BREAK_KINDS)[number];

/** One story page as the whole-book check sees it. */
export interface BookCheckPage {
  /** The story page number. */
  page: number;
  /** The picture, small (640 pixels on the long edge). */
  image: ImageData;
  /** The words printed on the page. */
  text: string;
  /** The place's name ("" for a spot seen once). */
  place: string;
  /** The place's spots from left to right, or "". */
  spotOrder: string;
  /** This page's plan lines and "<someone> is not in this picture." lines. */
  plan: string[];
  /** What the page's own check noted, when it was flagged. */
  flagged: string[];
}

export interface BookCheckInput {
  childName: string;
  /** How the land looks. */
  world: string;
  /** The character guide, one line per character. */
  characters: string[];
  /** The pictures of the book's places that its pages were drawn to match, small. */
  setPictures: Array<{ image: ImageData; placeName: string }>;
  pages: BookCheckPage[];
}

/** One place where the book breaks: the page that is wrong, what it shows and how to redraw it. */
export interface BookBreak {
  page: number;
  subject: string;
  kind: BreakKind;
  seen: string;
  expected: string;
  /** "plan": the page differs from its plan. "drift": the plan says nothing and the page differs from most pages. */
  basis: "plan" | "drift";
  /** One or two sentences an illustrator can follow to redraw the page so it fits. */
  fix: string;
  /** 0 to 1: how sure the checker is. */
  sure: number;
}

export interface BookCheck {
  breaks: BookBreak[];
  /** Things that differ between pages that the plans don't cover (logged to improve the art director's rules). */
  planGaps: string[];
}

export interface VisionProvider {
  readonly name: string;
  readonly model: string;
  /** subject: whose photo it is, so the wording fits (a child or a grown-up), or the family pet (one animal and no people). */
  checkPhoto(photo: ImageData, subject?: PhotoSubject): Promise<WithUsage<PhotoCheck>>;
  /** One check per page: likeness to the character sheet, and words versus picture. */
  checkPage(input: PageCheckInput): Promise<WithUsage<PageCheck>>;
  /**
   * One look at every story page in order, for continuity breaks between pages (lib/jobs/handlers/bookCheck.ts).
   * A checker without it never runs the whole-book check.
   */
  checkBook?(input: BookCheckInput): Promise<WithUsage<BookCheck>>;
}
