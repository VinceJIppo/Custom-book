import { useEffect, useRef } from "react";
import type { StoryPageChoice } from "@/lib/feedback/rules";

/** The story on the page behind the Send feedback window. */
export interface Reading {
  /** The book's id, or "sample-<story>" for a sample book. */
  ref: string;
  pages: StoryPageChoice[];
  /** The page of the story in view, 0 for the cover, or null when it is neither. */
  page: number | null;
}

let open: (() => Reading) | null = null;

/** What is being read now, if this page has a story on it. */
export const whatIsRead = (): Reading | null => open?.() ?? null;

/** Tells the Send feedback window which story is on this page. `inView` is asked when the window opens. */
export function useReading(ref: string, pages: StoryPageChoice[], inView: () => number | null) {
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
