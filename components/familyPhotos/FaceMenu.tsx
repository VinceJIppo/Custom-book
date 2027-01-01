"use client";

import { useEffect, useRef } from "react";
import { quiet } from "@/components/familyPhotos/PersonCard";

export interface FaceMenuProps {
  face: { id: string; label: string; thumb?: string }; // label "Photo 2 of Leo"
  first: boolean;
  targets: Array<{ key: string; label: string; thumb?: string }>; // label "Move to Leo" or "Move to someone not named yet"
  onMove: (key: string) => void;
  /** null hides "Make new person" (atCardLimit: MAX_SORT_CARDS cards already). */
  onNew: (() => void) | null;
  onUseFirst: () => void;
  onLeaveOut: () => void;
  onClose: () => void;
}

const row = "flex min-h-11 w-full items-center gap-3 rounded-[var(--radius-sm)] px-2 text-left font-semibold hover:bg-paper-sunk";

/**
 * Fix one photo on a card: move it to someone else, make a new person from it, make it the main
 * photo, or leave it out. A small sheet over the page, never modal: the next card's name box (out
 * of sight) must stay focusable, so "Make new person" can raise a phone's keyboard in the tap.
 * Escape and a tap outside close it.
 */
export function FaceMenu(p: FaceMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(p.onClose);
  useEffect(() => {
    close.current = p.onClose;
  });

  // The first row gets the focus when the menu opens (once: a face picked before a reload that is
  // found again keeps its menu, and the focus, under its new id; the screen keys the menu per opening).
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[data-menu-row]")?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) close.current();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, []);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="false"
      aria-labelledby="face-menu-title"
      data-testid="face-menu"
      className="ss-pinned fixed inset-x-0 bottom-0 z-30 max-h-[70vh] overflow-y-auto rounded-t-[var(--radius-md)] border-t border-line bg-paper-raised p-4 shadow-[var(--shadow-lift)] sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-96 sm:rounded-[var(--radius-md)] sm:border"
    >
      <h2 id="face-menu-title" className="title">
        Fix this photo
      </h2>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={p.face.thumb} alt={p.face.label} className="mt-2 h-14 w-14 rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line" />
      <div className="mt-3 space-y-1">
        {p.targets.map((t) => (
          <button key={t.key} type="button" className={row} onClick={() => p.onMove(t.key)} data-menu-row data-testid="menu-move">
            {/* A card with no photo yet (its only one didn't pass) shows just its name. */}
            {t.thumb && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={t.thumb} alt="" className="h-10 w-10 shrink-0 rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line" />
            )}
            <span className="min-w-0 break-words">{t.label}</span>
          </button>
        ))}
        {p.onNew && (
          <button type="button" className={row} onClick={p.onNew} data-menu-row data-testid="menu-new">
            Make new person
          </button>
        )}
        {!p.first && (
          <button type="button" className={row} onClick={p.onUseFirst} data-menu-row data-testid="menu-first">
            Use first
          </button>
        )}
        <button type="button" className={row} onClick={p.onLeaveOut} data-menu-row data-testid="menu-leave-out">
          Leave out
        </button>
      </div>
      <div className="mt-2">
        <button type="button" className={quiet} onClick={p.onClose} data-testid="menu-close">
          Close
        </button>
      </div>
    </div>
  );
}
