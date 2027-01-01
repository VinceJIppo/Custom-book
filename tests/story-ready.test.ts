import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Prisma, User } from "@prisma/client";

// The pages and actions read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// With a harness set, a component's hooks run in a small stand-in for React (tests/hookHarness.ts), so its
// button can be clicked without a browser. Without one they are React's own.
const harness = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./hookHarness").makeHookHarness> }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const pick = <K extends "useState" | "useRef">(name: K) => ((...args: unknown[]) => ((harness.current?.hooks ?? real)[name] as (...a: unknown[]) => unknown)(...args)) as unknown as (typeof real)[K];
  // In the harness the browser's side of useReady is shown: the page's code is running.
  const useSyncExternalStore = ((subscribe, now, atFirst) => (harness.current ? now() : real.useSyncExternalStore(subscribe, now, atFirst))) as typeof real.useSyncExternalStore;
  return { ...real, useState: pick("useState"), useRef: pick("useRef"), useSyncExternalStore };
});

import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { duplicateTheme, getOwnTheme } from "@/lib/customThemes";
import { storyProblems } from "@/lib/schemas/storyRules";
import { houseStories, ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { outlineHref } from "@/lib/storyEdit";
import { finishedStory } from "@/lib/storyFile";
import { listThemesForUser, loadBuiltInThemeFiles, syncBuiltInThemes } from "@/lib/themes";
import { BUILT_IN_THEME_FILES } from "@/themes";
import { CopyBox } from "@/components/CopyBox";
import EditTheme from "@/app/themes/[id]/page";
import { saveThemeAction } from "@/app/actions";
import { makeHookHarness } from "./hookHarness";
import { makeUser, resetDb } from "./helpers";

const OUTLINE = "workshop/story-maker/phase-1/telling-the-moon-planned.json";
const files = loadBuiltInThemeFiles();
const parentsPick = files.filter((t) => t.houseOrder !== undefined && !t.hidden);
/** Telling the Moon with its approved page plan: it shares its title and trait with the story it came from. */
const planned = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync(OUTLINE, "utf8")));
const withStory = (config: ThemeConfig, patch: object): ThemeConfig => ({ ...config, starters: [{ ...config.starters![0], ...patch }] });
/** The same outline as a story of its own, with nothing left on its list. */
const ready: ThemeConfig = { ...withStory(planned, { id: "window", title: "The Waving Window", trait: "Attention" }), id: "window", name: "The Waving Window" };
const finish = (config: ThemeConfig) => finishedStory(config, files)!;
/** The same value with its fields in another order, as the live database gives a stored theme back. */
function shuffled<T>(v: T): T {
  if (Array.isArray(v)) return v.map(shuffled) as T;
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).map(([k, x]) => [k, shuffled(x)])) as T;
}
/** The built-in themes as the app loads them, with this file beside them as it is once it has passed the gate: shown, at a place in the list. */
const loadedWith = (story: { path: string; text: string }, houseOrder: number) => loadBuiltInThemeFiles({ ...BUILT_IN_THEME_FILES, [story.path.replace("themes/", "")]: { ...JSON.parse(story.text), hidden: undefined, houseOrder } });

