import type { CSSProperties } from "react";
import { WORDMARK_SVG_INNER, WORDMARK_VIEWBOX } from "@/lib/brand/wordmark";
import type { BookView } from "@/lib/books/viewTypes";
import type { Box } from "@/lib/print/geometry";
import { backWords } from "./backWords";
import { STAR, crescent, curve, join, leaf, num, reversed, straight, stroke, type Point } from "./pen";
import { LINE_CONTRAST, contrast, readableOn, rgb } from "./wordColor";

const inch = (n: number) => `calc(var(--in) * ${n.toFixed(4)})`;
const at = (x: number, y: number, width: number, height: number): CSSProperties => ({ left: inch(x), top: inch(y), width: inch(width), height: inch(height) });

/** The frame's width, and the room its loops need outside it. */
export const FRAME_W = 5.84;
const LOOP_ROOM = 0.38;
/** The frame sits this much above the middle of the board, where the eye puts the middle. */
const LIFT = 0.2;
/** The words' column inside the frame. */
const WORDS_W = 5.4;
/** The wordmark's width. Its letters sit left of its middle, since its little star counts in the width: NUDGE centers them. */
const MARK_W = 1.7;
const MARK_H = (MARK_W * 92) / 345;
const MARK_NUDGE = (MARK_W * (172.5 - 154)) / 345;

/** Hue (0 to 360), how colorful (0 for gray, 1 for the strongest) and how far from the paper. */
function facts(hex: string, paper: string) {
  const [r, g, b] = (rgb(hex) ?? [0, 0, 0]).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { hue: h * 60, color: d, apart: contrast(rgb(hex) ?? [0, 0, 0], rgb(paper) ?? [255, 255, 255]) };
}

/** The second ink is a leaf, not a word or an outline: it may be a little lighter. */
const LEAF_CONTRAST = 2.6;

/**
 * Two inks from the story's own colors, as a small press would use: one for the frame and its star,
 * one for the inner line and the leaves (a green, when the story has one). A pale yellow or sand is
 * passed over, since it turns to mud when it is dark enough to see, and a pastel is darkened gently.
 */
export function frameInks(palette: string[], paper: string): { frame: string; leaves: string } {
  const colors = palette.filter((c) => rgb(c));
  const clean = colors.filter((c) => {
    const { hue, color, apart } = facts(c, paper);
    return !(apart < 2 && color > 0.05 && hue > 25 && hue < 70);
  });
  const frame = clean[0] ?? colors[0] ?? "#4b3a3c";
  const rest = clean.filter((c) => c !== frame);
  const green = rest.find((c) => {
    const { hue, color } = facts(c, paper);
    return color >= 0.08 && hue >= 75 && hue <= 170;
  });
  const leaves = green ?? rest.find((c) => facts(c, paper).color > 0.06) ?? frame;
  return { frame: readableOn(frame, [paper], LINE_CONTRAST, 0.3), leaves: readableOn(leaves, [paper], LEAF_CONTRAST, 0.25) };
}

const Star = ({ x, y, size, turn, fill }: { x: number; y: number; size: number; turn: number; fill: string }) => (
  <path d={STAR} transform={`translate(${num(x)} ${num(y)}) rotate(${turn}) scale(${num(size / 20)})`} fill={fill} stroke={fill} strokeWidth="1.8" strokeLinejoin="round" />
);

const Leaf = ({ x, y, deg, length, fill }: { x: number; y: number; deg: number; length: number; fill: string }) => <path d={leaf(length)} transform={`translate(${num(x)} ${num(y)}) rotate(${num(deg)})`} fill={fill} />;

/** A sprig along a curve: six pairs of leaves, smaller toward the tip. They sit on the curve's own points, so it needs plenty. */
function Sprig({ points, fill }: { points: Point[]; fill: string }) {
  const size = 0.185;
  const on = (t: number) => {
    const i = Math.min(points.length - 2, Math.floor(t * (points.length - 1)));
    const [a, b] = [points[i], points[i + 1]];
    return { x: a[0], y: a[1], deg: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI };
  };
  const tip = on(1);
  return (
    <g>
      {[0, 1, 2, 3, 4, 5].flatMap((i) =>
        [-1, 1].map((side) => {
          const p = on(0.13 + 0.15 * i + (side > 0 ? 0.03 : 0));
          return <Leaf key={`${i}${side}`} x={p.x} y={p.y} deg={p.deg + side * (44 - 2 * i)} length={size * (1 - 0.075 * i) * (side > 0 ? 0.92 : 1)} fill={fill} />;
        }),
      )}
      <Leaf x={tip.x} y={tip.y} deg={tip.deg} length={size * 0.72} fill={fill} />
      <path d={stroke(points, 0.018, { wobble: 0.001, taper: [0, 0.3] })} fill={fill} />
    </g>
  );
}

