import { useEffect, useRef, useSyncExternalStore } from "react";
import type { StoryPageChoice, StoryPageInView } from "@/lib/feedback/rules";

/** The story on the page behind the Send feedback window. */
export interface Reading {
  /** The book's id, or "sample-<story>" for a sample book. */
  ref: string;
  pages: StoryPageChoice[];
  page: StoryPageInView;
}

let open: (() => Reading) | null = null;

/** What is being read now, if this page has a story on it that they may tell us about. Someone else's gift has no id. */
export const whatIsRead = (): Reading | null => {
  const now = open?.();
  return now?.ref ? now : null;
};

/** Tells the Send feedback window which story is on this page. `inView` is asked when the window opens. */
export function useReading(ref: string, pages: StoryPageChoice[], inView: () => StoryPageInView) {
  const latest = useRef({ ref, pages, inView });
  useEffect(() => {
    latest.current = { ref, pages, inView };
  });
  useEffect(() => {
    const read = () => ({ ref: latest.current.ref, pages: latest.current.pages, page: latest.current.inView() });
    open = read;
    return () => {
      if (open === read) open = null;
    };
  }, []);
}

let show: (() => void) | null = null;
const waiting = new Set<() => void>();
const heard = () => waiting.forEach((f) => f());

/** The Send feedback button says how its window opens. Returns how to take that back. */
export function offerFeedback(open: () => void) {
  show = open;
  heard();
  return () => {
    if (show === open) show = null;
    heard();
  };
}

/** Opens the Send feedback window, for a window that covers the button. Null for everyone who isn't a tester. */
export const useSendFeedback = (): (() => void) | null =>
  useSyncExternalStore(
    (f) => {
      waiting.add(f);
      return () => waiting.delete(f);
    },
    () => show,
    () => null,
  );