describe("the finished story file", () => {
  it("is laid out like the files in themes/, whatever order the database gave the fields back in", () => {
    // Two older files have an order of their own, and so do approved words (no story made here has any): the
    // same fields and words, checked without their order.
    const own = ["wishing-garden", "kettle-lane", "littlest-hat"];
    for (const t of parentsPick) {
      const story = finish(shuffled(t));
      const id = /^themes\/([a-z0-9-]+)\.json$/.exec(story.path)![1];
      const raw = JSON.parse(fs.readFileSync(`themes/${t.id}.json`, "utf8"));
      const renamed = { ...raw, id, starters: raw.starters.map((s: object) => ({ ...s, id })) };
      delete renamed.houseOrder;
      // Hidden, right after the story and its pictures.
      const expected = Object.fromEntries(Object.entries(renamed).flatMap((e) => (e[0] === ("fixedPictures" in renamed ? "fixedPictures" : "starters") ? [e, ["hidden", true]] : [e])));
      if (own.includes(t.id)) expect(JSON.parse(story.text), t.id).toEqual(expected);
      else expect(story.text, t.id).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    }
  });

  it("gives the approved outline back word for word, apart from what it shares with the story it came from", () => {
    const story = finish(shuffled(planned));
    expect(story.path).toBe("themes/telling-the-moon-2.json");
    expect(story.text).toBe(`${fs.readFileSync(OUTLINE, "utf8").trimEnd().replaceAll('"id": "telling-the-moon-planned"', '"id": "telling-the-moon-2"').replace(/\n  \],\n(?=  "licensed")/, '\n  ],\n  "hidden": true,\n')}\n`);
    expect(ThemeConfigSchema.parse(JSON.parse(story.text))).toEqual(withStory({ ...planned, id: "telling-the-moon-2", hidden: true }, { id: "telling-the-moon-2" }));
    // Its title and its trait are all it shares.
    expect(story.left).toEqual(["Gratitude is already used by Telling the Moon.", "Another story is already called Telling the Moon."]);
    expect(story.settled).toEqual([]);
  });

  it("of a story with nothing left keeps every rule beside the built-in ones, and joins the parents' list only with a place in it", async () => {
    const mock = new MockStoryProvider();
    const about = { idea: "A tiny door in the garden", feel: "cozy" as const, used: { titles: [], traits: [], characters: [] } };
    const stories = [ready];
    for (const voice of ["quiet-wisdom", "big-hearted"] as const) {
      for (const card of (await mock.suggestStories({ ...about, voice, note: null, shown: [] })).value.cards) stories.push((await mock.planStory({ ...about, voice, card })).value.theme);
    }
    expect(stories).toHaveLength(7);
    for (const saved of stories) {
      const story = finish(saved);
      const title = saved.starters![0].title;
      expect(story.left, title).toEqual([]);
      const config = ThemeConfigSchema.parse(JSON.parse(story.text));
      // The app's own loader takes the file: its name is its id, and it is not licensed.
      const all = loadedWith(story, 13);
      expect(all, title).toHaveLength(files.length + 1);
      const listed = all.filter((t) => !t.hidden);
      // As tests/base-stories.test.ts asks: no story breaks a rule, the new one and the old ones.
      for (const t of listed) expect(storyProblems(t, listed), `${title}: ${t.id}`).toEqual([]);
      expect(houseStories(all).map((s) => s.starter.title)).toContain(title);
      // The file itself is hidden, and says nothing about a place in the parents' list.
      expect([config.hidden, config.houseOrder]).toEqual([true, undefined]);
      expect(houseStories([...files, { ...config, houseOrder: 13 }]).map((s) => s.starter.title)).not.toContain(title);
      expect(houseStories([...files, config]).map((s) => s.starter.title)).not.toContain(title);
    }
  });

  it("has a short name from the title that no built-in theme or story has, and uses it for both", () => {
    const named = (title: string) => {
      const story = finish(withStory(ready, { title }));
      const config = ThemeConfigSchema.parse(JSON.parse(story.text));
      expect(story.path).toBe(`themes/${config.id}.json`);
      expect(config.starters![0].id).toBe(config.id);
      return config.id;
    };
    expect(named("Émile's Very Own Moon")).toBe("emiles-very-own-moon");
    // A hidden theme's name is taken too, and so is a story's inside another theme.
    expect(files.find((t) => t.id === "ocean-deep")!.hidden).toBe(true);
    expect(named("Ocean Deep")).toBe("ocean-deep-2");
    expect(files.some((t) => t.id === "snow-house")).toBe(false);
    expect(named("Snow House")).toBe("snow-house-2");
    expect(named("月の夜")).toBe("story");
    expect(named("A".repeat(60)).length).toBeLessThanOrEqual(60);
    // Taken twice: the next number.
    const second = { ...files[0], id: "ocean-deep-2" };
    expect(finishedStory(withStory(ready, { title: "Ocean Deep" }), [...files, second])!.path).toBe("themes/ocean-deep-3.json");
  });

  it("leaves out what the app decides, and keeps everything else, a field it doesn't know included", () => {
    const saved = { ...ready, hidden: false, houseOrder: 3, licensed: true, journey: true, maxCast: 5, somethingNew: "kept" } as ThemeConfig;
    const file = JSON.parse(finish(saved).text);
    expect(file).toEqual({ ...ready, id: "the-waving-window", starters: [{ ...ready.starters![0], id: "the-waving-window" }], hidden: true, licensed: false, journey: true, maxCast: 5, somethingNew: "kept" });
    // The saved story itself is not touched.
    expect(saved).toMatchObject({ id: "window", hidden: false, houseOrder: 3, licensed: true });
  });

  it("is only for a theme with exactly one story", () => {
    expect(finishedStory({ ...ready, starters: undefined }, files)).toBeNull();
    expect(finishedStory({ ...ready, starters: [] }, files)).toBeNull();
    expect(finishedStory({ ...ready, starters: [ready.starters![0], { ...ready.starters![0], id: "two" }] }, files)).toBeNull();
  });
});

