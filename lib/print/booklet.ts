/**
 * A book as a stapled booklet for a print shop's counter (FedEx Office and the like), or for a printer at
 * home, made from the print files we already have, without drawing any page again.
 *
 * Shops can't print to the edge of the paper, so each side of an 11 x 17 sheet holds two facing pages
 * in folding order, a little smaller than the book, with color past the edge and marks to cut on. It is
 * one file: the first sheet is the cover, which the shop can put on heavier paper.
 *
 * At home the paper is letter size, printed the same two ways a person can bind it: folded (the same
 * booklet, smaller) or one page on each side of the paper, stapled along the edge (makeLeaves).
 */
import { PDFDocument, StandardFonts, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, type Color, type PDFEmbeddedPage, type PDFFont, type PDFPage } from "pdf-lib";
import { coverLayout } from "./cover";
import { BLEED_IN, BOOKLET_SHEET, HOME_SHEET, type TrimSize } from "./geometry";

const PT = 72;
/** Bare paper kept outside the art on every side: room for the cut marks and for what a printer can't reach. */
const MARGIN_IN = 0.375;

type Paper = { widthIn: number; heightIn: number };
type Size = Paper & { scale: number };

/** How a page size sits on the paper, `across` pages side by side: its finished size, and the scale that gets it there (never larger than the book). */
function sizeOn(paper: Paper, trim: Paper, across: 1 | 2): Size {
  const fits = Math.min(1, (paper.widthIn - 2 * MARGIN_IN) / (across * trim.widthIn + 2 * BLEED_IN), (paper.heightIn - 2 * MARGIN_IN) / (trim.heightIn + 2 * BLEED_IN));
  // A finished height in quarter inches, so whoever cuts it measures a plain number.
  const heightIn = Math.floor(trim.heightIn * fits * 4 + 1e-6) / 4;
  const scale = heightIn / trim.heightIn;
  return { widthIn: Math.round(trim.widthIn * scale * 1000) / 1000, heightIn, scale };
}

/** The size of a folded booklet on this sheet. */
export const bookletSize = (trim: Paper, sheet: Paper = BOOKLET_SHEET) => sizeOn(sheet, trim, 2);
/** Letter paper standing up, for one page on each side. */
const LEAF: Paper = { widthIn: HOME_SHEET.heightIn, heightIn: HOME_SHEET.widthIn };
/** The size of a book with one page on each side of letter paper. */
export const leafSize = (trim: Paper) => sizeOn(LEAF, trim, 1);

type Side = "front" | "back" | number | null;

/**
 * The order of the book's sides: front cover, inside of the cover, the pages, inside of the back cover, back
 * cover. null is plain paper. A folded sheet carries four sides, so an uneven book gets one plain leaf
 * before the back cover (two sides, so every page keeps its left or right). Single leaves (`folded` false)
 * carry two.
 */
export function bookletSides(pages: number, folded = true): Side[] {
  const inside: Array<number | null> = Array.from({ length: pages }, (_, i) => i);
  while (inside.length % (folded ? 4 : 2)) inside.push(null);
  return ["front", null, ...inside, null, "back"];
}

/** Which two sides (left, right) go on each side of each sheet, outermost sheet first: turned over on the short edge, nested and folded, they read in order. */
export function foldingOrder(sides: number): Array<[left: number, right: number]> {
  if (sides % 4) throw new Error(`A folded booklet needs a multiple of 4 sides, not ${sides}`);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < sides / 4; i++) out.push([sides - 1 - 2 * i, 2 * i], [2 * i + 1, sides - 2 - 2 * i]);
  return out;
}

export interface Booklet {
  pdf: Buffer;
  /** Finished page size after cutting. */
  widthIn: number;
  heightIn: number;
  /** Sheets of paper, the cover among them. */
  sheets: number;
}

/** A book's print files, and what is needed to read them. */
export interface PrintFiles {
  interior: Uint8Array;
  cover: Uint8Array;
  trim: TrimSize;
  coverDims: { widthIn: number; heightIn: number; spineIn: number };
  /** The book's paper color, for the sides with nothing on them. */
  paper: string;
}

/** A new document with the book's pages and both halves of its cover in it, ready to be placed. */
async function openBook(files: PrintFiles) {
  const { trim, coverDims } = files;
  const doc = await PDFDocument.create();
  // The cover: its two panels. A stapled book has no spine, so the spine is left out.
  const wrap = (await PDFDocument.load(files.cover)).getPage(0);
  // The binding only changes where words may go, not where the panels are.
  const layout = coverLayout({ trim, ...coverDims, binding: "softcover", spineText: false });
  const [front, back] = await Promise.all(
    [layout.front, layout.back].map((b) =>
      doc.embedPage(wrap, {
        left: (b.x - BLEED_IN) * PT,
        right: (b.x + b.width + BLEED_IN) * PT,
        bottom: wrap.getHeight() - (b.y + b.height + BLEED_IN) * PT,
        top: wrap.getHeight() - (b.y - BLEED_IN) * PT,
      }),
    ),
  );
  const pages = await doc.embedPages((await PDFDocument.load(files.interior)).getPages());
  return {
    doc,
    pageCount: pages.length,
    art: (side: Side) => (side === "front" ? front : side === "back" ? back : side === null ? null : pages[side]),
    paper: rgb(...([1, 3, 5].map((i) => parseInt(files.paper.slice(i, i + 2), 16) / 255) as [number, number, number])),
    font: await doc.embedFont(StandardFonts.Helvetica),
    // A classic cross-reference table, like the print files.
    save: async () => Buffer.from(await doc.save({ useObjectStreams: false })),
  };
}

