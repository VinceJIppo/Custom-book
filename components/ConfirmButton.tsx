"use client";

import type { ButtonHTMLAttributes } from "react";

/** A submit button that asks "are you sure?" first (for actions that can't be quietly undone). */
export function ConfirmButton({ confirmText, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { confirmText: string; "data-testid"?: string }) {
  return (
    <button
      {...props}
      onClick={(e) => {
        if (!window.confirm(confirmText)) e.preventDefault();
        props.onClick?.(e);
      }}
    />
  );
}
