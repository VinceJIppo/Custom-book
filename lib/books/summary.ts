/**
 * A story's summary for one child: "your child" and "your baby" become the child's name, so the
 * new-book form never assumes the grown-up making the book is the child's parent ("It is your
 * child's very first day at big school" reads "It is Theo's very first day at big school").
 * The public pages keep the general wording.
 */
export function summaryFor(summary: string, name: string): string {
  const who = name.trim();
  if (!who) return summary;
  return summary.replace(/\b[Yy]our (?:child|baby)(['’]s)?\b/g, (_m, s: string | undefined) => `${who}${s ? `${s.charAt(0)}s` : ""}`);
}
