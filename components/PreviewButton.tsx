"use client";

import { startTransition, useActionState } from "react";
import { previewAction } from "@/app/actions";
import { useReady } from "./useReady";

/** Starts painting a book's cover and first pages, or tries what is missing of them again (lib/books/preview.ts). */
export function PreviewButton({ bookId, again = false }: { bookId: string; again?: boolean }) {
  const ready = useReady();
  const [state, act, pending] = useActionState(previewAction, null);
  return (
    <form
      className="flex w-full flex-col items-start gap-3 sm:w-auto"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => act(fd));
      }}
    >
      <input type="hidden" name="bookId" value={bookId} />
      {again && <input type="hidden" name="again" value="1" />}
      {/* Secondary: "Buy this book" is the one primary action on the page. */}
      <button disabled={!ready || pending} className="ss-btn ss-btn--secondary w-full sm:w-auto" data-testid={again ? "preview-again" : "preview-start"}>
        {pending ? "Starting..." : again ? "Try again" : "See first pages"}
      </button>
      {state?.message && (
        <p role="alert" className="ss-note ss-note--error" data-testid="preview-error">
          {state.message}
        </p>
      )}
    </form>
  );
}
