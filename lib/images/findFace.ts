/**
 * Finds the face in a character drawing, for the small round previews. A drawing shows the same
 * character three times side by side on a plain light background, with a close-up of the face on the
 * right (buildCharacterSheetPrompt in lib/providers/image/prompt.ts). This works on the shapes alone:
 * it tells the figures from the background, takes the one on the right, and measures its head from
 * the top down. No AI and no cost, and it works the same for a child, a grandparent or a dog.
 */

/** A square around the face, in pixels of the picture it was found in. It may reach past the picture's edges. */
export interface FaceSquare {
  x: number;
  y: number;
  side: number;
  /** Part of another view shows in the square left of `from` or right of `to` (null: nothing does). */
  from: number | null;
  to: number | null;
  /** The bare background there, as [red, green, blue]. */
  paper: Color;
}

/** A small picture as raw pixels: 3 bytes each (red, green, blue), row by row. */
export interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
}

/** The long edge of the copy the face is looked for in: enough to measure a head, quick to go through. */
export const FIND_EDGE = 360;

/** The least red, green and blue of a color that can be a background. */
const LIGHT = 140;
/**
 * How far a pixel is from the background before it counts as drawn. It follows the paper: on smooth
 * paper a pale forehead or white fur a shade away from it still counts, on grainy paper the grain doesn't.
 */
const DRAWN = { least: 9, most: 24, grains: 5 };
/** A soft edge: how much it changes from one pixel to the next, and how far off the paper it gets, at most. */
const SOFT = { step: 2, most: 40 };
/** A pixel evenly darker than the paper, down to this share of its brightness, is a soft shadow on it. */
const SHADOW = 0.84;
/** The square's side, and where its middle sits below the top of the head, in head widths. */
const SIDE = 1.5;
const MIDDLE = 0.62;
/** A figure whose head is at least this share of its height is a close-up; the rest are drawn head to toe. */
const CLOSE_UP = 0.44;
/** The most of the drawing's width one view takes up: a third is its share. */
const ONE_VIEW = 0.45;
/** A figure this much wider than the narrowest one is a close-up too, unless it is this much wider than tall (an animal from the side). */
const WIDER = 1.3;
const SIDEWAYS = 1.1;
/**
 * How deep the gap between two ears is, as a share of the close-up's height: at least, at most where the
 * head already measured right with them, and at most for a rabbit's. A white stripe down a pale face
 * looks like a gap too, but a deeper one.
 */
const EARS = { least: 0.08, most: 0.33, longest: 0.5 };
/** How much of a head lies above its widest row, in squares of that row's depth (half a circle: 1.57). */
const FULL = 1.15;

type Color = [number, number, number];
/** The bare background: its color at a place (as shares of the width and the height), and how far off it a pixel is drawn. */
interface Paper {
  at: (x: number, y: number) => Color;
  drawn: number;
}

