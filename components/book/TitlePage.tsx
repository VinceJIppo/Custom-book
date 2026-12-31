import type { CSSProperties } from "react";
import type { BookView } from "@/lib/books/viewTypes";
import type { Box } from "@/lib/print/geometry";
import { FRAME_W, Frame, Rule, frameInks, moonStory } from "./BackCover";
import { titleSize } from "./backWords";

const inch = (n: number) => `calc(var(--in) * ${n.toFixed(4)})`;

/** The column inside the frame. */
const WORDS_W = 5.1;

/** "A Wishing Garden story", "An Ocean Deep story": the story world's name without its own "The". */
export function worldLine(name: string) {
  const world = name.replace(/^the\s+/i, "");
  // By its sound: "An Ocean Deep", but "A Unicorn Picnic" and "A Once Upon a Pond" (not "uni" in "Uninvited").
  return `${/^(?!uni(?!n|d|m)|use|uku|ufo|eu|onc?e\b)[aeiou]/i.test(world) ? "An" : "A"} ${world} story`;
}

/**
 * The painting on the title page: one from inside the book, about a third of the way through, so it
 * doesn't repeat the page the reader turns to next or give the ending away. Only pictures painted to
 * float on the paper (not one across two pages); none until one is ready.
 */
export function titlePicture(pages: BookView["pages"]): string | null {
  const ready = pages.filter((p) => p.kind === "story" && p.layout !== "spread" && p.imageUrl);
  return ready.length ? ready[Math.floor(ready.length / 3)].imageUrl : null;
}

/**
 * The title page, in print and on screen: the back cover's drawn frame on the book's own paper, with
 * the title set as on the front, a small painting from the story and who it stars. The bright older
 * looks have full page pictures that can't float on the paper, so theirs has the words alone, as every
 * book does until its pictures are painted. `color` is the story's color as words can wear it here.
 */
export function TitlePageContent({ book, look, paper, color, safe }: { book: Pick<BookView, "title" | "themeName" | "starring" | "palette" | "pages">; look: string; paper: string; color: string; safe: Pick<Box, "width" | "height"> }) {
  const classic = look === "classic";
  const inks = frameInks(book.palette, paper);
  const picture = classic ? null : titlePicture(book.pages);
  // Taller pages get a taller frame, by half of what they add.
  const height = (picture ? 6.5 : 4.7) + (safe.height - 7.5) / 2;
  const box = (width: number, top: number, h: number): CSSProperties => ({ position: "absolute", left: inch(safe.width / 2 - width / 2), top: inch(top), width: inch(width), height: inch(h) });
  const top = (safe.height - height) / 2;
  return (
    <>
      <div style={box(FRAME_W, top, height)}>
        <Frame height={height} classic={classic} moon={!classic && moonStory(book.title)} inks={inks} foot="star" />
      </div>
      <div className="bk-title-page" style={box(WORDS_W, top + 0.48, height - 0.9)}>
        <div style={{ color }}>
          <h1 className="bk-display" style={{ fontSize: inch(titleSize(book.title, classic, classic ? 0.46 : 0.52).size) }}>
            {book.title}
          </h1>
        </div>
        {picture ? (
          <div className="bk-vignette">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="bk-art" src={picture} alt="" draggable={false} />
          </div>
        ) : (
          <Rule width={classic ? 0.036 : 0.026} fill={inks.leaves} />
        )}
        <p>
          {worldLine(book.themeName)} <span>starring <strong>{book.starring}</strong></span>
        </p>
      </div>
    </>
  );
}
