import Link from "next/link";
import { Star } from "@/components/brand/Star";

/** A gift link that was turned off, belonged to a deleted book, or was cut short when it was sent. */
export default function GiftGone() {
  return (
    <div className="ss-card ss-card--piped mx-auto w-full max-w-lg space-y-4 p-6 text-center sm:p-8" data-testid="gift-gone">
      <Star className="mx-auto !h-8 !w-8 text-buttercup" />
      <h1 className="heading">We can&apos;t find this gift</h1>
      <p className="text-ink-muted">The link may have been turned off, or a piece of it got lost on the way. Please ask the person who sent it for a new one.</p>
      <Link href="/" className="ss-btn ss-btn--secondary">
        Go to StoryStar
      </Link>
    </div>
  );
}
