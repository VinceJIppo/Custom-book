import { describe, expect, it } from "vitest";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { ThemeConfigSchema } from "@/lib/schemas/theme";
import { BabyLookSchema, CastMemberSnapshotSchema, ChildProfileInputSchema, ChildSnapshotSchema, PetInputSchema, babyLookFacts, babyLookText, profileSubject } from "@/lib/schemas/child";
import { BookOptionsSchema, readingLevelForAge } from "@/lib/schemas/book";
import { RawSetSheetSchema, SceneSchema, StoryPagesResultSchema, validateStoryPages, type StoryPage } from "@/lib/schemas/story";
import { superhero } from "./helpers";

describe("built-in themes", () => {
  const themes = loadBuiltInThemeFiles();
  it("load every theme, each valid", () => {
    expect(themes.map((t) => t.id)).toEqual(expect.arrayContaining(["wishing-garden", "sunny-classroom", "cottage-hens", "first-big-snow", "misty-woods", "low-tide-shore", "superhero-squad", "quiet-meadow"]));
  });
  it("offer only the base stories' worlds for new books; the older themes stay for books already made", () => {
    const visible = themes.filter((t) => !t.hidden);
    expect(visible.every((t) => t.houseOrder !== undefined)).toBe(true);
    expect(visible.map((t) => t.id)).toContain("wishing-garden");
    expect(themes.filter((t) => t.hidden).map((t) => t.id)).toEqual(expect.arrayContaining(["superhero-squad", "quiet-meadow"]));
  });
  it("list the four original stories last when a parent picks a story, and keep the newborn list's order", async () => {
    const { houseStories } = await import("@/lib/schemas/theme");
    const titles = houseStories(themes, {}).map((s) => s.starter.title);
    expect(titles[0]).toBe("One Treasure at Every Turn");
    expect(titles.slice(-4)).toEqual(["Luma's Lost Glow", "The Little Plant at Big School", "The Last Hen Home", "The Snow House"]);
    expect(houseStories(themes, { newborn: true }).map((s) => s.starter.title)).toEqual(["Welcome Little One", "The Best Seat in the House", "The Littlest Hat"]);
  });
  it("contain no protected characters, franchises or real authors", async () => {
    const { findProtectedNames } = await import("@/lib/safety/protectedNames");
    for (const t of themes) {
      expect(findProtectedNames(JSON.stringify(t))).toEqual([]);
      expect(JSON.stringify(t)).not.toMatch(/seuss|geisel|dahl|grinch|lorax|truffula|whoville|sneetch|cat in the hat/i);
    }
  });
  it("are never licensed and have unique ids", () => {
    expect(themes.every((t) => !t.licensed)).toBe(true);
    expect(new Set(themes.map((t) => t.id)).size).toBe(themes.length);
  });
});

describe("ThemeConfigSchema", () => {
  it("rejects bad palette colors and reversed age ranges", () => {
    const t = superhero();
    expect(ThemeConfigSchema.safeParse({ ...t, artDirection: { ...t.artDirection, palette: ["blue", "#FFF"] } }).success).toBe(false);
    expect(ThemeConfigSchema.safeParse({ ...t, ageRange: [8, 3] }).success).toBe(false);
  });
  it("rejects unknown art styles and half-described characters, but allows a world with none", () => {
    const t = superhero();
    expect(ThemeConfigSchema.safeParse({ ...t, artDirection: { ...t.artDirection, defaultStyle: "anime" } }).success).toBe(false);
    expect(ThemeConfigSchema.safeParse({ ...t, supportingCast: [{ name: "Pip", role: "a helper", look: "" }] }).success).toBe(false);
    // A real-world base story may bring no made-up characters at all.
    expect(ThemeConfigSchema.safeParse({ ...t, supportingCast: [] }).success).toBe(true);
  });
});