/**
 * The frame, drawn in inches from its own top left corner: an outer line that loops once at every
 * corner and an inner one with round corners. Both open at the top for a star between two sprigs, and
 * at the foot for the wordmark, or on the title page (`foot="star"`) for one small star. The bright
 * older looks have bold titles and full pictures, so theirs is drawn with a heavier pen and only stars.
 */
export function Frame({ height, classic, moon, inks, foot: footed = "wordmark" }: { height: number; classic: boolean; moon: boolean; inks: { frame: string; leaves: string }; foot?: "wordmark" | "star" }) {
  const heavy = classic ? 1.6 : 1;
  const [mid, right, foot] = [FRAME_W / 2, FRAME_W, height];
  // How far each side of the middle the line stops: at the top for the sprigs, at the foot for the wordmark.
  const topGap = classic ? 1.12 : 1.42;
  const footGap = footed === "star" ? 0.2 : 1.21;

  /** The line runs past the corner, loops once and comes back, as a pen does. */
  const turn = 0.34;
  const loop = (x: number, y: number, sx: number, sy: number): Point[] => {
    const half = curve([-turn, 0], [-turn + 0.6, 0], [0.415, 0.185], [0.3, 0.3], 9);
    return join(half, reversed(half).map(([u, v]): Point => [v, u])).map(([u, v]): Point => [x + sx * u, y + sy * v]);
  };
  /** One half of the outer line, from the top ornament round to the wordmark. */
  const outer = (x: number, sx: number) =>
    join(straight([mid + sx * topGap, 0], [x - sx * turn, 0]), loop(x, 0, sx, -1), straight([x, turn], [x, foot - turn]), reversed(loop(x, foot, sx, 1)), straight([x - sx * turn, foot], [mid + sx * footGap, foot]));

  const gap = 0.135;
  const corner = 0.16;
  const round = (x: number, y: number, sx: number, sy: number) => curve([x - sx * corner, y], [x - sx * corner * 0.4, y], [x, y - sy * corner * 0.4], [x, y - sy * corner], 5);
  /** One half of the inner line. */
  const inner = (x: number, sx: number) =>
    join(
      straight([mid + sx * (topGap + 0.06), gap], [x - sx * corner, gap]),
      round(x, gap, sx, -1),
      straight([x, gap + corner], [x, foot - gap - corner]),
      reversed(round(x, foot - gap, sx, 1)),
      straight([x - sx * corner, foot - gap], [mid + sx * (footGap + 0.02), foot - gap]),
    );

  const box: Box = { x: -LOOP_ROOM, y: -LOOP_ROOM, width: FRAME_W + 2 * LOOP_ROOM, height: height + 2 * LOOP_ROOM };
  return (
    <svg className="bk-back-frame" viewBox={`${box.x} ${box.y} ${num(box.width)} ${num(box.height)}`} style={at(box.x, box.y, box.width, box.height)} aria-hidden>
      {/* Each half has its own hand (seed), so neither is the other's mirror image. */}
      <path d={stroke(inner(gap, -1), 0.017 * heavy, { wobble: 0.003, taper: [0.35, 0.35], seed: 2 })} fill={inks.leaves} />
      <path d={stroke(inner(right - gap, 1), 0.017 * heavy, { wobble: 0.003, taper: [0.35, 0.35], seed: 5 })} fill={inks.leaves} />
      <path d={stroke(outer(0, -1), 0.024 * heavy, { taper: [0.2, 0.3], seed: 1 })} fill={inks.frame} />
      <path d={stroke(outer(right, 1), 0.024 * heavy, { taper: [0.2, 0.3], seed: 4 })} fill={inks.frame} />
      {moon ? <path d={crescent(0.21)} transform={`translate(${num(mid + 0.03)} -0.02) rotate(-24)`} fill={inks.frame} /> : <Star x={mid} y={-0.01} size={classic ? 0.44 : 0.38} turn={-8} fill={inks.frame} />}
      {footed === "star" && <Star x={mid} y={foot} size={classic ? 0.24 : 0.2} turn={6} fill={inks.frame} />}
      {[-1, 1].map((sx) =>
        classic ? (
          <g key={sx}>
            <Star x={mid + sx * 0.47} y={0} size={0.2} turn={sx * 14} fill={inks.leaves} />
            <Star x={mid + sx * 0.78} y={0} size={0.14} turn={sx * 30} fill={inks.frame} />
          </g>
        ) : (
          <g key={sx}>
            <Sprig points={curve([mid + sx * (topGap + 0.06), 0], [mid + sx * 1.12, -0.01], [mid + sx * 0.82, 0.12], [mid + sx * 0.46, -0.06], 26)} fill={inks.leaves} />
            {/* A last pair of leaves where the line opens at the foot. */}
            {[[0.2, 36, 0.16], [0.17, -36, 0.145], [0.03, 0, 0.13]].map(([dx, deg, length]) => (
              <Leaf key={dx} x={mid + sx * (footGap + dx)} y={foot} deg={sx < 0 ? deg : 180 - deg} length={length} fill={inks.leaves} />
            ))}
          </g>
        ),
      )}
    </svg>
  );
}

