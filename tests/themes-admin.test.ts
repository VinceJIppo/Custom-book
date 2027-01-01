import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { listThemesForUser, loadBuiltInThemeFiles, syncBuiltInThemes } from "@/lib/themes";
import { houseStories, ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { asCustomTheme, deleteCustomTheme, draftCustomTheme, duplicateTheme, getOwnTheme, saveCustomTheme, THEME_SAVED, THEME_SAVED_FOR_GRANDPARENTS, THEME_CHANGED, THEME_SAVED_FOR_PETS, THEMES_ADMIN_ONLY, themeSavedMessage } from "@/lib/customThemes";
import { createAndStartBook } from "@/lib/books/service";
import { configHash } from "@/lib/configHash";
import { ALL_OPTIONS_LABEL } from "@/lib/adminPages";
import { createChild } from "@/lib/children/service";
import { makeUser, resetDb } from "./helpers";

// The pages and actions read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Outside Next.js: "not found" and redirects throw as they do there; the cast picker reads the page address.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw Object.assign(new Error(`redirect ${url}`), { url });
  },
  notFound: () => {
    throw new Error("not found");
  },
  usePathname: () => "/books/new",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import Themes from "@/app/themes/page";
import NewTheme from "@/app/themes/new/page";
import EditTheme from "@/app/themes/[id]/page";
import NewBook from "@/app/books/new/page";
import { deleteThemeAction, draftThemeAction, duplicateThemeAction, saveThemeAction } from "@/app/actions";

const ADMIN = "owner@storystar.test";
const PARENT = "parent@example.com";
const DESCRIPTION = "She loves trains, tunnels and the color red";

