import { WORDMARK_SVG_INNER, WORDMARK_VIEWBOX } from "@/lib/brand/wordmark";

/** The tagline under the wordmark: the same words as the site's footer. */
export const BRAND_TAGLINE = "Picture books where your child is the star.";

const inch = (n: number) => `calc(var(--in) * ${n.toFixed(4)})`;

/** The two colors the blurb can be: white, or the book's own dark text color. */
const LIGHT_TEXT = "#ffffff";
const DARK_TEXT = "#2b2140";

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * The blurb's color on the back cover's color wash (it fades from the first palette color to
 * the second): white or dark, whichever stays more readable against both ends.
 */
export function backTextColor(palette: string[]): string {
  const ends = [palette[0] ?? "#2e4c9e", palette[1] ?? palette[0] ?? "#2e4c9e"];
  const worst = (text: string) => Math.min(...ends.map((c) => contrast(text, c)));
  return worst(LIGHT_TEXT) >= worst(DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT;
}

/**
 * What every back cover holds, in print and on screen: the story's blurb in the open space,
 * and StoryStar's plate at the foot (the wordmark, the tagline and the web address). The plate
 * keeps the brand's own cream, delft and ballet pink on every book, whatever its colors, so the
 * wordmark is always on the cream ground it was drawn for. It sits centered, away from the
 * corner where a printer may add a small code.
 */
export function BackCoverContent({ blurb, siteAddress }: { blurb: string; siteAddress: string }) {
  return (
    <>
      <div className="bk-back-blurb">
        <p style={{ fontSize: inch(0.27) }}>{blurb}</p>
      </div>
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
