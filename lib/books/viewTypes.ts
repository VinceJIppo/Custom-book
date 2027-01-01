/** Serializable view model shared by the flipbook (client) and print pages (server). */
import type { Layout, TextZone } from "../schemas/story";

export interface PageView {
  number: number;
  side: "recto" | "verso";
  layout: Layout;
  half?: "left" | "right";
  degradedFrom?: Layout;
  pageId: string | null;
  kind: string;
  text: string;
  textZone: TextZone;
  imageUrl: string | null;
  imageStatus: string;
  storyNumber: number | null;
}

export interface BookView {
  id: string;
  title: string;
  childName: string;
  /** "Oliver and Mama": the hero plus the other real people in the book. */
  starring: string;
  /** The line under the title on the front cover. */
  coverLine: string;
  themeName: string;
  /** Story voice label, e.g. "Rhyming and mischievous". */
  voiceLabel: string;
  style: string;
  status: string;
  trim: { id: string; widthIn: number; heightIn: number };
  palette: string[];
  readingLevel: "2-4" | "4-6" | "6-8";
  /** fit "below-title": the picture sits under the title band (newer covers); "full": the title is over the picture. */
  cover: { imageUrl: string | null; imageStatus: string; fit?: "below-title" | "full" };
  backBlurb: string;
  /** The web address printed on the back cover ("storystar.com"). */
  siteAddress: string;
  pages: PageView[];
  warnings: string[];
  /** Changes only when visible content changes (not when signed URLs rotate). */
  contentKey: string;
  /** Where the recording of each place with words is played from. Only a published sample has them (lib/samples/reading.ts). */
  voice?: Record<string, string>;
  /** How many times as fast as recorded it is read aloud (lib/books/readingSpeed.ts). Never kept with a published sample: it is the site's, not the book's. */
  voiceSpeed?: number;
}

/** Somewhere in the book that can be read aloud: a cover, or a page by its number. */
export type Spot = "front" | "back" | number;

/** The pages of the story, each once, for the Send feedback window. */
export const storyPagesOf = (book: Pick<BookView, "pages">) => book.pages.flatMap((p) => (p.storyNumber !== null && p.half !== "right" ? [{ number: p.storyNumber, words: p.text }] : []));

/** What read-aloud says for the front cover: the title, then the line under it. */
export function coverWords(book: Pick<BookView, "title" | "coverLine">): string {
  const line = book.coverLine.trim().replace(/[.!?]+$/, "");
  return line ? `${book.title}. ${line}.` : `${book.title}.`;
}

/** What read-aloud says in one place. Nothing on a page with no words, or on the right half of a spread, whose words are read with the left. */
export function wordsAt(book: Pick<BookView, "title" | "coverLine" | "backBlurb" | "pages">, spot: Spot): string {
  if (spot === "front") return coverWords(book);
  if (spot === "back") return book.backBlurb;
  const p = book.pages.find((x) => x.number === spot);
  switch (p?.kind) {
    case "story":
      return p.half === "right" ? "" : p.text;
    case "belongsTo":
      return p.text ? `This book belongs to ${p.text}` : "This book belongs to";
    case "title":
      return book.title;
    case "theEnd":
      return "The End";
    case "dedication":
      return p.text;
    default:
      return "";
  }
}
