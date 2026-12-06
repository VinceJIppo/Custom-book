/**
 * A story's summary for one child, so the new-book form never assumes the grown-up making the book
 * is the child's parent: "your child" becomes the child's name ("It is your child's very first day
 * at big school" reads "It is Theo's very first day at big school"), "your baby" becomes "baby Mila"
 * (a story about a new baby keeps its premise), and "your dog" becomes "the dog". The public pages
 * keep the general wording.
 */
export function summaryFor(summary: string, name: string): string {
  const who = name.trim();
  if (!who) return summary;
  return summary.replace(/\b([Yy])our (child|baby|dog)(['’]s)?\b/g, (_m, y: string, what: string, s: string | undefined) => {
    const upper = y === "Y";
    const base = what === "child" ? who : what === "baby" ? `${upper ? "Baby" : "baby"} ${who}` : `${upper ? "The" : "the"} dog`;
    return `${base}${s ? `${s.charAt(0)}s` : ""}`;
  });
}
