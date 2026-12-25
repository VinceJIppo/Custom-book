"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { BookPage, CoverFront, InsideCover } from "@/components/book/BookPage";
import { Star } from "@/components/brand/Star";
import { Flipbook } from "@/components/flipbook/Flipbook";
import { useReady } from "@/components/useReady";
import type { BookView } from "@/lib/books/viewTypes";
import { fitTextIn } from "@/lib/print/fitText";
import { BURST, PAPER_STARS, SKY, SKY_DOTS } from "./stars";

/**
 * Opening a digital gift (lib/books/gift.ts), in five steps:
 *   wrapped     a parcel under the star ceiling, with who it is for and from
 *   unwrapping  the bow slips, the paper falls open and stars fly out (1.9 s)
 *   unwrapped   the book itself, with the note
 *   opening     its cover swings open (1.2 s) while the page behind comes into view
 *   reading     the flip book, open at the first page
 * The parcel covers the whole window (the site's header and footer wait underneath, gift.css). The
 * movement is all CSS; the steps run on timers, so nothing waits for an animation that never ran.
 * Anyone who asks for less motion goes from step to step with nothing moving.
 */
export type GiftStep = "wrapped" | "unwrapping" | "unwrapped" | "opening" | "reading";
export const UNWRAP_MS = 1900;
export const OPEN_MS = 1200;

export interface GiftOpeningProps {
  view: BookView;
  to: string;
  from: string;
  message: string;
  /** The gift is for the book's own star: their name is in the brand's script. */
  starring: boolean;
  printedComing: boolean;
  /** Set for the parent who made it: the way back to the gift's page. */
  back?: string;
}

const at = (vars: Record<string, string | number>) => vars as CSSProperties;

function Sky() {
  return (
    <div className="gift-sky" aria-hidden="true">
      {SKY.map(([color, left, top, size, turn], i) => (
        <Star key={i} className={`st-${color}`} style={at({ left: `${left}%`, top: `${top}%`, width: `${size}px`, height: `${size}px`, "--turn": `${turn}deg`, "--wait": `${(i * 0.7) % 4.2}s` })} />
      ))}
      {SKY_DOTS.map(([color, left, top, size], i) => (
        <span key={i} className={`ss-dot ss-dot--${color}`} style={{ left: `${left}%`, top: `${top}%`, width: size, height: size }} />
      ))}
    </div>
  );
}

function Paper({ side }: { side: "left" | "right" }) {
  return (
    <div className={`gift-paper gift-paper--${side}`}>
      {PAPER_STARS.map(([left, top, size, turn], i) => (
        <Star key={i} style={{ left: `${side === "left" ? left : 100 - left}%`, top: `${top}%`, width: `${size}%`, height: "auto", transform: `translate(-50%, -50%) rotate(${turn}deg)` }} />
      ))}
    </div>
  );
}

function Bow() {
  return (
    <svg className="gift-bow" viewBox="0 0 200 140" focusable="false">
      <path className="gift-bow__tail gift-bow__tail--left" d="M95 66C84 92 66 112 46 128l19-1 9 12c17-21 28-45 31-71z" />
      <path className="gift-bow__tail gift-bow__tail--right" d="M105 66c11 26 29 46 49 62l-19-1-9 12c-17-21-28-45-31-71z" />
      <g className="gift-bow__loop gift-bow__loop--left">
        <path d="M100 62C80 18 24 0 12 31c-10 30 48 50 88 31z" />
        <path className="gift-bow__fold" d="M96 60C80 38 46 24 37 38c-7 14 26 28 59 22z" />
      </g>
      <g className="gift-bow__loop gift-bow__loop--right">
        <path d="M100 62c20-44 76-62 88-31 10 30-48 50-88 31z" />
        <path className="gift-bow__fold" d="M104 60c16-22 50-36 59-22 7 14-26 28-59 22z" />
      </g>
      <rect className="gift-bow__knot" x="85" y="47" width="30" height="29" rx="10" />
    </svg>
  );
}

