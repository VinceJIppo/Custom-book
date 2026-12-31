"use client";

import { useActionState } from "react";
import { deleteBookAction, type DeleteBookState } from "@/app/actions";
import { useReady } from "./useReady";

/**
 * Deletes a book for good, after an "are you sure?" that names it. The button works only once the page's
 * code can ask first, and waits once pressed. When the book can't be deleted, the reason shows above it.
 */
export function DeleteBook({ bookId, title }: { bookId: string; title: string | null }) {
  const [state, action, pending] = useActionState<DeleteBookState | null, FormData>(deleteBookAction, null);
  const ready = useReady();
  return (
    <form
      action={action}
      className="space-y-3"
      onSubmit={(e) => {
        if (!window.confirm(`Delete ${title ? `"${title}"` : "this book"}? Its story and pictures will be erased for good.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="bookId" value={bookId} />
      {state && !pending && (
        <p className="ss-note ss-note--error" role="alert" data-testid="delete-book-error">
          {state.error}
        </p>
      )}
      <button className="ss-btn ss-btn--danger" disabled={pending || !ready} data-testid="delete-book">
        {pending ? "Deleting..." : "Delete book"}
      </button>
    </form>
  );
}
