import { describe, expect, it } from "vitest";
import { summaryFor } from "@/lib/books/summary";

describe("a story's summary on the new-book form", () => {
  it("names the child instead of assuming the grown-up is the parent", () => {
    expect(summaryFor("It is your child's very first day at big school.", "Theo")).toBe("It is Theo's very first day at big school.");
    expect(summaryFor("Every night your child and a grown-up tell the moon their favorite parts of the day.", "Theo")).toBe("Every night Theo and a grown-up tell the moon their favorite parts of the day.");
    expect(summaryFor("It is your baby’s very first evening at home. Everything is new and cozy, but your baby is wide awake.", "Mila")).toBe("It is baby Mila’s very first evening at home. Everything is new and cozy, but baby Mila is wide awake.");
    // A story about a new baby keeps its premise, and the family dog is just "the dog".
    expect(summaryFor("A book for your baby and your dog. Your dog has always been the baby of the family. Then your baby comes home, and nobody has time for the red ball anymore.", "Theo")).toBe(
      "A book for baby Theo and the dog. The dog has always been the baby of the family. Then baby Theo comes home, and nobody has time for the red ball anymore.",
    );
    expect(summaryFor("Your child finds a map.", "Ada")).toBe("Ada finds a map.");
  });

  it("leaves other words alone, and a summary with no name to use", () => {
    expect(summaryFor("A tiny kitten has come to live here.", "Theo")).toBe("A tiny kitten has come to live here.");
    expect(summaryFor("Your children love it.", "Theo")).toBe("Your children love it.");
    expect(summaryFor("It is your child's day.", " ")).toBe("It is your child's day.");
  });
});