/** The face in a character drawing, or null when the drawing isn't laid out in a way this can read. */
export function findFace(picture: Pixels): FaceSquare | null {
  const { width, height } = picture;
  const paper = paperOf(picture);
  if (!paper) return null;
  const views: Array<{ figure: Figure; head: Head; closeUp: boolean; lowered?: boolean }> = [];
  const wide = (f: Figure) => f.x1 - f.x0 + 1;
  const figures = figuresIn(picture, paper);
  for (const figure of figures) {
    const head = headOf(figure);
    // Anything else is a scrap, or two views drawn into one another.
    if (head && wide(figure) >= height * 0.12 && head.tall >= height * 0.22 && head.width <= height * 0.95 && wide(figure) <= width * ONE_VIEW) views.push({ figure, head, closeUp: head.width >= head.solid * CLOSE_UP });
  }
  if (!views.length) return null;
  // Upright ears, a bun or a tall hat can be all that was measured of a head. In a close-up, which is much
  // wider than someone drawn head to toe, the face is then lower down and bigger than that.
  const narrowest = Math.min(...views.map((v) => wide(v.figure)));
  const slimmest = Math.min(...views.map((v) => wide(v.figure) / v.head.tall));
  for (const v of views) {
    const { head } = v;
    const headToToe = wide(v.figure) < narrowest * WIDER && wide(v.figure) < head.tall * slimmest * WIDER;
    if (!v.closeUp && (headToToe || wide(v.figure) > head.tall * SIDEWAYS)) continue;
    // With ears, the head starts where the gap between them ends, and is measured from there.
    const skull = betweenEars(v.figure, head, v.closeUp ? EARS.most : EARS.longest);
    const below = skull === null ? null : headOf(v.figure, skull);
    if (skull !== null && below && below.width >= head.solid * 0.25) {
      Object.assign(head, { x: below.x, width: below.width, middle: skull - head.top + below.middle });
      v.closeUp = v.lowered = true;
    }
    if (v.closeUp) continue;
    v.closeUp = v.lowered = true;
    const missed = CLOSE_UP - head.width / head.solid;
    head.middle = Math.max(head.middle, head.solid * Math.min(0.46, 0.3 + missed * 0.8));
    head.width = Math.max(head.width, head.solid * 0.4);
    head.x = middleOf(v.figure, head.top + head.middle - head.width * 0.4, head.top + head.middle + head.width * 0.2) ?? head.x;
  }
  // The close-up is on the right. When that figure is drawn head to toe, the views came in another
  // order: then it is the one that is mostly head, or failing that the biggest head there is.
  const last = views[views.length - 1];
  // (An animal from the side is wide and low, so its whole body passes for a head.)
  const closeUps = views.filter((v) => v.closeUp);
  const upright = closeUps.filter((v) => v === last || wide(v.figure) <= v.head.tall * SIDEWAYS);
  const biggest = (upright.length ? upright : closeUps.length ? closeUps : views).reduce((a, b) => (b.head.width > a.head.width ? b : a));
  const view = last.closeUp ? last : biggest;
  let { head } = view;
  // A close-up painted on a circle or a wash of color: the head is looked for again on top of that.
  const wash = view.lowered ? null : backdropOf(picture, view.figure);
  if (wash) {
    const on = figuresIn(picture, { at: () => wash, drawn: paper.drawn }, view.figure);
    const inner = on.map((f) => headOf(f)).filter((h): h is Head => !!h && h.width >= head.width * 0.25 && h.width < head.width && h.top < head.top + head.middle);
    if (inner.length) head = inner.reduce((a, b) => (b.width > a.width ? b : a));
  }
  const side = head.width * SIDE;
  const [x, y] = [head.x - side / 2, head.top + head.middle - side / 2];
  const { x0, x1, cut } = view.figure;
  /** Whether anyone else is drawn in the square between two columns. */
  const others = (left: number, right: number) =>
    figures.some((f) => {
      if (f === view.figure) return false;
      for (let row = Math.max(0, Math.floor(y)); row < Math.min(height, y + side); row++) if (f.left[row] <= right && f.right[row] >= left) return true;
      return false;
    });
  const at = paper.at((x0 + x1) / 2 / width, head.top / height);
  return {
    x,
    y,
    side,
    from: x < x0 && (cut || others(x, x0 - 1)) ? x0 : null,
    to: x + side > x1 && others(x1 + 1, x + side) ? x1 : null,
    paper: at.map((c) => Math.round(Math.min(255, Math.max(0, c)))) as Color,
  };
}

/** One drawn figure: for each row, how far left and right it reaches (right < left: nothing there). */
interface Figure {
  left: Int32Array;
  right: Int32Array;
  /** For each column, the first row it is drawn in (the picture's height: none). */
  highest: Int32Array;
  x0: number;
  x1: number;
  /** Another view touches it on the left and was cut off there. */
  cut: boolean;
}

