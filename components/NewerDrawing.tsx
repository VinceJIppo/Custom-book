"use client";

/* eslint-disable @next/next/no-img-element */
import { startTransition, useActionState } from "react";
import { currentDrawingAction } from "@/app/actions";
import { RefreshButton } from "@/components/RefreshButton";

export interface NewerDrawingProps {
  bookId: string;
  personId: string;
  name: string;
  /** The book's pictures are drawn (else the story is still being read and nothing is redrawn). */
  finished: boolean;
  /** Its cover and first pages were painted before it was bought (lib/books/preview.ts): a switch paints those again. */
  seen?: boolean;
  /** The current drawing can be used (its details are written). */
  ready: boolean;
  pages: number[];
  cover: boolean;
  /** How many picture changes that uses, when not every one of those pages (one never painted is free). */
  changes?: number;
  /** The new pictures count toward the picture changes that come with the book (lib/books/paid.ts); not for admins. */
  counted?: boolean;
  /** The one switch that comes with the book is still there, so this uses none of them. */
  included?: boolean;
  /** Set when that is more than the changes this book has left: how many it has. Then there is no button. */
  left?: number | null;
  /** What the book uses now: a drawing, one since deleted, or words (no drawing). */
  old?: "drawing" | "deleted" | "words";
  /**
   * refresh: the book already uses this drawing, but some pictures may still show what the earlier one
   * had (retired), so they are offered for one more redraw (lib/books/currentDrawing.ts).
   */
  kind?: "newer" | "refresh";
  retired?: string;
  oldUrl: string | null;
  newUrl: string | null;
}

/** "pages 2, 5 and 9, where Karla appears," or, when there are lots, "the 20 pages Karla appears on". */
function pagesText(pages: number[], name: string): string {
  if (pages.length > 8) return `the ${pages.length} pages ${name} appears on`;
  const list = pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.slice(0, -1).join(", ")} and ${pages[pages.length - 1]}`;
  return `${list}, where ${name} appears,`;
}

function changesText(p: Pick<NewerDrawingProps, "pages" | "cover" | "changes" | "counted" | "included">): string {
  const n = p.changes ?? p.pages.length + (p.cover ? 1 : 0);
  if (p.included && n) return " One redraw like this comes with your book, so it doesn't use any of your picture changes.";
  return p.counted && n ? ` This uses ${n} of the picture changes that come with this book.` : "";
}

/** What switching does in this book, in plain words. */
export function newerDrawingText(p: Pick<NewerDrawingProps, "name" | "finished" | "seen" | "ready" | "pages" | "cover" | "changes" | "counted" | "included" | "old" | "kind" | "retired">): string {
  if (!p.ready) return `${p.name}'s new drawing is still being finished. Refresh this page in a minute to use it in this book.`;
  if (p.kind === "refresh") {
    const cost = changesText(p);
    const where = p.pages.length ? `${pagesText(p.pages, p.name)}${p.cover ? " and the cover" : ""}` : "the cover";
    return `Some pictures in this book may still show ${p.name} as the earlier drawing did (${p.retired ?? "an earlier look"}). We'll redraw ${where} with the current drawing, leaving that out. The words stay the same, and each page's earlier picture stays in its history so you can bring it back.${cost}`;
  }
  // A person the book had no drawing of was drawn from the family's description.
  const words = p.old === "words";
  if (!p.finished)
    return `${words ? `This story describes ${p.name} in words.` : `This story still uses ${p.name}'s earlier drawing.`} Switch now and every picture will show ${p.name} as drawn now. ${p.seen ? "The cover and first pages you saw are painted again to match, at no extra cost." : "Nothing is painted yet, so nothing is lost."}`;
  const cost = changesText(p);
  const now = words ? `This book draws ${p.name} from your description.` : `This book still shows ${p.name}'s earlier drawing.`;
  const drawing = words ? `${p.name}'s drawing` : "the current drawing";
  if (p.pages.length)
    return `${now} We'll redraw ${pagesText(p.pages, p.name)}${p.cover ? " and the cover" : ""} with ${drawing}. The words stay the same, and each page's earlier picture stays in its history so you can bring it back.${cost}`;
  if (p.cover) return `${words ? `This book's cover draws ${p.name} from your description.` : `This book still shows ${p.name}'s earlier drawing on the cover.`} We'll redraw the cover with ${drawing}.${cost}`;
  return `${p.name} isn't in any picture of this book yet. Switch now and any picture you redraw later will show ${p.name} as drawn now.`;
}

/**
 * Shown on a book when someone in it has a newer drawing than the one the book uses
 * (lib/books/currentDrawing.ts): the two drawings side by side and "Use Karla's current drawing".
 */
export function NewerDrawing(p: NewerDrawingProps) {
  const [state, act, pending] = useActionState(currentDrawingAction, null);
  return (
    <section className="ss-card ss-card--piped space-y-3" data-testid="newer-drawing" data-person={p.personId}>
      <h2 className="title">{p.kind === "refresh" ? `Refresh the pictures of ${p.name}` : `A newer drawing of ${p.name}`}</h2>
      <div className="flex items-start gap-4">
        <figure className="w-24 shrink-0 text-center">
          {p.oldUrl ? (
            <img src={p.oldUrl} alt={`${p.name} as drawn in this book`} className="h-24 w-24 rounded-[var(--radius-sm)] bg-paper object-contain ring-1 ring-line" data-testid="newer-drawing-old" />
          ) : (
            <div className="body-s flex h-24 w-24 items-center justify-center rounded-[var(--radius-sm)] bg-paper-sunk p-2 text-ink-muted ring-1 ring-line" data-testid="newer-drawing-old">
              {p.old === "words" ? "Described in words" : "Earlier drawing (deleted)"}
            </div>
          )}
          <figcaption className="body-s mt-1 text-ink-muted">{p.kind === "refresh" ? "Earlier" : "In this book"}</figcaption>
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
      {p.ready && p.left != null && (
        <p className="ss-note" data-testid="newer-drawing-too-many">
          That&apos;s more than the {p.left} {p.left === 1 ? "picture change" : "picture changes"} this book has left. You can redraw the pages that matter most from Edit pages, or{" "}
          <a href={`/contact?topic=changes&book=${p.bookId}#help`} className="ss-link">
            write to us
          </a>{" "}
          and we&apos;ll help.
        </p>
      )}
      {/* "Refresh this page in a minute": the server knows when the drawing is finished, so a refresh keeps the rest of the page as it is. */}
      {!p.ready && <RefreshButton testId="newer-drawing-refresh" />}
      {p.ready && p.left == null && (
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
            {pending ? "Starting..." : p.kind === "refresh" ? `Redraw ${p.name}'s pictures` : `Use ${p.name}'s current drawing`}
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
