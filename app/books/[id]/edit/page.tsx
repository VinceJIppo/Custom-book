import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getBookForUser } from "@/lib/books/service";
import { bookEditor } from "@/lib/samples/editor";
import { buildBookView } from "@/lib/books/view";
import { BookPage } from "@/components/book/BookPage";
import { changesLeft, needsBuying, reversedPayment, waitingOrderFor } from "@/lib/books/paid";
import { LookOverBy } from "@/components/LookOverBy";
import { isTestOrder } from "@/lib/orders/status";
import { viewerTimes } from "@/lib/time";
import { Disputed } from "@/components/Disputed";
import { CoverPreview } from "@/components/CoverPreview";
import { TitleCoverForm } from "@/components/TitleCoverForm";
import { BLURB_MAX, COVER_LINE_MAX, TITLE_MAX } from "@/lib/books/cover";
import { movePageAction, redrawWholeBookAction } from "@/app/actions";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ConfirmButton } from "@/components/ConfirmButton";
import { isAdminEmail } from "@/lib/admin";
import { getConfig } from "@/lib/config";
import { getVisionProvider } from "@/lib/providers/registry";
import { castSizeOf, wholeRedrawBlocker, wholeRedrawEstimate, wholeRedrawOf } from "@/lib/books/redraw";

export const dynamic = "force-dynamic";

const BADGE: Record<string, [string, string]> = {
  flagged: ["Check picture", "ss-pill--attention"],
  pending: ["Drawing...", "ss-pill--working"],
  failed: ["Picture failed", "ss-pill--attention"],
};

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={dir === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
    </svg>
  );
}

