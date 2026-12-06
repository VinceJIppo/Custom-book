import { describe, expect, it } from "vitest";
import { castRefsFor } from "@/lib/jobs/handlers/illustrate";
import type { Scene } from "@/lib/schemas/story";

type Ctx = Parameters<typeof castRefsFor>[0];
const member = (name: string, extra: Record<string, unknown> = {}) => ({ kind: "grownup", name, nickname: null, relationship: null, pronouns: "she", characterSheetId: null, look: `${name}'s look`, ...extra });
const ctx = {
  cast: [
    member("Ann", { relationship: "Grandma" }),
    member("Bea", { relationship: "Aunt" }),
    member("Cal", { relationship: "Uncle", pronouns: "he" }),
    member("Rex", { kind: "pet", species: "dog", pronouns: "he" }),
  ],
} as unknown as Ctx;
const scene = (characters: string[], action = "everyone at the table"): Scene => ({ action, characters, setting: "a kitchen", mood: "warm", framing: "wide", mustShow: [], continuity: "" });

describe("which family members get their drawing on a busy page", () => {
  it("never leaves anyone out: past three, they keep a written description", async () => {
    const refs = await castRefsFor(ctx, scene(["Theo", "Ann", "Bea", "Cal", "Rex"]), "Theo");
    expect(refs.map((r) => r.name)).toEqual(["Ann", "Bea", "Cal", "Rex"]);
    expect(refs.every((r) => r.look)).toBe(true);
  });

  it("puts first the people the page's words and the parent's note name", async () => {
    const words = await castRefsFor(ctx, scene(["Theo", "Ann", "Bea", "Cal", "Rex"]), "Theo", { words: "Rex wagged his tail." });
    expect(words[0].name).toBe("Rex");
    // The note's own words count most, even for someone the plan left out.
    const asked = await castRefsFor(ctx, scene(["Theo", "Ann"]), "Theo", { asked: "put Cal back at the table", words: "Ann smiled." });
    expect(asked.map((r) => r.name)).toEqual(["Cal", "Ann"]);
    // "Add the dog" means the family's only dog, so Rex's drawing goes along.
    const dog = await castRefsFor(ctx, scene(["Theo", "Ann", "Bea", "Cal"]), "Theo", { asked: "add the dog back on the porch" });
    expect(dog[0].name).toBe("Rex");
    // In a scene, "a dog" may be any dog: it never pulls in the family's.
    expect((await castRefsFor(ctx, scene(["Theo"], "Theo pets a dog in the park"), "Theo")).map((r) => r.name)).toEqual([]);
  });
});
