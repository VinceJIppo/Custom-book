/**
 * What one picture costs to draw, for estimates and for the money set aside while work is under way.
 * Gemini's figures come from the same price table the adapter charges from (geminiPrices), at the model
 * and size the site is set to draw with (GEMINI_IMAGE_MODEL, GEMINI_PAGE_SIZE), so an estimate follows the
 * settings. Each is the most one picture of its kind can cost: every reference picture it can send is counted.
 */
import { getConfig } from "../config";
import { geminiPrices } from "../providers/gemini/image";

export interface PicturePrices {
  /** One page or cover picture, or one edit of it. */
  perIllustration: number;
  /** One of the drawings the pages copy (a place, a change of clothes, a made-up character), always drawn at 1K. */
  perSet: number;
  /** One character drawing, always drawn at 2K. */
  perSheetOption: number;
}

/**
 * The most reference pictures a page sends (lib/jobs/handlers/illustrate.ts): the hero's drawing, 3 more
 * (3 people, or 2 and the family lineup), a made-up character's and the picture of its place. An edit sends no more.
 * Only a parent's note adds to it, on a page where people wear something else: their drawings in their usual clothes, under a cent in all.
 */
export const MAX_PAGE_REFERENCES = 6;
/** How many of those a usual book has (lib/books/references.ts): two places, two or three changes of clothes, a made-up character or two. */
export const USUAL_REFERENCES = 6;
/** Each sends one picture at most: a place's layout sketch, or someone's own drawing. */
const MAX_SET_REFERENCES = 1;
/** A character drawing sends up to 3 photos (or the chosen drawing) and the earlier drawing, with one to spare. */
const MAX_SHEET_REFERENCES = 5;

const FREE: PicturePrices = { perIllustration: 0, perSet: 0, perSheetOption: 0 };
/** Token-priced: planning figures for high quality near 4K. */
const OPENAI: PicturePrices = { perIllustration: 0.3, perSet: 0.3, perSheetOption: 0.25 };

/** Prices for an image provider by name. Any name but "mock" and "openai" (none set up yet, too) is priced as Gemini. */
export function picturePrices(provider: string): PicturePrices {
  if (provider === "mock") return FREE;
  if (provider === "openai") return OPENAI;
  const c = getConfig();
  const p = geminiPrices(c.GEMINI_IMAGE_MODEL);
  // "auto" chooses for each picture (sizeFor in lib/providers/gemini/image.ts), and 4K is the most it can choose.
  const size = c.GEMINI_PAGE_SIZE === "auto" ? "4K" : c.GEMINI_PAGE_SIZE;
  return {
    perIllustration: usd(p.out[size] + MAX_PAGE_REFERENCES * p.perInputImage),
    perSet: usd(p.out["1K"] + MAX_SET_REFERENCES * p.perInputImage),
    // Up to the next cent.
    perSheetOption: Math.ceil(usd((p.out["2K"] + MAX_SHEET_REFERENCES * p.perInputImage) * 100)) / 100,
  };
}

const usd = (n: number) => Math.round(n * 1e6) / 1e6;
