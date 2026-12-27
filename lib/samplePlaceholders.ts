/**
 * Stand-ins for the sample books that aren't made yet: the real cover picture, title, look and page count of
 * each story, with a marked blank where every picture and every page's words will go. Only admins see them
 * (/admin/samples). Saving the finished sample as public/samples/<story>/book.json replaces the stand-in.
 */
import { readableOn } from "@/components/book/wordColor";
import { tint } from "@/components/book/BookPage";
import { paginate } from "./books/paginate";
import type { BookView } from "./books/viewTypes";
import { DEFAULT_TRIM, getTrim } from "./print/geometry";
import { CATALOG } from "./print/products";
import { sampleBook } from "./samples";
import { houseStories, type HouseStory, type ThemeConfig } from "./schemas/theme";
import { storyPictures } from "./themeSamples";
import { loadBuiltInThemeFiles } from "./themes";
import { printedSiteAddress } from "./brand/siteAddress";

/** The page count a story gets when it doesn't name its own, as in the parent's form. */
const STORY_PAGES = 16;

/** Every story a parent can pick, in the order they are offered, each once. */
export function allStories(): Array<HouseStory<ThemeConfig>> {
  const themes = loadBuiltInThemeFiles();
  const all = [{}, { newborn: true }, { pet: true }, { grandparent: true }].flatMap((who) => houseStories(themes, who));
  return all.filter((s, i) => all.findIndex((o) => o.starter.id === s.starter.id) === i);
}

/** A blank picture in the story's own color, marked with its page, as a link an <img> can show. */
function blankPicture(palette: string[], page: number) {
  const ground = tint(palette[0], 0.16);
  const ink = readableOn(palette[0], [ground]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="${ground}"/><rect x="60" y="60" width="680" height="680" rx="24" fill="none" stroke="${ink}" stroke-width="4" stroke-dasharray="18 16"/><text x="400" y="400" text-anchor="middle" font-family="Georgia, serif" font-size="56" fill="${ink}">Picture ${page}</text><text x="400" y="460" text-anchor="middle" font-family="Georgia, serif" font-size="32" fill="${ink}">goes here</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function placeholderBook({ theme, starter }: HouseStory<ThemeConfig>): BookView {
  const { palette, defaultStyle } = theme.artDirection;
  const trim = getTrim(DEFAULT_TRIM);
  const count = starter.length ?? STORY_PAGES;
  const star = theme.forPets ? "a pet you love" : theme.forGrandparents ? "a grandparent you love" : "a child you love";
  const logical = [
    { id: "belongsTo", kind: "belongsTo", layout: "belongsTo" as const, text: "Their name", storyNumber: null },
    { id: "dedication", kind: "dedication", layout: "dedication" as const, text: "The dedication goes here.", storyNumber: null },
    { id: "title", kind: "title", layout: "title" as const, text: starter.title, storyNumber: null },
    ...Array.from({ length: count }, (_, i) => ({ id: `story-${i + 1}`, kind: "story", layout: "fullBleed" as const, text: `The words for page ${i + 1} go here.`, storyNumber: i + 1 })),
    { id: "theEnd", kind: "theEnd", layout: "theEnd" as const, text: "", storyNumber: null },
  ];
  const rules = CATALOG.find((p) => p.trimSize === DEFAULT_TRIM && p.binding === "hardcover")!.pageRules;
  const { pages, warnings } = paginate(logical, rules);
  const cover = storyPictures(theme.id, [starter.id])[starter.id];
  return {
    id: `placeholder-${starter.id}`,
    title: starter.title,
    childName: "Their name",
    starring: star,
    coverLine: `starring ${star}`,
    themeName: theme.name,
    voiceLabel: "",
    style: defaultStyle,
    status: "ready",
    trim: { id: trim.id, widthIn: trim.widthIn, heightIn: trim.heightIn },
    palette,
    readingLevel: "4-6",
    cover: { imageUrl: cover, imageStatus: cover ? "ready" : "pending", fit: "below-title" },
    backBlurb: starter.summary ?? "",
    siteAddress: printedSiteAddress(),
    pages: pages.map((pp) => {
      const p = logical.find((l) => l.id === pp.pageId);
      return { ...pp, kind: p?.kind ?? pp.layout, text: p?.text ?? "", textZone: "top" as const, imageUrl: p?.storyNumber ? blankPicture(palette, p.storyNumber) : null, imageStatus: p?.storyNumber ? "ready" : "none", storyNumber: p?.storyNumber ?? null };
    }),
    warnings,
    contentKey: `placeholder-${starter.id}`,
  };
}

/** What an admin sees for a story: its finished sample when there is one, its stand-in otherwise. */
export function sampleOrPlaceholder(storyId: string): { book: BookView; ready: boolean } | null {
  const story = allStories().find((s) => s.starter.id === storyId);
  if (!story) return null;
  const made = sampleBook(storyId);
  return made ? { book: made, ready: true } : { book: placeholderBook(story), ready: false };
}
