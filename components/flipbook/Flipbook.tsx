"use client";

import { fitTextIn } from "@/lib/print/fitText";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PageFlip } from "page-flip";
import { BookPage, CoverBack, CoverFront, InsideCover } from "@/components/book/BookPage";
import { useReading } from "@/components/feedback/reading";
import { storyPagesOf, type BookView, type Spot } from "@/lib/books/viewTypes";
import { pageBuild, reportErrorOnce } from "@/components/clientReport";
import { caughtError } from "@/components/brand/codeReport";
import { PhoneReader, ReaderIcon } from "./PhoneReader";
import { useReadAloud } from "./readAloud";

/**
 * Animated flipbook. React renders every page once into a hidden "source"
 * container; the page-flip library gets clones of those nodes in a host element
 * React never touches, so the two never fight over the DOM. The book is rebuilt
 * only when its content changes (contentKey), not when image URLs rotate.
 */
const PHONE = "(max-width: 767px)";
function subscribePhone(cb: () => void) {
  const m = window.matchMedia(PHONE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}

/**
 * Phones get a swipeable one-page reader; wider screens get the page-turning book. `startAt`: 0 for the
 * closed book, 1 for the book already open at its first page (a gift whose cover was just opened).
 */
export function Flipbook({ book, startAt = 0 }: { book: BookView; startAt?: 0 | 1 }) {
  // null until the browser says which (the server can't know the screen size).
  const phone = useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE).matches,
    () => null,
  );
  if (phone === null) return <div className="min-h-96" data-testid="flipbook-loading" />;
  return phone ? <PhoneReader book={book} startAt={startAt} /> : <PageTurner book={book} startAt={startAt} />;
}

/** Why the page-turning book isn't there: its code file is gone (a deploy replaced it), the connection dropped, or it broke while opening. */
type Problem = "stale" | "offline" | "error";

const PROBLEM: Record<Problem, string> = {
  stale: "StoryStar was just updated. Reload the page and try again.",
  offline: "We couldn't reach StoryStar. Check your signal, then reload the page.",
  error: "The preview didn't open. Reload the page and try again.",
};

