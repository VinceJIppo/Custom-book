"use client";

import { useFormStatus } from "react-dom";

/** Saves the form it is in, once: keeping a copy of a book takes a moment. */
export function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button className="ss-btn ss-btn--primary" disabled={pending} data-testid="sort-save">
      {pending ? "Saving..." : "Save"}
    </button>
  );
}
