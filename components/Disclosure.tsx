"use client";

import { useState } from "react";

/**
 * A <details> section that stays as the person left it: a plain one follows the server's `open`
 * attribute, so it can snap shut by itself when the page refreshes after a save.
 */
export function Disclosure({
  defaultOpen = false,
  summary,
  summaryClassName = "",
  className = "",
  testId,
  children,
}: {
  defaultOpen?: boolean;
  summary: React.ReactNode;
  summaryClassName?: string;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className={className} data-testid={testId}>
      <summary className={summaryClassName}>{summary}</summary>
      {children}
    </details>
  );
}
