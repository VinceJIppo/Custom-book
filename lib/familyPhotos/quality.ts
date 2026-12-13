/**
 * How good a found face is to draw from (pure, no browser APIs): its size in the photo, how sharp
 * it is, and how sure the detector is. The grid shows the best faces first.
 */

/** The side of the grey patch sharpness is measured on (components/familyPhotos/engine.ts draws it). */
export const SHARP_PATCH = 64;
/**
 * The variance of the Laplacian (on 0 to 255 grey levels, over a SHARP_PATCH square of the face)
 * that counts as fully sharp. Measured in Chromium on the e2e family photos (2400 x 1600): the
 * in-focus faces gave 1,200 to 2,700; blurred by 4 px (Gaussian sigma) 400 to 1,000; by 10 px 50
 * to 170; by 20 px about 16.
 */
export const SHARP_FULL = 1500;
/** A face this many pixels tall (or more) in the photo gets the whole size share of the score. */
export const QUALITY_FULL_HEIGHT = 400;

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Grey levels (0 to 255) from RGBA pixels such as canvas ImageData.data (Rec. 601 luma). */
export function toGrey(rgba: ArrayLike<number>): Float32Array {
  const grey = new Float32Array(Math.floor(rgba.length / 4));
  for (let i = 0; i < grey.length; i++) {
    grey[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  return grey;
}

/**
 * The variance of the 4-neighbour Laplacian over the inner pixels of a grey patch (row by row,
 * `width` by `height`). Flat or blurred patches score near 0; crisp edges score high.
 */
export function laplacianVariance(grey: ArrayLike<number>, width: number, height = width): number {
  if (width < 3 || height < 3 || grey.length < width * height) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = grey[i - width] + grey[i + width] + grey[i - 1] + grey[i + 1] - 4 * grey[i];
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return Math.max(0, sumSq / n - mean * mean);
}

/** How sharp a face is, 0 to 1: the variance of the Laplacian of its grey patch over SHARP_FULL. */
export function sharpness(grey: ArrayLike<number>, width: number, height = width): number {
  return clamp01(laplacianVariance(grey, width, height) / SHARP_FULL);
}

/**
 * A face's place in the grid, 0 to 1:
 * 0.5 x min(1, face height / 400) + 0.3 x sharpness + 0.2 x the detector's score.
 */
export function faceQuality(face: { heightPx: number; sharpness: number; score: number }): number {
  return (
    0.5 * clamp01(face.heightPx / QUALITY_FULL_HEIGHT) + 0.3 * clamp01(face.sharpness) + 0.2 * clamp01(face.score)
  );
}
