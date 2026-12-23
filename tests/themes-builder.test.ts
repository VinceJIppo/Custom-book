import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { db } from "@/lib/db";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { getCredits } from "@/lib/credits";
import { resetConfigCache } from "@/lib/config";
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

// The theme builder is for admins only (tests/themes-admin.test.ts has who is turned away): every
// test here drafts, saves, duplicates and deletes as an admin.
const ADMIN = "owner@storystar.test";

describe("custom theme builder", () => {
  let userId: string;
  beforeEach(async () => {
    process.env.ADMIN_EMAILS = ADMIN;
    resetConfigCache();
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser(ADMIN)).id;
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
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
    if (!blocked.ok) {
      expect(blocked.suggestedThemeIds).toContain("construction-crew");
      // Said by the words that were typed, so an everyday phrase can be put another way.
      expect(blocked.message).toBe('The words "Paw Patrol" are also a trademarked name, so no book can use them. Say it another way.');
    }
    expect(await draftCustomTheme(userId, { description: "She loves whittling with her pocket knife" })).toMatchObject({ ok: false, message: 'StoryStar never uses the word "knife" in a book. Say it another way.' });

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

  describe("drafts that fail", () => {
    const yodaTheme = {
      id: "star-pals", name: "Star Pals", genre: "space", ageRange: [3, 7], pitch: "The child flies to the stars with friends.",
      setting: "A tiny moon village with lantern houses", supportingCast: [{ name: "Yoda", role: "guide", look: "small green sage" }],
      storyBeats: ["morning", "launch", "trouble", "idea", "teamwork", "home"], powerIdeas: "", artDirection: { defaultStyle: "soft-3d", palette: ["#111111", "#222222", "#333333", "#444444"], mood: "calm" },
      contentRules: ["gentle"],
    };
    /** A real story provider answering every draft with `theme`, at 1,000 tokens in and 2,000 out ($0.022). */
    function claudeDrafting(theme: unknown) {
      let calls = 0;
      const caller: ModelCaller = async () => {
        calls++;
        return { text: JSON.stringify(theme), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 2000 } };
      };
      return { story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller }), calls: () => calls };
    }
    const spent = async () => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
    afterEach(() => {
      process.env.CREDITS_ENABLED = "false";
      resetConfigCache();
      resetProviders();
    });

    it("charges a draft that keeps using a protected name, and saves no theme", async () => {
      process.env.CREDITS_ENABLED = "true";
      resetConfigCache();
      const before = (await getCredits(userId)).balanceUsd;
      const { story, calls } = claudeDrafting(yodaTheme);
      resetProviders({ story });
      const r = await draftCustomTheme(userId, { description: "He loves space, planets and little green guides" });
      expect(r).toEqual({ ok: false, message: "We couldn't draft that theme just now. Try describing it a little differently." });
      // The admin waits for the draft, so two tries, not three (lib/visitorWait.ts).
      expect(calls()).toBe(2);
      const rows = await db.generationJob.findMany({ where: { userId, type: "theme.draft" } });
      expect(rows).toHaveLength(1);
      expect(rows[0].costUsd).toBeCloseTo(0.044, 6);
      expect((rows[0].payload as { failed?: string }).failed).toMatch(/Remove Star Wars/);
      expect(await spent()).toBeCloseTo(0.044, 6);
      expect((await getCredits(userId)).balanceUsd).toBeCloseTo(before - 0.044, 6);
      // The AI call failed: charged, and no theme is saved.
      expect(await db.theme.count({ where: { ownerId: userId } })).toBe(0);
    });

    it("charges the draft when the word check of the draft fails, and says the words couldn't be checked", async () => {
      const { story } = claudeDrafting({ ...yodaTheme, supportingCast: [{ name: "Pip Comet", role: "guide", look: "small silver robot" }] });
      let checks = 0;
      const moderation = {
        name: "anthropic",
        async check() {
          // The description passes; the check of the finished draft fails after a paid try.
          if (++checks === 1) return { ok: true, categories: [], usage: { provider: "anthropic", costUsd: 0.002 } };
          throw Object.assign(new Error("fetch failed"), { usage: { provider: "anthropic", costUsd: 0.003 } });
        },
      };
      resetProviders({ story, moderation });
      const r = await draftCustomTheme(userId, { description: "He loves space, planets and moon villages" });
      expect(r).toEqual({ ok: false, message: "We couldn't check those words just now. Please try again in a minute." });
      expect(checks).toBe(2);
      const draft = await db.generationJob.findFirstOrThrow({ where: { userId, type: "theme.draft" } });
      expect(draft.costUsd).toBeCloseTo(0.022, 6);
      const words = await db.generationJob.findMany({ where: { userId, type: "moderation.check" }, orderBy: { createdAt: "asc" } });
      expect(words.map((w) => w.costUsd)).toEqual([0.002, 0.003]);
      expect((words[1].payload as { failed?: string }).failed).toBe("fetch failed");
      expect(await spent()).toBeCloseTo(0.027, 6);
      expect(await db.theme.count({ where: { ownerId: userId } })).toBe(0);
    });

    it("a word check that fails for a moment doesn't pay for a new draft: the next try checks the same draft again", async () => {
      const { story, calls } = claudeDrafting({ ...yodaTheme, supportingCast: [{ name: "Pip Comet", role: "guide", look: "small silver robot" }] });
      let checks = 0;
      const moderation = {
        name: "anthropic",
        async check() {
          checks++;
          // The description passes; the first check of the finished draft fails after a paid try.
          if (checks === 2) throw Object.assign(new Error("fetch failed"), { usage: { provider: "anthropic", costUsd: 0.003 } });
          return { ok: true, categories: [], usage: { provider: "anthropic", costUsd: 0.002 } };
        },
      };
      resetProviders({ story, moderation });
      const description = "He loves space, planets and moon villages";
      expect(await draftCustomTheme(userId, { description })).toEqual({ ok: false, message: "We couldn't check those words just now. Please try again in a minute." });
      expect(calls()).toBe(1);
      expect(await db.theme.count({ where: { ownerId: userId } })).toBe(0);
      // Try again: only the words are checked again (no new draft).
      const again = await draftCustomTheme(userId, { description });
      expect(again.ok).toBe(true);
      expect(calls()).toBe(1);
      const rows = await db.generationJob.findMany({ where: { userId, type: "theme.draft" } });
      expect(rows).toHaveLength(1);
      expect(rows[0].costUsd).toBeCloseTo(0.022, 6);
      expect(rows[0].payload).toEqual({ themeId: (again as { themeId: string }).themeId });
      // The draft was paid once (and each word check).
      expect(checks).toBe(3);
      expect(await spent()).toBeCloseTo(0.002 + 0.022 + 0.003 + 0.002, 6);
      expect(await db.theme.count({ where: { ownerId: userId } })).toBe(1);
    });

    it("a finished draft our word check refuses is still charged as a draft", async () => {
      const { story } = claudeDrafting({ ...yodaTheme, supportingCast: [{ name: "Pip Comet", role: "guide", look: "small silver robot" }] });
      let checks = 0;
      const moderation = {
        name: "anthropic",
        async check() {
          if (++checks === 1) return { ok: true, categories: [], usage: { provider: "anthropic", costUsd: 0.002 } };
          return { ok: false, categories: ["scary"], message: "Please keep it gentle.", usage: { provider: "anthropic", costUsd: 0.002 } };
        },
      };
      resetProviders({ story, moderation });
      expect(await draftCustomTheme(userId, { description: "He loves space, planets and moon villages" })).toMatchObject({ ok: false, message: "The draft didn't pass our checks. Try describing it differently." });
      const draft = await db.generationJob.findFirstOrThrow({ where: { userId, type: "theme.draft" } });
      expect(draft.costUsd).toBeCloseTo(0.022, 6);
      expect((draft.payload as { failed?: string }).failed).toBeUndefined();
      expect(await db.theme.count({ where: { ownerId: userId } })).toBe(0);
    });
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
