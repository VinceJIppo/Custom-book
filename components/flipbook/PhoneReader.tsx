"use client";

import { fitTextIn } from "@/lib/print/fitText";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BookPage, CoverBack, CoverFront } from "@/components/book/BookPage";
import { useReading } from "@/components/feedback/reading";
import { coverWords, storyPagesOf, type BookView, type PageView } from "@/lib/books/viewTypes";

const noopSubscribe = () => () => {};

const ICON_PATHS = {
  prev: ["M15 5l-7 7 7 7"],
  next: ["M9 5l7 7-7 7"],
  speaker: ["M4 9.5h3.5L12 5.5v13l-4.5-4H4z", "M15.5 9a4 4 0 0 1 0 6", "M18 6.5a7.5 7.5 0 0 1 0 11"],
  stop: ["M7 7h10v10H7z"],
  expand: ["M4 9V4h5", "M15 4h5v5", "M20 15v5h-5", "M9 20H4v-5"],
} as const;

/** Reader control icons: the brand's rounded line set (1.75px stroke, currentColor). Decorative; the button carries the label. */
export function ReaderIcon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** One swipe = one slide: the cover, a single page, or a two-page picture spread kept together. */
type Slide = { key: string; kind: "front" } | { key: string; kind: "back" } | { key: string; kind: "pages"; pages: PageView[] };

function slidesFor(book: BookView): Slide[] {
  const out: Slide[] = [{ key: "front", kind: "front" }];
  const pages = book.pages;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    // A picture that runs across two pages stays whole.
    if (p.half === "left" && pages[i + 1]?.half === "right") {
      out.push({ key: `p${p.number}`, kind: "pages", pages: [p, pages[i + 1]] });
      i++;
    } else {
      out.push({ key: `p${p.number}`, kind: "pages", pages: [p] });
    }
  }
  out.push({ key: "back", kind: "back" });
  return out;
}

function textOf(book: BookView, s: Slide) {
  if (s.kind === "front") return coverWords(book);
  if (s.kind === "back") return book.backBlurb;
  return s.pages
    .map((p) => (p.kind === "story" && p.half !== "right" ? p.text : p.kind === "belongsTo" ? (p.text ? `This book belongs to ${p.text}` : "This book belongs to") : p.kind === "title" ? book.title : p.kind === "theEnd" ? "The End" : p.kind === "dedication" ? p.text : ""))
    .filter(Boolean)
    .join(" ");
}

/**
 * Phone reader: pages fill the screen width and you swipe (or tap Back/Next)
 * between them. Spreads show as one wide picture. Uses the same page
 * components and text fitting as the print files, so it matches the printed book.
 * `startAt`: 1 opens it at the first page instead of the cover.
 */
export function PhoneReader({ book, startAt = 0 }: { book: BookView; startAt?: 0 | 1 }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const canSpeak = useSyncExternalStore(
    noopSubscribe,
    () => "speechSynthesis" in window,
    () => false,
  );
  const slides = slidesFor(book);
  useReading(book.id, storyPagesOf(book), () => {
    const s = slides[current];
    return s?.kind === "front" ? 0 : s?.kind === "pages" ? s.pages[0].storyNumber : null;
  });

  // Same text fitting as the print files, once fonts are in.
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    let cancelled = false;
    const fit = () => !cancelled && fitTextIn(el);
    (document.fonts?.ready ?? Promise.resolve()).then(fit);
    window.addEventListener("resize", fit);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", fit);
    };
  }, [book.contentKey]);

  // Which slide is showing, from the scroll position.
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onScroll = () => setCurrent(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  // Already open: at the first page before anyone sees it, with no slide past the cover.
  useEffect(() => {
    const el = trackRef.current;
    if (el && startAt) el.scrollTo({ left: startAt * el.clientWidth, behavior: "instant" });
  }, [startAt]);

  const go = useCallback((i: number) => {
    const el = trackRef.current;
    if (!el) return;
    const n = Math.min(Math.max(i, 0), el.children.length - 1);
    el.scrollTo({ left: n * el.clientWidth, behavior: "smooth" });
  }, []);

  const readAloud = () => {
    const synth = window.speechSynthesis;
    if (speaking) {
      synth.cancel();
      setSpeaking(false);
      return;
    }
    const text = textOf(book, slides[current]);
    if (!text) return;
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.9;
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    synth.speak(u);
  };

  return (
    <div className="-mx-5 sm:mx-0" data-testid="phone-reader">
      <div
        ref={trackRef}
        className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ scrollBehavior: "smooth" }}
      >
        {slides.map((s) => (
          <div key={s.key} className="flex w-full shrink-0 snap-center items-center justify-center px-4 py-2">
            <div className={`w-full overflow-hidden rounded-[var(--radius-book)] shadow-lift ring-1 ring-line ${s.kind === "pages" && s.pages.length === 2 ? "flex" : ""}`}>
              {s.kind === "front" && <CoverFront book={book} mode="screen" />}
              {s.kind === "back" && <CoverBack book={book} mode="screen" />}
              {s.kind === "pages" &&
                s.pages.map((p) => (
                  <div key={p.number} className={s.pages.length === 2 ? "w-1/2" : "w-full"}>
                    <BookPage page={p} book={book} mode="screen" />
                  </div>
                ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2 px-5 text-sm">
        <button onClick={() => go(current - 1)} disabled={current === 0} className="ss-btn ss-btn--secondary ss-btn--sm w-11 px-0" aria-label="Previous page">
          <ReaderIcon name="prev" />
        </button>
        <span className="min-w-20 text-center font-semibold tabular-nums text-ink-muted" data-testid="page-indicator">
          {current + 1} / {slides.length}
        </span>
        <button onClick={() => go(current + 1)} disabled={current >= slides.length - 1} className="ss-btn ss-btn--secondary ss-btn--sm w-11 px-0" aria-label="Next page">
          <ReaderIcon name="next" />
        </button>
        {canSpeak && (
          <button onClick={readAloud} className="ss-btn ss-btn--secondary ss-btn--sm">
            <ReaderIcon name={speaking ? "stop" : "speaker"} />
            {speaking ? "Stop" : "Read"}
          </button>
        )}
      </div>
      <p className="mt-2 text-center text-xs text-ink-muted">Swipe to turn the page.</p>
    </div>
  );
}
