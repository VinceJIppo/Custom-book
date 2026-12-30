"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { hideGiftKey } from "@/lib/books/giftLink";

/**
 * "Send feedback" in the corner of every page, for the people testing the site (app/layout.tsx). It opens
 * a window over the page, so nothing half filled in is lost. What was typed stays when the window is
 * closed, so they can go and take a screenshot. Until the page's code has loaded it is a link to
 * /feedback, which has the same form.
 */
export function FeedbackButton() {
  // Whoever has a gift's address can open it, so it is never in ours.
  const here = hideGiftKey(usePathname());
  const dialog = useRef<HTMLDialogElement>(null);
  // The page it was last opened on. The form isn't drawn before that.
  const [about, setAbout] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    // The page behind stays where it was.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
      if (el.open) el.close();
    };
  }, [open]);

  if (here === "/feedback") return null;
  return (
    <>
      <a
        href={`/feedback?from=${encodeURIComponent(here)}`}
        aria-haspopup="dialog"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          setAbout(here);
          setOpen(true);
        }}
        className="ss-feedback ss-btn ss-btn--secondary ss-btn--sm"
        data-testid="send-feedback"
      >
        Send feedback
      </a>
      <dialog
        ref={dialog}
        aria-labelledby="feedback-title"
        onClose={() => setOpen(false)}
        // A tap beside the window closes it, as people expect.
        onClick={(e) => {
          if (e.target === e.currentTarget) setOpen(false);
        }}
        className="ss-feedback-window bg-paper text-ink"
        data-testid="feedback-window"
      >
        {about !== null && (
          <div className="space-y-5 p-5 sm:p-8">
            <div className="flex items-center justify-between gap-4">
              <h2 id="feedback-title" className="title">
                Send feedback
              </h2>
              <button type="button" onClick={() => setOpen(false)} className="ss-btn ss-btn--secondary ss-btn--sm shrink-0" data-testid="feedback-close">
                Close
              </button>
            </div>
            <FeedbackForm path={about} onClose={() => setOpen(false)} />
          </div>
        )}
      </dialog>
    </>
  );
}