interface Head {
  /** The middle of the head from side to side, its top, how far below that the face's middle is, and its width. */
  x: number;
  top: number;
  middle: number;
  width: number;
  /** How tall the whole figure is. */
  tall: number;
  /** The same without what is drawn apart from it, above or below (the longest stretch of rows with no gap). */
  solid: number;
}

/**
 * The head at the top of a figure. A head is about as wide halfway down as it is tall to there and
 * back, so its width is where "how wide" meets "twice how far down". The lowest such row counts:
 * ears, a bun or a tuft of hair meet it higher up, while a neck and shoulders never do. With
 * little above such a row for its depth, it is a pair of arms held out, not a head. With `from`, what is
 * above that row doesn't count.
 */
function headOf(f: Figure, from = 0): Head | null {
  const rows = f.left.length;
  let top = from;
  while (top < rows && f.right[top] < f.left[top]) top++;
  let bottom = rows - 1;
  while (bottom > top && f.right[bottom] < f.left[bottom]) bottom--;
  const tall = bottom - top + 1;
  if (tall < 8) return null;
  const reach = (row: number) => (f.right[row] < f.left[row] ? 0 : f.right[row] - f.left[row] + 1);
  let [half, arms, above] = [0, 0, reach(top)];
  for (let d = 1; d <= tall * 0.62; d++) {
    above += reach(top + d);
    if (reach(top + d) < d * 2) continue;
    if (above >= d * d * FULL) half = d;
    else arms = d;
  }
  // A head this small under a wide row is only the tip of one that is pale at the top.
  if (half < arms * 0.35) half = arms;
  if (!half) return null;
  let [solid, run] = [0, 0];
  for (let row = top; row <= bottom; row++) solid = Math.max(solid, (run = reach(row) ? run + 1 : 0));
  const x = middleOf(f, top + half * 0.3, top + half * 1.3);
  return x !== null ? { x, top, middle: half * 2 * MIDDLE, width: half * 2, tall, solid } : null;
}

/** The row where the gap between two ears (or horns, or two buns) ends, or null when a figure has no such pair on top. `most` is the deepest it can be, as a share of the height. */
function betweenEars(f: Figure, head: Head, most: number): number | null {
  const columns = f.x1 - f.x0 + 1;
  // The highest point left of each column, and right of it: a gap lies below both.
  const [left, right] = [new Int32Array(columns), new Int32Array(columns)];
  for (let i = 0; i < columns; i++) left[i] = Math.min(i ? left[i - 1] : Infinity, f.highest[f.x0 + i]);
  for (let i = columns - 1; i >= 0; i--) right[i] = Math.min(i < columns - 1 ? right[i + 1] : Infinity, f.highest[f.x0 + i]);
  let [at, deepest] = [-1, 0];
  // Only near the middle, with both sides about as high: something held up beside the head isn't an ear.
  for (let i = Math.round(columns * 0.3); i <= columns * 0.7; i++) {
    const depth = f.highest[f.x0 + i] - Math.max(left[i], right[i]);
    if (depth > deepest && Math.abs(left[i] - right[i]) < depth * 0.5) [at, deepest] = [i, depth];
  }
  return deepest >= head.solid * EARS.least && deepest <= head.solid * most ? f.highest[f.x0 + at] : null;
}

/** The middle of a figure from side to side, between two rows (the usual one: half are further left, half further right). */
function middleOf(f: Figure, from: number, to: number): number | null {
  const mids: number[] = [];
  for (let row = Math.max(0, Math.round(from)); row <= Math.min(f.left.length - 1, Math.round(to)); row++) if (f.right[row] >= f.left[row]) mids.push((f.left[row] + f.right[row]) / 2);
  mids.sort((a, b) => a - b);
  return mids.length ? mids[Math.floor(mids.length / 2)] : null;
}

/**
 * The color a figure stands on when it has a backdrop of its own: nearly all of its outer edge is one
 * light color. A character's edge is hair, skin, clothes and pen lines, so it has no such color.
 */