/** A swelled rule: thin, thick, thin, in one stroke. */
export const Rule = ({ width, fill }: { width: number; fill: string }) => (
  <svg className="bk-back-rule" viewBox="-0.6 -0.1 1.2 0.2" aria-hidden>
    <path d={stroke(curve([-0.56, 0.015], [-0.2, -0.05], [0.2, 0.05], [0.56, -0.015]), width, { wobble: 0, taper: [0.5, 0.5] })} fill={fill} />
  </svg>
);

export const moonStory = (title: string) => /\bmoon\b/i.test(title);

/**
 * Every back cover, in print and on screen: a fine drawn frame in the story's own colors on the same
 * paper as the front, with the book's title and its words inside and StoryStar's name and web address
 * at the foot. It goes in a box the size of `safe` (the area where text may go), centered, so it stays
 * clear of the corner where a printer may add a small code. `color` is the story's color as words can
 * wear it on this paper, for the title (the painted look's stylesheet gives every title its own rose).
 */
export function BackCoverContent({ book, look, paper, color, safe }: { book: Pick<BookView, "title" | "backBlurb" | "siteAddress" | "palette">; look: string; paper: string; color: string; safe: Pick<Box, "width" | "height"> }) {
  const classic = look === "classic";
  const inks = frameInks(book.palette, paper);
  const set = backWords(book.title, book.backBlurb, classic);
  const mid = safe.width / 2;
  const top = safe.height / 2 - LIFT - set.frame / 2;
  return (
    <>
      <div style={at(mid - FRAME_W / 2, top, FRAME_W, set.frame)}>
        {/* A story about the moon gets a moon where the others have a star. */}
        <Frame height={set.frame} classic={classic} moon={!classic && moonStory(book.title)} inks={inks} />
      </div>
      <div className="bk-back-words" style={at(mid - WORDS_W / 2, top + 0.34, WORDS_W, set.frame - 0.72)}>
        <div style={{ color }}>
          <h2 className="bk-display" style={{ fontSize: inch(set.title) }}>
            {book.title}
          </h2>
        </div>
        <Rule width={classic ? 0.036 : 0.026} fill={inks.leaves} />
        {/* bk-text: the shared fitter shrinks the words if they ever need more room than the frame has. It
            remembers the first size it saw, so words set at a new size are a new element (key). */}
        <p key={set.size} className="bk-text bk-back-blurb" style={{ fontSize: inch(set.size) }}>
          {set.lines.join("\n")}
        </p>
      </div>
      <div className="bk-back-foot" style={at(mid - 1.05, top + set.frame - MARK_H / 2 - 0.04, 2.1, MARK_H + 0.45)} data-testid="back-brand">
        {/* Inline vector art: crisp at any size, and nothing extra for the print renderer to fetch. */}
        <svg
          className="bk-back-mark"
          viewBox={WORDMARK_VIEWBOX}
          role="img"
          aria-label="storystar"
          style={{ left: inch(MARK_NUDGE), width: inch(MARK_W), height: inch(MARK_H) }}
          dangerouslySetInnerHTML={{ __html: WORDMARK_SVG_INNER }}
        />
        <p className="bk-back-url">{book.siteAddress}</p>
      </div>
    </>
  );
}
