import Link from "next/link";
import { CalendarDate } from "@/components/CalendarDate";
import { dayIsOver } from "@/lib/orders/delivery";

/**
 * When an order on its way should arrive, by the printer's last word. Once that day is over it never
 * names a past day as if it were still to come: an order the printer still has is running late, while a
 * shipped one may well have arrived (some carriers never tell). `short`: one line, for a list.
 */
export function EstimatedArrival({ orderId, day, shipped, tracked = false, short = false }: { orderId: string; day: string; shipped: boolean; tracked?: boolean; short?: boolean }) {
  // A calendar date from the printer ("2026-12-28"): the same day wherever the parent is.
  const date = <CalendarDate day={day} style="long" />;
  const line = short ? "m-0 text-ink-muted" : undefined;
  if (!dayIsOver(day)) return <p className={line} data-testid="estimated-arrival">Estimated arrival: {date}</p>;
  if (shipped) {
    return (
      <p className={line} data-testid="expected-by">
        It was expected by {date}. Some carriers don&apos;t tell us when a book arrives.
        {!short && (
          <>
            {" "}
            Not there yet?{" "}
            <Link href={`/contact?topic=where&order=${orderId}#help`} className="ss-link">
              Tell us
            </Link>
          </>
        )}
      </p>
    );
  }
  if (short) return <p className="m-0" data-testid="late-order">Running late. It was expected by {date}.</p>;
  return (
    <div className="ss-note ss-note--warn" data-testid="late-order">
      <p className="font-semibold">This order is running late.</p>
      <p className="mt-1">
        The printer expected it to arrive by {date}, but {tracked ? "part of it hasn't shipped yet" : "they haven't shipped it yet"}. We keep checking with them, and a new date shows here as soon as they give us one.
      </p>
      <p className="mt-1">Questions? Use Report a problem below.</p>
    </div>
  );
}
