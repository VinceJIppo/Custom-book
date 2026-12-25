import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Disclosure } from "@/components/Disclosure";
import { FocusWhenMade } from "@/components/gift/FocusWhenMade";
import { GiftShare } from "@/components/gift/GiftShare";
import { PileForm } from "@/components/gift/PileForm";
import { GIFT_LIMITS, giftUrl } from "@/lib/books/gift";
import { giftPath } from "@/lib/books/giftLink";
import { pileFor } from "@/lib/books/pile";
import { isReversed } from "@/lib/orders/status";
import { requireOnboardedUser } from "@/lib/session";
import { stopPileAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Send every book in one link | StoryStar" };

/**
 * Where a parent puts an order's books behind one gift link (lib/books/pile.ts): the name on the front of
 * each present, who they are from and a note, then the link to send.
 */
export default async function SendTogether({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ off?: string }> }) {
  const user = await requireOnboardedUser();
  const found = await pileFor(user.id, (await params).id);
  if (!found) notFound();
  const { order, live, books, printedComing } = found;
  const reversed = isReversed(order.status);
  // One book left out, or one child deleted, can leave a single present.
  const one = live?.pile.presents.length === 1;
  const sp = await searchParams;
  const form = {
    orderId: order.id,
    books,
    limits: GIFT_LIMITS,
    printedComing,
    saved: live ? { from: live.pile.from, message: live.pile.message, printed: live.pile.printed } : { from: found.from, message: "", printed: printedComing },
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackLink href={`/orders/${order.id}`}>Back to the order</BackLink>
      <div>
        <h1 className="heading break-words">Send every book in one link</h1>
        <p className="mt-2 text-ink-muted">
          One link opens to a pile of wrapped presents, each with its child&apos;s name on the front. They tap one to unwrap it, read the whole book, then go back for the next. It&apos;s made for sharing one iPad, works on any
          phone or computer, and needs no account.
        </p>
      </div>

      {sp.off && !live && (
        <p className="ss-note ss-note--success" role="status" data-testid="pile-off">
          The link is off. Nobody can open the presents with it any more.
        </p>
      )}

      <FocusWhenMade live={!!live} headingId="pile-ready" />
      {live ? (
        <>
          <section className="ss-card ss-card--piped space-y-4" data-testid="pile-live">
            <h2 id="pile-ready" tabIndex={-1} className="title outline-none">
              {one ? "Your present is ready to send" : "Your presents are ready to send"}
            </h2>
            <GiftShare url={giftUrl(live.key)} title={one ? "A present to unwrap" : "Presents to unwrap"} text={`${one ? "A present" : "Presents"} to unwrap from ${live.pile.from}. Tap to open ${one ? "it" : "them"}:`} />
            <p className="body-s text-ink-muted">Anyone with this link can read every book in it, so send it only to the people they&apos;re for. It works until you turn it off.</p>
            <Link href={giftPath(live.key)} className="ss-link inline-flex min-h-11 items-center" data-testid="pile-preview">
              See how they open
            </Link>
          </section>
          <section className="ss-card">
            <Disclosure summary={<span className="title">Change the names or the note</span>} summaryClassName="ss-summary" testId="pile-change">
              <div className="mt-4">
                <PileForm {...form} liveKey={live.key} />
              </div>
            </Disclosure>
          </section>
          <form action={stopPileAction} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <input type="hidden" name="orderId" value={order.id} />
            <ConfirmButton confirmText={`Turn this link off? Nobody will be able to open the presents with it any more.${reversed ? "" : " You can make a new link later."}`} className="ss-btn ss-btn--danger ss-btn--sm" data-testid="pile-stop">
              Turn it off
            </ConfirmButton>
            <span className="body-s text-ink-muted">For a link that went to the wrong person.</span>
          </form>
        </>
      ) : reversed ? (
        <p className="ss-note">This order&apos;s payment was refunded or is disputed, so its books can&apos;t be sent as gifts.</p>
      ) : books.some((b) => b.finished) ? (
        <section className="ss-card ss-card--piped">
          <h2 className="title mb-4">Write the gift tags</h2>
          <PileForm {...form} />
        </section>
      ) : (
        <p className="ss-note" data-testid="pile-wait">
          You can wrap these books as soon as every picture is finished.
        </p>
      )}
    </div>
  );
}