function backdropOf({ data, width, height }: Pixels, f: Figure): Color | null {
  const edge: Color[] = [];
  for (let y = 0; y < height; y++) {
    if (f.right[y] - f.left[y] < 12) continue;
    for (const x of [f.left[y] + 4, f.right[y] - 4]) {
      const i = (y * width + x) * 3;
      edge.push([data[i], data[i + 1], data[i + 2]]);
    }
  }
  if (edge.length < 20) return null;
  const middle = [0, 1, 2].map((c) => edge.map((e) => e[c]).sort((a, b) => a - b)[edge.length >> 1]) as Color;
  const same = edge.filter((e) => e.every((v, c) => Math.abs(v - middle[c]) <= 12)).length;
  return Math.min(...middle) >= LIGHT && same >= edge.length * 0.7 ? middle : null;
}

/** The figures drawn on `paper`, from left to right. With `inside`, only what is drawn within that figure. */
function figuresIn(picture: Pixels, paper: Paper, inside?: Figure): Figure[] {
  const { width, height } = picture;
  const drawn = drawnPixels(picture, paper);
  if (inside) for (let i = 0; i < drawn.length; i++) if (i % width < inside.left[Math.floor(i / width)] || i % width > inside.right[Math.floor(i / width)]) drawn[i] = 0;
  clearRuledLines(drawn, width, height);
  // Pieces that touch, each with the box it sits in.
  const piece = new Int32Array(width * height);
  const pieces: Array<{ id: number; x0: number; x1: number; y0: number; y1: number; area: number }> = [];
  const queue = new Int32Array(width * height);
  for (let start = 0; start < drawn.length; start++) {
    if (!drawn[start] || piece[start]) continue;
    const p = { id: pieces.length + 1, x0: width, x1: 0, y0: height, y1: 0, area: 0 };
    let [head, tail] = [0, 0];
    queue[tail++] = start;
    piece[start] = p.id;
    while (head < tail) {
      const at = queue[head++];
      const [x, y] = [at % width, Math.floor(at / width)];
      p.area++;
      p.x0 = Math.min(p.x0, x);
      p.x1 = Math.max(p.x1, x);
      p.y0 = Math.min(p.y0, y);
      p.y1 = Math.max(p.y1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (drawn[next] && !piece[next]) {
            piece[next] = p.id;
            queue[tail++] = next;
          }
        }
      }
    }
    pieces.push(p);
  }
  const wide = (p: { x0: number; x1: number }) => p.x1 - p.x0 + 1;
  // Specks are not part of anyone.
  const kept = pieces.filter((p) => p.area >= width * height * 0.0012);
  // Pieces above one another belong to one figure (a face with pale skin can come apart from its hair).
  const groups: Array<{ x0: number; x1: number; y0: number; y1: number; ids: Set<number>; area: number }> = [];
  for (const p of kept.sort((a, b) => b.area - a.area)) {
    const g = groups.find((q) => Math.min(q.x1, p.x1) - Math.max(q.x0, p.x0) + 1 > Math.min(wide(p), wide(q)) * 0.5);
    // A frame's edge, a patch of color or a caption above or below someone is not part of them.
    if (g && p.area < g.area * 0.1 && Math.max(g.y0 - p.y1, p.y0 - g.y1) > height * 0.03) continue;
    if (g) {
      g.y0 = Math.min(g.y0, p.y0);
      g.y1 = Math.max(g.y1, p.y1);
      g.x0 = Math.min(g.x0, p.x0);
      g.x1 = Math.max(g.x1, p.x1);
      g.ids.add(p.id);
      g.area += p.area;
    } else groups.push({ x0: p.x0, x1: p.x1, y0: p.y0, y1: p.y1, ids: new Set([p.id]), area: p.area });
  }
  const most = Math.max(0, ...groups.map((g) => g.area));
  const figures: Figure[] = [];
  for (const g of groups.filter((q) => q.area >= most * 0.12).sort((a, b) => a.x0 + a.x1 - b.x0 - b.x1)) {
    const inGroup = (x: number, y: number) => g.ids.has(piece[y * width + x]);
    // Views drawn so close that they touch: the close-up starts where the least is drawn. (One that ends
    // before 80% is the middle view alone, with the close-up beside it.)
    let from = g.x0;
    if (!inside && g.x0 < width * 0.5 && g.x1 > width * 0.8) {
      let least = Infinity;
      for (let x = Math.round(width * 0.52); x <= Math.round(width * 0.78); x++) {
        let n = 0;
        for (let y = 0; y < height; y++) if (inGroup(x, y)) n++;
        if (n <= least) [least, from] = [n, x];
      }
    }
    const f: Figure = { left: new Int32Array(height).fill(width), right: new Int32Array(height).fill(-1), highest: new Int32Array(width).fill(height), x0: from, x1: g.x1, cut: from > g.x0 };
    for (let y = 0; y < height; y++) {
      for (let x = from; x <= g.x1; x++) {
        if (!inGroup(x, y)) continue;
        f.left[y] = Math.min(f.left[y], x);
        f.right[y] = x;
        f.highest[x] = Math.min(f.highest[x], y);
      }
    }
    figures.push(f);
  }
  return figures;
}

