/**
 * The pen the back cover's frame is drawn with: lines with a little life in them, as solid shapes in
 * inches. A shape prints the same on every press (a stroke this thin may not), and needs no transparency.
 * The same numbers always draw the same line, so a book looks the same on screen and in every printing.
 */

export type Point = [number, number];

/** A number for a path: three decimals (a thousandth of an inch), no trailing zeros. */
export const num = (v: number) => String(Math.round(v * 1000) / 1000 || 0);

/** Points along a straight line, close enough together to carry the pen's wobble. */
export function straight(a: Point, b: Point, step = 0.22): Point[] {
  const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
}

/** Points along a cubic curve from `a` to `d`. */
export function curve(a: Point, b: Point, c: Point, d: Point, n = 12): Point[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const u = 1 - t;
    const at = (k: 0 | 1) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k];
    return [at(0), at(1)];
  });
}

/** Several runs of points as one, each starting where the last one ended. */
export const join = (...runs: Point[][]): Point[] => runs.flatMap((run, i) => (i ? run.slice(1) : run));
export const reversed = (run: Point[]): Point[] => [...run].reverse();

/** Half of half a point, in inches: no line ever prints thinner than twice this. */
const HAIRLINE = 0.0037;

/**
 * One stroke of the pen along `points`, `width` inches wide, as a closed path. `wobble` is how far the
 * hand strays, `taper` how much of each end thins away (inches), and `seed` makes one stroke differ from
 * the next.
 */
export function stroke(points: Point[], width: number, { wobble = 0.004, taper = [0, 0], seed = 1 }: { wobble?: number; taper?: [number, number]; seed?: number } = {}): string {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  const length = along[along.length - 1];
  const left: Point[] = [];
  const right: Point[] = [];
  points.forEach((p, i) => {
    const before = points[Math.max(0, i - 1)];
    const after = points[Math.min(points.length - 1, i + 1)];
    const d = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1;
    const across: Point = [-(after[1] - before[1]) / d, (after[0] - before[0]) / d];
    const s = along[i];
    const stray = wobble * (Math.sin(s * 2.1 + seed * 1.7) * 0.6 + Math.sin(s * 5.3 + seed * 4.1) * 0.4);
    let half = (width / 2) * (1 + 0.16 * Math.sin(s * 3.7 + seed) + 0.1 * Math.sin(s * 8.9 + seed * 2.3));
    for (const [end, from] of [[taper[0], s], [taper[1], length - s]]) if (end && from < end) half = Math.max(HAIRLINE, half * Math.sin((from / end) * (Math.PI / 2)));
    left.push([p[0] + across[0] * (stray + half), p[1] + across[1] * (stray + half)]);
    right.push([p[0] + across[0] * (stray - half), p[1] + across[1] * (stray - half)]);
  });
  // Round the outline: each point pulls a curve between the middles of its two sides.
  const ring = [...left, ...right.reverse()];
  const middle = (a: Point, b: Point) => `${num((a[0] + b[0]) / 2)} ${num((a[1] + b[1]) / 2)}`;
  return `M${middle(ring[ring.length - 1], ring[0])}${ring.map((p, i) => `Q${num(p[0])} ${num(p[1])} ${middle(p, ring[(i + 1) % ring.length])}`).join("")}Z`;
}

/** The brand's hand-printed star (storystar-brand/BRAND.md, section 8), about 20 units across. */
export const STAR = "M0.06,-10.12 L3.19,-4.30 L9.77,-3.06 L4.71,1.53 L6.11,8.47 L0.05,5.41 L-5.81,8.10 L-4.97,1.60 L-9.07,-2.88 L-2.95,-4.15Z";

/** A young moon of this radius: two arcs that meet at its horns. */
export const crescent = (r: number) =>
  `M${num(r * 0.64)} ${num(-r * 0.766)}A${num(r)} ${num(r)} 0 1 0 ${num(r * 0.64)} ${num(r * 0.766)}A${num(r * 0.84)} ${num(r * 0.84)} 0 1 1 ${num(r * 0.64)} ${num(-r * 0.766)}Z`;

/** One leaf from its stalk at 0,0, pointing right: a single flat shape, as cut in a small block. */
export function leaf(length: number): string {
  const w = length * 0.34;
  return `M0 0C${num(length * 0.2)} ${num(-w)} ${num(length * 0.64)} ${num(-w * 0.8)} ${num(length)} 0C${num(length * 0.64)} ${num(w * 0.62)} ${num(length * 0.22)} ${num(w * 0.74)} 0 0Z`;
}
