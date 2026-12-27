/**
 * Makes public/brand/share-preview.jpg, the picture shown when someone shares a link to the site
 * (lib/shareMeta.ts): the delft star ceiling, the logo, the tagline and a sample cover. The colors come
 * from storystar-brand/tokens/tokens.css, the cover art is one of the site's own sample pictures and
 * "Hazel" is the brand's placeholder name. Run with: node scripts/make-share-image.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(root, f));
const data = (f, type) => `data:${type};base64,${read(f).toString("base64")}`;
// Just the color and radius variables (the first :root block), so none of the site's own classes apply here.
const tokens = /:root[^{]*{[^}]*}/.exec(read("storystar-brand/tokens/tokens.css").toString())[0];
const font = (family, file) => `@font-face{font-family:"${family}";src:url(${data(`public/brand/fonts/${file}`, "font/woff2")})}`;

// [x, y, size, turn, color token]: overhead and down the sides, never behind the words.
const STARS = [
  [70, 40, 30, -12, "buttercup"], [190, 26, 18, 14, "on-ceiling"], [318, 52, 22, 20, "ballet"], [452, 24, 26, -8, "buttercup"], [585, 50, 18, 24, "on-ceiling"],
  [690, 28, 22, -16, "buttercup"], [1130, 60, 30, 12, "buttercup"], [1158, 190, 18, -20, "on-ceiling"], [1140, 420, 22, 16, "ballet"], [1150, 560, 26, -10, "buttercup"],
  [26, 190, 18, 18, "on-ceiling"], [30, 560, 24, -14, "buttercup"], [600, 575, 18, 10, "ballet"],
];
const star = ([x, y, s, r, c]) =>
  `<svg style="position:absolute;left:${x}px;top:${y}px;transform:rotate(${r}deg)" width="${s}" height="${s}" viewBox="-12.5 -12.5 25 25" fill="var(--${c})"><path d="M0.06,-10.12 L3.19,-4.30 L9.77,-3.06 L4.71,1.53 L6.11,8.47 L0.05,5.41 L-5.81,8.10 L-4.97,1.60 L-9.07,-2.88 L-2.95,-4.15Z"/></svg>`;

const html = `<!doctype html><style>${font("Young Serif", "YoungSerif-Regular.woff2")}${font("Sacramento", "Sacramento-Regular.woff2")}${font("Figtree", "Figtree-Variable.woff2")}
${tokens}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;position:relative;overflow:hidden;background:var(--ceiling);color:var(--on-ceiling)}
.logo{position:absolute;left:80px;top:150px;width:330px}
h1{position:absolute;left:80px;top:288px;width:620px;font:400 58px/68px "Young Serif"}
p{position:absolute;left:80px;top:450px;font:600 26px/32px Figtree}
.book{position:absolute;left:748px;top:72px;width:356px;height:486px;transform:rotate(3deg);border-radius:var(--radius-book);background:#1e2a4f;box-shadow:inset 0 0 0 9px #1e2a4f,inset 0 0 0 11px var(--ballet),0 18px 40px rgba(0,0,0,.35);padding:26px 24px;text-align:center}
.book img{width:100%;height:262px;object-fit:cover;border-radius:var(--radius-book);display:block}
.eyebrow{font:700 14px/18px Figtree;letter-spacing:.14em;text-transform:uppercase;margin-top:18px}
.name{font:400 62px/64px Sacramento;color:var(--buttercup)}
.title{font:400 25px/31px "Young Serif";margin-top:4px}
</style>${STARS.map(star).join("")}
<img class="logo" src="${data("public/brand/logos/storystar-wordmark-cream.svg", "image/svg+xml")}">
<h1>Picture books where your child is the star</h1><p>One photo. One hardcover book.</p>
<div class="book"><img src="${data("public/theme-samples/wishing-garden/stories/lumas-glow.jpg", "image/jpeg")}"><div class="eyebrow">Starring</div><div class="name">Hazel</div><div class="title">Luma&#39;s Lost Glow</div></div>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
const missing = await page.evaluate(async () => {
  const wanted = ['58px "Young Serif"', "62px Sacramento", "600 26px Figtree"];
  const loaded = await Promise.all(wanted.map((f) => document.fonts.load(f, "Hazel").then((l) => l.length > 0, () => false)));
  return wanted.filter((_, i) => !loaded[i]);
});
if (missing.length) throw new Error(`Fonts didn't load: ${missing.join(", ")}`);
const png = await page.screenshot();
await browser.close();
await sharp(png).jpeg({ quality: 86, mozjpeg: true }).toFile(join(root, "public/brand/share-preview.jpg"));
