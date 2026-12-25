import Link from "next/link";
import { Star } from "@/components/brand/Star";
import { giftPath } from "@/lib/books/giftLink";

/** A gift whose book is having a picture drawn again. `giftKey`: it is one of the presents of a link, which has `others` or not, to go back to. */
export function GiftNotReady({ giftKey, others }: { giftKey?: string; others?: boolean }) {
  return (
    <div className="ss-card ss-card--piped mx-auto w-full max-w-lg space-y-4 p-6 text-center sm:p-8" data-testid="gift-not-ready">
      <Star className="mx-auto !h-8 !w-8 text-buttercup" />
      <h1 className="heading">{giftKey ? "This present is almost ready" : "Your gift is almost ready"}</h1>
      <p className="text-ink-muted">One of its pictures is still being drawn. Please open {giftKey ? "it" : "this link"} again in a little while.</p>
      {giftKey && (
        <Link href={giftPath(giftKey)} className="ss-btn ss-btn--secondary">
          {others ? "See the presents" : "See the present"}
        </Link>
      )}
    </div>
  );
}
