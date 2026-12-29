import { CalendarDate } from "@/components/CalendarDate";
import { dayIsOver } from "@/lib/orders/delivery";

/**
 * When an order on its way should arrive, by the printer's last word. Once that day is over it says the
 * order is late instead of naming a past day as if it were still to come. `short`: one line, for a list.
 */
export function EstimatedArrival({ day, shipped, tracked = false, short = false }: { day: string; shipped: boolean; tracked?: boolean; short?: boolean }) {
  // A calendar date from the printer ("2026-12-28"): the same day wherever the parent is.
  const date = <CalendarDate day={day} style="long" />;
  if (!dayIsOver(day)) return <p className={short ? "m-0 text-ink-muted" : undefined} data-testid="estimated-arrival">Estimated arrival: {date}</p>;
  if (short) return <p className="m-0" data-testid="late-order">Running late. It was expected by {date}.</p>;
  return (
    <div className="ss-note ss-note--warn" data-testid="late-order">
      <p className="font-semibold">This order is running late.</p>
      <p className="mt-1">
        The printer expected it to arrive by {date}
        {shipped ? ". It has shipped, so it should be on its way." : ", but they haven't shipped it yet. We keep checking with them, and a new date shows here as soon as they give us one."}
        {shipped && tracked && " The tracking link has the latest."}
      </p>
      <p className="mt-1">{shipped ? "Still waiting? Use Report a problem below and we'll take it up with the printer." : "Questions, or would you rather not wait? Use Report a problem below."}</p>
    </div>
  );
}
