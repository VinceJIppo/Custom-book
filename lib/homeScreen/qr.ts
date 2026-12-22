/**
 * The help page's QR code, made here on our own server with the qrcode package (never an outside QR
 * service, which would learn who opens the page). It is drawn as one SVG path, so the page shows it
 * inline with no image request and colors it with a brand token.
 */
import { create } from "qrcode";

/** Light modules around the code, as the QR standard asks, so a camera finds its edges. */
export const QR_QUIET_ZONE = 4;

/**
 * The QR code for `text`: `size` is the width in modules including the quiet zone (the SVG's
 * viewBox), and `path` draws every dark module, row by row with neighbouring modules joined.
 * Error correction M: it still reads with a little glare on the screen.
 */
export function qrCode(text: string): { size: number; path: string } {
  const { modules } = create(text, { errorCorrectionLevel: "M" });
  const n = modules.size;
  const parts: string[] = [];
  for (let row = 0; row < n; row++) {
    let col = 0;
    while (col < n) {
      if (!modules.get(row, col)) {
        col++;
        continue;
      }
      const start = col;
      while (col < n && modules.get(row, col)) col++;
      parts.push(`M${start + QR_QUIET_ZONE} ${row + QR_QUIET_ZONE}h${col - start}v1h-${col - start}z`);
    }
  }
  return { size: n + QR_QUIET_ZONE * 2, path: parts.join("") };
}
