import { notFound, redirect } from "next/navigation";
import { GiftNotReady } from "@/components/gift/GiftNotReady";
import { GiftOpening } from "@/components/gift/GiftOpening";
import { giftPath } from "@/lib/books/giftLink";
import { giftMetadata } from "@/lib/books/giftMeta";
import { openPile, openPresent } from "@/lib/books/pile";

export const dynamic = "force-dynamic";
// Its own title, so a screen reader hears that the pile gave way to one present.
export const generateMetadata = () => giftMetadata("A present to unwrap", "Someone made you a picture book. Tap to unwrap it.");

/** One present of a link that has several (lib/books/pile.ts): unwrapped and read like a gift of its own, then back to the others. */
export default async function PresentPage({ params }: { params: Promise<{ token: string; present: string }> }) {
  const { token, present } = await params;
  const n = /^[1-9]\d{0,2}$/.test(present) ? Number(present) : 0;
  const found = await openPresent(token, n);
  if (!found) {
    // This one was taken out of the link: the others are still there.
    if (await openPile(token)) redirect(giftPath(token));
    notFound();
  }
  const { gift, view } = found;
  if (!view) return <GiftNotReady giftKey={token} others={found.all.length > 1} />;
  return <GiftOpening view={view} to={gift.to} from={gift.from} message={gift.message} starring={found.starring} printedComing={found.printedComing} pile={{ giftKey: token, n, all: found.all }} />;
}