describe("what is left before parents can pick a story", () => {
  const giant = files.find((t) => t.id === "giant-who-flipped-the-board")!;
  const copy: ThemeConfig = { ...giant, id: "giant-copy", name: "Giant copy" };

  it("lists a copy's shared title, trait and characters, and never its short name, which has no box", () => {
    const { left, settled, text } = finish(copy);
    const { title, trait } = giant.starters![0];
    expect(left).toEqual(expect.arrayContaining([`${trait} is already used by ${title}.`, `Another story is already called ${title}.`, ...giant.supportingCast.map((c) => `${giant.name} already has a character called ${c.name}.`)]));
    expect(left.join(" ")).not.toContain("short name");
    expect(settled).toEqual([`${giant.name} already uses this story's short name (${giant.starters![0].id}).`]);
    // Nothing the rules say is lost, and what is settled really is, in the file.
    expect([...left, ...settled].sort()).toEqual([...new Set(storyProblems(copy, parentsPick))].sort());
    expect(storyProblems(ThemeConfigSchema.parse(JSON.parse(text)), parentsPick)).toEqual(left);
  });

  it("says each thing once, and doesn't compare with stories parents can't pick", () => {
    const twice = { ...ready, contentRules: ["Mama waits.", "Mama waits."] };
    expect(finish(twice).left).toHaveLength(1);
    const hidden = { ...ready, id: "hidden-twin", hidden: true, houseOrder: undefined };
    expect(finishedStory(ready, [...files, hidden])!.left).toEqual([]);
    expect(finishedStory(ready, [...files, { ...hidden, hidden: undefined, houseOrder: 13 }])!.left).not.toEqual([]);
  });
});

