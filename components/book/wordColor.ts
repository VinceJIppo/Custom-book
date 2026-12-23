/**
 * Words and fine lines in a story's own color. A story's first color is chosen for its pictures and is
 * often a pale pastel, which on the book's paper printed "starring Isla", the title page's title and
 * "The End" so faintly that they were close to invisible. A color that already reads well is used
 * exactly as it is; a paler one keeps its hue and gets darker until it does.
 */

export type Rgb = [number, number, number];

export const rgb = (hex: string | undefined): Rgb | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? "").trim());
  return m ? ([0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as Rgb) : null;
};

const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** How far apart two colors read, from 1 (the same) to 21 (black on white). */
export const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Words need 4.5:1 to read comfortably, and a thin frame 3:1 to be seen. */
export const WORD_CONTRAST = 4.5;
export const LINE_CONTRAST = 3;
/** The rows of small stars: 2:1 is plain to see and leaves gold looking gold. */
export const STAR_CONTRAST = 2;

/** The color halfway along a wash from one color to another, as browsers mix them. */
export function halfway(a: string, b: string): string {
  const [x, y] = [rgb(a), rgb(b)];
  return x && y ? toHex(x.map((v, i) => Math.round((v + y[i]) / 2)) as Rgb) : a;
}

const toHex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** Hue (0 to 360), saturation and lightness (0 to 1). */
function toHsl(c: Rgb): [number, number, number] {
  const [r, g, b] = c.map((v) => v / 255);
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

/** Lighter than this (0 to 1) is a pastel. */
const PALE = 0.72;

function fromHsl(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  }) as Rgb;
}

/**
 * `hex` as words can wear it on every one of the `grounds` (the paper, or a few points along a wash).
 * An unreadable `hex` or ground is left out of it: the color comes back as it was given. `vivid` caps
 * how saturated a darkened pastel may be (0 to 1): a fine drawing wants it calmer than words do.
 */
export function readableOn(hex: string, grounds: string[], min = WORD_CONTRAST, vivid = 0.45): string {
  const color = rgb(hex);
  const under = grounds.map(rgb).filter((g): g is Rgb => g !== null);
  if (!color || !under.length) return hex;
  const reads = (c: Rgb) => under.every((g) => contrast(c, g) >= min);
  if (reads(color)) return hex;
  const [h, saturation, l] = toHsl(color);
  // A pastel counts as strongly saturated only because it is so light: darkened as it is, blush pink turns crimson.
  const s = l > PALE ? Math.min(saturation, vivid) : saturation;
  for (let step = Math.floor(l * 100); step >= 0; step--) {
    const darker = fromHsl(h, s, step / 100);
    if (reads(darker)) return toHex(darker);
  }
  return "#000000";
}
