"use client";

import { useMemo, useSyncExternalStore } from "react";

/**
 * Which presents of a pile (GiftPile) have been unwrapped on this phone or iPad, so the ones still to open
 * are easy to see, even after a day. Kept only in this browser (listed on the privacy page), under the
 * start of the link's key: too little of it to open the link with. A browser that keeps nothing still
 * remembers until the page is closed.
 */
export const OPENED_KEY = "ss-presents";
type Opened = Record<string, number[]>;

const MARK = 8;
const listeners = new Set<() => void>();
let here: string | null = null;

const raw = () => {
  if (here !== null) return here;
  try {
    return localStorage.getItem(OPENED_KEY) ?? "";
  } catch {
    return "";
  }
};
const parse = (text: string): Opened => {
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};
function write(next: Opened) {
  const text = JSON.stringify(next);
  try {
    localStorage.setItem(OPENED_KEY, text);
    here = null;
  } catch {
    here = text;
  }
  listeners.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  window.addEventListener("storage", f);
  return () => {
    listeners.delete(f);
    window.removeEventListener("storage", f);
  };
};

const numbersOf = (all: Opened, giftKey: string) => {
  const list = all[giftKey.slice(0, MARK)];
  return Array.isArray(list) ? list.filter((n) => typeof n === "number") : [];
};

/** The numbers of the presents already unwrapped here (none in the page as first sent). */
export function useOpened(giftKey: string | undefined): number[] {
  const text = useSyncExternalStore(subscribe, raw, () => "");
  return useMemo(() => (giftKey ? numbersOf(parse(text), giftKey) : []), [text, giftKey]);
}

export function markOpened(giftKey: string, n: number) {
  const all = parse(raw());
  const list = numbersOf(all, giftKey);
  if (!list.includes(n)) write({ ...all, [giftKey.slice(0, MARK)]: [...list, n] });
}

/** Wraps every present of a link up again. */
export function wrapAgain(giftKey: string) {
  const all = parse(raw());
  delete all[giftKey.slice(0, MARK)];
  write(all);
}