describe("the story's page (/themes/<id>)", () => {
  const ADMIN = "owner@storystar.test";
  let admin: User;
  beforeEach(async () => {
    process.env.ADMIN_EMAILS = ADMIN;
    resetConfigCache();
    resetProviders({ story: new MockStoryProvider(), moderation: new MockModerationProvider({ firstPassOnly: true }) });
    await resetDb();
    await syncBuiltInThemes(true);
    admin = await makeUser(ADMIN);
    session.user = admin;
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    resetProviders();
    session.user = null;
  });

  const store = async (config: ThemeConfig) => (await db.theme.create({ data: { slug: config.id, name: config.name, config: config as unknown as Prisma.InputJsonValue, ownerId: admin.id, isBuiltIn: false } })).id;
  const copyOf = async (slug: string) => {
    const dup = await duplicateTheme(admin.id, (await listThemesForUser(admin.id)).find((t) => t.slug === slug)!.id);
    if (!dup.ok) throw new Error(dup.message);
    return dup.themeId;
  };
  const open = (id: string, sp: Record<string, string> = {}) => EditTheme({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }).then(renderToStaticMarkup);
  const plain = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const words = (html: string) => plain(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  /** The Before parents see it section without the finished file in it. */
  const section = (html: string) => /<section[^>]*data-testid="ready-for-parents"[\s\S]*?(?=<details)/.exec(html)![0];
  const listIn = (html: string, testId: string) => [...(new RegExp(`data-testid="${testId}"[\\s\\S]*?</ul>`).exec(html)?.[0] ?? "").matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => plain(m[1]));
  const headings = (html: string) => [...html.matchAll(/<h([1-6])[^>]*>([^<]*)<\/h\1>/g)].map((m) => [Number(m[1]), plain(m[2])] as const);
  /** What a browser sends for the editor as it is shown (tests/themes-admin.test.ts has the same). */
  function shownForm(html: string): FormData {
    const editor = /<form[^>]*data-testid="theme-editor"[\s\S]*?<\/form>/.exec(html)![0];
    const fd = new FormData();
    for (const [tag] of editor.matchAll(/<input[^>]*>/g)) fd.set(/ name="([^"]*)"/.exec(tag)![1], plain(/ value="([^"]*)"/.exec(tag)?.[1] ?? ""));
    for (const [, name, value] of editor.matchAll(/<textarea[^>]* name="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/g)) fd.set(name, plain(value));
    for (const [, name, options] of editor.matchAll(/<select[^>]* name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) fd.set(name, /<option[^>]* value="([^"]*)"[^>]*selected/.exec(options)![1]);
    return fd;
  }
  /** House rules: no dashes, headings with a capital and no comma, and one persimmon button, Save theme. */
  function expectHouseRules(html: string) {
    expect(html).not.toMatch(/[\u2013\u2014]/);
    for (const [, h] of headings(html)) expect(h).toMatch(/^[A-Z][^,]*$/);
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*ss-btn--primary[^>]*>Save theme<\/button>/);
  }

  it("says honestly that only names and wording were checked, and that the story stays hidden until it has passed the gate", async () => {
    const html = await open(await store(ready));
    expect(words(section(html))).toBe("Before parents see it Its names and wording keep the house rules. This page checks only names and wording. How the story reads and how its pictures turn out are tested at the story gate, and the story stays hidden from parents until it has passed.");
    expect(headings(html)).toContainEqual([2, "Before parents see it"]);
    for (const absent of ["Names and wording to fix", "Fixed when it joins the app", "still something on the list"]) expect(html).not.toContain(absent);
    expectHouseRules(html);
  });

  it("lists what is left, says none of it stops a save or a test book, and keeps what no box can fix apart", async () => {
    const html = await open(await copyOf("giant-who-flipped-the-board"));
    expect(html).not.toContain('data-testid="story-ready"');
    const left = listIn(html, "things-to-know");
    expect(left).toContain("Another story is already called The Giant Who Flipped the Board.");
    expect(left.join(" ")).not.toContain("short name");
    expect(listIn(html, "settled-later")).toEqual(["Board Game Valley already uses this story's short name (giant-who-flipped-the-board)."]);
    expect(headings(section(html))).toEqual([[2, "Before parents see it"], [3, "Names and wording to fix"], [3, "Fixed when it joins the app"]]);
    expect(words(section(html))).toContain("None of it stops you from saving or making a test book.");
    expect(words(section(html))).toContain("stays hidden from parents until it has passed");
    expect(words(html)).toContain("There is still something on the list above. Fix it and save first, then copy the file.");
    expectHouseRules(html);
    // A pet's story can't be made into a test book, so nothing is said about one.
    const pets = await open(await copyOf("hearthlight"));
    expect(words(section(pets))).toContain("None of it stops you from saving.");
    expect(words(section(pets))).not.toContain("test book");
  });

  it("has nothing left to fix when only the short name is taken, because the finished file already has a new one", async () => {
    const html = await open(await store(withStory(ready, { id: "telling-the-moon" })));
    expect(html).toContain('data-testid="story-ready"');
    expect(html).not.toContain("Names and wording to fix");
    expect(listIn(html, "settled-later")).toEqual(["Telling the Moon already uses this story's short name (telling-the-moon)."]);
    expect(words(section(html))).toContain("There is nothing for you to do about this.");
    expectHouseRules(html);
  });

  it("only lists what the editor has a box for: a story that breaks every rule has nothing left after one save", async () => {
    const plan = planned.starters![0].plan!;
    const giant = files.find((t) => t.id === "giant-who-flipped-the-board")!;
    const { trait } = giant.starters![0];
    // Every line of the story names a relative, and every other rule is broken too.
    const broken: ThemeConfig = {
      ...ready,
      id: "broken",
      name: "kiddo, again",
      pitch: "Mama waits at the window.",
      setting: "Papa has a cozy window seat.",
      powerIdeas: "Grandma has a talent too.",
      storyBeats: ["the sister waits", ...ready.storyBeats.slice(1)],
      contentRules: ["the brother never climbs alone"],
      artDirection: { ...ready.artDirection, defaultStyle: "crayon" },
      supportingCast: [giant.supportingCast[0]],
      familyParts: undefined,
      starters: [
        { id: "broken", title: "the giant, again", idea: "The aunt waits for the moon to come back.", trait, voice: "classic", plan: { pages: ["Uncle waits.", ...plan.pages.slice(1)], samples: [{ page: 1, text: "Daddy waited." }], notes: ["Granny is a secret."] } },
      ],
    };
    const id = await store(ThemeConfigSchema.parse(broken));
    const before = listIn(await open(id), "things-to-know");
    const rules = [
      /^The art style is not/, /^The name needs a capital/, /^The title needs a capital/, /^There is no summary/, /^There is no make-believe/, /^The voice is not/, /^Say "your star"/,
      ...["Mama", "Papa", "Grandma", "sister", "brother", "aunt", "Uncle", "Daddy", "Granny"].map((w) => new RegExp(`^"${w}" names a family member`)),
      ...["a grown-up", "a younger child", "an older child", "a book with no grown-up"].map((w) => new RegExp(`^There is no family part for ${w}\\.$`)),
      new RegExp(`^${trait} is already used by`), /already has a character called/,
    ];
    for (const rule of rules) expect(before.filter((l) => rule.test(l)), String(rule)).toHaveLength(1);
    expect(before).toHaveLength(rules.length);

    // Fixed in the boxes the page shows, and nowhere else.
    const fd = shownForm(await open(id));
    const boxes: Record<string, string> = {
      name: "The Quiet Window",
      pitch: ready.pitch,
      setting: ready.setting,
      powerIdeas: ready.powerIdeas!,
      storyBeats: ready.storyBeats.join("\n"),
      contentRules: ready.contentRules.join("\n"),
      defaultStyle: "painted-whimsy",
      cast0name: "Mr. Thistledown",
      storyTitle: "The Quiet Window",
      storySummary: ready.starters![0].summary!,
      storyTrait: "Attention",
      storyWhimsy: "1",
      storyVoice: "quiet-wisdom",
      storyIdea: ready.starters![0].idea,
      part_grownUp: ready.familyParts!.grownUp!,
      part_youngerChild: ready.familyParts!.youngerChild!,
      part_olderChild: ready.familyParts!.olderChild!,
      part_withoutGrownUp: ready.familyParts!.withoutGrownUp!,
      planPages: plan.pages.join("\n"),
      sample0text: plan.samples[0].text,
      planNotes: plan.notes.join("\n"),
    };
    for (const [k, v] of Object.entries(boxes)) {
      expect(fd.has(k), k).toBe(true);
      fd.set(k, v);
    }
    expect(await saveThemeAction(null, fd)).toMatchObject({ ok: true });
    expect(await open(id)).toContain('data-testid="story-ready"');
    // A title another story has is the last rule, and the Title box is the way out of it.
    const same = shownForm(await open(id));
    same.set("storyTitle", giant.starters![0].title);
    expect(await saveThemeAction(null, same)).toMatchObject({ ok: true });
    expect(listIn(await open(id), "things-to-know")).toEqual([`Another story is already called ${giant.starters![0].title}.`]);
  });

  it("holds the finished file, folded away: its name, its text to copy, and where the steps are", async () => {
    const id = await store(ready);
    const html = await open(id);
    const details = /<details[^>]*data-testid="finished-file"[\s\S]*?<\/details>/.exec(html)![0];
    expect(details).not.toMatch(/^<details[^>]*\sopen/);
    expect(words(/<summary[\s\S]*?<\/summary>/.exec(details)![0])).toBe("The finished story file");
    expect(words(details)).toContain("in a file called themes/the-waving-window.json");
    const box = /<textarea([^>]*)>([\s\S]*?)<\/textarea>/.exec(details)!;
    expect(box[1]).toMatch(/readOnly/i);
    expect(plain(box[2])).toBe(finish((await getOwnTheme(admin.id, id))!.config).text);
    // Outside the editor's form, so a save never sends it.
    expect(html.indexOf("</details>")).toBeLessThan(html.indexOf('data-testid="theme-editor"'));
    // Until the page's code runs, the button waits instead of ignoring a tap. It is never the persimmon one.
    expect(details).toMatch(/<button type="button" disabled="" class="ss-btn ss-btn--secondary"[^>]*>Copy<\/button>/);
    // The section it sends the reader to is there.
    const heading = /under "([^"]+)"/.exec(words(details))![1];
    expect(fs.readFileSync("README.md", "utf8").split("\n")).toContainEqual(`## ${heading}`);
  });

  it("has no such section for a theme with no story, or with several", async () => {
    for (const id of [await store({ ...ready, id: "none", starters: undefined }), await copyOf("ocean-deep")]) {
      const html = await open(id);
      expect(html).toContain('data-testid="theme-editor"');
      for (const absent of ["ready-for-parents", "finished-file", "story-file"]) expect(html, absent).not.toContain(absent);
      expectHouseRules(html);
    }
  });

  it("leads back to the outline only when the story came from one of this admin's own", async () => {
    const id = await store(ready);
    const link = async () => /<a [^>]*data-testid="ask-for-changes"[^>]*>[^<]*<\/a>/.exec(await open(id))?.[0];
    expect(await link()).toBeUndefined();
    const project = (userId: string) => db.storyProject.create({ data: { userId, idea: "A window that waves", voice: "big-hearted", feel: "cozy", themeId: id } });
    await project((await makeUser("someone@example.com")).id);
    expect(await link()).toBeUndefined();
    const mine = await project(admin.id);
    expect(await link()).toContain(`href="/themes/stories/${mine.id}?v=0"`);
    expect(await link()).toContain('class="ss-btn ss-btn--secondary"');
    expect(await link()).toContain(">Ask for changes<");
    expectHouseRules(await open(id));
    // The version the theme was saved from, when it is known: the newest one may be a change that was turned down.
    expect(outlineHref({ projectId: "p1", version: 0 })).toBe("/themes/stories/p1?v=0");
    expect(outlineHref({ projectId: "p1", version: 3 })).toBe("/themes/stories/p1?v=3");
    expect(outlineHref({ projectId: "p1", version: null })).toBe("/themes/stories/p1");
    await db.storyProject.delete({ where: { id: mine.id } });
    expect(await link()).toBeUndefined();
  });

  it("says the story was saved when it has just come from its outline, and not otherwise", async () => {
    const id = await store(ready);
    const note = "Story saved. Make a test book to read it with a real child's name.";
    const html = await open(id, { saved: "1" });
    expect(words(/<p class="ss-note ss-note--success" role="status">[\s\S]*?<\/p>/.exec(html)![0])).toBe(note);
    // The test book it speaks of is there to make.
    expect(html).toContain(`href="/books/new?story=${id}"`);
    expectHouseRules(html);
    expect(words(await open(id))).not.toContain(note);
  });
});