/** The folded booklet, two pages on each side of the paper: on 11 x 17 for a print shop, or on letter paper (HOME_SHEET). */
export async function makeBooklet(files: PrintFiles, sheet: Paper = BOOKLET_SHEET): Promise<Booklet> {
  const { widthIn, heightIn, scale } = bookletSize(files.trim, sheet);
  const book = await openBook(files);
  const sides = bookletSides(book.pageCount);
  const order = foldingOrder(sides.length);
  const sheets = order.length / 2;
  const bleed = BLEED_IN * scale;
  const fold = sheet.widthIn / 2;
  const y = (sheet.heightIn - heightIn) / 2;
  order.forEach((pair, i) => {
    const page = book.doc.addPage([sheet.widthIn * PT, sheet.heightIn * PT]);
    pair.forEach((at, right) => {
      const x = right ? fold : fold - widthIn;
      // Nothing crosses the fold: a page's extra color there would cover its neighbor.
      place(page, book.art(sides[at]), { x: x - bleed, y: y - bleed, width: widthIn + 2 * bleed, height: heightIn + 2 * bleed }, { x: right ? fold : x - bleed, width: widthIn + bleed }, book.paper);
    });
    marks(page, bleed, { cutX: [fold - widthIn, fold + widthIn], foldX: fold, y, left: fold - widthIn, right: fold + widthIn, heightIn }, sheet);
    const name = `Sheet ${Math.floor(i / 2) + 1} of ${sheets}${i < 2 ? ", cover" : ""} (${i % 2 ? "back" : "front"})`;
    label(page, name, fold + 0.25, y - bleed, book.font, sheet);
  });
  return { pdf: await book.save(), widthIn, heightIn, sheets };
}

/**
 * One page on each side of letter paper, in reading order, to staple along the edge the pages turn on. That
 * edge has no cut marks: its strip of bare paper is where the staples go.
 */
export async function makeLeaves(files: PrintFiles): Promise<Booklet> {
  const { widthIn, heightIn, scale } = leafSize(files.trim);
  const book = await openBook(files);
  const sides = bookletSides(book.pageCount, false);
  const sheets = sides.length / 2;
  const bleed = BLEED_IN * scale;
  const [x, y] = [(LEAF.widthIn - widthIn) / 2, (LEAF.heightIn - heightIn) / 2];
  sides.forEach((side, i) => {
    const page = book.doc.addPage([LEAF.widthIn * PT, LEAF.heightIn * PT]);
    // The front of a leaf turns on its left edge, the back on its right. That edge is never cut, so the page's
    // extra color (on the cover, a strip of its spine) stops there.
    const box = { x: x - bleed, y: y - bleed, width: widthIn + 2 * bleed, height: heightIn + 2 * bleed };
    place(page, book.art(side), box, { x: i % 2 ? x - bleed : x, width: widthIn + bleed }, book.paper);
    marks(page, bleed, { cutX: [i % 2 ? x : x + widthIn], y, left: x, right: x + widthIn, heightIn }, LEAF);
    label(page, `Sheet ${Math.floor(i / 2) + 1} of ${sheets} (${i % 2 ? "back" : "front"})`, x + 0.25, y - bleed, book.font, LEAF);
  });
  return { pdf: await book.save(), widthIn, heightIn, sheets };
}

/** One page of the book (or its plain paper color) in `box`, showing only between the sides of `show`. In inches. */
function place(sheet: PDFPage, art: PDFEmbeddedPage | null, box: { x: number; y: number; width: number; height: number }, show: { x: number; width: number }, paper: Color) {
  const at = { x: box.x * PT, y: box.y * PT, width: box.width * PT, height: box.height * PT };
  sheet.pushOperators(pushGraphicsState(), rectangle(show.x * PT, at.y, show.width * PT, at.height), clip(), endPath());
  if (art) sheet.drawPage(art, at);
  else sheet.drawRectangle({ ...at, color: paper });
  sheet.pushOperators(popGraphicsState());
}

/** Black for a shop, which always cuts. Grey at home, where the paper may stay uncut. */
const markColor = (sheet: Paper) => (sheet === BOOKLET_SHEET ? rgb(0, 0, 0) : rgb(0.6, 0.6, 0.6));

/** Where to cut (and fold, dashed). The marks start clear of the extra color, so none is left on the finished page. */
function marks(page: PDFPage, bleed: number, at: { cutX: number[]; foldX?: number; y: number; left: number; right: number; heightIn: number }, sheet: Paper) {
  const from = bleed + 0.03;
  const to = from + 0.2;
  const line = (x1: number, y1: number, x2: number, y2: number, dashArray?: number[]) =>
    page.drawLine({ start: { x: x1 * PT, y: y1 * PT }, end: { x: x2 * PT, y: y2 * PT }, thickness: 0.5, color: markColor(sheet), dashArray });
  const upright = (x: number, dashArray?: number[]) => {
    line(x, at.y - from, x, at.y - to, dashArray);
    line(x, at.y + at.heightIn + from, x, at.y + at.heightIn + to, dashArray);
  };
  for (const x of at.cutX) upright(x);
  if (at.foldX !== undefined) upright(at.foldX, [3, 2]);
  for (const y of [at.y, at.y + at.heightIn]) {
    line(at.left - from, y, at.left - to, y);
    line(at.right + from, y, at.right + to, y);
  }
}

/** Which sheet this is, small, in the part that is cut off. */
function label(page: PDFPage, text: string, x: number, artBottom: number, font: PDFFont, sheet: Paper) {
  page.drawText(text, { x: x * PT, y: (artBottom - 0.03) * PT - 8, size: 7, font, color: markColor(sheet) });
}
