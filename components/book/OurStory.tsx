import { WORDMARK_SVG_INNER, WORDMARK_VIEWBOX } from "@/lib/brand/wordmark";

/**
 * StoryStar's story in a few lines, for the page that closes every printed book (and its preview):
 * the website's "Our story" (app/our-story/page.tsx) cut down to what fits one quiet page.
 */
export const OUR_STORY = {
  heading: "Our story",
  paragraphs: [
    "Once upon a time, three kids would not go to sleep without a story about them. Every night their parents made one up, and every morning the kids wanted to keep it.",
    "So the stories became real books, with the kids right there on every page. That was the start of StoryStar.",
    "We believe in the magic of storytelling, in heroes worth growing into, and in passing a love of reading on to our kids. Thank you for reading this one together.",
  ],
  signOff: "With love, the StoryStar family",
} as const;

/** Where the whole story is on the website, printed small at the foot ("storystar-books.com/our-story"). */
export function ourStoryAddress(siteAddress: string) {
  const site = siteAddress.trim().replace(/\/+$/, "");
  return site ? `${site}/our-story` : "";
}

/**
 * The "Our story" page. It keeps the brand's own paper, ink, delft and ballet pink on every book,
 * whatever the story's colors, like the bookplate that opens it: the same piped frame, the brand's
 * display face for the heading, its script face for the sign-off and the wordmark at the foot.
 */
export function OurStoryContent({ siteAddress }: { siteAddress: string }) {
  const address = ourStoryAddress(siteAddress);
  return (
    <div className="bk-ourstory" data-testid="our-story">
      <div className="bk-ourstory-frame">
        <div className="bk-ourstory-inner">
          <div className="bk-ourstory-stars" aria-hidden>
            ✦ ✧ ✦
          </div>
          <h2 className="bk-ourstory-heading">{OUR_STORY.heading}</h2>
          {OUR_STORY.paragraphs.map((p) => (
            <p key={p} className="bk-ourstory-text">
              {p}
            </p>
          ))}
          <p className="bk-ourstory-signoff">{OUR_STORY.signOff}</p>
          <div className="bk-ourstory-foot">
            {/* Inline vector art: crisp at any size, and nothing extra for the print renderer to fetch. */}
            <svg
              className="bk-ourstory-mark"
              viewBox={WORDMARK_VIEWBOX}
              role="img"
              aria-label="storystar"
              dangerouslySetInnerHTML={{ __html: WORDMARK_SVG_INNER }}
            />
            {address && <p className="bk-ourstory-url">{address}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