describe("the Copy button (components/CopyBox.tsx)", () => {
  type El = ReactElement<{ children?: unknown; onClick?: () => Promise<void>; ref?: { current: unknown }; disabled?: boolean }>;
  const all = (node: unknown): El[] => (Array.isArray(node) ? node.flatMap(all) : node && typeof node === "object" && "props" in node ? [node as El, ...all((node as El).props.children)] : []);
  /** The box drawn once: its button and textarea, and the words under it. */
  function draw(text: string) {
    const tree = harness.current!.render(CopyBox, { text, label: "What goes in the file", testId: "story-file" });
    const find = (type: string) => all(tree).find((e) => e.type === type)!;
    const html = renderToStaticMarkup(tree as ReactElement);
    return { button: find("button").props, box: find("textarea").props, said: /<span role="status">([\s\S]*?)<\/span>(?=<\/div>)/.exec(html)![1].replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'") };
  }
  beforeEach(() => {
    harness.current = makeHookHarness();
  });
  afterEach(() => {
    harness.current = null;
    vi.unstubAllGlobals();
  });

  it("copies the whole file and says so, until the file changes", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const text = finish(ready).text;
    const first = draw(text);
    expect(first.button.disabled).toBe(false);
    expect(first.said).toBe("");
    await first.button.onClick!();
    expect(writeText.mock.calls).toEqual([[text]]);
    expect(draw(text).said).toBe("Copied. You can paste it now.");
    // Saved again since: what is on the clipboard is no longer what is in the box.
    expect(draw(`${text} `).said).toBe("");
  });

  it("never says it worked when the browser turns the copy down, and selects the text instead", async () => {
    const refused = { clipboard: { writeText: async () => Promise.reject(new Error("NotAllowedError")) } };
    // The second has no clipboard at all, as a page without https doesn't.
    for (const navigator of [refused, {}]) {
      harness.current = makeHookHarness();
      vi.stubGlobal("navigator", navigator);
      const { button, box } = draw("{}\n");
      const field = { focus: vi.fn(), select: vi.fn() };
      box.ref!.current = field;
      await button.onClick!();
      expect(field.select).toHaveBeenCalledTimes(1);
      expect(draw("{}\n").said).toBe("We couldn't copy it for you. The words are selected, so you can copy them yourself.");
    }
  });
});
