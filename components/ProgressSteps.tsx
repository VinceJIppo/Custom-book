import { Star } from "@/components/brand/Star";
import type { BookProgress, StepState } from "@/lib/books/progress";

const ICON: Record<StepState, string> = { waiting: "○", working: "◐", done: "●", failed: "✕" };
const COLOR: Record<StepState, string> = { waiting: "text-ink-muted", working: "text-delft animate-pulse", done: "text-persimmon", failed: "text-persimmon" };
const STATE_LABEL: Record<StepState, string> = { waiting: "Waiting", working: "Working", done: "Done", failed: "Didn't finish" };

/** A book being made, step by step. Words that don't fit on one line continue beside their mark, never under it. */
export function ProgressSteps({ steps }: { steps: BookProgress["steps"] }) {
  return (
    <ul className="mt-4 grid gap-2 sm:grid-cols-2">
      {steps.map((s) => (
        <li key={s.id} className="flex min-w-0 items-start gap-2" data-testid={`step-${s.id}`}>
          {/* As tall as one line of the words, so the mark sits level with the first. */}
          <span className={`inline-flex h-[26px] w-5 shrink-0 items-center justify-center ${COLOR[s.state]}`} aria-hidden>
            {s.state === "done" ? <Star className="h-4 w-4 rotate-[-12deg]" /> : ICON[s.state]}
          </span>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="min-w-0 font-semibold break-words">{s.label}</span>
            <span className="sr-only">{STATE_LABEL[s.state]}</span>
            {s.detail && <span className="body-s min-w-0 break-words text-ink-muted">{s.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
