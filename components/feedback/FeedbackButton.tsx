"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { hideGiftKey } from "@/lib/books/giftLink";

/** Whether a press on the window's backdrop was beside it, and not on its own blank paper. */
function isBeside(e: PointerEvent<HTMLDialogElement>) {
  const box = e.currentTarget.getBoundingClientRect();
  return e.target === e.currentTarget && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom);
}

/**
 * "Send feedback" in the corner of every page, for the people testing the site (app/layout.tsx). It opens
 * a window over the page, so nothing half filled in is lost. What was typed stays when the window is
 * closed, so they can go and take a screenshot. Until the page's code has loaded it is a link to
 * /feedback, which has the same form. The open window is a step in the browser's history, so Back on a
 * phone closes it instead of leaving the page; every other way of closing it takes that step back.
 */
export function FeedbackButton() {
  // Whoever has a gift's address can open it, so it is never in ours.
  const here = hideGiftKey(usePathname());
  const dialog = useRef<HTMLDialogElement>(null);
  // The page it was last opened on. The form isn't drawn before that.
  const [about, setAbout] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  /** Our step in the history while it is open: 0 once it is on its way back. */
  const step = useRef(0);
  const pressedBeside = useRef(false);

  const show = () => {
    setAbout(here);
    setOpen(true);
    step.current = Date.now();
    // On the way back the browser leaves the page where it is. Only for this step in the history: the new
    // one starts as a copy of it, and so would every page after it.
    window.history.scrollRestoration = "manual";
    window.history.pushState({ feedback: step.current }, "");
    window.history.scrollRestoration = "auto";
  };
  const close = () => {
    const ours = step.current;
    step.current = 0;
    // Not when the page behind has moved on meanwhile: a step back would leave the new one.
    if (ours && (window.history.state as { feedback?: number } | null)?.feedback === ours) window.history.back();
    else if (ours) setOpen(false);
  };
  useEffect(() => {
    if (!open) return;
    const back = () => {
      step.current = 0;
      setOpen(false);
      setTimeout(() => (window.history.scrollRestoration = "auto"));
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [open]);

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
          show();
        }}
        className="ss-feedback ss-btn ss-btn--secondary ss-btn--sm"
        data-testid="send-feedback"
      >
        Send feedback
      </a>
      <dialog
        ref={dialog}
        aria-labelledby="feedback-title"
        // Escape, or Back where the browser has its own way to close a window. Putting off a choice of files also ends up here.
        onCancel={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          close();
        }}
        onClose={close}
        // A tap beside the window closes it, as people expect. Not one that started on it, such as picking out words with a mouse.
        onPointerDown={(e) => {
          pressedBeside.current = isBeside(e);
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget && pressedBeside.current) close();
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
              <button type="button" onClick={close} className="ss-btn ss-btn--secondary ss-btn--sm shrink-0" data-testid="feedback-close">
                Close
              </button>
            </div>
            <FeedbackForm path={about} open={open} onClose={close} />
          </div>
        )}
      </dialog>
    </>
  );
}