describe("ChildProfileInputSchema", () => {
  const base = { firstName: "Zoë", age: "4", pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] };
  it("accepts accented names and coerces age", () => {
    const r = ChildProfileInputSchema.parse(base);
    expect(r.age).toBe(4);
  });
  it("rejects names with symbols, ages out of range, unknown pronouns", () => {
    expect(ChildProfileInputSchema.safeParse({ ...base, firstName: "<script>" }).success).toBe(false);
    expect(ChildProfileInputSchema.safeParse({ ...base, age: 30 }).success).toBe(false);
    expect(ChildProfileInputSchema.safeParse({ ...base, pronouns: "xe" }).success).toBe(false);
  });

  const baby = { hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive" };
  const issues = (r: { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } }) =>
    Object.fromEntries((r.error?.issues ?? []).map((i) => [i.path.join("."), i.message]));

  it("allows age 0 only for a newborn, who needs a baby look instead", () => {
    expect(issues(ChildProfileInputSchema.safeParse({ ...base, age: 0 }))).toEqual({ age: "Age must be 1 to 12" });
    expect(issues(ChildProfileInputSchema.safeParse({ ...base, age: "" }))).toEqual({ age: "Age must be 1 to 12" });
    expect(issues(ChildProfileInputSchema.safeParse({ ...base, age: 0, newborn: true }))).toEqual({ babyLook: "Tell us how the baby looks." });
    const r = ChildProfileInputSchema.parse({ ...base, age: 0, newborn: true, babyLook: baby });
    expect(r).toMatchObject({ age: 0, newborn: true, babyLook: { hairAmount: "fuzz", hairColor: "light-brown" } });
    // Older children are unchanged, newborn or not.
    expect(ChildProfileInputSchema.safeParse({ ...base, age: 13, newborn: true, babyLook: baby }).success).toBe(false);
    expect(ChildProfileInputSchema.parse({ ...base, newborn: false }).age).toBe(4);
  });

  it("needs a hair color unless the baby has no hair yet, and eye color and skin tone always", () => {
    expect(issues(BabyLookSchema.safeParse({ ...baby, hairColor: "" }))).toEqual({ hairColor: "Pick a hair color, or choose No hair yet." });
    // Every problem at once, so the parent fixes the form in one go.
    expect(issues(BabyLookSchema.safeParse({ hairAmount: "", hairColor: "", eyeColor: "", skinTone: "" }))).toEqual({
      hairAmount: "Pick how much hair the baby has.",
      hairColor: "Pick a hair color, or choose No hair yet.",
      eyeColor: "Pick an eye color.",
      skinTone: "Pick a skin tone.",
    });
    expect(issues(ChildProfileInputSchema.safeParse({ ...base, firstName: "", age: 0 }))).toEqual({ firstName: expect.any(String), age: "Age must be 1 to 12" });
    expect(BabyLookSchema.safeParse({ ...baby, eyeColor: "purple" }).success).toBe(false);
    // No hair: any color or texture sent anyway is dropped.
    expect(BabyLookSchema.parse({ ...baby, hairAmount: "none", hairTexture: "curly" })).toEqual({ hairAmount: "none", eyeColor: "dark-brown", skinTone: "light-olive" });
    expect(BabyLookSchema.safeParse({ ...baby, details: "x".repeat(161) }).success).toBe(false);
  });

  it("describes the baby in one sentence for the artist, and in labels for the profile", () => {
    expect(babyLookText(BabyLookSchema.parse({ ...baby, details: "chubby cheeks and a dimple" }))).toBe(
      "a newborn baby with a soft fuzz of fine light brown hair, dark brown eyes and light olive skin; chubby cheeks and a dimple",
    );
    expect(babyLookText(BabyLookSchema.parse({ ...baby, hairAmount: "lots", hairColor: "black", hairTexture: "curly" }))).toMatch(/^a newborn baby with lots of thick soft curly black hair, /);
    expect(babyLookText(BabyLookSchema.parse({ ...baby, hairAmount: "none" }))).toMatch(/^a newborn baby with no hair yet \(a smooth little bald head\), dark brown eyes/);
    expect(babyLookFacts(BabyLookSchema.parse({ ...baby, hairTexture: "wavy" }))).toEqual([
      ["Hair", "A little fuzz, light brown, wavy"],
      ["Eyes", "Dark brown"],
      ["Skin tone", "Light olive"],
    ]);
  });

  it("ChildSnapshotSchema keeps the newborn rule, and older snapshots without the flag still parse", () => {
    const old = { ...base, age: 6, id: "c1" };
    expect(ChildSnapshotSchema.parse(old)).not.toHaveProperty("newborn");
    expect(ChildSnapshotSchema.safeParse({ ...old, age: 0 }).success).toBe(false);
    expect(ChildSnapshotSchema.safeParse({ ...old, age: 0, newborn: true }).success).toBe(false);
    expect(ChildSnapshotSchema.parse({ ...old, age: 0, newborn: true, babyLook: baby }).newborn).toBe(true);
    // Cast snapshots: older ones have no newborn or species; pets are a kind of their own.
    expect(CastMemberSnapshotSchema.parse({ id: "m", kind: "grownup", name: "Bina", pronouns: "she" })).not.toHaveProperty("species");
    expect(CastMemberSnapshotSchema.parse({ id: "p", kind: "pet", name: "Biscuit", pronouns: "they", species: "dog" })).toMatchObject({ kind: "pet", species: "dog" });
  });
});

describe("PetInputSchema and profileSubject", () => {
  it("needs a name and a kind of animal; boy or girl is optional", () => {
    expect(PetInputSchema.parse({ kind: "pet", firstName: "Biscuit", species: " Dog ", pronouns: "" })).toMatchObject({ species: "Dog", pronouns: "they" });
    expect(PetInputSchema.parse({ kind: "pet", firstName: "Biscuit", species: "cat", pronouns: "she" }).pronouns).toBe("she");
    const r = PetInputSchema.safeParse({ kind: "pet", firstName: "Bisc1t", species: "" });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join("."))).toEqual(expect.arrayContaining(["firstName", "species"]));
  });
  it("names what a profile is from its kind and newborn flag", () => {
    expect(profileSubject({ kind: "child" })).toBe("child");
    expect(profileSubject({ kind: "child", newborn: true })).toBe("newborn");
    expect(profileSubject({ kind: "grownup", newborn: true })).toBe("grownup");
    expect(profileSubject({ kind: "pet" })).toBe("pet");
    expect(profileSubject({ kind: null, newborn: null })).toBe("child");
  });
});

