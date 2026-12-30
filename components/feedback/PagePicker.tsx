import { gist, pageLabel, type StoryPageChoice, type StoryPageInView } from "@/lib/feedback/rules";

/**
 * Which page of the story it is about, by its number and first words: a reader counts the cover and the
 * opening pages too. `chosen`: the page in view. With two in view nothing is picked for them, since half
 * of the time it would be the wrong one.
 */
export function PagePicker({ pages, chosen, whole = "The whole book" }: { pages: StoryPageChoice[]; chosen?: StoryPageInView | "all"; whole?: string }) {
  const two = Array.isArray(chosen) ? chosen : null;
  return (
    <label className="block min-w-0">
      <span className="label">Which page?</span>
      <select name="storyPage" defaultValue={two ? "" : String(chosen ?? "all")} required={!!two} className="ss-input mt-1" data-testid="feedback-page">
        {two && (
          <option value="" disabled>
            Page {two[0]} or page {two[1]}?
          </option>
        )}
        <option value="all">{whole}</option>
        <option value="0">{pageLabel(0)}</option>
        {pages.map((p) => (
          <option key={p.number} value={p.number}>
            {pageLabel(p.number)}: {gist(p.words, 48)}
          </option>
        ))}
      </select>
    </label>
  );
}
