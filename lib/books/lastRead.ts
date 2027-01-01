/**
 * The last read of a finished story: one sentence that would make a listener stop is put right, and nothing else
 * moves, and nothing is ever cut (LAST_READ, lib/providers/anthropic/story.ts). Pure: no database and no provider imports.
 */
export interface SentenceMend {
  page: number;
  /** As it stands on the page. */
  sentence: string;
  /** What is wrong, for the log. */
  problem: string;
  /** What to say instead. Never nothing: a sentence is not cut here. */
  better: string;
}

type Words = { pageNumber: number; text: string };

/** One mend put in, or null when it can't be: the sentence isn't there once, or too much would be added. */
function mendOne(pages: Words[], m: SentenceMend): Words[] | null {
  const page = pages.find((p) => p.pageNumber === m.page);
  const old = m.sentence.trim();
  const better = m.better.trim();
  if (!page || old.length < 4 || !better || old === better || page.text.split(old).length !== 2) return null;
  if (better.length > old.length + 160) return null;
  const text = page.text.replace(old, () => better);
  if (!/[.!?…]["'”’)]*$/.test(text)) return null;
  return pages.map((p) => (p === page ? { ...p, text } : p));
}

/**
 * The mends put in one at a time, worst first. One that `worse` says breaks something the words kept before
 * (a word the plan can't do without, a page's length, a family name) is left out, and the others still count. `approved` are
 * sentences that stay as they are.
 */
export function mendSentences<P extends Words>(pages: P[], mends: SentenceMend[], worse: (before: Words[], after: Words[]) => boolean, approved: string[] = []): { pages: P[]; done: SentenceMend[] } {
  let now: Words[] = pages;
  const done: SentenceMend[] = [];
  for (const m of mends) {
    const next = approved.some((a) => m.sentence.includes(a)) ? null : mendOne(now, m);
    if (!next || worse(now, next)) continue;
    now = next;
    done.push(m);
  }
  return { pages: now as P[], done };
}
