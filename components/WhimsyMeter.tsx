import { Star } from "@/components/brand/Star";
import { WHIMSY_LABELS } from "@/lib/schemas/theme";

/** Each star a little bigger than the last, like a story getting more and more magical. */
const SIZES = ["!h-3 !w-3", "!h-[13px] !w-[13px]", "!h-[14px] !w-[14px]", "!h-[15px] !w-[15px]", "!h-4 !w-4"];

/**
 * The make-believe meter on a story card: how much of the story is pretend, from 1 star (real
 * life, things a child meets every day) to 5 (a whole made-up world). The words say it too, so
 * the meter never relies on the stars alone.
 */
export function WhimsyMeter({ level }: { level: number }) {
  const n = Math.min(5, Math.max(1, Math.round(level)));
  return (
    <span className="block" data-testid="whimsy-meter" data-level={n}>
      <span className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">Make-believe</span>
      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="flex items-end gap-0.5" aria-hidden="true">
          {SIZES.map((size, i) => (
            <Star key={i} className={`${size} ${i < n ? "ss-whimsy-on" : "ss-whimsy-off"}`} />
          ))}
        </span>
        <span className="text-[13px] leading-[18px] text-ink">
          <span className="sr-only">{n} of 5: </span>
          {WHIMSY_LABELS[n]}
        </span>
      </span>
    </span>
  );
}
