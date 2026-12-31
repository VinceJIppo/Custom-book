"use client";

import Link, { useLinkStatus } from "next/link";
import { useEffect, useRef } from "react";
import { CoverFront } from "@/components/book/BookPage";
import { giftPath } from "@/lib/books/giftLink";
import type { PilePresent } from "@/lib/books/pile";
import { fitTextIn } from "@/lib/print/fitText";
import { useOpened, wrapAgain } from "./opened";
import { at, GiftNote, lettersIn, paperFor, readsInScript, Sky, Wrapping } from "./Parcel";

/** Every present is fetched ahead while the pile is small, so a tap opens it at once. */
const FETCH_AHEAD = 6;
/** The script is never small, so a wider name has the tag's other face. */
const SCRIPT_LETTERS = 9;
const inScript = (p: PilePresent) => p.starring && readsInScript(p.to) && [...p.to].length <= SCRIPT_LETTERS && (p.to.match(/\p{Lu}/gu) ?? []).length < 2;

/** The present last opened from a pile, to come back to: the pile scrolls inside its own window, which no browser remembers. */
let last: { giftKey: string; n: number } | null = null;

/** In words, since every heading starts with a capital letter. */
const COUNT = ["", "", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
const pileTitle = (n: number) => (n === 1 ? "A present to unwrap" : COUNT[n] ? `${COUNT[n]} presents to unwrap` : "A whole pile of presents");

/** Under each present: whose it is, in plain words, and what a tap does. */
function PresentLabel({ to, opened }: { to: string; opened: boolean }) {
  const { pending } = useLinkStatus();
  return (
    <span className="gift-present__label">
      <strong>For {to}</strong> <span className="body-s">{pending ? "Bringing it over..." : opened ? "Read the book" : "Tap to unwrap"}</span>
    </span>
  );
}

/**
 * Several presents behind one link (lib/books/pile.ts), under the same star ceiling as a single one: each has
 * its child's name on the front and opens on its own page (GiftOpening), with a way back here for the next.
 * One already unwrapped on this phone or iPad shows its book instead of the paper.
 */
export function GiftPile({ giftKey, from, message, presents, back }: { giftKey: string; from: string; message: string; presents: PilePresent[]; back?: string }) {
  const opened = useOpened(giftKey);
  const pileRef = useRef<HTMLUListElement>(null);
  const some = presents.some((p) => opened.includes(p.n));

  useEffect(() => {
    if (last?.giftKey !== giftKey) return;
    const link = pileRef.current?.querySelector<HTMLElement>(`[data-n="${last.n}"]`);
    link?.scrollIntoView({ block: "nearest", behavior: "instant" });
    link?.focus({ preventScroll: true });
  }, [giftKey]);

  // The words on each cover that shows fit their space, as in the flip book.
  useEffect(() => {
    const el = pileRef.current;
    if (!el || !some) return;
    let gone = false;
    const fit = () => !gone && fitTextIn(el);
    (document.fonts?.ready ?? Promise.resolve()).then(fit);
    window.addEventListener("resize", fit);
    return () => {
      gone = true;
      window.removeEventListener("resize", fit);
    };
  }, [some, opened]);

  const rewrap = (
    <button type="button" className="gift-link" onClick={() => wrapAgain(giftKey)} data-testid="gift-rewrap">
      {presents.length > 1 ? "Wrap them again" : "Wrap it again"}
    </button>
  );
  return (
    <div className="gift-page" data-testid="gift-pile">
      <section className="gift-stage gift-stage--pile" aria-label="Presents to unwrap">
        {/* Lower down, a star could end up behind a name. */}
        <Sky downTo={30} />
        <div className="gift-stage__inner">
          {back && (
            <p className="gift-preview body-s" data-testid="gift-own">
              This is how it opens for them.{" "}
              <Link href={back} className="gift-link">
                Back to your link
              </Link>
            </p>
          )}
          {/* A parent who tries it on the children's own iPad is told how to put the paper back. */}
          {back && some && (
            <p className="gift-preview body-s">
              What you unwrap stays unwrapped on this device. {rewrap}
            </p>
          )}
          <div className="gift-words">
            <h1 className="gift-words__name" data-testid="pile-title">
              {pileTitle(presents.length)}
            </h1>
            <p className="gift-words__from">
              From <strong>{from}</strong>
            </p>
          </div>
          {message && <GiftNote from={from} message={message} />}
          <ul className="gift-pile" ref={pileRef}>
            {presents.map((p) => {
              const open = opened.includes(p.n);
              return (
                <li key={p.n}>
                  <Link href={`${giftPath(giftKey)}/${p.n}`} data-n={p.n} onClick={() => (last = { giftKey, n: p.n })} prefetch={presents.length <= FETCH_AHEAD || undefined} className="gift-present" data-testid="gift-present" data-opened={open || undefined}>
                    <span className="gift-parcel" style={at({ "--tw": p.trim.widthIn, "--th": p.trim.heightIn })} aria-hidden="true">
                      <span className="gift-book">
                        {open && p.cover && (
                          <span className="gift-book__page">
                            <CoverFront book={p.cover} mode="screen" />
                          </span>
                        )}
                      </span>
                      {!(open && p.cover) && <Wrapping paper={paperFor(p.n)} />}
                      <span className={inScript(p) ? "gift-tag gift-tag--script" : "gift-tag"} style={at({ "--letters": lettersIn(p.to, false) })}>
                        {p.to}
                      </span>
                    </span>
                    <PresentLabel to={p.to} opened={open} />
                  </Link>
                </li>
              );
            })}
          </ul>
          {some && !back && <p className="gift-rewrap">{rewrap}</p>}
        </div>
      </section>
    </div>
  );
}