/** What a page or action did: rendered markup, a redirect's address, or "not found". */
async function outcome(fn: () => Promise<unknown>): Promise<string> {
  try {
    const out = await fn();
    return typeof out === "string" ? out : "rendered";
  } catch (err) {
    return (err as { url?: string }).url ?? (err as Error).message;
  }
}
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
/** The editor's form for a theme with none of its story sections, as a page opened before they existed sends it. */
function editorForm(themeId: string, c: ThemeConfig, changes: Partial<Record<string, string>> = {}) {
  const fields: Record<string, string> = {
    themeId,
    filledFrom: configHash(c),
    name: c.name,
    genre: c.genre ?? "",
    ageMin: String(c.ageRange[0]),
    ageMax: String(c.ageRange[1]),
    pitch: c.pitch,
    setting: c.setting,
    storyBeats: c.storyBeats.join("\n"),
    contentRules: c.contentRules.join("\n"),
    powerIdeas: c.powerIdeas ?? "",
    defaultStyle: c.artDirection.defaultStyle,
    mood: c.artDirection.mood,
  };
  c.supportingCast.forEach((m, i) => Object.assign(fields, { [`cast${i}name`]: m.name, [`cast${i}role`]: m.role, [`cast${i}look`]: m.look }));
  c.artDirection.palette.forEach((p, i) => (fields[`palette${i}`] = p));
  return form({ ...fields, ...changes } as Record<string, string>);
}
const pages = {
  list: (sp: Record<string, string> = {}) => Themes({ searchParams: Promise.resolve(sp) }).then(renderToStaticMarkup),
  create: () => NewTheme().then(renderToStaticMarkup),
  edit: (id: string, sp: Record<string, string> = {}) => EditTheme({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }).then(renderToStaticMarkup),
};
/** What a browser sends for the editor page as shown: every box with its value, and each new line as CR LF. */
function shownForm(html: string): FormData {
  const text = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const editor = /<form[^>]*data-testid="theme-editor"[\s\S]*?<\/form>/.exec(html)![0];
  const fd = new FormData();
  for (const [tag] of editor.matchAll(/<input[^>]*>/g)) fd.set(/ name="([^"]*)"/.exec(tag)![1], text(/ value="([^"]*)"/.exec(tag)?.[1] ?? ""));
  for (const [, name, value] of editor.matchAll(/<textarea[^>]* name="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/g)) fd.set(name, text(value).replace(/\n/g, "\r\n"));
  for (const [, name, options] of editor.matchAll(/<select[^>]* name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) fd.set(name, /<option[^>]* value="([^"]*)"[^>]*selected/.exec(options)![1]);
  return fd;
}
const newBook = (childId: string, advanced?: string) => NewBook({ searchParams: Promise.resolve({ childId, advanced }) }).then(renderToStaticMarkup);
/** Everything the account has spent or started (spend log, AI calls, themes). */
const footprint = async (userId: string) => ({
  spend: await db.spendLog.count({ where: { userId } }),
  jobs: await db.generationJob.count({ where: { userId } }),
  themes: await db.theme.count({ where: { ownerId: userId } }),
});
const NOTHING = { spend: 0, jobs: 0, themes: 0 };

/** House rules: no dashes, every heading starts with a capital and has no comma, one persimmon button. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  const headings = [...html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)].map((m) => m[1]);
  expect(headings.length).toBeGreaterThan(0);
  for (const h of headings) {
    expect(h).toMatch(/^[A-Z]/);
    expect(h).not.toContain(",");
  }
  expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
}
const kid = { firstName: "Lu", age: 5, pronouns: "they", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] };

let admin: User;
let parent: User;
let drafts: ReturnType<typeof vi.spyOn>;
let checks: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
  resetProviders({ story: new MockStoryProvider(), moderation: new MockModerationProvider() });
  drafts = vi.spyOn(MockStoryProvider.prototype, "draftTheme");
  checks = vi.spyOn(MockModerationProvider.prototype, "check");
  await resetDb();
  await syncBuiltInThemes(true);
  admin = await makeUser(ADMIN);
  parent = await makeUser(PARENT);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
  resetProviders();
  session.user = null;
});

describe("the theme builder is for admins only", () => {
  it("every one of its pages is not found for anyone but an admin, as the admin pages are", async () => {
    const own = await draftCustomTheme(admin.id, { description: DESCRIPTION });
    if (!own.ok) throw new Error(own.message);
    // A theme the parent drafted before the builder was locked: still not theirs to open.
    const old = await db.theme.create({ data: { slug: "old-parent-theme", name: "Old parent theme", config: asCustomTheme(loadBuiltInThemeFiles()[0], { id: "old-parent-theme", name: "Old parent theme" }) as unknown as Prisma.InputJsonValue, ownerId: parent.id, isBuiltIn: false } });
    session.user = parent;
    expect(await outcome(() => pages.list())).toBe("not found");
    expect(await outcome(() => pages.list({ deleted: "1" }))).toBe("not found");
    expect(await outcome(() => pages.create())).toBe("not found");
    expect(await outcome(() => pages.edit(old.id))).toBe("not found");
    expect(await outcome(() => pages.edit(own.themeId))).toBe("not found");
    expect(await outcome(() => pages.edit("no-such-theme"))).toBe("not found");
  });

  it("every theme action turns a non-admin away before reading the form, and nothing is drafted, checked or charged", async () => {
    process.env.PAY_FIRST = "true";
    resetConfigCache();
    try {
      const own = await draftCustomTheme(admin.id, { description: DESCRIPTION });
      if (!own.ok) throw new Error(own.message);
      const before = (await getOwnTheme(admin.id, own.themeId))!;
      const builtIn = (await listThemesForUser(parent.id)).find((t) => t.slug === "wishing-garden")!;
      drafts.mockClear();
      checks.mockClear();
      session.user = parent;
      expect(await outcome(() => draftThemeAction(null, form({ description: DESCRIPTION, age: "5" })))).toBe("not found");
      expect(await outcome(() => saveThemeAction(null, editorForm(own.themeId, before.config, { name: "Taken over" })))).toBe("not found");
      expect(await outcome(() => saveThemeAction(null, editorForm(own.themeId, before.config, { storySections: "story familyParts plan", storyTitle: "Taken over" })))).toBe("not found");
      expect(await outcome(() => duplicateThemeAction(form({ themeId: builtIn.id })))).toBe("not found");
      expect(await outcome(() => duplicateThemeAction(form({ themeId: own.themeId })))).toBe("not found");
      expect(await outcome(() => deleteThemeAction(form({ themeId: own.themeId })))).toBe("not found");
      // No AI call was made, nothing was charged or saved, and the admin's theme is as it was.
      expect(drafts).not.toHaveBeenCalled();
      expect(checks).not.toHaveBeenCalled();
      expect(await footprint(parent.id)).toEqual(NOTHING);
      expect((await getOwnTheme(admin.id, own.themeId))?.config).toEqual(before.config);
    } finally {
      process.env.PAY_FIRST = "false";
      resetConfigCache();
    }
  });

  it("the theme service refuses a non-admin too, before the money lock or any check", async () => {
    const builtIn = (await listThemesForUser(parent.id)).find((t) => t.slug === "wishing-garden")!;
    const old = await db.theme.create({ data: { slug: "old-parent-theme", name: "Old parent theme", config: asCustomTheme(builtIn.config, { id: "old-parent-theme", name: "Old parent theme" }) as unknown as Prisma.InputJsonValue, ownerId: parent.id, isBuiltIn: false } });
    const refused = { ok: false, message: THEMES_ADMIN_ONLY };
    expect(await draftCustomTheme(parent.id, { description: DESCRIPTION, childAge: 5 })).toEqual(refused);
    expect(await saveCustomTheme(parent.id, old.id, { ...builtIn.config, name: "New name" })).toEqual(refused);
    expect(await duplicateTheme(parent.id, builtIn.id)).toEqual(refused);
    expect(await deleteCustomTheme(parent.id, old.id)).toEqual(refused);
    expect(drafts).not.toHaveBeenCalled();
    expect(checks).not.toHaveBeenCalled();
    // Only the old theme is there, unchanged.
    expect(await footprint(parent.id)).toEqual({ ...NOTHING, themes: 1 });
    expect((await db.theme.findUniqueOrThrow({ where: { id: old.id } })).name).toBe("Old parent theme");
  });

  it("an admin still drafts, saves, duplicates and deletes with the actions", async () => {
    session.user = admin;
    // Draft: charged to the admin like any AI call, and opened in the editor.
    const drafted = await outcome(() => draftThemeAction(null, form({ description: DESCRIPTION, age: "5" })));
    const themeId = /^\/themes\/([^?]+)\?drafted=1$/.exec(drafted)?.[1];
    expect(themeId, drafted).toBeTruthy();
    expect(drafts).toHaveBeenCalledTimes(1);
    expect(await db.generationJob.count({ where: { userId: admin.id, type: "theme.draft" } })).toBe(1);
    // Save, with the new words.
    const theme = (await getOwnTheme(admin.id, themeId!))!;
    expect(await saveThemeAction(null, editorForm(themeId!, theme.config, { name: "Red Rail Railway" }))).toEqual({ ok: true, message: THEME_SAVED, filledFrom: expect.any(String) });
    expect((await getOwnTheme(admin.id, themeId!))?.name).toBe("Red Rail Railway");
    // Duplicate a built-in theme and their own.
    const builtIn = (await listThemesForUser(admin.id)).find((t) => t.slug === "wishing-garden")!;
    const copied = await outcome(() => duplicateThemeAction(form({ themeId: builtIn.id })));
    const copyId = /^\/themes\/(.+)$/.exec(copied)?.[1];
    expect((await getOwnTheme(admin.id, copyId!))?.name).toBe(`${builtIn.config.name} (my version)`);
    expect(await outcome(() => duplicateThemeAction(form({ themeId: themeId! })))).toMatch(/^\/themes\/.+$/);
    // Delete one.
    expect(await outcome(() => deleteThemeAction(form({ themeId: copyId! })))).toBe("/themes?deleted=1");
    expect(await db.theme.count({ where: { id: copyId } })).toBe(0);
    expect(await db.theme.count({ where: { ownerId: admin.id } })).toBe(2);
  });
});

describe("the theme builder's pages for an admin", () => {
  it("Themes always links back to the Admin hub and says where a theme can be used, and where it can't", async () => {
    const own = await draftCustomTheme(admin.id, { description: DESCRIPTION });
    if (!own.ok) throw new Error(own.message);
    session.user = admin;
    const html = await pages.list();
    expect(html).toContain('data-testid="back-to-admin"');
    expect(html.indexOf('data-testid="back-to-admin"')).toBeLessThan(html.indexOf("<h1"));
    const intro = /<p[^>]*data-testid="themes-intro"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1].replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
    expect(intro).toBe(
      `Themes you make or duplicate here can be picked in "${ALL_OPTIONS_LABEL}" when you make a book for a child. They don't appear in the parents' story list. Copies of the stories made for pets or grandparents can be edited but can't be used for a book yet.`,
    );
    expect(html).not.toMatch(/any child|any book|ready to use/i);
    expect(html).toContain(`href="/themes/${own.themeId}"`);
    expectHouseRules(html);
  });

  it("the save says the same, naming the link the new book page really shows", async () => {
    expect(THEME_SAVED).toBe(`Theme saved. You can pick it in "${ALL_OPTIONS_LABEL}" when you make a book for a child. It doesn't appear in the parents' story list.`);
    expect(THEME_SAVED).not.toMatch(/[\u2014\u2013]|any book/);
    for (const m of [THEME_SAVED_FOR_PETS, THEME_SAVED_FOR_GRANDPARENTS]) {
      expect(m).not.toMatch(/[\u2014\u2013]|any book|All options/);
      expect(m).toMatch(/^Theme saved as a draft you can keep editing\. .+ so it can't be used for a book yet\.$/);
    }
    expect(themeSavedMessage({ forPets: true })).toBe(THEME_SAVED_FOR_PETS);
    expect(themeSavedMessage({ forGrandparents: true })).toBe(THEME_SAVED_FOR_GRANDPARENTS);
    expect(themeSavedMessage({})).toBe(THEME_SAVED);
    expect(ALL_OPTIONS_LABEL).toBe("All options (admin)");
    const child = await createChild(admin.id, kid);
    if (!child.ok) throw new Error("child");
    session.user = admin;
    const html = await newBook(child.id);
    expect(html).toContain(`href="/books/new?childId=${child.id}&amp;advanced=1"`);
    expect(html).toMatch(/advanced=1"[^>]*>All options \(admin\)<\/a>/);
  });

  it("Create a theme and the editor keep their way back to Themes and their one persimmon button", async () => {
    session.user = admin;
    const create = await pages.create();
    expect(create).toMatch(/<a [^>]*href="\/themes"[^>]*>← Themes<\/a>/);
    expect(create).toContain("Drafting uses the offline template until an Anthropic key is set.");
    expect(create).not.toContain("Admin only");
    expectHouseRules(create);
    const own = await draftCustomTheme(admin.id, { description: DESCRIPTION });
    if (!own.ok) throw new Error(own.message);
    const edit = await pages.edit(own.themeId, { drafted: "1" });
    expect(edit).toMatch(/<a [^>]*href="\/themes"[^>]*>← Themes<\/a>/);
    expectHouseRules(edit);
    // Someone else's theme, or none, is still not found for an admin.
    expect(await outcome(() => pages.edit("no-such-theme"))).toBe("not found");
  });

  it("nothing a parent uses depends on the builder: the only link to it is in the admin's All options form", async () => {
    const child = await createChild(parent.id, kid);
    if (!child.ok) throw new Error("child");
    session.user = parent;
    // A parent asking for All options gets the story list, with no way into the builder.
    for (const advanced of [undefined, "1"]) {
      const html = await newBook(child.id, advanced);
      expect(html).toContain('data-testid="simple-book-form"');
      expect(html).not.toContain('href="/themes');
      expect(html).not.toContain("All options");
    }
    const adminChild = await createChild(admin.id, kid);
    if (!adminChild.ok) throw new Error("child");
    session.user = admin;
    expect(await newBook(adminChild.id)).not.toContain('href="/themes');
    expect(await newBook(adminChild.id, "1")).toContain('href="/themes/new"');
  });
});

describe("a copy of a theme", () => {
  const kept = ["ageRange", "pitch", "setting", "supportingCast", "storyBeats", "powerIdeas", "artDirection", "contentRules", "genre", "starters", "familyParts", "forNewborns", "newbornGrows", "familyDog", "needsGrownUp", "carRide", "forPets", "forGrandparents", "journey", "maxCast"] as const;

  it("keeps the story and drops its place in the parents' list, for every built-in theme", async () => {
    const builtIns = (await listThemesForUser(admin.id)).filter((t) => t.isBuiltIn);
    expect(builtIns.some((t) => t.config.houseOrder && t.config.forPets && t.config.journey)).toBe(true);
    expect(builtIns.some((t) => t.config.forGrandparents && t.config.maxCast)).toBe(true);
    expect(builtIns.some((t) => t.config.forNewborns)).toBe(true);
    expect(builtIns.some((t) => t.config.newbornGrows)).toBe(true);
    expect(builtIns.some((t) => t.config.hidden)).toBe(true);
    for (const source of builtIns) {
      const dup = await duplicateTheme(admin.id, source.id);
      if (!dup.ok) throw new Error(dup.message);
      const copy = (await getOwnTheme(admin.id, dup.themeId))!;
      // All but approved words, which belong to their own story: a copy is written from its idea.
      const story = { ...source.config, starters: source.config.starters?.map(({ words: _words, ...s }) => s) };
      for (const k of kept) expect(copy.config[k], `${source.slug} ${k}`).toEqual(story[k]);
      expect(copy.config.houseOrder, source.slug).toBeUndefined();
      expect(copy.config.hidden, source.slug).toBeUndefined();
      expect(copy.config.licensed).toBe(false);
      expect(copy.config.id).toBe(copy.slug);
      expect(copy.config.id).not.toBe(source.slug);
      expect(copy.config.name).toBe(`${source.config.name} (my version)`);
    }
  });

  it("never joins the parents' story list, for any kind of star, and shows only once on the new book page", async () => {
    const builtIns = loadBuiltInThemeFiles();
    for (const t of (await listThemesForUser(admin.id)).filter((x) => x.isBuiltIn && x.config.houseOrder)) {
      const dup = await duplicateTheme(admin.id, t.id);
      if (!dup.ok) throw new Error(dup.message);
    }
    const listed = await listThemesForUser(admin.id);
    expect(listed.filter((t) => !t.isBuiltIn).length).toBeGreaterThanOrEqual(15);
    for (const hero of [{}, { newborn: true }, { pet: true }, { grandparent: true }]) {
      const stories = houseStories(listed, hero);
      expect(stories.every((s) => s.theme.isBuiltIn), JSON.stringify(hero)).toBe(true);
      expect(stories.map((s) => `${s.theme.slug}:${s.starter.id}`)).toEqual(houseStories(builtIns, hero).map((s) => `${s.theme.id}:${s.starter.id}`));
    }
    // The admin's own story list: one card per story.
    const child = await createChild(admin.id, kid);
    if (!child.ok) throw new Error("child");
    session.user = admin;
    const html = await newBook(child.id);
    const cards = [...html.matchAll(/data-testid="story-([a-z0-9-]+)"/g)].map((m) => m[1]);
    expect(cards.length).toBeGreaterThanOrEqual(9);
    expect(new Set(cards).size).toBe(cards.length);
    expect(cards).toEqual(houseStories(builtIns).map((s) => s.starter.id));
    // In All options the copies are there to pick.
    const all = await newBook(child.id, "1");
    expect(all).toContain('data-testid="theme-wishing-garden-copy"');
  });

  it("a copy saved before copies dropped houseOrder is ignored by the parents' list too", async () => {
    // As duplicateTheme used to make it: the base story's whole config, its houseOrder included.
    const garden = loadBuiltInThemeFiles().find((t) => t.id === "wishing-garden")!;
    const hens = loadBuiltInThemeFiles().find((t) => t.id === "cottage-hens")!;
    for (const [owner, source] of [[parent, garden], [admin, hens]] as const) {
      const slug = `${source.id}-copy`;
      await db.theme.create({ data: { slug, name: `${source.name} (my version)`, config: { ...source, id: slug, name: `${source.name} (my version)`, houseOrder: 1 } as unknown as Prisma.InputJsonValue, ownerId: owner.id, isBuiltIn: false } });
      const listed = await listThemesForUser(owner.id);
      expect(listed.find((t) => t.slug === slug)?.config.houseOrder).toBe(1);
      expect(houseStories(listed).filter((s) => s.starter.id === source.starters![0].id)).toHaveLength(1);
      expect(houseStories(listed).every((s) => s.theme.isBuiltIn)).toBe(true);
      const child = await createChild(owner.id, kid);
      if (!child.ok) throw new Error("child");
      session.user = owner;
      const cards = [...(await newBook(child.id)).matchAll(/data-testid="story-([a-z0-9-]+)"/g)].map((m) => m[1]);
      expect(cards.filter((id) => id === source.starters![0].id)).toHaveLength(1);
      expect(cards[0]).toBe("one-treasure");
    }
  });

  it("saving a copy in the editor keeps its story ideas and rules, and never brings back houseOrder or hidden", async () => {
    session.user = admin;
    const pets = (await listThemesForUser(admin.id)).find((t) => t.config.forPets)!;
    const dup = await duplicateTheme(admin.id, pets.id);
    if (!dup.ok) throw new Error(dup.message);
    const copy = (await getOwnTheme(admin.id, dup.themeId))!;
    // This form has no story sections, and none has boxes for the story's rules: they all stay.
    expect(await saveThemeAction(null, editorForm(copy.id, copy.config, { name: "Long way round" }))).toMatchObject({ ok: true });
    const saved = (await getOwnTheme(admin.id, copy.id))!;
    expect(saved.config.name).toBe("Long way round");
    for (const k of ["starters", "familyParts", "forPets", "journey"] as const) expect(saved.config[k], k).toEqual(pets.config[k]);
    // Even a save that asks for them can't put the theme in the parents' list.
    expect(await saveCustomTheme(admin.id, copy.id, { ...saved.config, houseOrder: 1, hidden: true })).toMatchObject({ ok: true });
    const again = (await getOwnTheme(admin.id, copy.id))!;
    expect(again.config.houseOrder).toBeUndefined();
    expect(again.config.hidden).toBeUndefined();
    expect(houseStories(await listThemesForUser(admin.id), { pet: true }).every((s) => s.theme.isBuiltIn)).toBe(true);
  });

  it("opened in the editor and saved untouched, loses nothing and gains nothing, for every built-in theme", async () => {
    session.user = admin;
    // The free word list as it runs on the live site (the offline one also refuses words Claude would allow).
    resetProviders({ moderation: new MockModerationProvider({ firstPassOnly: true }) });
    const listed = await listThemesForUser(admin.id);
    // The one that showed the bug: more characters and colors than the four boxes the editor had.
    const pond = listed.find((t) => t.slug === "pinecone-pond")!.config;
    expect([pond.supportingCast.length, pond.artDirection.palette.length]).toEqual([6, 5]);
    for (const source of listed) {
      const dup = await duplicateTheme(admin.id, source.id);
      if (!dup.ok) throw new Error(dup.message);
      const before = (await getOwnTheme(admin.id, dup.themeId))!.config;
      expect(await saveThemeAction(null, shownForm(await pages.edit(dup.themeId))), source.slug).toMatchObject({ ok: true });
      expect((await getOwnTheme(admin.id, dup.themeId))!.config, source.slug).toEqual(before);
    }
  });

  it("with only two colors shows two color boxes, and a color added but never picked is not saved", async () => {
    session.user = admin;
    const dup = await duplicateTheme(admin.id, (await listThemesForUser(admin.id)).find((t) => t.slug === "pinecone-pond")!.id);
    if (!dup.ok) throw new Error(dup.message);
    const copy = (await getOwnTheme(admin.id, dup.themeId))!;
    const two = { ...copy.config, artDirection: { ...copy.config.artDirection, palette: ["#112233", "#445566"] } };
    expect(await saveCustomTheme(admin.id, copy.id, two)).toMatchObject({ ok: true });
    const html = await pages.edit(copy.id);
    expect(html.match(/type="color"/g)).toHaveLength(2);
    // Two is the fewest a theme may have, so neither can be removed.
    expect(html).not.toContain("Remove palette color");
    const fd = shownForm(html);
    fd.set("palette2", "#445566");
    expect(await saveThemeAction(null, fd)).toMatchObject({ ok: true });
    expect((await getOwnTheme(admin.id, copy.id))!.config.artDirection.palette).toEqual(["#112233", "#445566"]);
  });

  it("saving a copy of the pet story or the grandparent story says it can't be used for a book yet, and that is true", async () => {
    session.user = admin;
    const child = await createChild(admin.id, kid);
    if (!child.ok) throw new Error("child");
    const builtIns = await listThemesForUser(admin.id);
    const cases = [
      { slug: "hearthlight", flag: "forPets", message: THEME_SAVED_FOR_PETS, refused: "That story is made for a pet to star in. Please pick another story for Lu." },
      { slug: "kettle-lane", flag: "forGrandparents", message: THEME_SAVED_FOR_GRANDPARENTS, refused: "That story is made for grandparents to star in. Please pick another story for Lu." },
    ] as const;
    // Both are offered to duplicate on Themes.
    const list = await pages.list();
    for (const c of cases) {
      const source = builtIns.find((t) => t.isBuiltIn && t.slug === c.slug)!;
      expect(source.config[c.flag], c.slug).toBe(true);
      expect(list, c.slug).toContain(`value="${source.id}"`);
      const dup = await duplicateTheme(admin.id, source.id);
      if (!dup.ok) throw new Error(dup.message);
      const copy = (await getOwnTheme(admin.id, dup.themeId))!;
      expect(copy.config[c.flag], c.slug).toBe(true);
      expect(await saveThemeAction(null, editorForm(copy.id, copy.config))).toMatchObject({ ok: true, message: c.message });
      // A child can't star in it (the service holds admins to this too), and a pet or grandparent
      // only gets the parents' story list, which skips custom themes.
      const book = await createAndStartBook(admin.id, { childId: child.id, themeId: copy.id, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
      expect(book).toMatchObject({ ok: false, message: c.refused });
      expect(houseStories(await listThemesForUser(admin.id), { pet: c.flag === "forPets", grandparent: c.flag === "forGrandparents" }).every((s) => s.theme.isBuiltIn), c.slug).toBe(true);
    }
    // An ordinary copy still says where it can be picked.
    const garden = builtIns.find((t) => t.slug === "wishing-garden")!;
    const dup = await duplicateTheme(admin.id, garden.id);
    if (!dup.ok) throw new Error(dup.message);
    const copy = (await getOwnTheme(admin.id, dup.themeId))!;
    expect(await saveThemeAction(null, editorForm(copy.id, copy.config))).toEqual({ ok: true, message: THEME_SAVED, filledFrom: expect.any(String) });
  });

  it("a copy of a hidden theme shows in the admin's own list on Themes", async () => {
    const hidden = (await listThemesForUser(admin.id)).find((t) => t.config.hidden)!;
    const dup = await duplicateTheme(admin.id, hidden.id);
    if (!dup.ok) throw new Error(dup.message);
    session.user = admin;
    const html = await pages.list();
    expect(html).toContain(`href="/themes/${dup.themeId}"`);
    // The hidden built-in itself isn't offered.
    expect(html).not.toContain(`value="${hidden.id}"`);
  });
});

describe("the story sections of the editor", () => {
  /** Telling the Moon with its approved plan, saved as one of the admin's own themes. */
  const planned = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync("workshop/story-maker/phase-1/telling-the-moon-planned.json", "utf8")));
  const store = async (config: ThemeConfig) => (await db.theme.create({ data: { slug: config.id, name: config.name, config: config as unknown as Prisma.InputJsonValue, ownerId: admin.id, isBuiltIn: false } })).id;
  const saved = async (id: string) => (await getOwnTheme(admin.id, id))!.config;
  const copyOf = async (slug: string) => {
    const dup = await duplicateTheme(admin.id, (await listThemesForUser(admin.id)).find((t) => t.slug === slug)!.id);
    if (!dup.ok) throw new Error(dup.message);
    return dup.themeId;
  };
  const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  beforeEach(() => {
    session.user = admin;
    resetProviders({ moderation: new MockModerationProvider({ firstPassOnly: true }) });
  });

  it("show for a theme with exactly one story, and for no other", async () => {
    const one = await pages.edit(await store(planned));
    for (const id of ["story-section", "family-parts-section", "page-plan-section"]) expect(one).toContain(`data-testid="${id}"`);
    expect(text(one)).toContain('Say "the child" and "a grown-up" here. In the samples write {child} and {grownup}.');
    expectHouseRules(one);
    const drafted = await draftCustomTheme(admin.id, { description: DESCRIPTION });
    if (!drafted.ok) throw new Error(drafted.message);
    for (const id of [drafted.themeId, await copyOf("ocean-deep")]) {
      const html = await pages.edit(id);
      expect(html).toContain('data-testid="theme-editor"');
      for (const absent of ["storySections", "storyTitle", "part_grownUp", "planPages", "things-to-know", "make-test-book"]) expect(html, absent).not.toContain(absent);
      expectHouseRules(html);
    }
  });

  it("offer the two house voices, and the story's own when it is told in another", async () => {
    const voices = async (voice: string | undefined) => {
      const html = await pages.edit(await store({ ...planned, id: `voice-${voice ?? "none"}`, starters: [{ ...planned.starters![0], voice: voice as "classic" }] }));
      const select = /<select[^>]* name="storyVoice"[\s\S]*?<\/select>/.exec(html)![0];
      return [...select.matchAll(/<option([^>]*)>/g)].map((m) => `${/value="([^"]*)"/.exec(m[1])![1]}${/selected/.test(m[1]) ? "*" : ""}`);
    };
    expect(await voices("big-hearted")).toEqual(["quiet-wisdom", "big-hearted*"]);
    expect(await voices("classic")).toEqual(["quiet-wisdom", "big-hearted", "classic*"]);
    expect(await voices(undefined)).toEqual(["*", "quiet-wisdom", "big-hearted"]);
  });

  it("show the other grandparent's part only where there is one", async () => {
    expect(await pages.edit(await copyOf("kettle-lane"))).toContain('name="part_partner"');
    expect(await pages.edit(await copyOf("telling-the-moon"))).not.toContain('name="part_partner"');
  });

  it("saved untouched lose nothing from a story with a plan, or from one whose optional boxes are all empty", async () => {
    const { id, title, idea } = planned.starters![0];
    const bare: ThemeConfig = { ...planned, id: "bare", starters: [{ id, title, idea }], familyParts: undefined };
    // A sample that runs over two lines keeps its line break, as it was typed.
    const twoLines: ThemeConfig = { ...planned, id: "two-lines", starters: [{ ...planned.starters![0], plan: { ...planned.starters![0].plan!, samples: [{ page: 2, text: "The puddle was enormous.\n\n{child} jumped in twice." }] } }] };
    for (const config of [planned, bare, twoLines]) {
      const themeId = await store(ThemeConfigSchema.parse(config));
      const before = await saved(themeId);
      expect(await saveThemeAction(null, shownForm(await pages.edit(themeId))), config.id).toMatchObject({ ok: true });
      expect(await saved(themeId), config.id).toEqual(before);
    }
  });

  it("save what is typed in them, with pasted numbers taken off the plan and the title cleaned as a heading", async () => {
    const themeId = await copyOf("telling-the-moon");
    const before = await saved(themeId);
    const fd = shownForm(await pages.edit(themeId));
    const boxes: Record<string, string> = {
      storyTitle: "the moon, again",
      storySummary: "Every night your child waves at the moon. One night the moon waves first.",
      storyTrait: "Wonder",
      storyWhimsy: "4",
      storyVoice: "quiet-wisdom",
      storyIdea: "The child waves at the moon every night.\r\nOne night it waves back.",
      storyOpeningPages: "",
      part_grownUp: "Holds the curtain open and says very little.",
      part_olderChild: "",
      planPages: Array.from({ length: 20 }, (_, i) => `Page ${i + 1}: The child does thing ${i + 1}.`).join("\r\n"),
      sample1page: "20",
      sample1text: "{Child} waved at {grown-up}.",
      planNotes: "The moon never talks.\r\n\r\nKeep word for word: \"Good night.\"",
    };
    for (const [k, v] of Object.entries(boxes)) fd.set(k, v);
    expect(await saveThemeAction(null, fd)).toMatchObject({ ok: true });
    const { olderChild, ...parts } = before.familyParts!;
    expect(olderChild).toBeTruthy();
    expect(await saved(themeId)).toEqual({
      ...before,
      familyParts: { ...parts, grownUp: boxes.part_grownUp },
      starters: [
        {
          id: before.starters![0].id,
          title: "The moon again",
          summary: boxes.storySummary,
          trait: "Wonder",
          whimsy: 4,
          voice: "quiet-wisdom",
          idea: "The child waves at the moon every night.\nOne night it waves back.",
          plan: {
            pages: Array.from({ length: 20 }, (_, i) => `The child does thing ${i + 1}.`),
            // The row typed in, among the story's own samples, which stay.
            samples: [before.starters![0].plan!.samples[0], { page: 20, text: "{child} waved at {grownup}." }, before.starters![0].plan!.samples[2]],
            notes: ["The moon never talks.", 'Keep word for word: "Good night."'],
          },
        },
      ],
    });
  });

  it("refuse a plan with a line missing on its own box, and save nothing", async () => {
    const themeId = await store(planned);
    const before = await saved(themeId);
    const fd = shownForm(await pages.edit(themeId));
    fd.set("planPages", String(fd.get("planPages")).split("\r\n").slice(0, 19).join("\r\n"));
    fd.set("storyTitle", "Another title");
    expect(await saveThemeAction(null, fd)).toEqual({
      message: "Page plan: it has 19 lines and needs 20, one for each page. Nothing was saved yet.",
      errors: { "starters.0.plan.pages": "This has 19 lines and needs 20, one for each page." },
    });
    expect(await saved(themeId)).toEqual(before);
    // Words for a sample with no page number are never dropped quietly; a row with only a number is no sample.
    const sample = shownForm(await pages.edit(themeId));
    sample.set("sample0page", "");
    expect((await saveThemeAction(null, sample)).errors).toEqual({ "starters.0.plan.samples.0.page": "This needs its page number, from 1 to 20." });
    sample.set("sample0text", " ");
    sample.set("sample1text", "");
    expect(await saveThemeAction(null, sample)).toMatchObject({ ok: true });
    expect((await saved(themeId)).starters![0].plan!.samples.map((x) => x.page)).toEqual([20]);
  });

  it("say what is wrong on the row it was typed in, however many empty rows stand above it", async () => {
    const themeId = await store(planned);
    const fd = shownForm(await pages.edit(themeId));
    for (const box of ["sample0page", "sample0text", "sample1page", "sample1text"]) fd.set(box, "");
    fd.set("sample2page", "");
    fd.set("sample2text", "The moon was round.");
    fd.set("cast0name", "Pip");
    fd.set("cast0role", "friend");
    fd.set("cast0look", "a red scarf");
    fd.set("cast4name", "Moss");
    fd.set("cast4role", "gardener");
    expect(await saveThemeAction(null, fd)).toEqual({
      message: "Sample pages: it needs its page number, from 1 to 20. 1 more box is outlined too. Nothing was saved yet.",
      errors: { "starters.0.plan.samples.2.page": "This needs its page number, from 1 to 20.", "supportingCast.4.look": "Moss's look can't be empty." },
    });
  });

  it("left open while the theme changed never undo it: the save is refused, and what was typed is still in its boxes", async () => {
    const themeId = await store(planned);
    const first = shownForm(await pages.edit(themeId));
    const second = shownForm(await pages.edit(themeId));
    // Page 9 changes in one window, as a round of changes saved from the outline does.
    second.set("planPages", String(second.get("planPages")).replace(/^9\. .*$/m, "9. The kitchen window has a very polite goat in it."));
    expect(await saveThemeAction(null, second)).toMatchObject({ ok: true });
    const now = await saved(themeId);
    expect(now.starters![0].plan!.pages[8]).toBe("The kitchen window has a very polite goat in it.");
    checks.mockClear();
    first.set("pitch", "The child waves at the moon, and one night it waves back.");
    expect(await saveThemeAction(null, first)).toEqual({ message: THEME_CHANGED, changed: true });
    expect(checks).not.toHaveBeenCalled();
    expect(await saved(themeId)).toEqual(now);
    // A page from before the form said which theme it holds can't tell, so it is held to the same.
    first.delete("filledFrom");
    expect(await saveThemeAction(null, first)).toMatchObject({ changed: true });
    // Opened again, the same words are saved.
    const again = shownForm(await pages.edit(themeId));
    again.set("pitch", String(first.get("pitch")));
    const res = await saveThemeAction(null, again);
    expect(res).toMatchObject({ ok: true });
    // And the page goes on from what it saved.
    again.set("filledFrom", res.filledFrom!);
    again.set("genre", "bedtime");
    expect(await saveThemeAction(null, again)).toMatchObject({ ok: true });
    expect(await saved(themeId)).toEqual({ ...now, pitch: first.get("pitch"), genre: "bedtime" });
  });

  it("can't erase anything from a form that doesn't say it shows them", async () => {
    const themeId = await store(planned);
    const before = await saved(themeId);
    // Boxes left empty (as a form without them reads), with no word on which sections were shown.
    const empty = { storyTitle: "", storyIdea: "", storySummary: "", part_grownUp: "", planPages: "", sample0text: "", planNotes: "" };
    expect(await saveThemeAction(null, editorForm(themeId, planned, empty))).toMatchObject({ ok: true });
    expect(await saved(themeId)).toEqual(before);
    // One section named: only that one is read. A family part with no box stays too.
    expect(await saveThemeAction(null, editorForm(themeId, planned, { ...empty, storySections: "familyParts" }))).toMatchObject({ ok: true });
    const { grownUp, ...parts } = planned.familyParts!;
    expect(grownUp).toBeTruthy();
    expect(await saved(themeId)).toEqual({ ...before, familyParts: parts });
  });

  it("say what the story would still need, next to the built-in ones, and never block a save", async () => {
    const themeId = await copyOf("telling-the-moon");
    const html = await pages.edit(themeId);
    const notes = text(/data-testid="things-to-know"[\s\S]*?<\/section>/.exec(html)![0]);
    expect(notes).toContain("Gratitude is already used by Telling the Moon.");
    expect(notes).toContain("Another story is already called Telling the Moon.");
    expectHouseRules(html);
    // A story that keeps every rule has no list.
    const { starters: [s] = [], ...rest } = planned;
    const own: ThemeConfig = { ...rest, id: "waving", name: "Window Seat", starters: [{ ...s, id: "waving", title: "Waving at the Moon", trait: "Wonder" }] };
    const ownId = await store(own);
    expect(await pages.edit(ownId)).not.toContain("things-to-know");
    // One that breaks two of them is told so, and saves all the same.
    const fd = shownForm(await pages.edit(ownId));
    fd.set("storySummary", "");
    fd.set("storyIdea", "The child and Grandma wave at the moon every night until it waves back.");
    expect(await saveThemeAction(null, fd)).toMatchObject({ ok: true });
    const told = text(/data-testid="things-to-know"[\s\S]*?<\/section>/.exec(await pages.edit(ownId))![0]);
    expect(told).toContain("There is no summary for the story card.");
    expect(told).toContain('"Grandma" names a family member');
    expect(told).toContain("None of it stops you from saving or making a test book.");
  });

  it("have what comes next above them, so nobody scrolls past every box for it, and Duplicate and Delete below", async () => {
    const themeId = await store(planned);
    const at = (html: string, what: string) => {
      expect(html.split(what), what).toHaveLength(2);
      return html.indexOf(what);
    };
    const html = await pages.edit(themeId);
    const order = ["<h1", 'data-testid="make-test-book"', 'data-testid="ready-for-parents"', 'data-testid="theme-editor"', 'data-testid="save-theme"', ">Duplicate<", ">Delete theme<"].map((what) => at(html, what));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text(/<div[^>]*data-testid="next-steps"[\s\S]*?<\/p>/.exec(html)![0])).toContain("A test book uses the story as you last saved it.");
    // A story made in the story maker has both, and just saved, the note itself leads on.
    await db.storyProject.create({ data: { userId: admin.id, idea: "A moon that waves", voice: "big-hearted", feel: "cozy", themeId } });
    const made = await pages.edit(themeId, { saved: "1" });
    expect(at(made, 'data-testid="ask-for-changes"')).toBeLessThan(at(made, 'data-testid="theme-editor"'));
    expect(text(/<div[^>]*data-testid="next-steps"[\s\S]*?<\/p>/.exec(made)![0])).toContain("Make test book Ask for changes Both use the story as you last saved it.");
    const note = /<p class="ss-note ss-note--success"[\s\S]*?<\/p>/.exec(made)![0];
    expect(note).toMatch(new RegExp(`<a class="[^"]*min-h-11[^"]*"[^>]* href="/books/new\\?story=${themeId}">Make a test book</a>`));
    expect(at(made, note)).toBeLessThan(at(made, 'data-testid="next-steps"'));
    expectHouseRules(made);
    // A story that can't be tested has no such link, and a theme with no story has nothing to go on to.
    expect(text(/<p class="ss-note ss-note--success"[\s\S]*?<\/p>/.exec(await pages.edit(await copyOf("kettle-lane"), { saved: "1" }))![0]).trim()).toBe("Story saved.");
    expect(await pages.edit(await copyOf("ocean-deep"))).not.toContain("next-steps");
  });

  it("lead to a test book for a story a child stars in, and not for a newborn, a pet or a grandparent", async () => {
    for (const slug of ["telling-the-moon", "best-seat-in-the-house"]) {
      const id = await copyOf(slug);
      const html = await pages.edit(id);
      const link = /<a [^>]*data-testid="make-test-book"[^>]*>[^<]*<\/a>/.exec(html)?.[0] ?? "";
      expect(link, slug).toContain(`href="/books/new?story=${id}"`);
      expect(link, slug).toContain("ss-btn--secondary");
      expect(link, slug).toContain(">Make test book<");
      expectHouseRules(html);
    }
    for (const slug of ["welcome-little-one", "hearthlight", "kettle-lane", "space-explorer"]) expect(await pages.edit(await copyOf(slug)), slug).not.toContain("make-test-book");
  });
});