function PageTurner({ book, startAt }: { book: BookView; startAt: 0 | 1 }) {
  const sourceRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const flipRef = useRef<PageFlip | null>(null);
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const [landscape, setLandscape] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The closed book is 0 and the inside of its cover 1, then the pages. Two of them show at once when it lies open.
  useReading(book.id, storyPagesOf(book), () => {
    if (current === 0) return 0;
    const [one, other] = new Set([book.pages[current - 2], landscape ? book.pages[current - 1] : undefined].flatMap((p) => p?.storyNumber ?? []));
    return one === undefined ? null : other === undefined ? one : [one, other];
  });
  const { canRead, reading, toggle } = useReadAloud(book, () => {
    // Indexed like the flipbook: front cover, inside cover, interior pages, inside cover, back cover.
    const spots: Array<Spot | null> = ["front", null, ...book.pages.map((p) => p.number), null, "back"];
    const alone = current === 0 || flipRef.current?.getOrientation() === "portrait";
    return spots.slice(current, current + (alone ? 1 : 2)).filter((s) => s !== null);
  });

  useEffect(() => {
    const source = sourceRef.current;
    const host = hostRef.current;
    if (!source || !host) return;
    let cancelled = false;
    let flip: PageFlip | null = null;
    const startPage = flipRef.current?.getCurrentPageIndex() ?? startAt;
    const mount = document.createElement("div");
    mount.className = "flip-host";
    host.appendChild(mount);

    // The preview says what happened instead of staying blank, and /admin/health counts it.
    const failed = (err: unknown, sort: Problem) => {
      if (cancelled) return;
      setProblem(sort);
      reportErrorOnce(err, () => ({ kind: "page-error", sort, digest: "", path: location.pathname.slice(0, 200), pageBuild: pageBuild(), error: caughtError(err) }));
    };
    const open = ({ PageFlip }: typeof import("page-flip")) => {
      if (cancelled) return;
      // Same text fitting as the print files, done on the hidden source pages before they're copied in.
      fitTextIn(source);
      const nodes = Array.from(source.querySelectorAll<HTMLElement>(":scope > .flip-page")).map((n) => n.cloneNode(true) as HTMLElement);
      nodes.forEach((n) => mount.appendChild(n));
      const ratio = book.trim.heightIn / book.trim.widthIn;
      flip = new PageFlip(mount, {
        width: 500,
        height: Math.round(500 * ratio),
        size: "stretch",
        minWidth: 240,
        maxWidth: 900,
        minHeight: Math.round(240 * ratio),
        maxHeight: Math.round(900 * ratio),
        showCover: true,
        usePortrait: true,
        mobileScrollSupport: true,
        maxShadowOpacity: 0.35,
        flippingTime: 700,
        startPage: Math.min(startPage, nodes.length - 1),
      });
      flip.loadFromHTML(nodes);
      flip.on("flip", (e) => setCurrent(Number(e.data)));
      flip.on("changeOrientation", (e) => setLandscape(e.data === "landscape"));
      flipRef.current = flip;
      setLandscape(flip.getOrientation() === "landscape");
      setTotal(flip.getPageCount());
      setCurrent(flip.getCurrentPageIndex());
      setProblem(null);
    };
    Promise.all([import("page-flip"), document.fonts?.ready]).then(
      ([code]) => {
        try {
          open(code);
        } catch (err) {
          failed(err, "error");
        }
      },
      (err) => failed(err, navigator.onLine === false ? "offline" : "stale"),
    );

    return () => {
      cancelled = true;
      try {
        flip?.destroy();
      } catch {
        /* already gone */
      }
      mount.remove();
      if (flipRef.current === flip) flipRef.current = null;
    };
    // Rebuild only when the visible content changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.contentKey]);

  const next = useCallback(() => flipRef.current?.flipNext(), []);
  const prev = useCallback(() => flipRef.current?.flipPrev(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      // Still behind a wrapped gift (components/gift/GiftOpening.tsx): nobody can see its pages turn.
      if (stageRef.current?.closest("[inert]")) return;
      if (e.key === "ArrowRight") next();
      if (e.key === "ArrowLeft") prev();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev]);

  const fullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  };

  return (
    <div className="w-full">
      {problem && (
        <div className="ss-note ss-note--warn mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3" role="alert" data-testid="flipbook-problem">
          <span>{PROBLEM[problem]}</span>
          <button type="button" onClick={() => window.location.reload()} className="ss-link min-h-11">
            Reload
          </button>
        </div>
      )}
      <div ref={stageRef} className={`flip-stage mx-auto w-full max-w-5xl${problem ? " hidden" : ""}`}>
        {/* A closed book (front or back cover alone) sits in the middle instead of on one half of the spread. */}
        <div
          ref={hostRef}
          className="mx-auto w-full transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{ transform: landscape && total && current === 0 ? "translateX(-25%)" : landscape && total && current >= total - 1 ? "translateX(25%)" : undefined }}
          data-testid="flipbook"
        />
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2 text-sm">
          <button onClick={prev} className="ss-btn ss-btn--secondary ss-btn--sm gap-1 pl-3" aria-label="Previous page">
            <ReaderIcon name="prev" /> Back
          </button>
          <span className="min-w-28 text-center font-semibold tabular-nums text-ink-muted" data-testid="page-indicator">
            {total ? `${current + 1} / ${total}` : "Loading..."}
          </span>
          <button onClick={next} className="ss-btn ss-btn--secondary ss-btn--sm gap-1 pr-3" aria-label="Next page">
            Next <ReaderIcon name="next" />
          </button>
          {canRead && (
            <button onClick={toggle} className="ss-btn ss-btn--secondary ss-btn--sm">
              <ReaderIcon name={reading ? "stop" : "speaker"} />
              {reading ? "Stop" : "Read aloud"}
            </button>
          )}
          <button onClick={fullscreen} className="ss-btn ss-btn--secondary ss-btn--sm">
            <ReaderIcon name="expand" />
            Fullscreen
          </button>
        </div>
        {book.voice && <p className="mt-2 text-center text-xs text-ink-muted">The reading voice is AI.</p>}
      </div>

      {/* Hidden source pages that page-flip clones. */}
      <div ref={sourceRef} className="flip-source" aria-hidden>
        <div className="flip-page" data-density="hard">
          <CoverFront book={book} mode="screen" />
        </div>
        <div className="flip-page">
          <InsideCover book={book} mode="screen" label="Inside front cover" />
        </div>
        {book.pages.map((p) => (
          <div className="flip-page" key={`${p.number}`}>
            <BookPage page={p} book={book} mode="screen" />
          </div>
        ))}
        <div className="flip-page">
          <InsideCover book={book} mode="screen" label="Inside back cover" />
        </div>
        <div className="flip-page" data-density="hard">
          <CoverBack book={book} mode="screen" />
        </div>
      </div>
    </div>
  );
}
