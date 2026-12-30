import { gist, pageLabel, type StoryPageChoice } from "@/lib/feedback/rules";

/** Which page of the story it is about, by its number and first words: a reader counts the cover and the opening pages too. */
export function PagePicker({ pages, chosen, whole = "The whole book" }: { pages: StoryPageChoice[]; chosen?: number | null; whole?: string }) {
  return (
    <label className="block min-w-0">
      <span className="label">Which page?</span>
      <select name="storyPage" defaultValue={chosen ?? ""} className="ss-input mt-1" data-testid="feedback-page">
        <option value="">{whole}</option>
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