const Burst = () => (
  <div className="gift-burst" aria-hidden="true">
    {BURST.map(([color, angle, far, size, wait], i) => {
      const a = (angle * Math.PI) / 180;
      return (
        <Star key={i} className={`st-${color}`} style={at({ width: `${size}px`, height: `${size}px`, "--x": `${(Math.cos(a) * far).toFixed(1)}vmin`, "--y": `${(Math.sin(a) * far).toFixed(1)}vmin`, "--turn": `${(i % 2 ? 1 : -1) * (120 + angle / 2)}deg`, "--wait": `${wait}s` })} />
      );
    })}
  </div>
);

/** The note, on a card like the one that comes with a present, signed in script. */
export function GiftNote({ from, message }: { from: string; message: string }) {
  return (
    <figure className="gift-note" data-testid="gift-note">
      <blockquote>{message}</blockquote>
      <figcaption>
        <span className="ss-visually-hidden">From </span>
        {from}
      </figcaption>
    </figure>
  );
}

const PRINTED = "A printed copy is coming in the mail too.";

export function GiftOpening({ view, to, from, message, starring, printedComing, back }: GiftOpeningProps) {
  const [step, setStep] = useState<GiftStep>("wrapped");
  const ready = useReady();
  const bookRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const again = useRef(false);

  // The cover's words fit their space, as in the flip book and in print.
  useEffect(() => {
    if (step === "reading") return;
    const el = bookRef.current;
    if (!el) return;
    let gone = false;
    const fit = () => !gone && fitTextIn(el);
    (document.fonts?.ready ?? Promise.resolve()).then(fit);
    window.addEventListener("resize", fit);
    return () => {
      gone = true;
      window.removeEventListener("resize", fit);
    };
  }, [step, view.contentKey]);

  useEffect(() => () => clearTimeout(timer.current), []);

  // The page-turning code of wider screens comes down while the parcel is still wrapped (Flipbook loads it itself, and says so if it can't).
  useEffect(() => {
    if (window.matchMedia("(min-width: 768px)").matches) import("page-flip").catch(() => {});
  }, []);

  /** On to `during`, and to `after` once it has played. Straight to `after` for anyone who asked for less motion. */
  const play = useCallback((during: GiftStep, after: GiftStep, ms: number) => {
    clearTimeout(timer.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setStep(after);
    setStep(during);
    timer.current = setTimeout(() => setStep(after), ms);
  }, []);

  const go = useCallback(() => {
    if (step === "wrapped") play("unwrapping", "unwrapped", UNWRAP_MS);
    else if (step === "unwrapped") play("opening", "reading", OPEN_MS);
  }, [play, step]);

  // The page is scrolled to the book while the parcel still covers it, so the whole book is in sight when it opens.
  // The button that was pressed goes away with the parcel: focus moves to the book, and back to the parcel to unwrap it again.
  // Someone who scrolled down to read a long note is taken back up to see the cover open.
  useEffect(() => {
    if (step === "unwrapping" || step === "opening") stageRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    if (step === "opening" || step === "reading") readerRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    if (step === "reading") titleRef.current?.focus({ preventScroll: true });
    if (step === "wrapped" && again.current) buttonRef.current?.focus({ preventScroll: true });
  }, [step]);

  const wrapped = step === "wrapped" || step === "unwrapping";
  // The flip book gets ready behind the parcel as soon as the paper is off, so it is there when the cover opens.
  const readerIn = step === "unwrapped" || step === "opening" || step === "reading";

  return (
    <div className="gift-page" data-testid="gift" data-step={step}>
      {step !== "reading" && (
        <section ref={stageRef} className="gift-stage" data-step={step} data-ready={ready || undefined} aria-label={`A gift for ${to}`}>
          <Sky />
          <div className="gift-stage__inner">
            {back && (
              <p className="gift-preview body-s" data-testid="gift-own">
                This is how it opens for them.{" "}
                <Link href={back} className="gift-link">
                  Back to your gift
                </Link>
              </p>
            )}
            {/* With a note, these words make room for it once the paper is off: its signature says who it is from. */}
            <div className={`gift-fold ${!wrapped && message ? "gift-fold--shut" : ""}`}>
              <div className="gift-words">
                <p className="gift-words__for">A gift for</p>
                <h1 className={starring ? "gift-words__name gift-words__name--script" : "gift-words__name"} style={at({ "--letters": Math.max(...to.split(" ").map((w) => [...w].length)) })} data-testid="gift-to">
                  {to}
                </h1>
                <p className="gift-words__from">
                  From <strong>{from}</strong>
                </p>
              </div>
            </div>

            {/* The parcel can be tapped too; the button under it is the one every reader and keyboard finds. */}
            <div className="gift-parcel" onClick={ready && step === "wrapped" ? go : undefined} style={at({ "--tw": view.trim.widthIn, "--th": view.trim.heightIn })} data-testid="gift-parcel">
              <div className="gift-book" ref={bookRef} aria-hidden={wrapped || step === "opening"}>
                <div className="gift-book__page" aria-hidden="true">{view.pages[0] && <BookPage page={view.pages[0]} book={view} mode="screen" />}</div>
                <div className="gift-book__cover">
                  <div className="gift-book__front">
                    <CoverFront book={view} mode="screen" />
                  </div>
                  <div className="gift-book__inside" aria-hidden="true">
                    <InsideCover book={view} mode="screen" label="Inside front cover" />
                  </div>
                </div>
              </div>
              {wrapped && (
                <div className="gift-wrap" aria-hidden="true">
                  <Paper side="left" />
                  <Paper side="right" />
                  <span className="gift-ribbon gift-ribbon--up" />
                  <span className="gift-ribbon gift-ribbon--across" />
                  <Bow />
                </div>
              )}
              {step === "unwrapping" && <Burst />}
            </div>

            <div className={`gift-fold ${wrapped ? "gift-fold--shut" : ""}`}>
              <div className="gift-extras">
                {!wrapped && message && <GiftNote from={from} message={message} />}
                {!wrapped && printedComing && <p className="gift-printed body-s">{PRINTED}</p>}
              </div>
            </div>

            <div className="gift-go">
              {/* The same button from start to end, so focus stays on it. */}
              <button ref={buttonRef} type="button" onClick={go} disabled={!ready} aria-disabled={step === "unwrapping" || step === "opening"} className="ss-btn ss-btn--primary" data-testid="gift-open">
                {wrapped ? "Open your gift" : "Open the book"}
              </button>
            </div>
            <p className="ss-visually-hidden" role="status">
              {step === "unwrapped" ? `You unwrapped a book: ${view.title}.` : ""}
            </p>
          </div>
        </section>
      )}

      {readerIn && (
        <div ref={readerRef} className="scroll-mt-3 space-y-6" inert={step !== "reading"} data-testid="gift-reader">
          <div className="text-center">
            <p className="ss-eyebrow">
              A gift for {to} from {from}
            </p>
            <h1 ref={titleRef} tabIndex={-1} className="heading break-words outline-none" data-testid="gift-title">
              {view.title}
            </h1>
          </div>
          <Flipbook book={view} startAt={1} />
          {message && <GiftNote from={from} message={message} />}
          {printedComing && (
            <p className="text-center text-ink-muted" data-testid="gift-printed">
              {PRINTED}
            </p>
          )}
          <div className="flex justify-center">
            <button
              type="button"
              className="ss-btn ss-btn--secondary"
              onClick={() => {
                again.current = true;
                window.scrollTo(0, 0);
                setStep("wrapped");
              }}
              data-testid="gift-again"
            >
              Unwrap it again
            </button>
          </div>
          <p className="body-s text-center text-ink-muted">
            {back ? (
              <Link href={back} className="ss-link inline-flex min-h-11 items-center">
                Back to your gift
              </Link>
            ) : (
              <>
                This book was made with StoryStar.{" "}
                <Link href="/how-it-works" className="ss-link inline-flex min-h-11 items-center">
                  See how it works
                </Link>
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}
