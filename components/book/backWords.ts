/**
 * How the back cover's words are set: the sizes, the lines and the height of the frame around them.
 * Three short sentences and the longest words a parent can save (500 characters, BLURB_MAX in
 * lib/books/cover.ts) both have to look meant, so all of it follows the length. Sizes are in inches.
 */

export interface BackWords {
  /** The book's title, about two thirds of its size on the front. */
  title: number;
  /** The words under it, and where their lines break. */
  size: number;
  lines: string[];
  /** The frame's height: low around a few words, taller around many. */
  frame: number;
}

/** The room the lines are set to, and the least and most the frame may stand. */
const MEASURE = 4.85;
const FRAME_MIN = 4.9;
const FRAME_MAX = 6.35;

/** The words' line height: the painted look's, the tallest of the three in book.css. */
const LEADING = 1.42;

/** About how wide some words set, in multiples of the type size. Andika (`sans`) runs wider than EB Garamond. */
function ems(words: string, sans: boolean): number {
  let w = 0;
  for (const c of words) w += /[iljtfrI.,'\u2019:;!]/.test(c) ? 0.27 : /[mwMW]/.test(c) ? 0.74 : /\p{Lu}/u.test(c) ? 0.63 : c === " " ? 0.23 : 0.44;
  return w * (sans ? 1.2 : 1);
}
/** The estimate is allowed to run over the measure by this much: the column has room for it. */
const SLACK = 1.03;

/** Two lines of title at most, set smaller than `from` to get there (three for the very longest). */
export function titleSize(title: string, sans: boolean, from: number): { size: number; rows: number } {
  const titleEms = ems(title, sans) * (sans ? 1 : 1.08);
  const rows = (t: number) => Math.max(1, Math.ceil((titleEms * t) / 4.95));
  let t = from;
  while (rows(t) > 2 && t > 0.28) t -= 0.01;
  return { size: t, rows: rows(t) };
}

export function backWords(title: string, blurb: string, sans: boolean): BackWords {
  const words = blurb.trim();
  const n = words.length;
  const sentences = words.split(/(?<=[.!?])\s+/);
  // A few short sentences read like a verse: a line each.
  const verse = n < 110 && sentences.length > 1 && sentences.length < 5 && sentences.every((s) => s.length <= 32);
  const between = (a: number, b: number, from: number, to: number) => a + (b - a) * Math.min(1, Math.max(0, (n - from) / (to - from)));
  const size = (sans ? 0.88 : 1) * (n < 200 ? between(0.33, 0.28, 60, 130) : between(0.28, 0.236, 200, 460));

  const { size: t, rows } = titleSize(title, sans, sans ? 0.38 : 0.43);
  /** How tall the frame stands around this many lines. */
  const height = (count: number) => rows * t * 1.1 + 0.5 + count * size * LEADING + 1.85;

  // Words written in lines of their own (a rhyme) keep them, when they fit as they are.
  const written = words.split("\n").map((l) => l.trim()).filter(Boolean);
  const rhyme = written.length > 1 && height(written.length) <= FRAME_MAX && written.every((l) => ems(l, sans) * size <= MEASURE * SLACK);
  const lines = rhyme ? written : verse ? sentences : evenLines(words, MEASURE / size, sans);
  return { title: t, size, lines, frame: Math.min(FRAME_MAX, Math.max(FRAME_MIN, height(lines.length))) };
}

/** How good or bad a place this is to end a line, from its last words: after a full stop or a comma is good; after "a", "the" or one stray word is bad. */
function breakCost(line: string[]): number {
  const [last, second, third] = [line[line.length - 1], line[line.length - 2], line[line.length - 3]];
  const stop = /[.!?]$/;
  if (stop.test(last)) return -0.05;
  if (/[,;:]$/.test(last)) return -0.04;
  if (second && stop.test(second)) return 0.12;
  if (third && stop.test(third)) return 0.07;
  if (/^(an?|the)$/i.test(last)) return 0.3;
  if (/^(and|of|to|in|is|so|it|even|but)$/i.test(last)) return 0.07;
  return 0;
}

/**
 * Even lines no wider than `measure` (in multiples of the type size), broken where a reader breathes.
 * Browsers even out centered lines too, but only a few of them, and they break after "a" and "the".
 */
export function evenLines(text: string, measure: number, sans: boolean): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const space = ems(" ", sans);
  /** The width of everything up to each word, with a space after every word: a line is one minus another. */
  const upTo = [0];
  for (const w of words) upTo.push(upTo[upTo.length - 1] + ems(w, sans) + space);
  const total = upTo[words.length] - space;

  /** The best way to break the words into exactly `count` lines, and how good it is (lower is better). */
  const setIn = (count: number): { lines: string[]; cost: number } => {
    const target = total / count;
    const table = () => Array.from({ length: count + 1 }, () => new Array<number>(words.length + 1).fill(Infinity));
    const [best, start] = [table(), table()];
    best[0][0] = 0;
    for (let k = 1; k <= count; k++) {
      for (let end = 1; end <= words.length; end++) {
        for (let from = end - 1; from >= 0; from--) {
          const width = upTo[end] - upTo[from] - space;
          if (width > measure * SLACK && end - from > 1) break;
          if (best[k - 1][from] === Infinity) continue;
          const closing = end === words.length;
          // The last line may run short when it is a phrase of its own.
          const phrase = closing && from > 0 && end - from > 3 && /[.!?,;:]$/.test(words[from - 1]);
          const over = (width - target) / target;
          const weight = over > 0 ? 6 : phrase ? 0.5 : closing ? 1.2 : 1.8;
          const cost = best[k - 1][from] + over * over * weight + Math.max(0, over - 0.1) * 3 - (phrase ? 0.2 : 0) + (closing ? 0 : breakCost(words.slice(Math.max(from, end - 3), end)));
          if (cost < best[k][end]) [best[k][end], start[k][end]] = [cost, from];
        }
      }
    }
    const lines: string[] = [];
    if (Number.isFinite(best[count][words.length])) for (let k = count, end = words.length; k > 0; end = start[k][end], k--) lines.unshift(words.slice(start[k][end], end).join(" "));
    return { lines, cost: best[count][words.length] };
  };

  const fewest = Math.max(1, Math.ceil(total / (measure * 0.96)));
  const [a, b] = [setIn(fewest), setIn(fewest + 1)];
  // One more line only when it reads clearly better, and never for a few lines.
  if (fewest > 4 && b.cost < a.cost - 0.12) return b.lines;
  // Words that fit neither way (one enormous word): the page wraps them itself.
  return a.lines.length ? a.lines : b.lines.length ? b.lines : [words.join(" ")];
}
