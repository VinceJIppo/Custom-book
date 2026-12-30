import { timeLeft } from "@/lib/books/lookOver";
import { TEST_ORDER_LINE } from "@/lib/orders/status";
import type { ViewerTimes } from "@/lib/time";

/**
 * On a finished book that is paid for: until when its parent can look it over, in their own time zone. After
 * that it is printed as it is (lib/orders/lookOver.ts). `approveBy` is empty for the few minutes before the worker sets it.
 * `test`: a test order, which only seems to be printed.
 */
export function LookOverBy({ approveBy, times, test = false }: { approveBy: Date | null; times: Pick<ViewerTimes, "moment">; test?: boolean }) {
  if (!approveBy) return null;
  return (
    <p className="ss-note" role="status" data-testid="look-over-by">
      {timeLeft(approveBy) ? (
        <>
          Look through your book and change what isn&apos;t right by <strong>{times.moment(approveBy, "dayTime")}</strong>. If you haven&apos;t approved it by then, we print it as it is.
        </>
      ) : (
        "The time to look over this book is up. If you've written to us about it, we sort that out first. Otherwise it goes to the printer as it is."
      )}
      {test && ` ${TEST_ORDER_LINE}`}
    </p>
  );
}
