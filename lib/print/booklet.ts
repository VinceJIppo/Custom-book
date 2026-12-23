/**
 * A book as a stapled booklet for a print shop's counter (FedEx Office and the like), made from the
 * print files we already have, without drawing any page again.
 *
 * Shops can't print to the edge of the paper, so each side of an 11 x 17 sheet holds two facing pages
 * in folding order, a little smaller than the book, with color past the edge and marks to cut on. The
 * cover is its own file, so it can go on heavier paper.
 */
import { PDFDocument, StandardFonts, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, type PDFEmbeddedPage, type PDFFont, type PDFPage } from "pdf-lib";
import { coverLayout } from "./cover";
import { BLEED_IN, BOOKLET_SHEET, type TrimSize } from "./geometry";

const PT = 72;
/** Bare paper kept outside the art on every side: room for the cut marks and for what a printer can't reach. */
const MARGIN_IN = 0.375;

/** How a page size sits on the sheet: its finished size, and the scale that gets it there (never larger than the book). */
export function bookletSize(trim: Pick<TrimSize, "widthIn" | "heightIn">): { widthIn: number; heightIn: number; scale: number } {
  const fits = Math.min(
    1,
    (BOOKLET_SHEET.widthIn - 2 * MARGIN_IN) / (2 * trim.widthIn + 2 * BLEED_IN),
    (BOOKLET_SHEET.heightIn - 2 * MARGIN_IN) / (trim.heightIn + 2 * BLEED_IN),
  );
  // A finished height in quarter inches, so the shop measures a plain number.
  const heightIn = Math.floor(trim.heightIn * fits * 4 + 1e-6) / 4;
  const scale = heightIn / trim.heightIn;
  return { widthIn: Math.round(trim.widthIn * scale * 1000) / 1000, heightIn, scale };
}

/**
 * The order of the book's sides: front cover, inside of the cover, the pages, inside of the back cover, back
 * cover. null is plain paper. A folded sheet carries four sides, so an uneven book gets one plain leaf
 * before the back cover (two sides, so every page keeps its left or right).
 */
export function bookletSides(pages: number): Array<"front" | "back" | number | null> {
  const inside: Array<number | null> = Array.from({ length: pages }, (_, i) => i);
  while (inside.length % 4) inside.push(null);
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
  cover: Buffer;
  inside: Buffer;
  /** Finished page size after cutting. */
  widthIn: number;
  heightIn: number;
  /** Sheets of paper in the inside file (the cover file is always one). */
  insideSheets: number;
}

export async function makeBooklet(args: {
  interior: Uint8Array;
  cover: Uint8Array;
  trim: TrimSize;
  coverDims: { widthIn: number; heightIn: number; spineIn: number };
  /** The book's paper color, for the sides with nothing on them. */
  paper: string;
}): Promise<Booklet> {
  const { trim, coverDims } = args;
  const size = bookletSize(trim);
  const paper = rgb(...([1, 3, 5].map((i) => parseInt(args.paper.slice(i, i + 2), 16) / 255) as [number, number, number]));

  // The cover: its two panels side by side. A stapled booklet has no spine, so the spine is left out.
  const coverDoc = await PDFDocument.create();
  const wrap = (await PDFDocument.load(args.cover)).getPage(0);
  // The binding only changes where words may go, not where the panels are.
  const layout = coverLayout({ trim, ...coverDims, binding: "softcover", spineText: false });
  const [front, back] = await Promise.all(
    [layout.front, layout.back].map((b) =>
      coverDoc.embedPage(wrap, {
        left: (b.x - BLEED_IN) * PT,
        right: (b.x + b.width + BLEED_IN) * PT,
        bottom: wrap.getHeight() - (b.y + b.height + BLEED_IN) * PT,
        top: wrap.getHeight() - (b.y - BLEED_IN) * PT,
      }),
    ),
  );

  const insideDoc = await PDFDocument.create();
  const pages = await insideDoc.embedPages((await PDFDocument.load(args.interior)).getPages());

  const sides = bookletSides(pages.length);
  const order = foldingOrder(sides.length);
  const insideSheets = order.length / 2 - 1;
  const fonts = [await coverDoc.embedFont(StandardFonts.Helvetica), await insideDoc.embedFont(StandardFonts.Helvetica)];
  order.forEach((pair, i) => {
    const isCover = i < 2;
    const name = isCover ? "Cover" : `Inside sheet ${Math.floor(i / 2)} of ${insideSheets}`;
    const art = pair.map((at) => {
      const side = sides[at];
      return side === "front" ? front : side === "back" ? back : side === null ? null : pages[side];
    });
    drawSheet((isCover ? coverDoc : insideDoc).addPage([BOOKLET_SHEET.widthIn * PT, BOOKLET_SHEET.heightIn * PT]), art, size, paper, fonts[isCover ? 0 : 1], `${name} (${i % 2 ? "back" : "front"})`);
  });

  // Classic cross-reference tables, like the print files.
  const [cover, inside] = [await coverDoc.save({ useObjectStreams: false }), await insideDoc.save({ useObjectStreams: false })];
  return { cover: Buffer.from(cover), inside: Buffer.from(inside), widthIn: size.widthIn, heightIn: size.heightIn, insideSheets };
}

/** One side of a sheet: two pages meeting at the fold, the marks, and a small label in the part that is cut off. */
function drawSheet(sheet: PDFPage, art: Array<PDFEmbeddedPage | null>, size: { widthIn: number; heightIn: number; scale: number }, paper: ReturnType<typeof rgb>, font: PDFFont, label: string) {
  const { widthIn: w, heightIn: h } = size;
  const bleed = BLEED_IN * size.scale;
  const fold = BOOKLET_SHEET.widthIn / 2;
  const x = fold - w;
  const y = (BOOKLET_SHEET.heightIn - h) / 2;
  art.forEach((page, side) => {
    const box = { x: ((side ? fold : x) - bleed) * PT, y: (y - bleed) * PT, width: (w + 2 * bleed) * PT, height: (h + 2 * bleed) * PT };
    // Nothing crosses the fold: a page's extra color there would cover its neighbor.
    sheet.pushOperators(pushGraphicsState(), rectangle((side ? fold : x - bleed) * PT, box.y, (w + bleed) * PT, box.height), clip(), endPath());
    if (page) sheet.drawPage(page, box);
    else sheet.drawRectangle({ ...box, color: paper });
    sheet.pushOperators(popGraphicsState());
  });

  // Marks start clear of the extra color, so none is left on the finished page.
  const from = bleed + 0.03;
  const to = from + 0.2;
  const line = (x1: number, y1: number, x2: number, y2: number, dashArray?: number[]) =>
    sheet.drawLine({ start: { x: x1 * PT, y: y1 * PT }, end: { x: x2 * PT, y: y2 * PT }, thickness: 0.5, color: rgb(0, 0, 0), dashArray });
  for (const [at, dash] of [[x, undefined], [fold + w, undefined], [fold, [3, 2]]] as const) {
    line(at, y - from, at, y - to, dash && [...dash]);
    line(at, y + h + from, at, y + h + to, dash && [...dash]);
  }
  for (const at of [y, y + h]) {
    line(x - from, at, x - to, at);
    line(fold + w + from, at, fold + w + to, at);
  }
  sheet.drawText(label, { x: (fold + 0.25) * PT, y: (y - from) * PT - 8, size: 7, font, color: rgb(0, 0, 0) });
}
