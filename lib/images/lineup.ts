/**
 * The family lineup: one reference picture holding the approved character drawings of everyone on a
 * crowded page who doesn't get a drawing of their own. The image model takes only a few character
 * pictures per page (PROVIDERS.md), so on a whole-family page most people used to be drawn from
 * words alone and came out looking like strangers. The lineup carries all their likenesses in one
 * picture: a tile per person with their whole body from the front and a close-up of their face (the
 * left and right views of their character sheet), their name printed under it.
 */
import sharp from "sharp";
import type { ImageData } from "../providers/types";

/** Most people one lineup holds (more would make each face too small to copy). */
export const MAX_LINEUP = 12;

const TILE = 360;
const LABEL = 52;
const GAP = 18;
const PAD = 22;
const PAPER = { r: 255, g: 255, b: 255 };
const INK = "#1e2a4f";

export interface LineupPerson {
  name: string;
  /** Their approved character sheet: a front view, a three-quarter view and a face close-up, side by side. */
  sheet: ImageData;
}

export interface Lineup {
  image: ImageData;
  /** The names in tile order: left to right, then top to bottom. */
  names: string[];
  columns: number;
  rows: number;
}

/** Columns for n tiles: one row up to five, then rows of four or five so the faces stay large. */
export function lineupColumns(n: number): number {
  if (n <= 5) return Math.max(1, n);
  if (n <= 10) return Math.ceil(n / 2);
  return 4;
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/**
 * Where a sheet's three views meet, as x positions: the emptiest stretch of background near a third
 * and near two thirds of the way across (the views are side by side on plain paper, but never at
 * exact thirds, so a fixed cut would slice a head). Thirds when no clear gap shows.
 */
export async function viewCuts(sheet: ImageData): Promise<[number, number]> {
  const meta = await sharp(sheet.data).rotate().metadata();
  const fullW = meta.autoOrient?.width ?? meta.width ?? 0;
  const SAMPLE = 300;
  const { data, info } = await sharp(sheet.data).rotate().resize({ width: SAMPLE }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const px = (x: number, y: number) => data[y * w + x];
  const corners = [px(1, 1), px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)].sort((a, b) => a - b);
  const paper = (corners[1] + corners[2]) / 2;
  const ink: number[] = [];
  for (let x = 0; x < w; x++) {
    let n = 0;
    for (let y = 0; y < h; y++) if (Math.abs(px(x, y) - paper) > 28) n++;
    ink.push(n);
  }
  const smooth = ink.map((_, x) => {
    let sum = 0;
    let count = 0;
    for (let d = -2; d <= 2; d++) {
      if (ink[x + d] === undefined) continue;
      sum += ink[x + d];
      count++;
    }
    return sum / count;
  });
  // The middle of the longest run of the emptiest columns in [from, to).
  const gap = (from: number, to: number, fallback: number) => {
    const lo = Math.max(1, Math.floor(from * w));
    const hi = Math.min(w - 1, Math.ceil(to * w));
    let least = Infinity;
    for (let x = lo; x < hi; x++) least = Math.min(least, smooth[x]);
    // Only a real gap: almost no ink down the whole column.
    if (least > h * 0.04) return fallback;
    let best: [number, number] = [lo, lo];
    let start = -1;
    for (let x = lo; x <= hi; x++) {
      const empty = x < hi && smooth[x] <= least + h * 0.01;
      if (empty && start < 0) start = x;
      if (!empty && start >= 0) {
        if (x - start > best[1] - best[0]) best = [start, x];
        start = -1;
      }
    }
    return (best[0] + best[1]) / 2 / w;
  };
  const a = gap(0.2, 0.5, 1 / 3);
  const b = gap(0.5, 0.8, 2 / 3);
  return [Math.round(a * fullW), Math.round(b * fullW)];
}

/** One person's tile: the sheet's front view (left) beside its face close-up (right), cut at the gaps between the views. */
async function tile(sheet: ImageData): Promise<Buffer> {
  const meta = await sharp(sheet.data).rotate().metadata();
  const w = meta.autoOrient?.width ?? meta.width ?? 0;
  const h = meta.autoOrient?.height ?? meta.height ?? 0;
  if (w < 30 || h < 30) throw new Error("A character drawing is too small for the lineup.");
  const [cutA, cutB] = await viewCuts(sheet);
  const frontW = Math.max(1, Math.min(w, cutA));
  const faceW = Math.max(1, w - Math.max(0, Math.min(w - 1, cutB)));
  const [front, face] = await Promise.all([
    sharp(sheet.data).rotate().extract({ left: 0, top: 0, width: frontW, height: h }).toBuffer(),
    sharp(sheet.data).rotate().extract({ left: w - faceW, top: 0, width: faceW, height: h }).toBuffer(),
  ]);
  const both = await sharp({ create: { width: frontW + faceW, height: h, channels: 3, background: PAPER } })
    .composite([
      { input: front, left: 0, top: 0 },
      { input: face, left: frontW, top: 0 },
    ])
    .png()
    .toBuffer();
  return sharp(both).resize(TILE, TILE, { fit: "contain", background: PAPER }).png().toBuffer();
}

/** The name under a tile, sized to fit its width. */
function label(name: string): Buffer {
  const size = Math.max(18, Math.min(30, Math.floor((TILE - 16) / (0.62 * Math.max(1, name.length)))));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${LABEL}"><text x="${TILE / 2}" y="${Math.round(LABEL / 2 + size * 0.35)}" font-family="DejaVu Sans, Liberation Sans, FreeSans, Arial, Helvetica, sans-serif" font-size="${size}" font-weight="bold" text-anchor="middle" fill="${INK}">${xml(name)}</text></svg>`;
  return Buffer.from(svg);
}

/** Builds the lineup picture (a JPEG on white), or null when there's nobody to put in it. */
export async function buildLineup(people: LineupPerson[]): Promise<Lineup | null> {
  const list = people.slice(0, MAX_LINEUP);
  if (!list.length) return null;
  const columns = lineupColumns(list.length);
  const rows = Math.ceil(list.length / columns);
  const width = PAD * 2 + columns * TILE + (columns - 1) * GAP;
  const height = PAD * 2 + rows * (TILE + LABEL) + (rows - 1) * GAP;
  const tiles = await Promise.all(list.map((p) => tile(p.sheet)));
  const layers = list.flatMap((p, i) => {
    const left = PAD + (i % columns) * (TILE + GAP);
    const top = PAD + Math.floor(i / columns) * (TILE + LABEL + GAP);
    return [
      { input: tiles[i], left, top },
      { input: label(p.name), left, top: top + TILE },
    ];
  });
  const { data, info } = await sharp({ create: { width, height, channels: 3, background: PAPER } })
    .composite(layers)
    .jpeg({ quality: 90 })
    .toBuffer({ resolveWithObject: true });
  return { image: { data, mimeType: "image/jpeg", width: info.width, height: info.height }, names: list.map((p) => p.name), columns, rows };
}
