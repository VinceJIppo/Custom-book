import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { db } from "@/lib/db";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { deleteCustomTheme, draftCustomTheme, duplicateTheme, getOwnTheme, saveCustomTheme, themeCheckText } from "@/lib/customThemes";
import { AnthropicModerationProvider, MAX_CHARS } from "@/lib/providers/anthropic/moderation";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { mockDraftTheme } from "@/lib/providers/story/mock";
import { ThemeConfigSchema } from "@/lib/schemas/theme";
import { makeUser, resetDb } from "./helpers";

describe("custom theme builder", () => {
  let userId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
  });

  it("drafts a valid original theme from a description", async () => {
    const r = await draftCustomTheme(userId, { description: "He loves rockets, planets and the moon", childAge: 4 });
    if (!r.ok) throw new Error(r.message);
    const t = await getOwnTheme(userId, r.themeId);
    expect(t?.config.genre).toBe("space");
    expect(t?.config.id).toBe(t?.slug);
    expect((await listThemesForUser(userId)).some((x) => x.id === r.themeId)).toBe(true);
  });

  it("a drafted theme name never has a comma and starts with a capital (it is shown as a heading)", async () => {
    const original = MockStoryProvider.prototype.draftTheme;
    const spy = vi.spyOn(MockStoryProvider.prototype, "draftTheme").mockImplementation(async function (this: MockStoryProvider, req) {
      const d = await original.call(this, req);
      return { ...d, value: { ...d.value, name: "pip, pop" } };
    });
    try {
      const r = await draftCustomTheme(userId, { description: "She loves bubbles and the moon garden" });
      if (!r.ok) throw new Error(r.message);
      const t = await getOwnTheme(userId, r.themeId);
      expect(t?.config.name).toBe("Pip pop");
      expect(t?.name).toBe("Pip pop");
    } finally {
      spy.mockRestore();
    }
  });

  it("a drafted name that cleans down to almost nothing falls back to a clean name, not the raw one", async () => {
    const original = MockStoryProvider.prototype.draftTheme;
    const spy = vi.spyOn(MockStoryProvider.prototype, "draftTheme").mockImplementation(async function (this: MockStoryProvider, req) {
      const d = await original.call(this, req);
      return { ...d, value: { ...d.value, id: "moon-garden", name: "A," } };
    });
    try {
      const r = await draftCustomTheme(userId, { description: "She loves bubbles and the moon garden" });
      if (!r.ok) throw new Error(r.message);
      const t = await getOwnTheme(userId, r.themeId);
      expect(t?.config.name).toBe("Moon garden");
      expect(t?.name).not.toMatch(/,/);
    } finally {
      spy.mockRestore();
    }
  });

  it("a name the parent types is cleaned the same way before it is saved", async () => {
    const r = await draftCustomTheme(userId, { description: "She loves the ocean and seashells" });
    if (!r.ok) throw new Error(r.message);
    const t = (await getOwnTheme(userId, r.themeId))!;
    expect(await saveCustomTheme(userId, t.id, { ...t.config, name: "pip, pop" })).toMatchObject({ ok: true });
    const saved = await getOwnTheme(userId, t.id);
    expect(saved?.name).toBe("Pip pop");
    expect(saved?.config.name).toBe("Pip pop");
    // A name that cleans down to one letter is reported on the name field, never saved raw.
    const short = await saveCustomTheme(userId, t.id, { ...t.config, name: "A," });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(Object.keys(short.errors ?? {})).toContain("name");
  });

  it("every mock draft passes the theme schema", () => {
    for (const d of ["dinosaurs", "mermaids", "dragons", "diggers", "superheroes", "baking cookies"]) {
      expect(ThemeConfigSchema.safeParse(mockDraftTheme({ description: `loves ${d}` })).success).toBe(true);
    }
  });

  it("blocks protected names in the description and in saved fields", async () => {
    const blocked = await draftCustomTheme(userId, { description: "Make it all about Paw Patrol please" });
    expect(blocked).toMatchObject({ ok: false });
    if (!blocked.ok) expect(blocked.suggestedThemeIds).toContain("construction-crew");

    const r = await draftCustomTheme(userId, { description: "She loves the ocean and seashells" });
    if (!r.ok) throw new Error(r.message);
    const t = (await getOwnTheme(userId, r.themeId))!;
    const withPikachu = { ...t.config, supportingCast: [...t.config.supportingCast, { name: "Pikachu", role: "friend", look: "yellow" }] };
    expect(await saveCustomTheme(userId, t.id, withPikachu)).toMatchObject({ ok: false });
  });

  it("validates fields and reports them by name", async () => {
    const r = await draftCustomTheme(userId, { description: "She loves the ocean and seashells" });
    if (!r.ok) throw new Error(r.message);
    const t = (await getOwnTheme(userId, r.themeId))!;
    const bad = await saveCustomTheme(userId, t.id, { ...t.config, artDirection: { ...t.config.artDirection, palette: ["red"] } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors ?? {}).some((k) => k.startsWith("artDirection.palette"))).toBe(true);
    const good = await saveCustomTheme(userId, t.id, { ...t.config, name: "Seashell Cove" });
    expect(good.ok).toBe(true);
    expect((await getOwnTheme(userId, t.id))?.name).toBe("Seashell Cove");
  });

  it("the longest theme the schema allows still fits in one word check", () => {
    // Limits read from the schema itself, so a later schema change that makes themes longer fails here.
    type Limits = { maxLength?: number; maxItems?: number; items?: Limits; properties?: Record<string, Limits> };
    const p = (z.toJSONSchema(ThemeConfigSchema, { io: "input", unrepresentable: "any" }) as Limits).properties!;
    const fill = (n: number | undefined, tag: string) => `${tag} ${"a".repeat(Math.max(0, n! - tag.length - 1))}`;
    const cast = p.supportingCast.items!.properties!;
    const longest = {
      ...mockDraftTheme({ description: "loves rockets" }),
      name: fill(p.name.maxLength, "Name"),
      pitch: fill(p.pitch.maxLength, "Pitch"),
      setting: fill(p.setting.maxLength, "Setting"),
      powerIdeas: fill(p.powerIdeas.maxLength, "Powers"),
      supportingCast: Array.from({ length: p.supportingCast.maxItems! }, (_, i) => ({
        name: fill(cast.name.maxLength, `Pal${i}`),
        role: fill(cast.role.maxLength, `Role${i}`),
        look: fill(cast.look.maxLength, `Look${i}`),
      })),
      storyBeats: Array.from({ length: p.storyBeats.maxItems! }, (_, i) => fill(p.storyBeats.items!.maxLength, `Beat${i}`)),
      contentRules: Array.from({ length: p.contentRules.maxItems! }, (_, i) => fill(p.contentRules.items!.maxLength, `Rule${i}`)),
    };
    longest.artDirection = { ...longest.artDirection, mood: fill(p.artDirection.properties!.mood.maxLength, "Mood") };
    const parsed = ThemeConfigSchema.parse(longest);
    const text = themeCheckText(parsed);
    expect(text.length).toBeGreaterThan(6000);
    expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
  });

  it("a drafted theme with an everyday gray-area word goes to Claude instead of being refused for free", async () => {
    const seen: string[] = [];
    const caller: ModelCaller = async ({ content }) => {
      seen.push(JSON.stringify(content));
      return { text: JSON.stringify({ allowed: true, categories: [], friendlyMessage: "" }), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 500, output_tokens: 50 } };
    };
    resetProviders({ moderation: new AnthropicModerationProvider({ model: "claude-sonnet-5-5", effort: "low", fallbacks: false, caller }) });
    const r = await draftCustomTheme(userId, { description: "She loves volcanoes and making a volcano explode with baking soda", childAge: 5 });
    if (!r.ok) throw new Error(r.message);
    // One check of the description, one of the finished draft (whose pitch repeats the description).
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("volcano explode");
  });

  it("duplicates built-in themes, protects them from edits, and blocks deleting used themes", async () => {
    const builtIn = (await listThemesForUser(userId)).find((t) => t.slug === "ocean-deep")!;
    expect(await saveCustomTheme(userId, builtIn.id, builtIn.config)).toMatchObject({ ok: false });
    const dup = await duplicateTheme(userId, builtIn.id);
    if (!dup.ok) throw new Error(dup.message);
    const child = await createChild(userId, { firstName: "Lu", age: 5, pronouns: "they", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const book = await createAndStartBook(userId, {
      childId: child.id,
      themeId: dup.themeId,
      options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false },
    });
    expect(book.ok).toBe(true);
    expect((await deleteCustomTheme(userId, dup.themeId)).ok).toBe(false);
    const fresh = await duplicateTheme(userId, builtIn.id);
    if (!fresh.ok) throw new Error(fresh.message);
    expect((await deleteCustomTheme(userId, fresh.themeId)).ok).toBe(true);
    expect(await db.theme.count({ where: { id: fresh.themeId } })).toBe(0);
  });
});
