"use client";

import { useReading } from "@/components/feedback/reading";
import type { StoryPageChoice } from "@/lib/feedback/rules";

/** Tells the Send feedback window which story is on a page that shows all of its pages at once. */
export function Reads({ book, pages }: { book: string; pages: StoryPageChoice[] }) {
  useReading(book, pages, () => null);
  return null;
}
