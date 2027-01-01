/**
 * Keeping a book's opening. A parent may see the cover and the first pages before buying a book
 * (lib/books/preview.ts). The rest is written afterwards, and whatever the writer returns, code puts the
 * opening's title, characters, first pages and words back as the parent saw them.
 */
import type { Book, Page, Prisma } from "@prisma/client";
import { OpeningSchema, type Opening, type OpeningPage } from "../schemas/opening";
import type { CharacterGuide, Outline, StorySetup } from "../schemas/story";

/** The opening saved with a preview, or null (not written yet, or it can't be read). */
export function readOpening(raw: unknown): Opening | null {
  const parsed = raw ? OpeningSchema.safeParse(raw) : null;
  return parsed?.success ? parsed.data : null;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The opening's pages as beats of the plan. */
function beatsOf(opening: Opening): Outline["pages"] {
  return opening.pages.map((p) => ({
    pageNumber: p.pageNumber,
    beat: `Opening ${p.pageNumber}`,
    summary: p.summary,
    causeFromPrevious: p.pageNumber === 1 ? "" : "Follows on from the page before.",
    characters: p.scene.characters,
    visualState: p.scene.continuity,
  }));
}

/** Pages 1 and 2 put back in a list of planned pages. */
function withBeats<P extends { pageNumber: number }>(pages: P[], beats: P[]): P[] {
  return pages.map((p) => beats.find((b) => b.pageNumber === p.pageNumber) ?? p);
}

/** Everyone the opening describes keeps that look: their entry replaces the plan's, or is added to it. */
export function keepGuide(characters: CharacterGuide[], opening: Opening): CharacterGuide[] {
  const kept = characters.map((c) => opening.characters.find((o) => sameName(o.name, c.name)) ?? c);
  const drawn = (name: string) => [opening.coverScene, ...opening.pages.map((p) => p.scene)].some((s) => s.characters.some((c) => c.toLowerCase().includes(name.trim().toLowerCase())));
  return [...kept, ...opening.characters.filter((o) => drawn(o.name) && !characters.some((c) => sameName(c.name, o.name)))].slice(0, 20);
}

/** The plan of the whole book, with the title, the people and the first pages the parent saw. */
export function keepPlan(outline: Outline, opening: Opening | null | undefined): Outline {
  if (!opening) return outline;
  return { ...outline, title: opening.title, characters: keepGuide(outline.characters, opening), pages: withBeats(outline.pages, beatsOf(opening)) };
}

/** The same for the plan of the opening pages (lib/books/setup.ts). */
export function keepSetup(setup: StorySetup, opening: Opening | null | undefined): StorySetup {
  if (!opening) return setup;
  const beats = beatsOf(opening);
  return { ...setup, openingPages: withBeats(setup.openingPages, beats), ...(setup.pages ? { pages: withBeats(setup.pages, beats) } : {}) };
}

/** The pages with the opening's own words back on its pages. */
export function keepWords<P extends { pageNumber: number; text: string }>(pages: P[], opening: Opening | null | undefined): P[] {
  if (!opening) return pages;
  return pages.map((p) => {
    const seen = opening.pages.find((o) => o.pageNumber === p.pageNumber);
    return seen ? { ...p, text: seen.text } : p;
  });
}

/** Whether this page is one of the opening's, whose words are settled. */
export const isOpeningPage = (opening: Opening | null | undefined, pageNumber: number) => !!opening?.pages.some((p) => p.pageNumber === pageNumber);

/**
 * Which drawings of its people a book's pictures are made from, and how: pictures painted before it was
 * bought are used in it only while this is still the same.
 */
export function drawnFrom(book: Pick<Book, "characterSheetId" | "castSnapshot" | "style" | "trimSize">): string {
  const cast = Array.isArray(book.castSnapshot) ? (book.castSnapshot as Array<{ id?: string; characterSheetId?: string | null }>) : [];
  return [book.style, book.trimSize, book.characterSheetId ?? "none", ...cast.map((m) => `${m.id ?? ""}:${m.characterSheetId ?? "none"}`)].join("|");
}

/**
 * The book as its opening's pictures need it: the title, the people, the land and the cover's scene,
 * where a written book has its plan. Only for painting and showing the opening; it is never saved.
 */
export function openingBook<B extends Book>(book: B, opening: Opening): B {
  const later = [3, 4].map((pageNumber) => ({ pageNumber, beat: "Later", summary: "The rest of the story.", causeFromPrevious: "", characters: [], visualState: "" }));
  return {
    ...book,
    title: opening.title,
    outline: {
      title: opening.title,
      premise: opening.plan.slice(0, 280),
      characters: opening.characters,
      pages: [...beatsOf(opening), ...later],
      storySummary: opening.plan,
      coverScene: opening.coverScene,
      coverFit: "below-title",
      set: { world: opening.world, places: opening.places, props: [], platePlace: "", states: [] },
    } as unknown as Book["outline"],
  };
}

/** A page of the opening in the shape of a story page, to paint it or show it. It is never saved. */
export function openingPage(book: Pick<Book, "id" | "createdAt" | "updatedAt">, p: OpeningPage, picture: { imageKey: string | null; imageStatus: string } = { imageKey: null, imageStatus: "pending" }): Page {
  return {
    id: `preview-${p.pageNumber}`,
    bookId: book.id,
    index: p.pageNumber,
    kind: "story",
    storyNumber: p.pageNumber,
    firstNumber: null,
    text: p.text,
    scene: p.scene as unknown as Prisma.JsonValue,
    layout: p.layout,
    textZone: p.textZone,
    ...picture,
    workingImageKey: null,
    qaScore: null,
    qaIssues: null,
    version: 1,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
  };
}
