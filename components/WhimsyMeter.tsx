import { WHIMSY_LABELS } from "@/lib/schemas/theme";

/**
 * How much of a story is pretend, on its card: a line from real life (things a child meets every day)
 * to make-believe (a whole made-up world), with a marker at one of five places. Never stars, and
 * nothing that fills up: parents took those for a rating of the story.
 */
export function WhimsyMeter({ level }: { level: number }) {
  const n = Math.min(5, Math.max(1, Math.round(level)));
  return (
    <span className="block" data-testid="whimsy-meter" data-level={n}>
      <span className="sr-only">Real life or make-believe: {WHIMSY_LABELS[n]}</span>
      <span aria-hidden="true" className="block">
        <span className="ss-scale">
          {[1, 2, 3, 4, 5].map((i) => (
            <span key={i} className={i === n ? "ss-scale__marker" : "ss-scale__stop"} />
          ))}
        </span>
        <span className="mt-1 flex justify-between gap-2 text-[12px] leading-4 text-ink-muted">
          <span>Real life</span>
          <span className="text-right">Make-believe</span>
        </span>
      </span>
    </span>
  );
}
