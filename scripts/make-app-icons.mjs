/**
 * Makes the home screen icons from the header logo (public/brand/logos/storystar-wordmark-cream.svg)
 * on the header's delft blue, so a phone's "Add to Home Screen" shows the same logo as the site:
 * - app/apple-icon.png (180 px): iPhone and iPad. Next.js links it as the apple-touch-icon.
 * - public/brand/icons/icon-192.png and icon-512.png: Android, through app/manifest.ts.
 * - public/brand/icons/icon-maskable-512.png: Android's shaped icons, with the logo inside the
 *   safe circle (80% of the width) so no letter is cut off.
 * Phones don't allow see-through home screen icons, so every icon has a solid background.
 * Run with: node scripts/make-app-icons.mjs (the files it writes are committed).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DELFT = "#2e4c9e"; // --delft in storystar-brand/tokens/tokens.css, the header's ceiling
const wordmark = readFileSync(join(root, "public/brand/logos/storystar-wordmark-cream.svg"), "utf8");
const inner = wordmark.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const [, , vbW, vbH] = /viewBox="([\d.\s]+)"/.exec(wordmark)[1].trim().split(/\s+/).map(Number);

/** The logo `share` of the icon's width wide, centred (nudged up a touch: the gold star sits high). */
function iconSvg(size, share) {
  const w = size * share;
  const s = w / vbW;
  const h = vbH * s;
  const x = (size - w) / 2;
  const y = (size - h) / 2 - size * 0.01;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${DELFT}"/><g transform="translate(${x} ${y}) scale(${s})">${inner}</g></svg>`;
}

async function write(file, size, share) {
  const png = await sharp(Buffer.from(iconSvg(size, share)), { density: 300 }).resize(size, size).flatten({ background: DELFT }).png({ compressionLevel: 9 }).toBuffer();
  writeFileSync(join(root, file), png);
  console.log(`${file}: ${size} px`);
}

await write("app/apple-icon.png", 180, 0.84);
await write("public/brand/icons/icon-192.png", 192, 0.84);
await write("public/brand/icons/icon-512.png", 512, 0.84);
// Maskable: the whole logo stays inside the centre circle of 80% of the width.
await write("public/brand/icons/icon-maskable-512.png", 512, 0.72);
