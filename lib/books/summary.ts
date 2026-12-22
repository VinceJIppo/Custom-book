/**
 * A story's summary for one child, so the new-book form never assumes the grown-up making the book
 * is the child's parent: "your child" becomes the child's name ("It is your child's very first day
 * at big school" reads "It is Theo's very first day at big school"), "your baby" becomes "baby Mila"
 * (a story about a new baby keeps its premise), and "your dog" becomes "the dog". In a pet's own book,
 * "your pet" and "your dog" become the pet's name instead. The public pages keep the general wording.
 */
export function summaryFor(summary: string, name: string, { pet = false }: { pet?: boolean } = {}): string {
  const who = name.trim();
  if (!who) return summary;
  return summary.replace(/\b([Yy])our (child|baby|dog|pet)(['’]s)?\b/g, (m, y: string, what: string, s: string | undefined) => {
    const upper = y === "Y";
    // A pet's own book: "your pet" (or "your dog") is the star, by name; "your child" stays as it is.
    if (pet) {
      if (what === "child" || what === "baby") return m;
      return `${who}${s ? `${s.charAt(0)}s` : ""}`;
    }
    const base = what === "child" ? who : what === "baby" ? `${upper ? "Baby" : "baby"} ${who}` : `${upper ? "The" : "the"} ${what}`;
    return `${base}${s ? `${s.charAt(0)}s` : ""}`;
  });
}
