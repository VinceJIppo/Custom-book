import sharp from "sharp";
import type { ImageData } from "../providers/types";

/**
 * The layout sketch for a set picture whose way is blocked (a rock in a bend, a log across a path, a gate
 * across a road). Words alone kept getting the same picture back: the thing drawn beside the way, against the
 * bank, with open ground in front, so nobody could see why it was a problem. A flat grey sketch shows the image
 * model where the way, the thing on it, the gap and the edges go; the set picture paints it in the book's style.
 */

/** Words for a way people go along or through. */
const WAY_WORDS = "path|trail|track|road|lane|street|bend|pass|passage|tunnel|doorway|door|gate|gateway|entrance|hall|hallway|corridor|stairs|steps|sidewalk|pavement|crossing|ford|gap|opening|aisle";
/**
 * A prop's look that says it blocks, fills or narrows a way, in the art director's words ("fills the narrowest
 * bend", "lying across the path", "in the way", "leaving only a strip"). A "with" ends the match, so "filled with
 * apples by the gate" and "fills the hall with light" never count.
 */
const BLOCKS_WAY = new RegExp(
  String.raw`\b(?:block(?:s|ed|ing)|fill(?:s|ing)|narrows|across|plug(?:s|ging)|bar(?:s|red|ring)|cover(?:s|ing)|takes? up|taking up|in the middle of)\b(?:(?!\bwith\b)[^.;]){0,40}?\b(?:${WAY_WORDS})s?\b(?!\s+with\b)|\bin the way\b|\bleav(?:es|ing) only\b[^.;]{0,40}?\b(?:strip|gap|space|room|${WAY_WORDS})\b`,
  "i",
);
/** A prop that is itself the way across (a bridge, a ladder) never blocks it. */
const CROSSING = /\b(?:bridge|ladder|plank|stepping[- ]stones?|raft|boat)\b/i;

/** True when a prop's look says it blocks, fills or narrows a way (a rock in a bend, a log across a path, a gate across a road). */
export const blocksWay = (p: { name: string; look: string }) => !CROSSING.test(p.name) && BLOCKS_WAY.test(p.look);

/** True when the look leaves a way past it ("leaving only a strip one wheel wide"); "no gap", "the whole lane" and "too wide to jump" leave none. */
export function leavesGap(look: string): boolean {
  if (/\bno (?:gap|way (?:past|round|around|through)|room)\b|\bthe whole\b|\bentire(?:ly)?\b|\bcompletely\b|\bwall to wall\b/i.test(look)) return false;
  return /\b(?:strip|gap|room to|space to|wide enough|just enough|squeeze|leav(?:es|ing))\b/i.test(look);
}

/** "round rock" reads "the round rock"; a name like "Grandpa's gate" stays as it is. */
export function theName(n: string): string {
  const bare = n.trim().replace(/^(?:a|an|the)\s+/i, "");
  return /^[A-Z]|'s\b/.test(bare) ? bare : `the ${bare}`;
}

/** What the set picture's words say about its sketch: which prop sits on the way, and whether a gap is left. */
export interface SketchInfo {
  prop: string;
  gap: boolean;
}

/**
 * The blocked-way sketch for a side-on place (one with spots), or null when nothing here blocks the way. Plain
 * flat greys only, so no color or texture carries over: from top to bottom the far land and sky, what lines the
 * way's back edge, the way itself (white, outlined), a row of bumps for what lines its front edge, and the
 * blocking thing as a dark shape on the way, covering it from the back edge down to a thin strip (or right over
 * the front edge when no gap is left).
 */
export async function blockedWaySketch(
  set: { place?: { spots?: string[] }; props: Array<{ name: string; look: string; here: boolean }> },
  aspect: number,
): Promise<{ image: ImageData; info: SketchInfo } | null> {
  if (!set.place?.spots?.length) return null;
  const prop = set.props.find((p) => p.here && blocksWay(p));
  if (!prop) return null;
  const gap = leavesGap(prop.look);
  const H = 768;
  const W = Math.round(H * Math.min(2, Math.max(0.6, aspect || 1.5)));
  const y = (f: number) => Math.round(H * f);
  const back = [y(0.4), y(0.56)];
  const way = [y(0.56), y(0.8)];
  const bumps = Array.from({ length: Math.ceil(W / 48) + 1 }, (_, i) => `<circle cx="${i * 48}" cy="${y(0.83)}" r="26" />`).join("");
  // The thing on the way: centred, taller than the way is deep, its foot on the way.
  const cx = Math.round(W / 2);
  const rx = Math.round(W * 0.15);
  const top = y(0.37);
  const bottom = gap ? y(0.765) : y(0.86);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#f4f4f4"/>
  <path d="M0 ${back[0] + 18} Q ${W * 0.25} ${back[0] - 14} ${W * 0.5} ${back[0] + 6} T ${W} ${back[0]} L ${W} ${back[1]} L 0 ${back[1]} Z" fill="#a6a6a6"/>
  <rect y="${way[0]}" width="${W}" height="${way[1] - way[0]}" fill="#ffffff"/>
  <line x1="0" y1="${way[0]}" x2="${W}" y2="${way[0]}" stroke="#2b2b2b" stroke-width="5"/>
  <line x1="0" y1="${way[1]}" x2="${W}" y2="${way[1]}" stroke="#2b2b2b" stroke-width="5"/>
  <rect y="${way[1] + 3}" width="${W}" height="${H - way[1]}" fill="#cfcfcf"/>
  <g fill="#7a7a7a">${bumps}</g>
  <ellipse cx="${cx}" cy="${Math.round((top + bottom) / 2)}" rx="${rx}" ry="${Math.round((bottom - top) / 2)}" fill="#3c3c3c"/>
</svg>`;
  const data = await sharp(Buffer.from(svg)).png().toBuffer();
  return { image: { data, mimeType: "image/png", width: W, height: H }, info: { prop: theName(prop.name), gap } };
}
