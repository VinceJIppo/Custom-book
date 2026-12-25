import type { CSSProperties } from "react";
import { Star } from "@/components/brand/Star";
import { PAPER_STARS, SKY, SKY_DOTS } from "./stars";

/** The pieces a digital gift is drawn with, for one present (GiftOpening) and for a pile of them (GiftPile). */

export const at = (vars: Record<string, string | number>) => vars as CSSProperties;

/**
 * How many letters wide a name's longest word is, for sizing it to fit (--letters). A capital after the first
 * counts as more than one: MADISON in script is nearly twice as wide as Madison.
 */
export const lettersIn = (name: string, script: boolean) => Math.max(...name.split(" ").map((word) => [...word].reduce((n, c, i) => n + (i && /\p{Lu}/u.test(c) ? (script ? 1.9 : 1.3) : 1), 0)));

/** The script is for a name written the usual way: one all in capitals can't be read in it. */
export const readsInScript = (name: string) => name !== name.toUpperCase();

/** The stars overhead. `downTo`: none lower than this many hundredths of the window, where something else goes. */
export function Sky({ downTo = 100 }: { downTo?: number }) {
  return (
    <div className="gift-sky" aria-hidden="true">
      {SKY.filter((s) => s[2] <= downTo).map(([color, left, top, size, turn], i) => (
        <Star key={i} className={`st-${color}`} style={at({ left: `${left}%`, top: `${top}%`, width: `${size}px`, height: `${size}px`, "--turn": `${turn}deg`, "--wait": `${(i * 0.7) % 4.2}s` })} />
      ))}
      {SKY_DOTS.filter((s) => s[2] <= downTo).map(([color, left, top, size], i) => (
        <span key={i} className={`ss-dot ss-dot--${color}`} style={{ left: `${left}%`, top: `${top}%`, width: size, height: size }} />
      ))}
    </div>
  );
}

function Paper({ side }: { side: "left" | "right" }) {
  return (
    <span className={`gift-paper gift-paper--${side}`}>
      {PAPER_STARS.map(([left, top, size, turn], i) => (
        <Star key={i} style={{ left: `${side === "left" ? left : 100 - left}%`, top: `${top}%`, width: `${size}%`, height: "auto", transform: `translate(-50%, -50%) rotate(${turn}deg)` }} />
      ))}
    </span>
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

/** The paper, the ribbon and the bow around a book. `paper` (0, 1 or 2) is which paper, so presents in a pile look different. */
export function Wrapping({ paper = 0 }: { paper?: number }) {
  return (
    <span className="gift-wrap" data-paper={paper} aria-hidden="true">
      <Paper side="left" />
      <Paper side="right" />
      <span className="gift-ribbon gift-ribbon--up" />
      <span className="gift-ribbon gift-ribbon--across" />
      <Bow />
    </span>
  );
}

/** Which paper a present of a pile has: always the same one, in the pile and when it is opened. */
export const paperFor = (n: number) => (n - 1) % 3;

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
