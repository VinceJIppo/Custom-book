import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Disclosure } from "@/components/Disclosure";
import { FocusWhenMade } from "@/components/gift/FocusWhenMade";
import { GiftForm } from "@/components/gift/GiftForm";
import { GiftShare } from "@/components/gift/GiftShare";
import { GIFT_LIMITS, giftAllowed, giftComplete, giftOf, giftOrderId, giftUrl, printedOnTheWay, starName } from "@/lib/books/gift";
import { giftPath } from "@/lib/books/giftLink";
import { getBookForUser } from "@/lib/books/service";
import { requireOnboardedUser } from "@/lib/session";
import { stopGiftAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Send it as a gift | StoryStar" };

/**
 * Where a parent wraps a finished book as a digital gift (lib/books/gift.ts): who it is for and from, a
 * short note, then the link to send. For a book that isn't ordered yet it says what comes first.
 */
export default async function SendAsGift({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ off?: string; order?: string; from?: string }> }) {
  const user = await requireOnboardedUser();
  const book = await getBookForUser(user.id, (await params).id);
  if (!book || !book.pages.length) notFound();
  const live = giftOf(book);
  const sp = await searchParams;
  const [allowed, coming, orderId] = await Promise.all([
    live ? true : giftAllowed(user, book.id),
    printedOnTheWay(user.id, book.id),
    // Back to the order, unless they came from the book's own page.
    sp.from === "book" ? null : giftOrderId(user.id, book.id, sp.order),
  ]);
  const finished = book.status === "ready" && giftComplete(book);
  const star = starName(book);
  const form = {
    bookId: book.id,
    limits: GIFT_LIMITS,
    printedComing: coming,
    saved: live?.gift ?? { to: star, from: "", message: "", printed: coming },
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {orderId ? <BackLink href={`/orders/${orderId}`}>Back to the order</BackLink> : <BackLink href={`/books/${book.id}`}>Back to the book</BackLink>}
      <div>
        <h1 className="heading break-words">Send it as a gift</h1>
        <p className="mt-2 text-ink-muted">
          Send a link that opens like a wrapped present. They tap to unwrap it, then read all of <span className="font-semibold text-ink">{book.title}</span> on a phone or a computer. They don&apos;t need an account.
        </p>
      </div>

      {sp.off && !live && (
        <p className="ss-note ss-note--success" role="status" data-testid="gift-off">
          The link is off. Nobody can open the book with it any more.
        </p>
      )}

      <FocusWhenMade live={!!live} headingId="gift-ready" />
      {live ? (
        <>
          <section className="ss-card ss-card--piped space-y-4" data-testid="gift-live">
            <h2 id="gift-ready" tabIndex={-1} className="title outline-none">
              Your gift is ready to send
            </h2>
            <GiftShare url={giftUrl(live.key)} title={`A gift for ${live.gift.to}`} text={`A gift for ${live.gift.to} from ${live.gift.from}. Tap to unwrap it:`} />
            <p className="body-s text-ink-muted">Anyone with this link can read the book, so send it only to the people it&apos;s for. It works until you turn it off.</p>
            <Link href={giftPath(live.key)} className="ss-link inline-flex min-h-11 items-center" data-testid="gift-preview">
              See how it opens
            </Link>
          </section>
          <section className="ss-card">
            <Disclosure summary={<span className="title">Change the tag or the note</span>} summaryClassName="ss-summary" testId="gift-change">
              <div className="mt-4">
                <GiftForm {...form} live />
              </div>
            </Disclosure>
          </section>
          <form action={stopGiftAction} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <input type="hidden" name="bookId" value={book.id} />
            {sp.from === "book" ? <input type="hidden" name="from" value="book" /> : orderId && <input type="hidden" name="order" value={orderId} />}
            <ConfirmButton confirmText="Turn this link off? Nobody will be able to open the book with it any more. You can make a new link later." className="ss-btn ss-btn--danger ss-btn--sm" data-testid="gift-stop">
              Turn it off
            </ConfirmButton>
            <span className="body-s text-ink-muted">For a link that went to the wrong person.</span>
          </form>
        </>
      ) : !finished ? (
        <p className="ss-note" data-testid="gift-wait">
          You can wrap this book as soon as every picture is finished.
        </p>
      ) : allowed ? (
        <section className="ss-card ss-card--piped">
          <h2 className="title mb-4">Write the gift tag</h2>
          <GiftForm {...form} />
        </section>
      ) : (
        <section className="ss-card ss-card--piped space-y-4" data-testid="gift-order-first">
          <h2 className="title">Order a printed copy first</h2>
          <p>The digital gift comes with every printed book. As soon as you&apos;ve ordered, come back here and send it, so they can read the book today while the printed one is on its way.</p>
          <Link href={`/books/${book.id}/order`} className="ss-btn ss-btn--primary">
            Order a printed copy
          </Link>
        </section>
      )}
    </div>
  );
}
