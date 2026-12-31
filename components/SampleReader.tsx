"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Star } from "@/components/brand/Star";
import { CAST_HEADING } from "@/components/CastPicker";
import { useSendFeedback } from "@/components/feedback/reading";
import { Flipbook } from "@/components/flipbook/Flipbook";
import type { BookView } from "@/lib/books/viewTypes";

type Sample = { book: BookView; madeUp: string };
type Story = { id: string; title: string };
/** `from`: the button pressed. */
type Open = (story: Story, from: HTMLElement) => void;

/** How long the book may take to arrive before the reader says so. */
const LIMIT_MS = 20_000;

/**
 * A story's whole sample book, open over the page where a book is started, so the choices made there stay
 * as they are. Closes with its button, Escape or the browser's Back, all of which go back to where it was
 * opened; picking its story there goes on to who else is in it, the form's next step. Gives back `open` for SampleButton and
 * the `reader` itself, which goes outside the page's form: the book's own buttons would send it.
 * `busy`: the form is being sent. No sample opens then (`open` is null), since closing one is a step back in
 * the browser's history, which would call off the move to the new book.
 */
export function useSampleReader({ heroName, busy }: { heroName: string; busy: boolean }): { open: Open | null; reader: ReactNode } {
  const [reading, setReading] = useState<Story | null>(null);
  const pressed = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  /** Where a picked story goes on to, instead of back to the button. */
  const next = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!reading) return;
    return () => {
      (next.current ?? pressed.current)?.focus({ preventScroll: true });
      const to = next.current;
      if (to) requestAnimationFrame(() => to.scrollIntoView({ block: "start", behavior: "instant" }));
    };
  }, [reading]);
  // The open sample is a step in the browser's history, so Back on a phone closes it instead of leaving the
  // form. Every other way of closing it takes that same step back.
  const open: Open = (story, from) => {
    pressed.current = from;
    next.current = null;
    closing.current = false;
    // On the way back the browser leaves the page where it is, and not where it once was. Only for this step
    // in the history: the new one starts as a copy of it, and so would every page after it.
    window.history.scrollRestoration = "manual";
    window.history.pushState(null, "");
    window.history.scrollRestoration = "auto";
    window.addEventListener(
      "popstate",
      () => {
        setReading(null);
        setTimeout(() => (window.history.scrollRestoration = "auto"));
      },
      { once: true },
    );
    setReading(story);
  };
  const close = () => {
    // Once only: a second step back would leave the form.
    if (!closing.current) window.history.back();
    closing.current = true;
  };
  /** Picks the story on the form the sample was opened from, then goes on to who else is in it. */
  const pick = () => {
    const form = pressed.current?.closest("form");
    form?.querySelector<HTMLInputElement>(`input[name="starterId"][value="${reading?.id}"]`)?.click();
    next.current = form?.querySelector<HTMLElement>(`#${CAST_HEADING}`) ?? null;
    close();
  };
  return { open: busy ? null : open, reader: reading && <SampleReader story={reading} heroName={heroName} onPick={pick} onClose={close} /> };
}

/** Opens a story's sample. A plain link to the sample's own page until this page's code runs, or in a new tab. */
export function SampleButton({ story, href, open, className = "" }: { story: Story; href: string; open: Open | null; className?: string }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open?.(story, e.currentTarget);
      }}
      aria-haspopup="dialog"
      aria-disabled={!open || undefined}
      className={`ss-btn ss-btn--secondary ss-btn--sm ${className}`}
      data-testid={`read-sample-${story.id}`}
    >
      Read a sample<span className="sr-only"> of {story.title}</span>
    </a>
  );
}

function SampleReader({ story, heroName, onPick, onClose }: { story: Story; heroName: string; onPick: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sample, setSample] = useState<Sample | null>(null);
  const [problem, setProblem] = useState<"gone" | "failed" | null>(null);
  const [tries, setTries] = useState(0);
  const sendFeedback = useSendFeedback();

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    // The page behind stays where it was.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort("late"), LIMIT_MS);
    (async () => {
      const res = await fetch(`/api/samples/${story.id}`, { signal: stop.signal });
      if (res.status === 404) return setProblem("gone");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSample((await res.json()) as Sample);
    })()
      .catch(() => {
        if (stop.signal.reason !== "closed") setProblem("failed");
      })
      .finally(() => clearTimeout(late));
    return () => {
      clearTimeout(late);
      stop.abort("closed");
    };
  }, [story.id, tries]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="sample-reader-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // A browser that closes it by itself (a second Escape can't be held back).
      onClose={onClose}
      className="ss-pinned m-0 h-dvh max-h-none w-full max-w-none bg-paper text-ink"
      data-testid="sample-reader"
    >
      {/* The title and the button stay in view beside the book. On a phone held sideways (or zoomed far in) there is no room for that, so all of it scrolls. */}
      <div className="flex h-full flex-col [@media(max-height:500px)]:h-auto [@media(max-height:500px)]:min-h-full">
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-3 sm:px-8">
          <div className="min-w-0">
            <p className="ss-eyebrow !mb-1">Sample book</p>
            <h2 id="sample-reader-title" className="title break-words">
              {story.title}
            </h2>
          </div>
          <button type="button" onClick={onClose} className="ss-btn ss-btn--secondary ss-btn--sm shrink-0" data-testid="close-sample">
            Close
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-5 py-4 sm:px-8 [@media(max-height:500px)]:overflow-x-clip [@media(max-height:500px)]:overflow-y-visible" data-testid="sample-scroller">
          {sample ? (
            <>
              <p className="body-s mx-auto mb-4 max-w-2xl text-center text-ink-muted" data-testid="sample-about">
                This is the whole book, starring {sample.book.childName}, {sample.madeUp}. Yours will star {heroName}, drawn to look like them, with words written for them.
              </p>
              {/* The open book is as big as fits with its buttons still in view (330px: everything but the book); on a phone held sideways, a page is as tall as the screen. */}
              <div
                className="mx-auto max-w-[max(480px,calc((100dvh-330px)*var(--spread)))] [@media(max-height:500px)_and_(max-width:767px)]:max-w-[calc(100dvh+32px)] [@media(max-height:500px)_and_(min-width:768px)]:max-w-[calc((100dvh-16px)*var(--spread))]"
                style={{ "--spread": (2 * sample.book.trim.widthIn) / sample.book.trim.heightIn } as CSSProperties}
              >
                <Flipbook book={sample.book} />
              </div>
            </>
          ) : problem ? (
            <div className="ss-note ss-note--warn mx-auto max-w-xl space-y-3" role="alert" data-testid="sample-problem">
              <p>{problem === "gone" ? "This sample isn't available right now. You can still pick the story." : "The sample didn't open. Check your connection, then try again."}</p>
              {problem === "failed" && (
                <button
                  type="button"
                  onClick={() => {
                    setProblem(null);
                    setTries((n) => n + 1);
                  }}
                  className="ss-btn ss-btn--secondary ss-btn--sm"
                >
                  Try again
                </button>
              )}
            </div>
          ) : (
            <p role="status" className="grid min-h-96 place-items-center text-ink-muted">
              Opening the book...
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-center gap-3 border-t border-line bg-paper-raised px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          <button type="button" onClick={onPick} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="pick-sample-story">
            <Star />
            Pick this story
          </button>
          {/* This window covers the button a tester has on every page. */}
          {sendFeedback && (
            <button type="button" onClick={sendFeedback} aria-haspopup="dialog" className="ss-btn ss-btn--secondary w-full sm:w-auto" data-testid="sample-feedback">
              Send feedback
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