/** Wipes lines ruled around or between the views: nearly as long as the picture, and thin, with little drawn right beside them. */
function clearRuledLines(drawn: Uint8Array, width: number, height: number) {
  const wipe = (across: number, along: number, at: (a: number, b: number) => number) => {
    const share = Array.from({ length: across }, (_, a) => {
      let n = 0;
      for (let b = 0; b < along; b++) n += drawn[at(a, b)];
      return n / along;
    });
    for (let a = 0; a < across; a++) {
      if (share[a] < 0.85) continue;
      let end = a;
      while (end + 1 < across && share[end + 1] >= 0.85) end++;
      // The rows or columns next to it are faint edges of the line, so what counts is a little further off.
      const beside = Math.max(share[a - 3] ?? 0, share[end + 3] ?? 0);
      if (end - a < 5 && beside < 0.6) for (let k = Math.max(0, a - 1); k <= Math.min(across - 1, end + 1); k++) for (let b = 0; b < along; b++) drawn[at(k, b)] = 0;
      a = end;
    }
  };
  wipe(width, height, (x, y) => y * width + x);
  wipe(height, width, (y, x) => y * width + x);
}

/** The bare background of a drawing, or null when it has no plain light one. */
function paperOf({ data, width, height }: Pixels): Paper | null {
  const n = width * height;
  // The background is the most common light color.
  const seen = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const [r, g, b] = [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]];
    if (Math.min(r, g, b) < LIGHT) continue;
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    seen.set(bin, (seen.get(bin) ?? 0) + 1);
  }
  let [common, times] = [-1, 0];
  for (const [bin, count] of seen) if (count > times) [common, times] = [bin, count];
  if (common < 0) return null;
  const flat = [((common >> 10) & 31) * 8 + 4, ((common >> 5) & 31) * 8 + 4, (common & 31) * 8 + 4];
  // Painted paper is rarely one even color: a slope from side to side and from top to bottom, for each of
  // red, green and blue, is fitted to the pixels near it (twice, as the first fit brings in more of them).
  let slope = flat.map((c) => [c, 0, 0]);
  for (let pass = 0; pass < 2; pass++) {
    const s = { n: 0, x: 0, y: 0, xx: 0, xy: 0, yy: 0, v: [0, 0, 0], xv: [0, 0, 0], yv: [0, 0, 0] };
    for (let i = 0; i < n; i++) {
      const [x, y] = [(i % width) / width, Math.floor(i / width) / height];
      let near = true;
      for (let c = 0; c < 3 && near; c++) near = Math.abs(data[i * 3 + c] - (slope[c][0] + slope[c][1] * x + slope[c][2] * y)) <= DRAWN.most;
      if (!near) continue;
      s.n++;
      s.x += x;
      s.y += y;
      s.xx += x * x;
      s.xy += x * y;
      s.yy += y * y;
      for (let c = 0; c < 3; c++) {
        const v = data[i * 3 + c];
        s.v[c] += v;
        s.xv[c] += x * v;
        s.yv[c] += y * v;
      }
    }
    if (s.n < n * 0.15) return null;
    slope = [0, 1, 2].map((c) => solve3([[s.n, s.x, s.y], [s.x, s.xx, s.xy], [s.y, s.xy, s.yy]], [s.v[c], s.xv[c], s.yv[c]]) ?? [flat[c], 0, 0]);
  }
  const at = (x: number, y: number) => slope.map(([a, bx, by]) => a + bx * x + by * y) as Color;
  // The grain: how far off that color the paper itself usually is. (Half of the bare pixels are closer.)
  const off: number[] = new Array(DRAWN.most + 1).fill(0);
  let bare = 0;
  for (let i = 0; i < n; i++) {
    const p = at((i % width) / width, Math.floor(i / width) / height);
    const far = Math.max(...p.map((v, c) => Math.abs(data[i * 3 + c] - v)));
    if (far > DRAWN.most) continue;
    off[Math.floor(far)]++;
    bare++;
  }
  let [grain, seenOff] = [0, off[0]];
  while (seenOff < bare / 2) seenOff += off[++grain];
  return { at, drawn: Math.min(DRAWN.most, Math.max(DRAWN.least, (grain + 1) * DRAWN.grains)) };
}

