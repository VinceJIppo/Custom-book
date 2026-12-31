/** Where the stars of a digital gift sit and fly (components/gift/GiftOpening.tsx). Fixed, so the server and the browser draw the same sky. */
type Color = "butter" | "cream" | "ballet";

/** The sky, by percentage of the window: a full row overhead, then only down the two sides, never behind the words. */
export const SKY: Array<[color: Color, left: number, top: number, size: number, turn: number]> = [
  ["butter", 6, 4, 24, -12],
  ["cream", 17, 2.5, 14, 14],
  ["cream", 29, 5, 16, -20],
  ["butter", 41, 2.5, 20, 18],
  ["ballet", 54, 4.5, 14, -8],
  ["cream", 66, 2.5, 16, 22],
  ["butter", 78, 5, 24, -6],
  ["cream", 91, 3, 15, 30],
  ["ballet", 3, 15, 13, -16],
  ["butter", 95, 14, 22, 10],
  ["butter", 8, 27, 18, 24],
  ["cream", 92, 28, 13, -10],
  ["cream", 3, 41, 15, 16],
  ["ballet", 96, 43, 13, -24],
  ["butter", 6, 56, 14, 8],
  ["butter", 93, 58, 17, -14],
];

export const SKY_DOTS: Array<[color: "butter" | "cream", left: number, top: number, size: number]> = [
  ["cream", 12, 6, 3],
  ["butter", 23, 7, 4],
  ["cream", 35, 1.5, 3],
  ["butter", 48, 6.5, 3],
  ["cream", 60, 1.5, 4],
  ["butter", 72, 7, 3],
  ["cream", 85, 1.5, 3],
  ["butter", 97, 8, 3],
  ["cream", 6, 21, 3],
  ["butter", 91, 21, 4],
  ["butter", 2, 34, 3],
  ["cream", 97, 35, 3],
  ["cream", 8, 48, 3],
  ["butter", 92, 50, 3],
];

/** The stars printed on one half of the wrapping paper, by percentage of it (the other half is its mirror). */
export const PAPER_STARS: Array<[left: number, top: number, size: number, turn: number]> = [
  [22, 11, 15, -12],
  [68, 20, 10, 18],
  [38, 34, 11, 26],
  [14, 47, 9, -20],
  [30, 64, 14, 12],
  [72, 72, 10, -14],
  [16, 84, 10, 20],
  [50, 91, 13, -8],
];

/** The stars that fly out: which way (0 is right, 90 is down), how far (in hundredths of the window's shorter side), how big and how long they wait. */
export const BURST: Array<[color: Color, angle: number, far: number, size: number, wait: number]> = Array.from({ length: 34 }, (_, i) => [
  (["butter", "cream", "butter", "ballet"] as const)[i % 4],
  // The golden angle spreads them evenly with no pattern to the eye.
  Math.round((i * 137.5) % 360),
  26 + ((i * i * 7 + i * 13) % 37),
  14 + ((i * 7) % 20),
  0.02 * (i % 9),
]);
