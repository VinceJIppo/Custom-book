import type { ReactNode } from "react";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Reads } from "@/components/feedback/Reads";
import { PreviewButton } from "@/components/PreviewButton";
import { PreviewPages } from "@/components/PreviewPages";
import { ProgressSteps } from "@/components/ProgressSteps";
import { LOOK_OVER_LINE } from "@/lib/books/lookOver";
import { PREVIEWS_USED, type Preview, type PreviewOffer, type PreviewPicture } from "@/lib/books/preview";
import type { StepState } from "@/lib/books/progress";
import { storyPagesOf, type BookView } from "@/lib/books/viewTypes";

/** Making the first pages, step by step: the words, then each picture as it comes. */
export function previewSteps({ state, opening, painted }: Pick<Preview, "state" | "opening" | "painted">) {
  const missing: StepState = state === "failed" ? "failed" : opening ? "working" : "waiting";
  const picture = (which: PreviewPicture): StepState => (painted.includes(which) ? "done" : missing);
  return [
    { id: "words", label: "Write the first pages", state: opening ? ("done" as const) : state === "failed" ? ("failed" as const) : ("working" as const) },
    { id: "cover", label: "Paint the cover", state: opening ? picture("cover") : "waiting" },
    { id: "page1", label: "Paint page 1", state: opening ? picture("page1") : "waiting" },
    { id: "page2", label: "Paint page 2", state: opening ? picture("page2") : "waiting" },
  ] satisfies Array<{ id: string; label: string; state: StepState }>;
}

/**
 * A book that isn't bought yet (lib/books/paid.ts): its cover and first pages when they were asked for
 * (lib/books/preview.ts), and buying it, which is always possible whatever became of them.
 */
export function UnpaidBook({ bookId, childId, title, star, preview, view, offer, retry = true, notNow, emails }: { bookId: string; childId: string; title: string; star: string; preview: Preview | null; view: BookView | null; offer: PreviewOffer | null; /** First pages that didn't work may be tried again. */ retry?: boolean; notNow: boolean; emails: boolean }) {
  const state = preview?.state;
  const buy = (look: "ss-btn--primary" | "ss-btn--secondary") => (
    <Link href={`/books/${bookId}/order`} className={`ss-btn ${look} w-full sm:w-auto`} data-testid="buy-book">
      Buy this book
    </Link>
  );
  const rest = `When you buy it, we write the rest of the story around these pages. You read it and change any words you like, then we paint the other pages. ${LOOK_OVER_LINE}`;
  const pages = view && (
    <>
      <Reads book={bookId} pages={storyPagesOf(view)} />
      <PreviewPages book={view} />
    </>
  );
  let body: ReactNode;
  if (!preview) {
    body = (
      <>
        <p className="max-w-2xl text-ink-muted">
          A hardcover starring {star}. Your choices are saved. Once you&apos;ve bought it we write the story, you read it and change any words you like, and then we paint the pictures. {LOOK_OVER_LINE}
        </p>
        {offer?.ok && <p className="max-w-2xl">Want to see it first? We&apos;ll paint the cover and the first two pages for free.</p>}
        {/* Refused with a reason: the reason is below. */}
        {notNow && (offer?.ok || !offer?.why) && (
          <p className="ss-note" role="status" data-testid="preview-not-now">
            {offer?.ok ? "We couldn't start your first pages just now. Your choices are saved, so you can ask for them again here or buy the book." : "We couldn't start your first pages. Your choices are saved, so you can still buy the book."}
          </p>
        )}
        <div className="flex flex-col items-start gap-3 sm:flex-row">
          {buy("ss-btn--primary")}
          {offer?.ok && <PreviewButton bookId={bookId} />}
        </div>
        {offer && !offer.ok && offer.why && (
          <p className="body-s max-w-2xl text-ink-muted" data-testid="preview-why">
            {offer.why}
          </p>
        )}
      </>
    );
  } else if (state === "ready") {
    body = (
      <>
        <p className="max-w-2xl text-ink-muted">Here are the cover and first two pages of {star}&apos;s book. The rest is still to come.</p>
        {pages}
        <p className="max-w-2xl text-ink-muted">{rest}</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {buy("ss-btn--primary")}
          <Link href={`/books/new?childId=${childId}`} className="ss-link inline-flex min-h-11 items-center">
            Pick a different story
          </Link>
        </div>
      </>
    );
  } else if (state === "making") {
    body = (
      <>
        <AutoRefresh active what="preview" id={bookId} />
        <p className="max-w-2xl text-ink-muted">We&apos;re making the cover and first two pages of {star}&apos;s book. {emails ? "You can leave this page. We'll email you when they're ready." : "You can leave this page and come back."}</p>
        <ProgressSteps steps={previewSteps(preview)} />
        {pages}
        <div className="flex flex-col items-start gap-2">
          {buy("ss-btn--secondary")}
          <p className="body-s max-w-2xl text-ink-muted">Sure already? If you buy it now, we carry on with the whole book from here.</p>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <p className="ss-note ss-note--warn" role="status" data-testid="preview-failed">
          {preview.opening ? "Some of these pictures didn't work." : "We couldn't write your first pages."} It wasn&apos;t anything you did{retry ? ", and trying again is free" : ""}. You can also buy the book now, and we make the whole of it from here.
        </p>
        {pages}
        <div className="flex flex-col items-start gap-3 sm:flex-row">
          {buy("ss-btn--primary")}
          {retry && <PreviewButton bookId={bookId} again />}
        </div>
        {!retry && (
          <p className="body-s max-w-2xl text-ink-muted" data-testid="previews-used">
            {PREVIEWS_USED}
          </p>
        )}
      </>
    );
  }
  return (
    <section className="ss-card ss-card--piped space-y-5" data-testid="unpaid-book" data-preview={state ?? "none"}>
      <div>
        {preview && <p className="eyebrow mb-2">{state === "ready" ? "Your first pages" : "First pages"}</p>}
        <h1 className="heading break-words" data-testid="unpaid-title">
          {title}
        </h1>
      </div>
      {body}
    </section>
  );
}