export default async function EditBook({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ redrawError?: string }> }) {
  const me = await requireOnboardedUser();
  const { id } = await params;
  const user = await bookEditor(me, id);
  const book = await getBookForUser(user.id, id);
  if (!book) notFound();
  if (!book.pages.length) {
    return (
      <p>
        This book is still being written. <Link href={user.home} className="ss-link">Back to the {user.sample ? "sample" : "book"}</Link>
      </p>
    );
  }
  const view = await buildBookView(book, { screen: true });
  const story = book.pages.filter((p) => p.kind === "story").sort((a, b) => a.index - b.index);
  const [left, unbought, waiting, times] = await Promise.all([changesLeft(user.email, book.id, "picture"), needsBuying(book, user.email), waitingOrderFor(user.id, book.id), viewerTimes()]);
  const disputed = unbought && (await reversedPayment(book.id)) === "disputed";
  const busy = story.some((p) => p.imageStatus === "pending");
  // Admins only (lib/books/redraw.ts): plan and draw every picture again.
  const cfg = getConfig();
  const redraw = isAdminEmail(me.email)
    ? {
        // What it does with today's settings (the offline checker never looks at a whole book).
        draws: [cfg.SET_PICTURE ? "the places, clothes and made-up characters its pages copy, " : "", "every page and the cover", cfg.BOOK_CHECK !== "off" && cfg.CONSISTENCY_QA && getVisionProvider().name !== "mock" ? " and looks over the whole book at the end" : ""].join(""),
        usd: wholeRedrawEstimate(story.length, castSizeOf(book)).totalUsd.toFixed(2),
        blocker: await wholeRedrawBlocker(book),
        seen: wholeRedrawOf(book)?.n ?? 0,
        error: (await searchParams).redrawError?.slice(0, 400),
      }
    : null;

  return (
    <div className="space-y-6">
      <AutoRefresh active={busy} what="book" id={book.id} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link href={user.home} className="ss-link body-s inline-flex min-h-11 items-center">
            ← Back to the {user.sample ? "sample" : "flipbook"}
          </Link>
          <h1 className="heading mt-1 min-w-0 break-words">Edit {book.title}</h1>
          <p className="mt-2 text-ink-muted">Change the title and cover words, or tap a page to change its words, picture or layout. Use the arrows to reorder.</p>
          {user.sample && (
            <p className="body-s mt-1 text-ink-muted" data-testid="sample-note">
              This is a sample book. Customers see your changes only once you publish it.
            </p>
          )}
          {disputed && (
            <p className="body-s mt-1 text-ink-muted" data-testid="disputed-note">
              <Disputed bookId={book.id} />
            </p>
          )}
          {unbought && !disputed && (
            <p className="body-s mt-1 text-ink-muted" data-testid="buy-to-change">
              <Link href={`/books/${book.id}/order`} className="ss-link">
                Buy this book
              </Link>{" "}
              to change its pictures. Changing words yourself is always free.
            </p>
          )}
          {left !== null && !unbought && (
            <p className="body-s mt-1 text-ink-muted" data-testid="changes-left">
              {left === 1 ? "1 picture change is" : `${left} picture changes are`} left for this book. Changing words yourself is always free.
            </p>
          )}
        </div>
      </div>
      {waiting && book.status === "ready" && <LookOverBy approveBy={waiting.approveBy} times={times} test={isTestOrder(waiting)} />}
      <section className="ss-card min-w-0" id="title-and-cover" data-testid="title-and-cover">
        <h2 className="title mb-4">Title and cover</h2>
        <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <TitleCoverForm
            bookId={book.id}
            title={book.title ?? ""}
            coverLine={book.coverLine ?? ""}
            defaultLine={`starring ${view.starring}`}
            backBlurb={book.backBlurb ?? ""}
            limits={{ title: TITLE_MAX, coverLine: COVER_LINE_MAX, backBlurb: BLURB_MAX }}
          />
          <div className="mx-auto w-full max-w-72 overflow-hidden rounded-[var(--radius-book)] ring-1 ring-line md:mx-0" role="img" aria-label={`The front cover now: ${view.title}. ${view.coverLine}`} data-testid="cover-preview">
            <CoverPreview book={{ ...view, pages: [] }} />
          </div>
        </div>
      </section>
      {view.warnings.length > 0 && (
        <ul className="ss-note ss-note--warn space-y-1">
          {view.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <ol className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {story.map((p, i) => {
          const pv = view.pages.find((x) => x.pageId === p.id && x.half !== "right");
          const badge = BADGE[p.imageStatus];
          return (
            <li key={p.id} className="ss-card min-w-0 p-3" data-testid="edit-page-card">
              <Link href={`/books/${book.id}/pages/${p.id}`} className="block overflow-hidden rounded-[var(--radius-book)] ring-1 ring-line">
                {pv && <BookPage page={pv} book={view} mode="screen" />}
              </Link>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <Link href={`/books/${book.id}/pages/${p.id}`} className="inline-flex min-h-11 items-center font-semibold hover:text-delft hover:underline">
                  Page {p.storyNumber}
                  {p.layout === "spread" && " (spread)"}
                </Link>
                {badge && <span className={`ss-pill ${badge[1]}`}>{badge[0]}</span>}
                <span className="flex gap-1">
                  {(["up", "down"] as const).map((d) => (
                    <form key={d} action={movePageAction}>
                      <input type="hidden" name="bookId" value={book.id} />
                      <input type="hidden" name="pageId" value={p.id} />
                      <input type="hidden" name="direction" value={d} />
                      <button
                        disabled={(d === "up" && i === 0) || (d === "down" && i === story.length - 1)}
                        className="ss-btn ss-btn--secondary ss-btn--sm w-11 px-0"
                        aria-label={d === "up" ? `Move page ${p.storyNumber} earlier` : `Move page ${p.storyNumber} later`}
                      >
                        <Chevron dir={d === "up" ? "left" : "right"} />
                      </button>
                    </form>
                  ))}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      {redraw && (
        <section className="ss-card min-w-0" data-testid="redraw-book">
          <span className="ss-pill">Admin only</span>
          <h2 className="title mt-2">Redraw the whole book</h2>
          <p className="body-s mt-1 text-ink-muted">
            Plans every picture again from the words as they are now, then draws {redraw.draws}, for about ${redraw.usd}.
          </p>
          {redraw.error && (
            <p role="status" className="ss-note ss-note--error mt-3 break-words">
              {redraw.error}
            </p>
          )}
          {redraw.blocker ? (
            <p className="body-s mt-3">{redraw.blocker}</p>
          ) : (
            <form action={redrawWholeBookAction} className="mt-3">
              <input type="hidden" name="bookId" value={book.id} />
              <input type="hidden" name="seen" value={redraw.seen} />
              {/* Secondary and behind a confirm: never the page's primary action. */}
              <ConfirmButton
                confirmText={`Redraw all ${story.length} picture${story.length === 1 ? "" : "s"} and the cover? About $${redraw.usd}. Your current pictures stay in each page's history.`}
                className="ss-btn ss-btn--secondary ss-btn--sm w-full sm:w-auto"
                data-testid="redraw-book-submit"
              >
                Redraw the whole book
              </ConfirmButton>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
