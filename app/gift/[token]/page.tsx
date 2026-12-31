import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GiftNotReady } from "@/components/gift/GiftNotReady";
import { GiftOpening } from "@/components/gift/GiftOpening";
import { GiftPile } from "@/components/gift/GiftPile";
import { getOptionalUser } from "@/lib/auth";
import { openGift, viewFor } from "@/lib/books/gift";
import { giftMetadata } from "@/lib/books/giftMeta";
import { openPile } from "@/lib/books/pile";

export const dynamic = "force-dynamic";

const pileAt = cache(openPile);

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const pile = await pileAt((await params).token);
  return pile && pile.presents.length > 1
    ? giftMetadata("You have presents to unwrap", "Someone made picture books for you. Tap to unwrap them.")
    : giftMetadata("You have a gift to unwrap", "Someone made you a picture book. Tap to unwrap it.");
}

/**
 * A digital gift: anyone with the link unwraps the book and reads it, with no account (lib/books/gift.ts).
 * A link to several of an order's books opens to a pile of presents instead (lib/books/pile.ts).
 */
export default async function GiftPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [pile, user] = await Promise.all([pileAt(token), getOptionalUser().catch(() => null)]);
  if (pile) return <GiftPile giftKey={token} from={pile.from} message={pile.message} presents={pile.presents} back={user?.id === pile.ownerId ? `/orders/${pile.orderId}/gift/${pile.linkId}` : undefined} />;
  const found = await openGift(token);
  if (!found) notFound();
  const { gift, view } = found;
  if (!view) return <GiftNotReady />;
  return (
    <GiftOpening
      view={viewFor(user, { ...found, view })}
      to={gift.to}
      from={gift.from}
      message={gift.message}
      starring={found.starring}
      printedComing={found.printedComing}
      back={user?.id === found.ownerId ? `/books/${found.bookId}/gift` : undefined}
    />
  );
}
