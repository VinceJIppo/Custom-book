"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { keepPinned } from "@/components/feedback/pinned";
import { offerFeedback, whatIsRead, type Reading } from "@/components/feedback/reading";
import { onStepBack } from "@/components/feedback/stepBack";
import { followTrail, notePage } from "@/components/feedback/trail";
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
  const path = usePathname();
  const address = `${path}?${useSearchParams() ?? ""}`;
  // Whoever has a gift's address can open it, so it is never in ours.
  const here = hideGiftKey(path);
  const button = useRef<HTMLAnchorElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // The page it was last opened on and the story there. The form isn't drawn before that.
  const [about, setAbout] = useState<{ path: string; reading: Reading | null } | null>(null);
  const [open, setOpen] = useState(false);
  const pressedBeside = useRef(false);
  /** The address the window was opened on, while our step in the browser's history is there to take back. */
  const step = useRef<string | null>(null);
  /** Where the router is now, for a step back that has already changed the browser's own address. */
  const router = useRef(address);
  useEffect(() => {
    router.current = address;
  }, [address]);

  const show = () => {
    setAbout({ path: here, reading: whatIsRead() });
    setOpen(true);
    step.current = address;
    window.history.pushState({ feedback: true }, "");
  };
  const close = () => {
    const ours = step.current;
    step.current = null;
    // Not when the page behind has moved on meanwhile: a step back would leave the new one.
    if (ours === address) window.history.back();
    else if (ours !== null) setOpen(false);
  };
  useEffect(() => {
    if (!open) return;
    const opened = step.current;
    onStepBack((e) => {
      // The page behind never changed, so its router isn't told: a step back calls off whatever it is waiting
      // for, such as the move to the payment page.
      if (opened === router.current) e.stopImmediatePropagation();
      step.current = null;
      setOpen(false);
    });
    return () => onStepBack(null);
  }, [open]);
  const latest = useRef(show);
  useEffect(() => {
    latest.current = show;
  });
  useEffect(() => offerFeedback(() => latest.current()), []);
  useEffect(() => followTrail(), []);
  const shown = here !== "/feedback";
  useEffect(() => (shown && button.current ? keepPinned(button.current) : undefined), [shown]);
  useEffect(() => notePage(here), [here]);
  const looked = useRef(false);
  useEffect(() => {
    // The page was loaded again with the window open: its step is taken back here instead, once.
    if (looked.current) return;
    looked.current = true;
    if ((window.history.state as { feedback?: boolean } | null)?.feedback) window.history.back();
  }, []);

  useEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    // The page behind stays where it was.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      // The keyboard goes first, while the page is still as it was when it came up.
      if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      root.style.overflow = before;
      if (el.open) el.close();
    };
  }, [open]);

  if (!shown) return null;
  return (
    <>
      <a
        ref={button}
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
            <FeedbackForm path={about.path} reading={about.reading} open={open} onClose={close} />
          </div>
        )}
      </dialog>
    </>
  );
}
