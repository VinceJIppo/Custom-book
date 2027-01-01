import { getConfig } from "../config";
import { getVisionProvider } from "../providers/registry";
import { USUAL_REFERENCES, picturePrices } from "./pictures";
import { BOOK_CHECK_USD, STORY_TOKEN_BUDGET, VISION_CHECK_USD, tokenCostUsd } from "./prices";

export interface CostLine {
  label: string;
  usd: number;
}

export interface CostEstimate {
  lines: CostLine[];
  totalUsd: number;
  /** What the same book would cost with a real image provider (planning figure). */
  withRealImagesUsd: number;
}

/** What a book's pictures are drawn with, and which extras run. */
export interface PictureArgs {
  storyPages: number;
  imageProvider: string;
  upscaler: string;
  vision?: string;
  /** The drawings every page copies, made (and checked) before the pages (SET_PICTURE). */
  setPicture?: boolean;
  /** One look at the whole book after its pictures, and a few continuity redraws (BOOK_CHECK with CONSISTENCY_QA). */
  bookCheck?: boolean;
  /** More people in the book than one picture keeps the likeness of (over 3 beside the hero): crowded pages get fix passes. */
  crowd?: boolean;
  /** The pages and cover go to the overnight batch, at half price. Everything drawn on its own (the drawings the pages copy, redraws) is still full price. */
  overnight?: boolean;
}

/** The extras today's settings run on a book's pictures. `castSize` is how many people are in it beside the hero. */
export function pictureExtras(castSize = 0): Pick<PictureArgs, "vision" | "setPicture" | "bookCheck" | "crowd"> {
  const c = getConfig();
  return {
    vision: getVisionProvider().name,
    setPicture: c.SET_PICTURE,
    bookCheck: c.BOOK_CHECK !== "off" && c.CONSISTENCY_QA,
    // More than 3 others: crowded pages may need fix passes (lib/jobs/handlers/illustrate.ts mendCrowd).
    crowd: castSize > 3 && c.CROWD_FIXES > 0,
  };
}

export function estimateBookCost(args: PictureArgs & { storyProvider: string; storyModel: string }): CostEstimate {
  const { storyPages } = args;
  const lines: CostLine[] = [];

  let storyUsd = 0;
  if (args.storyProvider !== "mock") {
    const b = STORY_TOKEN_BUDGET;
    const call = (c: { base: { input: number; output: number }; perPage: { input: number; output: number } }) =>
      tokenCostUsd(args.storyModel, { inputTokens: c.base.input + c.perPage.input * storyPages, outputTokens: c.base.output + c.perPage.output * storyPages });
    storyUsd =
      tokenCostUsd(args.storyModel, { inputTokens: b.outline.input, outputTokens: b.outline.output }) +
      1.5 * call(b.manuscript) + // first draft, sometimes a second try for long verse lines
      2 * call(b.editor) +
      2 * call(b.patch) + // targeted rewrite and final polish (changed pages only)
      call(b.artDirection);
  }
  lines.push({ label: args.storyProvider === "mock" ? "Story text (mock, free)" : `Story: plan, write, edit, rewrite, polish, art direction (${args.storyModel}, up to 8 calls)`, usd: round(storyUsd) });
  lines.push(...pictureLines(args));

  const totalUsd = round(lines.reduce((s, l) => s + l.usd, 0));
  return { lines, totalUsd, withRealImagesUsd: round(storyUsd + realPicturesUsd(args)) };
}

/**
 * What redrawing every picture of a finished book may cost (lib/books/redraw.ts): new picture plans
 * for its words (planningUsd), then the same picture lines as a new book (every page and the cover
 * with their checks and usual redraws, the drawings they copy, and the look at the whole book).
 */
export function estimateWholeRedraw(args: PictureArgs & { planningUsd: number }): CostEstimate {
  const lines: CostLine[] = [{ label: "New picture plans for every page (art direction)", usd: round(args.planningUsd) }, ...pictureLines(args)];
  const totalUsd = round(lines.reduce((s, l) => s + l.usd, 0));
  return { lines, totalUsd, withRealImagesUsd: round(args.planningUsd + realPicturesUsd(args)) };
}

/**
 * What a book's pictures may cost from here on, everything counted (the same picture lines as a new book's
 * estimate): what is checked and set aside when its story is approved (lib/books/pictures.ts).
 */
export function estimatePictures(args: PictureArgs): number {
  return round(pictureLines(args).reduce((s, l) => s + l.usd, 0));
}

/** The same picture lines with Gemini and a real checker (what they would cost with a real image provider). */
function realPicturesUsd(args: PictureArgs) {
  return estimatePictures({ ...args, imageProvider: "gemini", vision: "anthropic" });
}

/**
 * A big family: about half the pages are crowded, and those need about one fix pass each (an edit and a check
 * that reads everyone's drawings, about twice a usual check) for someone missing or drawn like someone else.
 */
export function crowdPasses(pictures: number, imageProvider: string, vision: string): { passes: number; usd: number } {
  const passes = vision === "mock" || imageProvider === "mock" ? 0 : Math.ceil(pictures / 2);
  return { passes, usd: passes * (picturePrices(imageProvider).perIllustration + 2 * (VISION_CHECK_USD[vision] ?? 0.02)) };
}

/** A book's picture lines: every page and the cover, their print upscales (made here, so free), the checks and usual redraws, the drawings they copy and the look at the whole book. */
function pictureLines(args: PictureArgs): CostLine[] {
  const { storyPages } = args;
  const illustrations = storyPages + 1; // + cover
  const lines: CostLine[] = [];
  const img = picturePrices(args.imageProvider);
  lines.push({
    label: `${illustrations} illustrations (${args.imageProvider}${args.imageProvider === "mock" ? ", free" : ""})`,
    usd: round(illustrations * img.perIllustration * (args.overnight ? 0.5 : 1)),
  });
  lines.push({ label: `${illustrations} upscales for print (${args.upscaler})`, usd: 0 });
  const vision = args.vision ?? "mock";
  if (vision !== "mock" && args.imageProvider !== "mock") {
    // One check per page (likeness and words-vs-picture), plus a redraw and re-check on about a quarter of pages.
    const checks = Math.ceil(illustrations * 1.25);
    lines.push({ label: `Picture checks (${checks}: likeness and words match) and occasional redraws`, usd: round(checks * (VISION_CHECK_USD[vision] ?? 0.02) + Math.ceil(illustrations / 4) * img.perIllustration) });
  }
  const crowd = args.crowd ? crowdPasses(illustrations, args.imageProvider, vision) : null;
  if (crowd?.passes) lines.push({ label: `Family fix passes on crowded pages (about ${crowd.passes}: someone missing or drawn like someone else)`, usd: round(crowd.usd) });
  if (args.setPicture) lines.push({ label: `About ${USUAL_REFERENCES} drawings for the pages to copy (places, changes of clothes, made-up characters)`, usd: round(USUAL_REFERENCES * (img.perSet + (VISION_CHECK_USD[vision] ?? 0.02))) });
  // The whole-book check runs only with a real checker and real pictures; it usually asks for about one redraw per 8 pages.
  if (args.bookCheck && vision !== "mock" && args.imageProvider !== "mock") {
    lines.push({ label: "1 look at the whole book and a few continuity redraws", usd: round((BOOK_CHECK_USD[vision] ?? 0.2) + Math.ceil(storyPages / 8) * (img.perIllustration + (VISION_CHECK_USD[vision] ?? 0.02))) });
  }
  return lines;
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
