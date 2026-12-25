import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Star } from "@/components/brand/Star";
import { GiftOpening } from "@/components/gift/GiftOpening";
import { getOptionalUser } from "@/lib/auth";
import { openGift } from "@/lib/books/gift";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

const TITLE = "You have a gift to unwrap";
const DESCRIPTION = "Someone made you a picture book. Tap to unwrap it.";

/**
 * What a messaging app shows for the link before it is opened: the wrapped parcel, with no name and no
 * book title, so the surprise keeps and nothing about the child is stored by the app that fetched it.
 * Search engines are asked to stay away (also by a header, next.config.ts).
 */
export function generateMetadata(): Metadata {
  return {
    metadataBase: new URL(getConfig().APP_URL),
    title: TITLE,
    description: DESCRIPTION,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    openGraph: { title: TITLE, description: DESCRIPTION, siteName: "StoryStar", type: "website", images: [{ url: "/brand/gift-preview.jpg", width: 1200, height: 630, alt: "A wrapped present under a ceiling of stars" }] },
    twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/brand/gift-preview.jpg"] },
  };
}

/** A digital gift (lib/books/gift.ts): anyone with the link unwraps the book and reads it, with no account. */
export default async function GiftPage({ params }: { params: Promise<{ token: string }> }) {
  const [found, user] = await Promise.all([openGift((await params).token), getOptionalUser().catch(() => null)]);
  if (!found) notFound();
  const { gift, view } = found;
  if (!view) {
    return (
      <div className="ss-card ss-card--piped mx-auto w-full max-w-lg space-y-4 p-6 text-center sm:p-8" data-testid="gift-not-ready">
        <Star className="mx-auto !h-8 !w-8 text-buttercup" />
        <h1 className="heading">Your gift is almost ready</h1>
        <p className="text-ink-muted">One of its pictures is still being drawn. Please open this link again in a little while.</p>
      </div>
    );
  }
  return (
    <GiftOpening
      view={view}
      to={gift.to}
      from={gift.from}
      message={gift.message}
      starring={gift.to.toLowerCase() === found.star.toLowerCase()}
      printedComing={found.printedComing}
      back={user?.id === found.ownerId ? `/books/${found.bookId}/gift` : undefined}
    />
  );
}
