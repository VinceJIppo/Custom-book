"use client";

import { useEffect, useRef } from "react";
import { BookPage, CoverFront } from "@/components/book/BookPage";
import { fitTextIn } from "@/lib/print/fitText";
import type { BookView } from "@/lib/books/viewTypes";

/**
 * The front cover and the first pages of a book that isn't bought yet, exactly as they will be in it.
 * The pages lie open side by side, and one under the other on a phone.
 */
export function PreviewPages({ book }: { book: BookView }) {
  const ref = useRef<HTMLDivElement>(null);
  const words = book.pages.map((p) => p.text).join("|");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const fit = () => !cancelled && fitTextIn(el);
    (document.fonts?.ready ?? Promise.resolve()).then(fit);
    window.addEventListener("resize", fit);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", fit);
    };
  }, [book.title, book.coverLine, words]);
  const pages = book.pages.filter((p) => p.kind === "story" && p.half !== "right");
  const paper = "overflow-hidden rounded-[var(--radius-book)] shadow-book ring-1 ring-line";
  return (
    <div ref={ref} className="space-y-6" data-testid="preview-pages">
      <figure className="mx-auto w-full max-w-md">
        <div className={paper} role="img" aria-label={`The front cover of ${book.title}. ${book.coverLine}`} data-testid="preview-cover">
          <CoverFront book={book} mode="screen" />
        </div>
        <figcaption className="body-s mt-2 text-center text-ink-muted">The cover</figcaption>
      </figure>
      <div className="grid gap-6 sm:grid-cols-2">
        {pages.map((p) => (
          <figure key={p.pageId} className="min-w-0" data-testid={`preview-page-${p.storyNumber}`}>
            <div className={paper}>
              <BookPage page={{ ...p, number: p.storyNumber ?? p.number }} book={book} mode="screen" />
            </div>
            <figcaption className="body-s mt-2 text-center text-ink-muted">Page {p.storyNumber}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
