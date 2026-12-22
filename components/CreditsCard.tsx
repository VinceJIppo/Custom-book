import Link from "next/link";
import type { CreditSummary } from "@/lib/credits";
import { LocalTime } from "@/components/LocalTime";
import { formatMomentFor } from "@/lib/time/format";

/**
 * Home page summary: credit balance and what's expiring. `zone` is the viewer's time zone (lib/time's
 * viewerTimeZone), or null before their browser has said it.
 */
export function CreditsCard({ c, canBuy = true, zone = null }: { c: CreditSummary; canBuy?: boolean; zone?: string | null }) {
  return (
    <section className="ss-card flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between" data-testid="credits-card">
      <div className="min-w-0">
        <h2 className="title">
          Credits: <span className={c.balanceUsd < 1 ? "text-persimmon" : "text-delft"}>${c.balanceUsd.toFixed(2)}</span>
        </h2>
        <p className="body-s mt-1 text-ink-muted">
          Credits pay only for the digital work of making a book: writing the story and drawing the pictures, usually $1 to $3 of credits a book. Printing and shipping a printed copy are priced separately when you order it.
          {/* Credits run out at a moment (months after they came), so this is the viewer's own last day. */}
          {c.expiringSoonUsd > 0 && c.nextExpiry && (
            <>
              {` $${c.expiringSoonUsd.toFixed(2)} expires on `}
              <LocalTime iso={c.nextExpiry.toISOString()} style="date" text={formatMomentFor(c.nextExpiry, zone, "date")} />.
            </>
          )}
        </p>
      </div>
      <Link href="/credits" className="ss-btn ss-btn--secondary ss-btn--sm shrink-0 self-start sm:self-auto" data-testid="credits-link">
        {canBuy ? "Add credits" : "See credits"}
      </Link>
    </section>
  );
}
