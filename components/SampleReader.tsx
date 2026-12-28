"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Star } from "@/components/brand/Star";
import { Flipbook } from "@/components/flipbook/Flipbook";
import type { BookView } from "@/lib/books/viewTypes";

type Sample = { book: BookView; madeUp: string };
type Story = { id: string; title: string };
/** `from`: the button pressed, which has the focus again once the sample is closed. */
type Open = (story: Story, from: HTMLElement) => void;

/** Samples already read on this page, so opening one again is instant. */
const opened = new Map<string, Sample>();

/** How long the book may take to arrive before the reader says so. */
const LIMIT_MS = 20_000;

/**
 * A story's whole sample book, open over the page where a book is started, so the choices made there stay
 * as they are. Closes with its button, Escape or the browser's Back. Gives back `open` for SampleButton and
 * the `reader` itself, which goes outside the page's form: the book's own buttons would send it.
 */
export function useSampleReader({ heroName, onPick }: { heroName: string; onPick: (storyId: string) => void }): { open: Open; reader: ReactNode } {
  const [reading, setReading] = useState<Story | null>(null);
  const pressed = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  useEffect(() => {
    if (reading) return () => pressed.current?.focus({ preventScroll: true });
  }, [reading]);
  // The open sample is a step in the browser's history, so Back on a phone closes it instead of leaving the
  // form. Every other way of closing it takes that same step back.
  const open: Open = (story, from) => {
    pressed.current = from;
    closing.current = false;
    window.history.pushState(null, "");
    window.addEventListener("popstate", () => setReading(null), { once: true });
    setReading(story);
  };
  const close = () => {
    // Once only: a second step back would leave the form.
    if (!closing.current) window.history.back();
    closing.current = true;
  };
  const pick = () => {
    if (reading) onPick(reading.id);
    close();
  };
  return { open, reader: reading && <SampleReader story={reading} heroName={heroName} onPick={pick} onClose={close} /> };
}

/** Opens a story's sample. A plain link to the sample's own page until this page's code runs, or in a new tab. */
export function SampleButton({ story, href, open, className = "" }: { story: Story; href: string; open: Open; className?: string }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open(story, e.currentTarget);
      }}
      aria-haspopup="dialog"
      className={`ss-btn ss-btn--secondary ss-btn--sm ${className}`}
      data-testid={`read-sample-${story.id}`}
    >
      Read a sample<span className="sr-only"> of {story.title}</span>
    </a>
  );
}

function SampleReader({ story, heroName, onPick, onClose }: { story: Story; heroName: string; onPick: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sample, setSample] = useState<Sample | null>(() => opened.get(story.id) ?? null);
  const [problem, setProblem] = useState<"gone" | "failed" | null>(null);
  const [tries, setTries] = useState(0);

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
    if (opened.has(story.id)) return;
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort("late"), LIMIT_MS);
    (async () => {
      const res = await fetch(`/api/samples/${story.id}`, { signal: stop.signal });
      if (res.status === 404) return setProblem("gone");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const got = (await res.json()) as Sample;
      opened.set(story.id, got);
      setSample(got);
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
      className="m-0 h-dvh max-h-none w-full max-w-none bg-paper text-ink"
      data-testid="sample-reader"
    >
      <div className="flex h-full flex-col">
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
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-8">
          {sample ? (
            <>
              <p className="body-s mx-auto mb-4 max-w-2xl text-center text-ink-muted" data-testid="sample-about">
                This is the whole book, starring {sample.book.childName}, {sample.madeUp}. Yours will star {heroName}, drawn to look like them, with words written for them.
              </p>
              {/* On a wide screen the open book is as big as fits with its buttons still in view (330px: everything but the book). */}
              <div className="mx-auto" style={{ maxWidth: `max(480px, calc((100dvh - 330px) * ${(2 * sample.book.trim.widthIn) / sample.book.trim.heightIn}))` }}>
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
        <div className="flex justify-center border-t border-line bg-paper-raised px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          <button type="button" onClick={onPick} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="pick-sample-story">
            <Star />
            Pick this story
          </button>
        </div>
      </div>
    </dialog>
  );
}
