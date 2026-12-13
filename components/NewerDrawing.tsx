"use client";

/* eslint-disable @next/next/no-img-element */
import { startTransition, useActionState } from "react";
import { currentDrawingAction } from "@/app/actions";

export interface NewerDrawingProps {
  bookId: string;
  personId: string;
  name: string;
  /** The book's pictures are drawn (else the story is still being read and nothing is redrawn). */
  finished: boolean;
  /** The current drawing can be used (its details are written). */
  ready: boolean;
  pages: number[];
  cover: boolean;
  estimateUsd: number;
  oldUrl: string | null;
  newUrl: string | null;
}

/** "pages 2, 5 and 9, where Karla appears," or, when there are lots, "the 20 pages Karla appears on". */
function pagesText(pages: number[], name: string): string {
  if (pages.length > 8) return `the ${pages.length} pages ${name} appears on`;
  const list = pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.slice(0, -1).join(", ")} and ${pages[pages.length - 1]}`;
  return `${list}, where ${name} appears,`;
}

/** What switching does in this book, in plain words. */
export function newerDrawingText(p: Pick<NewerDrawingProps, "name" | "finished" | "ready" | "pages" | "cover" | "estimateUsd">): string {
  if (!p.ready) return `${p.name}'s new drawing is still being finished. Refresh this page in a minute to use it in this book.`;
  if (!p.finished) return `This story still uses ${p.name}'s earlier drawing. Switch now and every picture will show ${p.name} as drawn now. Nothing is drawn yet, so it costs nothing.`;
  const cost = `About $${p.estimateUsd.toFixed(2)} of credits.`;
  if (p.pages.length)
    return `This book still shows ${p.name}'s earlier drawing. We'll redraw ${pagesText(p.pages, p.name)}${p.cover ? " and the cover" : ""} with the current drawing. The words stay the same, and each page's earlier picture stays in its history so you can bring it back. ${cost}`;
  if (p.cover) return `This book still shows ${p.name}'s earlier drawing on the cover. We'll redraw the cover with the current drawing. ${cost}`;
  return `${p.name} isn't in any picture of this book yet. Switch now and any picture you redraw later will show ${p.name} as drawn now. It costs nothing.`;
}

/**
 * Shown on a book when someone in it has a newer drawing than the one the book uses
 * (lib/books/currentDrawing.ts): the two drawings side by side and "Use Karla's current drawing".
 */
export function NewerDrawing(p: NewerDrawingProps) {
  const [state, act, pending] = useActionState(currentDrawingAction, null);
  return (
    <section className="ss-card ss-card--piped space-y-3" data-testid="newer-drawing" data-person={p.personId}>
      <h2 className="title">A newer drawing of {p.name}</h2>
      <div className="flex items-start gap-4">
        <figure className="w-24 shrink-0 text-center">
          {p.oldUrl ? (
            <img src={p.oldUrl} alt={`${p.name} as drawn in this book`} className="h-24 w-24 rounded-[var(--radius-sm)] bg-paper object-contain ring-1 ring-line" data-testid="newer-drawing-old" />
          ) : (
            <div className="body-s flex h-24 w-24 items-center justify-center rounded-[var(--radius-sm)] bg-paper-sunk p-2 text-ink-muted ring-1 ring-line" data-testid="newer-drawing-old">
              Described in words
            </div>
          )}
          <figcaption className="body-s mt-1 text-ink-muted">In this book</figcaption>
        </figure>
        <span className="mt-9 shrink-0 text-ink-muted" aria-hidden>
          →
        </span>
        <figure className="w-24 shrink-0 text-center">
          {p.newUrl && <img src={p.newUrl} alt={`${p.name} as drawn now`} className="h-24 w-24 rounded-[var(--radius-sm)] bg-paper object-contain ring-1 ring-line" data-testid="newer-drawing-new" />}
          <figcaption className="body-s mt-1 text-ink-muted">Now</figcaption>
        </figure>
      </div>
      <p className="body-s text-ink-muted" data-testid="newer-drawing-text">
        {newerDrawingText(p)}
      </p>
      {p.ready && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            startTransition(() => act(fd));
          }}>
          <input type="hidden" name="bookId" value={p.bookId} />
          <input type="hidden" name="personId" value={p.personId} />
          {/* Secondary: "Order a printed copy" (or "Draw the pictures") stays the one primary action on the book page. */}
          <button disabled={pending} className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="newer-drawing-use">
            {pending ? "Starting..." : `Use ${p.name}'s current drawing`}
          </button>
        </form>
      )}
      {state?.message && (
        <p role="alert" className="ss-note ss-note--error" data-testid="newer-drawing-error">
          {state.message}
        </p>
      )}
    </section>
  );
}
