import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Disclosure } from "@/components/Disclosure";
import { FocusWhenMade } from "@/components/gift/FocusWhenMade";
import { GiftShare } from "@/components/gift/GiftShare";
import { PileForm } from "@/components/gift/PileForm";
import { GIFT_LIMITS, giftUrl } from "@/lib/books/gift";
import { giftPath } from "@/lib/books/giftLink";
import { namesOn, pileFor } from "@/lib/books/pile";
import { isReversed } from "@/lib/orders/status";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { stopPileAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your gift link | StoryStar" };

/** One link to several of an order's books (lib/books/pile.ts): send it, see how it opens, change it or turn it off. */
export default async function PileLinkPage({ params, searchParams }: { params: Promise<{ id: string; link: string }>; searchParams: Promise<{ made?: string }> }) {
  const user = await requireOnboardedUser();
  const { id, link } = await params;
  const found = await pileFor(user.id, id, link);
  if (!found) notFound();
  const { order, live, books, printedComing } = found;
  // Turned off since, here or on another device.
  if (!live) redirect(`/orders/${order.id}/gift?off=1`);
  const { pile } = live;
  const reversed = isReversed(order.status);
  // One book for a family, or one child deleted, can leave a single present.
  const one = pile.presents.length === 1;
  const rest = reversed ? [] : books.filter((b) => b.finished && !b.picked && !b.elsewhere.length);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackLink href={`/orders/${order.id}`}>Back to the order</BackLink>
      <FocusWhenMade live made={!!(await searchParams).made} headingId="pile-ready" />
      <div className="space-y-2">
        <h1 id="pile-ready" tabIndex={-1} className="heading break-words outline-none">
          {one ? "Your present is ready to send" : "Your presents are ready to send"}
        </h1>
        <p className="break-words text-ink-muted" data-testid="pile-names">
          For {namesOn(pile.presents)}, from {pile.from}. Made {(await viewerTimes()).moment(live.createdAt, "dayTime")}.
        </p>
      </div>

      <section className="ss-card ss-card--piped space-y-4" data-testid="pile-live">
        <GiftShare url={giftUrl(live.key)} title={one ? "A present to unwrap" : "Presents to unwrap"} text={`${one ? "A present" : "Presents"} to unwrap from ${pile.from}. Tap to open ${one ? "it" : "them"}:`} />
        <p className="body-s text-ink-muted">
          {one ? "Anyone with this link can read the book, so send it only to the person it's for." : "Anyone with this link can read every book in it, so send it only to the people they're for."} It works until you turn it off.
        </p>
        <Link href={giftPath(live.key)} className="ss-link inline-flex min-h-11 items-center" data-testid="pile-preview">
          See how {one ? "it opens" : "they open"}
        </Link>
      </section>

      {rest.length > 0 && (
        <section className="ss-card space-y-3" data-testid="pile-rest">
          <h2 className="title">Books for another family</h2>
          <p className="break-words text-ink-muted">
            {rest.length === 1 ? "The book" : "The books"} for {namesOn(rest)} {rest.length === 1 ? "isn't" : "aren't"} in a link yet. Whoever you send another link to sees only what you put in it.
          </p>
          <Link href={`/orders/${order.id}/gift`} className="ss-btn ss-btn--secondary" data-testid="pile-another">
            Make another link
          </Link>
        </section>
      )}

      <section className="ss-card">
        <Disclosure summary={<span className="title">Change this link</span>} summaryClassName="ss-summary" testId="pile-change">
          <div className="mt-4">
            <PileForm orderId={order.id} books={books} saved={{ from: pile.from, message: pile.message, printed: pile.printed }} limits={GIFT_LIMITS} printedComing={printedComing} linkId={live.id} />
          </div>
        </Disclosure>
      </section>
      <form action={stopPileAction} className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <input type="hidden" name="orderId" value={order.id} />
        <input type="hidden" name="link" value={live.id} />
        <ConfirmButton
          confirmText={`Turn this link off? Nobody will be able to open the ${one ? "present" : "presents"} with it any more.${reversed ? "" : " You can make a new link later."}`}
          className="ss-btn ss-btn--danger ss-btn--sm"
          data-testid="pile-stop"
        >
          Turn it off
        </ConfirmButton>
        <span className="body-s text-ink-muted">For a link that went to the wrong person.</span>
      </form>
    </div>
  );
}
