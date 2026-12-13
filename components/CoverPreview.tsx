"use client";

import { useEffect, useRef } from "react";
import { CoverFront } from "@/components/book/BookPage";
import { fitTextIn } from "@/lib/print/fitText";
import type { BookView } from "@/lib/books/viewTypes";

/**
 * The front cover as it prints, for the "Title and cover" form: the same text fitting as the
 * flipbook and the print files, so a long title shrinks into its band here too.
 */
export function CoverPreview({ book }: { book: BookView }) {
  const ref = useRef<HTMLDivElement>(null);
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
  }, [book.title, book.coverLine]);
  return (
    <div ref={ref} aria-hidden="true">
      <CoverFront book={book} mode="screen" />
    </div>
  );
}
