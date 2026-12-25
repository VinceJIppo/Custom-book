import Link from "next/link";
import { namesOn, type PileLink } from "@/lib/books/pile";
import type { ViewerTimes } from "@/lib/time";

/** An order's gift links, for its own parent: who each one is for, what tells two for the same child apart, and the way to its page. */
export function GiftLinks({ orderId, links, times }: { orderId: string; links: PileLink[]; times: ViewerTimes }) {
  return (
    <ul className="divide-y divide-line" data-testid="gift-links">
      {links.map(({ id, pile, createdAt }) => {
        const names = namesOn(pile.presents);
        return (
          <li key={id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
            <span className="min-w-0 break-words">
              <span className="font-semibold">For {names}</span>
              <span className="body-s block text-ink-muted" id={`link-${id}`}>
                {pile.presents.length === 1 ? "1 book" : `${pile.presents.length} books`} from {pile.from}, made {times.moment(createdAt, "dayTime")}
                {pile.message && <span className="line-clamp-2">&ldquo;{pile.message}&rdquo;</span>}
              </span>
            </span>
            <Link href={`/orders/${orderId}/gift/${id}`} aria-label={`See link for ${names}`} aria-describedby={`link-${id}`} className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="gift-link-row">
              See link
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
