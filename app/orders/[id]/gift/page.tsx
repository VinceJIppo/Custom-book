import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { GiftLinks } from "@/components/gift/GiftLinks";
import { PileForm } from "@/components/gift/PileForm";
import { GIFT_LIMITS } from "@/lib/books/gift";
import { pileFor } from "@/lib/books/pile";
import { isReversed } from "@/lib/orders/status";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata = { title: "Send books in one link | StoryStar" };

/**
 * Where a parent puts an order's books, or the ones for one family, behind a gift link (lib/books/pile.ts):
 * the name on the front of each present, who they are from and a note. The link then has a page of its own.
 */
export default async function SendTogether({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ off?: string }> }) {
  const user = await requireOnboardedUser();
  const found = await pileFor(user.id, (await params).id);
  if (!found) notFound();
  const { order, links, books, printedComing } = found;
  const reversed = isReversed(order.status);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackLink href={`/orders/${order.id}`}>Back to the order</BackLink>
      <div className="space-y-2">
        <h1 className="heading break-words">Send books in one link</h1>
        <p className="text-ink-muted">
          One link opens to a pile of wrapped presents, each with its child&apos;s name on the front. They tap one to unwrap it, read the whole book, then go back for the next. It&apos;s made for sharing one iPad, works on any
          phone or computer, and needs no account.
        </p>
        {books.length > 1 && !reversed && (
          <p className="text-ink-muted" data-testid="pile-families">
            Are the books for more than one family? Make a link for each, with only their books in it. Nobody can see what&apos;s in another link.
          </p>
        )}
      </div>

      {(await searchParams).off && (
        <p className="ss-note ss-note--success" role="status" data-testid="pile-off">
          That link is off. Nobody can open the presents with it any more.{links.length > 0 && ` The ${links.length > 1 ? "links" : "link"} below still ${links.length > 1 ? "work" : "works"}.`}
        </p>
      )}

      {links.length > 0 && (
        <section className="ss-card">
          <h2 className="title">Links you have made</h2>
          <GiftLinks orderId={order.id} links={links} times={await viewerTimes()} />
        </section>
      )}

      {reversed ? (
        <p className="ss-note">This order&apos;s payment was refunded or is disputed, so its books can&apos;t be sent as gifts.</p>
      ) : books.some((b) => b.finished) ? (
        <section className="ss-card ss-card--piped">
          <h2 className="title mb-4">{links.length ? "Make another link" : "Write the gift tags"}</h2>
          {/* An order is mailed to one address, so only its first link starts by saying that printed copies are coming. */}
          <PileForm orderId={order.id} books={books} saved={{ from: found.from, message: "", printed: printedComing && !links.length }} limits={GIFT_LIMITS} printedComing={printedComing} once={randomUUID()} />
        </section>
      ) : !books.length ? (
        <p className="ss-note" data-testid="pile-none">
          The books in this order have been deleted, so there is nothing left to send.
        </p>
      ) : (
        <p className="ss-note" data-testid="pile-wait">
          You can wrap these books as soon as every picture is finished.
        </p>
      )}
    </div>
  );
}
