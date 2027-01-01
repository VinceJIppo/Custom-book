"use client";

const input = "ss-input mt-1";

/**
 * What the family dreams of for the baby, for a story with pages for them (ApprovedWordsSchema in
 * lib/schemas/theme.ts): each box filled in becomes a page, and the story brings its own for the rest.
 */
export function DreamBoxes({
  question,
  ideas,
  max,
  step,
  dreams: typed,
  onChange,
}: {
  question: string;
  ideas: string[];
  max: number;
  /** Its number, when the form's steps are numbered. */
  step?: number;
  /** What is typed so far. The form keeps it, so looking at another story and coming back loses nothing. */
  dreams: string[];
  onChange: (dreams: string[]) => void;
}) {
  const dreams = Array.from({ length: max }, (_, i) => typed[i] ?? "");
  const change = (i: number, text: string) => onChange(dreams.map((d, at) => (at === i ? text : d)));
  const filled = dreams.filter((d) => d.trim()).length;
  const has = (idea: string) => dreams.findIndex((d) => d.trim().toLowerCase() === idea.toLowerCase());
  const tap = (idea: string) => {
    const at = has(idea);
    // Tapped again, it comes back out.
    if (at >= 0) return change(at, "");
    const free = dreams.findIndex((d) => !d.trim());
    if (free >= 0) change(free, idea);
  };
  return (
    <section className="space-y-4" data-testid="dreams">
      <div>
        <h2 className="title">
          {step ? `${step}. ` : ""}{question} <span className="font-sans text-sm text-ink-muted">optional</span>
        </h2>
        <p className="body-s mt-1 text-ink-muted">
          A job, a talent or the kind of person they might be. Each one gets a page of its own. Leave a box empty and the story fills that page itself.
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Ideas to tap">
        {ideas.map((idea) => {
          const on = has(idea) >= 0;
          return (
            <button key={idea} type="button" aria-pressed={on} disabled={!on && filled >= max} onClick={() => tap(idea)} className="ss-chip">
              {idea}
            </button>
          );
        })}
      </div>
      <p className="body-s text-ink-muted" aria-live="polite" data-testid="dream-count">
        {filled} of up to {max} added
      </p>
      <div
        className="grid gap-3 sm:grid-cols-2"
        // Return (or a phone's Next) goes on to the next box: in a form it would start the book.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
          e.preventDefault();
          const boxes = [...e.currentTarget.querySelectorAll("input")];
          const next = boxes[boxes.indexOf(e.target) + 1];
          if (next) next.focus();
          else e.target.blur();
        }}
      >
        {dreams.map((d, i) => (
          <label key={i} className="block">
            <span className="font-semibold">Dream {i + 1}</span>
            <input name="dream" value={d} onChange={(e) => change(i, e.target.value)} maxLength={60} autoComplete="off" enterKeyHint={i < max - 1 ? "next" : "done"} className={input} data-testid={`dream-${i + 1}`} />
          </label>
        ))}
      </div>
    </section>
  );
}
