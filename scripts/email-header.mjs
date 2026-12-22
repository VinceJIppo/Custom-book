/**
 * Draws the email header (public/brand/email/header.png) like the site's own header: the wordmark
 * on the night-blue ceiling, the star band under it (the same stars and dots as
 * components/brand/StarBand.tsx) and the scalloped hem. Email apps can't show the site's SVG and
 * CSS, so the emails use this picture instead (lib/email/layout.ts).
 *
 *   node scripts/email-header.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const tokens = read("storystar-brand/tokens/tokens.css");
const token = (name) => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens);
  if (!m) throw new Error(`No --${name} in the tokens`);
  return m[1];
};

// The site's star band, read from its component so the two never drift apart.
const band = read("components/brand/StarBand.tsx");
const stars = [...band.matchAll(/\["(st-butter|st-cream|st-ballet)", (-?[\d.]+), (-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\]/g)].map((m) => [m[1], ...m.slice(2).map(Number)]);
const dots = [...band.matchAll(/\["(ss-dot--butter|ss-dot--cream)", (-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\]/g)].map((m) => [m[1], ...m.slice(2).map(Number)]);
if (stars.length < 10 || dots.length < 10) throw new Error("Couldn't read the star band");
const STAR_PATH = /<path d="(M0\.06[^"]+)"/.exec(read("components/brand/Star.tsx"))[1];
const fill = { "st-butter": token("buttercup"), "st-cream": token("on-delft"), "st-ballet": token("ballet"), "ss-dot--butter": token("buttercup"), "ss-dot--cream": token("on-delft") };

const wordmark = `data:image/svg+xml;base64,${Buffer.from(read("storystar-brand/assets/logos/storystar-wordmark-cream.svg")).toString("base64")}`;
const WIDTH = 600;
const BAR = 62;
const BAND = 58;
const HEM = 16;
// The site's band is 100px tall; the email's is shorter, so the positions are scaled to it.
const scale = BAND / 100;

const starSvg = stars
  .map(([cls, left, top, size, rot]) => {
    const x = (left / 100) * WIDTH + size / 2;
    const y = top * scale + size / 2;
    return `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${size / 25})"><path d="${STAR_PATH}" fill="${fill[cls]}" stroke="${fill[cls]}" stroke-width="2.2" stroke-linejoin="round"/></g>`;
  })
  .join("");
const dotSvg = dots.map(([cls, left, top, size]) => `<circle cx="${(left / 100) * WIDTH + size / 2}" cy="${top * scale + size / 2}" r="${size / 2}" fill="${fill[cls]}"/>`).join("");

const html = `<!doctype html><html><body style="margin:0;background:transparent">
<div id="h" style="position:relative;width:${WIDTH}px;height:${BAR + BAND + HEM}px;background:transparent">
  <div style="position:absolute;left:0;right:0;top:0;height:${BAR + BAND}px;background:${token("delft")}"></div>
  <div style="position:absolute;left:0;right:0;top:0;height:${BAR}px;display:flex;align-items:flex-end;justify-content:center">
    <img src="${wordmark}" style="height:40px;width:auto;display:block">
  </div>
  <svg style="position:absolute;left:0;top:${BAR}px;overflow:hidden" width="${WIDTH}" height="${BAND}" viewBox="0 0 ${WIDTH} ${BAND}">${starSvg}${dotSvg}</svg>
  <div style="position:absolute;left:0;right:0;top:${BAR + BAND}px;height:${HEM}px;background:radial-gradient(circle at 16px 0, ${token("delft")} 15.5px, transparent 16px) 0 0 / 32px ${HEM}px repeat-x"></div>
</div></body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: BAR + BAND + HEM }, deviceScaleFactor: 2 });
await page.setContent(html);
const out = path.join(root, "public/brand/email/header.png");
fs.mkdirSync(path.dirname(out), { recursive: true });
// See-through around the scallops, so the hem sits on whatever the email's page is (a dark mode too).
await page.locator("#h").screenshot({ path: out, omitBackground: true });
await browser.close();
console.log(`Wrote ${path.relative(root, out)} (${WIDTH} x ${BAR + BAND + HEM}, drawn at 2x)`);