describe("BookOptionsSchema", () => {
  const ok = { length: "16", readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
  it("accepts only 12, 16, 20 or 24 pages", () => {
    expect(BookOptionsSchema.parse(ok).length).toBe(16);
    expect(BookOptionsSchema.safeParse({ ...ok, length: 14 }).success).toBe(false);
  });
  it("maps age to reading level", () => {
    expect([2, 3, 4, 5, 6, 8].map(readingLevelForAge)).toEqual(["2-4", "2-4", "4-6", "4-6", "6-8", "6-8"]);
  });
});

describe("story page validation", () => {
  const page = (n: number, layout: StoryPage["layout"] = "fullBleed"): StoryPage => ({
    pageNumber: n,
    text: "Hi.",
    scene: { action: "waves", characters: ["Teddy"], setting: "park", mood: "happy", framing: "wide", mustShow: ["Teddy waving"], continuity: "" },
    layout,
    textZone: "bottom",
  });
  it("passes a complete, ordered set", () => {
    expect(validateStoryPages(Array.from({ length: 12 }, (_, i) => page(i + 1)), 12)).toEqual([]);
  });
  it("reports wrong counts, gaps and too many spreads", () => {
    expect(validateStoryPages([page(1), page(2)], 12)[0]).toMatch(/exactly 12/);
    expect(validateStoryPages([page(1), page(3)], 2).join(" ")).toMatch(/without gaps/);
    expect(validateStoryPages([1, 2, 3, 4].map((n) => page(n, "spread")), 4).join(" ")).toMatch(/At most 2/);
  });
  it("result schema rejects an unknown layout", () => {
    const bad = { pages: [1, 2, 3, 4].map((n) => ({ ...page(n), layout: "collage" })), dedication: "For you", backCoverBlurb: "A fun adventure story.", coverScene: page(1).scene };
    expect(StoryPagesResultSchema.safeParse(bad).success).toBe(false);
  });
});

describe("the book's set", () => {
  it("scenes made before places parse with no place, and results without a set still parse", () => {
    expect(SceneSchema.parse({ action: "waves", characters: ["Teddy"], setting: "park", mood: "happy", framing: "wide" }).place).toBe("");
    const page = (n: number) => ({ pageNumber: n, text: "Hi.", scene: { action: "waves", characters: ["Teddy"], setting: "park", mood: "happy", framing: "wide" }, layout: "fullBleed", textZone: "bottom" });
    const result = StoryPagesResultSchema.parse({ pages: [1, 2, 3, 4].map(page), dedication: "For you", backCoverBlurb: "A fun adventure story.", coverScene: page(1).scene });
    expect(result.set).toBeUndefined();
    expect(result.pages[0].scene.place).toBe("");
  });

  it("fills in what the art director left out and drops extra places and props", () => {
    const place = (id: string) => ({ id, name: `the ${id}`, layout: "a red dirt trail seen from the bend" });
    const set = RawSetSheetSchema.parse({ world: "smooth rust-red dirt with little bumps", places: ["a", "b", "c", "d", "e"].map(place), props: [{ name: "the round rock", look: "a rust-red boulder" }] });
    expect(set.places).toHaveLength(4);
    expect(set.places[0].indoor).toBe(false);
    expect(set.props[0]).toMatchObject({ place: "", fromPage: 1, untilPage: 0 });
    expect(set.platePlace).toBe("");
  });
});

describe("theme registry", () => {
  it("includes every JSON file in /themes", async () => {
    const fs = await import("node:fs");
    const onDisk = fs.readdirSync("themes").filter((f) => f.endsWith(".json")).sort();
    const { BUILT_IN_THEME_FILES } = await import("@/themes");
    expect(Object.keys(BUILT_IN_THEME_FILES).sort()).toEqual(onDisk);
  });
});

describe("config", () => {
  it("treats blank values from .env.example as not set", async () => {
    const { getConfig, resetConfigCache } = await import("@/lib/config");
    process.env.PUBLIC_BASE_URL = "";
    process.env.DAILY_COST_CAP_USD = " ";
    resetConfigCache();
    try {
      const c = getConfig();
      expect(c.PUBLIC_BASE_URL).toBeUndefined();
      expect(c.DAILY_COST_CAP_USD).toBe(10);
    } finally {
      delete process.env.PUBLIC_BASE_URL;
      delete process.env.DAILY_COST_CAP_USD;
      resetConfigCache();
    }
  });
});