/** Which pixels are drawn on (1) and which are bare background or a soft shadow on it (0). */
function drawnPixels({ data, width, height }: Pixels, paper: Paper): Uint8Array {
  const drawn = new Uint8Array(width * height);
  for (let i = 0; i < drawn.length; i++) {
    const p = paper.at((i % width) / width, Math.floor(i / width) / height);
    let [far, least, most] = [0, Infinity, 0];
    for (let c = 0; c < 3; c++) {
      const v = data[i * 3 + c];
      const share = v / Math.max(1, p[c]);
      far = Math.max(far, Math.abs(v - p[c]));
      least = Math.min(least, share);
      most = Math.max(most, share);
    }
    // (Higher up, an even gray that has an edge is white fur or white clothes, not a shadow on the floor.)
    drawn[i] = far > paper.drawn && !(i > drawn.length * 0.6 && least > SHADOW && most - least < 0.05) ? 1 : 0;
  }
  clearSoftEdges({ data, width, height }, paper, drawn);
  return drawn;
}

/** Wipes what fades out into the background, like a wash of color or a glow behind someone: a person has an edge. */
function clearSoftEdges({ data, width, height }: Pixels, paper: Paper, drawn: Uint8Array) {
  const queue: number[] = [];
  for (let i = 0; i < drawn.length; i++) if (!drawn[i]) queue.push(i);
  while (queue.length) {
    const i = queue.pop()!;
    const [x, y] = [i % width, Math.floor(i / width)];
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (!drawn[next]) continue;
      const p = paper.at(nx / width, ny / height);
      let soft = true;
      for (let c = 0; c < 3 && soft; c++) soft = Math.abs(data[next * 3 + c] - data[i * 3 + c]) <= SOFT.step && Math.abs(data[next * 3 + c] - p[c]) <= SOFT.most;
      if (soft) {
        drawn[next] = 0;
        queue.push(next);
      }
    }
  }
}

/** Solves three equations with three unknowns, or null when they don't settle it. */
function solve3(m: number[][], v: number[]): number[] | null {
  const det = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m);
  if (Math.abs(d) < 1e-9) return null;
  return [0, 1, 2].map((k) => det(m.map((row, r) => row.map((x, c) => (c === k ? v[r] : x)))) / d);
}
