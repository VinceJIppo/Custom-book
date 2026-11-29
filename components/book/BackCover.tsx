import { WORDMARK_SVG_INNER, WORDMARK_VIEWBOX } from "@/lib/brand/wordmark";

/** The tagline under the wordmark: the same words as the site's footer. */
export const BRAND_TAGLINE = "Picture books where your child is the star.";

const inch = (n: number) => `calc(var(--in) * ${n.toFixed(4)})`;

/** The two colors the blurb can be: white, or the book's own dark text color. */
const LIGHT_TEXT = "#ffffff";
const DARK_TEXT = "#2b2140";
/** Normal-size text needs 4.5:1; the blurb is that small on a phone. */
const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];
const rgb = (hex: string | undefined): Rgb | null => {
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
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * How the blurb reads on the back cover's color wash. The wash fades from the first palette
 * color to the second (browsers mix hex colors in plain sRGB, and the middle of a mix can be
 * darker than either end), and the blurb sits over roughly the middle of it, so the colors under
 * the words are sampled there. White or dark text, whichever stays more readable; when neither
 * reaches 4.5:1, the blurb goes on a cream panel instead.
 */
export function backBlurbLook(palette: string[]): { color: string; panel: boolean } {
  const fallback: Rgb = [46, 76, 158];
  const a = rgb(palette[0]) ?? fallback;
  const b = rgb(palette[1]) ?? a;
  const under = Array.from({ length: 13 }, (_, i) => {
    const t = 0.15 + i * 0.05;
    return a.map((v, k) => v * (1 - t) + b[k] * t) as Rgb;
  });
  const worst = (text: string) => Math.min(...under.map((c) => contrast(rgb(text)!, c)));
  const [light, dark] = [worst(LIGHT_TEXT), worst(DARK_TEXT)];
  if (Math.max(light, dark) < MIN_CONTRAST) return { color: DARK_TEXT, panel: true };
  return { color: light >= dark ? LIGHT_TEXT : DARK_TEXT, panel: false };
}

/**
 * What every back cover holds, in print and on screen: the story's blurb in the open space,
 * and StoryStar's plate at the foot (the wordmark, the tagline and the web address). The plate
 * keeps the brand's own cream, delft and ballet pink on every book, whatever its colors, so the
 * wordmark is always on the cream ground it was drawn for. It sits centered, away from the
 * corner where a printer may add a small code.
 */
export function BackCoverContent({ blurb, siteAddress, palette }: { blurb: string; siteAddress: string; palette: string[] }) {
  const look = backBlurbLook(palette);
  const words = <p style={{ fontSize: inch(0.27), color: look.panel ? undefined : look.color }}>{blurb}</p>;
  return (
    <>
      <div className="bk-back-blurb">{look.panel && blurb.trim() ? <div className="bk-back-panel">{words}</div> : words}</div>
      <div className="bk-brand" data-testid="back-brand">
        <div className="bk-brand-inner">
          {/* Inline vector art: crisp at any size, and nothing extra for the print renderer to fetch. */}
          <svg className="bk-brand-mark" viewBox={WORDMARK_VIEWBOX} role="img" aria-label="storystar" dangerouslySetInnerHTML={{ __html: WORDMARK_SVG_INNER }} />
          <p className="bk-brand-line">{BRAND_TAGLINE}</p>
          <p className="bk-brand-url">{siteAddress}</p>
        </div>
      </div>
    </>
  );
}
