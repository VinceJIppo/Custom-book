import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { PermanentProviderError, RefusalError } from "@/lib/providers/types";
import { OUT_OF_REACH } from "@/lib/books/storyMerge";
import { getOwnTheme, saveCustomTheme } from "@/lib/customThemes";
import { drainQueue } from "@/lib/jobs/runner";
import { IDEA_MAX, MAX_TRIES, NOTE_MAX, STORY_FEEL_LABELS, STORY_FEEL_LINES, STORY_FEELS, withStandIns, type StoryVersion } from "@/lib/schemas/storyMaker";
import { HOUSE_VOICES } from "@/lib/schemas/storyRules";
import { VOICES } from "@/lib/schemas/voices";
import type { ThemeConfig } from "@/lib/schemas/theme";
import { askForChange, moreIdeas, planFromCard, saveStory, startStory, storyForTheme, storyView, STORY_WORKING, tryStoryAgain } from "@/lib/storyMaker";
import { firstOutline, readPick, seenOf, shownVersion, storyStatus, versionLabels } from "@/lib/storyPage";
import { syncBuiltInThemes } from "@/lib/themes";
import { answerWithin, TAKING_LONGER } from "@/lib/visitorWait";
import { makeUser, resetDb } from "./helpers";

// The pages and actions read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw Object.assign(new Error(`redirect ${url}`), { url });
  },
  notFound: () => {
    throw new Error("not found");
  },
}));
// The real limit, counted: each action must go through it.
vi.mock("@/lib/visitorWait", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/visitorWait")>();
  return { ...real, answerWithin: vi.fn(real.answerWithin) };
});
// What a page watches, written on the page: the watching itself has its own tests (tests/calm-polling.test.ts).
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: (p: { active: boolean; what: string; id: string }) => createElement("i", { "data-watch": `${p.what} ${p.id} ${p.active}` }) }));

import Themes from "@/app/themes/page";
import NewStory from "@/app/themes/stories/new/page";
import Story from "@/app/themes/stories/[id]/page";
import * as actions from "@/app/storyActions";
import { bringIntoView, WordsBox } from "@/components/StoryForms";

const ADMIN = "owner@storystar.test";
const SECOND = "second@storystar.test";
const IDEA = "A child finds a tiny door at the bottom of the garden, and it is locked";
const STAND_INS_LINE = "Theo and Mama stand in for the real family here. The words are written fresh for each child, so a book follows these events and not their exact words.";

let admin: User;
let second: User;
let parent: User;
let checks: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  process.env.ADMIN_EMAILS = `${ADMIN},${SECOND}`;
  resetConfigCache();
  resetProviders({ story: new MockStoryProvider(), moderation: new MockModerationProvider() });
  checks = vi.spyOn(MockModerationProvider.prototype, "check");
  vi.mocked(answerWithin).mockClear();
  await resetDb();
  await syncBuiltInThemes(true);
  admin = await makeUser(ADMIN);
  second = await makeUser(SECOND);
  parent = await makeUser("parent@example.com");
  session.user = admin;
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
  resetProviders();
  session.user = null;
});

/** What a page or action did: its answer, a redirect's address, or "not found". */
async function outcome(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return await fn();
  } catch (err) {
    return (err as { url?: string }).url ?? (err as Error).message;
  }
}
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const pageOf = (id: string, sp: { v?: string; ideas?: string } = {}) => Story({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) });
const story = async (id: string, sp?: { v?: string; ideas?: string }) => renderToStaticMarkup(await pageOf(id, sp));
const themes = async (sp: { deleted?: string } = {}) => renderToStaticMarkup(await Themes({ searchParams: Promise.resolve(sp) }));

/** The words of a piece of markup, as they are read. */
const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:])/g, "$1")
    .trim();
const has = (html: string, id: string) => html.includes(`data-testid="${id}"`);
/** The markup of one element, by its test id, with everything in it. */
function part(html: string, id: string): string {
  const from = html.search(new RegExp(`<[a-z]+ [^>]*data-testid="${id}"`));
  if (from < 0) throw new Error(`${id} is not on the page`);
  const tag = /^<([a-z]+)/.exec(html.slice(from))![1];
  let depth = 0;
  for (const m of html.slice(from).matchAll(new RegExp(`<(/?)${tag}(?=[ >])`, "g"))) {
    depth += m[1] ? -1 : 1;
    if (!depth) return html.slice(from, from + m.index);
  }
  throw new Error(`${id} never ends`);
}
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => words(m[1]));
const primary = (html: string) => [...html.matchAll(/<(a|button) [^>]*ss-btn--primary[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => words(m[2]));
const headings = (html: string) => [...html.matchAll(/<(h[1-3]|legend)[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => words(m[2]));
const hidden = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1];
const pagesShown = (html: string) => [...html.matchAll(/data-testid="page-(\d+)"/g)].map((m) => Number(m[1]));

/** House rules: no long dashes, headings with a capital and no comma, the script font nowhere, and the one persimmon button named here (or none). */
function expectHouseRules(html: string, main: string | null) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  const all = headings(html);
  expect(all.length).toBeGreaterThan(0);
  expect(html.match(/<h1/g)).toHaveLength(1);
  for (const h of all) {
    expect(h).toMatch(/^[A-Z]/);
    expect(h).not.toContain(",");
  }
  expect(html).not.toMatch(/font-script|monogram|signature|#[0-9a-f]{6}\b/i);
  expect(primary(html)).toEqual(main === null ? [] : [main]);
  // The page always says where it goes back to, before anything else.
  expect(html.indexOf('data-testid="back-link"')).toBeLessThan(html.indexOf("<h1"));
}

async function ok<T extends { ok: boolean }>(res: Promise<T>): Promise<Extract<T, { ok: true }>> {
  const r = await res;
  if (!r.ok) throw new Error((r as { message?: string }).message ?? "refused");
  return r as Extract<T, { ok: true }>;
}
const view = async (id: string) => (await storyView(admin.id, id))!;
/** What the story's page shows now, as its forms send it back. */
const seen = async (id: string) => seenOf((await view(id)).versions);
const started = async (idea = IDEA) => (await ok(startStory(admin.id, { idea, voice: "big-hearted", feel: "cozy" }))).projectId;
async function withIdeas(idea?: string) {
  const id = await started(idea);
  await drainQueue();
  return id;
}
async function withOutline(idea?: string) {
  const id = await withIdeas(idea);
  await ok(planFromCard(admin.id, id, { set: 0, card: 0 }));
  await drainQueue();
  return id;
}
async function change(id: string, version: number, note: string) {
  await ok(askForChange(admin.id, id, { version, note }));
  await drainQueue();
}
async function withTheme() {
  const id = await withOutline();
  const { themeId } = await ok(saveStory(admin.id, id, 0));
  return { id, themeId };
}
/** The saved theme as something else left it, with no page plan, no story and so on. */
const putTheme = async (themeId: string, edit: (c: ThemeConfig) => object) => {
  const { config } = (await getOwnTheme(admin.id, themeId))!;
  await db.theme.update({ where: { id: themeId }, data: { config: JSON.parse(JSON.stringify({ ...config, ...edit(config) })) as Prisma.InputJsonValue } });
};
/** A planned line changed by hand in the theme editor. */
async function editByHand(themeId: string, page: number, line: string) {
  await new Promise((r) => setTimeout(r, 5));
  const { config } = (await getOwnTheme(admin.id, themeId))!;
  const s = config.starters![0];
  await ok(saveCustomTheme(admin.id, themeId, { ...config, starters: [{ ...s, plan: { ...s.plan!, pages: s.plan!.pages.map((l, i) => (i === page - 1 ? line : l)) } }] }));
}
/** A failure that was paid for: one that cost nothing doesn't count as a try. */
const paidRefusal = () => Object.assign(new RefusalError(), { usage: { provider: "fake", costUsd: 0.1 } });

/** Asks for changes that all fail, until the story rests. */
async function untilItRests(id: string, version = 0) {
  const plan = vi.spyOn(MockStoryProvider.prototype, "planStory").mockRejectedValue(paidRefusal());
  await change(id, version, "Make the bucket sing");
  for (let i = 1; i < MAX_TRIES; i++) {
    await ok(tryStoryAgain(admin.id, id));
    await drainQueue();
  }
  plan.mockRestore();
}
const setVersions = (id: string, versions: StoryVersion[]) => db.storyProject.update({ where: { id }, data: { versions: versions as unknown as Prisma.InputJsonValue } });

describe("the story maker's screens are for admins only", () => {
  it("not found for a parent, and for another admin's story", async () => {
    const id = await withOutline();
    for (const [user, open] of [[parent, 3], [second, 1]] as const) {
      session.user = user;
      const tries = [() => pageOf(id), () => NewStory(), () => Themes({ searchParams: Promise.resolve({}) })];
      for (const t of tries.slice(0, open)) expect(await outcome(t)).toBe("not found");
    }
    session.user = admin;
    expect(await outcome(() => pageOf("no-such-story"))).toBe("not found");
    // Another admin's list has none of it either.
    session.user = second;
    expect(await themes()).not.toContain("stories-in-progress");
  });

  it("every action turns a parent away before the form is read or a story is looked for", async () => {
    const all = Object.entries(actions);
    // One for each thing the service changes: a new one lands here on its own.
    expect(all.map(([name]) => name).sort()).toEqual(["askForChangeAction", "deleteStoryAction", "moreIdeasAction", "planFromCardAction", "saveStoryAction", "startStoryAction", "tryStoryAgainAction"]);
    const read = vi.fn(() => {
      throw new Error("the form was read");
    });
    const fd = new Proxy(new FormData(), { get: read });
    const looks = [vi.spyOn(db.storyProject, "findFirst"), vi.spyOn(db.storyProject, "create"), vi.spyOn(db.user, "updateMany")];
    checks.mockClear();
    session.user = parent;
    for (const [name, action] of all) expect(await outcome(() => action(null, fd)), name).toBe("not found");
    expect(read).not.toHaveBeenCalled();
    for (const look of looks) expect(look).not.toHaveBeenCalled();
    expect(checks).not.toHaveBeenCalled();
    expect(answerWithin).not.toHaveBeenCalled();
  });

  it("another admin's story is refused by every action that names one, and stays as it was", async () => {
    const id = await withOutline();
    const before = await db.storyProject.findUniqueOrThrow({ where: { id } });
    session.user = second;
    const fields = form({ projectId: id, version: "0", note: "Add a goat", pick: "0-1" });
    for (const a of [actions.moreIdeasAction, actions.planFromCardAction, actions.askForChangeAction, actions.saveStoryAction, actions.tryStoryAgainAction, actions.deleteStoryAction]) {
      expect(await outcome(() => a(null, fields))).toEqual({ message: expect.stringMatching(/couldn't find that story/) });
    }
    expect(await db.storyProject.findUniqueOrThrow({ where: { id } })).toEqual(before);
  });
});

describe("the story maker's actions", () => {
  it("go the whole way: an idea, its cards, an outline, a change, the save and the delete", async () => {
    const address = (await outcome(() => actions.startStoryAction(null, form({ idea: IDEA, voice: "quiet-wisdom", feel: "adventure" })))) as string;
    const id = /^\/themes\/stories\/([a-z0-9]+)$/.exec(address)![1];
    await drainQueue();
    expect(await view(id)).toMatchObject({ idea: IDEA, voice: "quiet-wisdom", feel: "adventure", state: "ready" });
    // New ideas come back to the cards.
    expect(await outcome(() => actions.moreIdeasAction(null, form({ projectId: id, note: "sillier" })))).toBe(`/themes/stories/${id}?ideas=1`);
    await drainQueue();
    expect((await view(id)).ideaSets.map((s) => s.note)).toEqual([null, "sillier"]);
    expect(await outcome(() => actions.planFromCardAction(null, form({ projectId: id, pick: "1-2" })))).toBe(`/themes/stories/${id}`);
    await drainQueue();
    expect((await view(id)).chosen).toEqual({ set: 1, card: 2 });
    // A change to any version ends on the page of the newest one.
    expect(await outcome(async () => actions.askForChangeAction(null, form({ projectId: id, version: "0", note: "On page 9 make it a goat", seen: await seen(id) })))).toBe(`/themes/stories/${id}`);
    await drainQueue();
    expect((await view(id)).versions.at(-1)).toMatchObject({ kind: "change", note: "On page 9 make it a goat" });
    const saved = (await outcome(async () => actions.saveStoryAction(null, form({ projectId: id, version: "1", seen: await seen(id) })))) as string;
    const { theme, themeVersion } = await view(id);
    expect(saved).toBe(`/themes/${theme!.id}?saved=1`);
    expect(themeVersion).toBe(1);
    expect(await outcome(() => actions.deleteStoryAction(null, form({ projectId: id })))).toBe("/themes?deleted=story");
    expect(await db.storyProject.count()).toBe(0);
    expect(await getOwnTheme(admin.id, theme!.id)).not.toBeNull();
    expect(words(await themes({ deleted: "story" }))).toContain("Story deleted.");
    expect(words(await themes({ deleted: "1" }))).toContain("Theme deleted.");
  });

  it("say what the service refused, and start nothing", async () => {
    expect(await actions.startStoryAction(null, form({ idea: "Moon", voice: "big-hearted", feel: "cozy" }))).toEqual({ message: expect.stringMatching(/a little more/) });
    expect(await actions.startStoryAction(null, form({ idea: IDEA, feel: "cozy" }))).toEqual({ message: "Choose a voice for the story." });
    expect(await actions.startStoryAction(null, form({ idea: IDEA, voice: "rhyming-mischief", feel: "cozy" }))).toEqual({ message: "Choose a voice for the story." });
    expect(await db.storyProject.count()).toBe(0);
    const id = await withOutline();
    const jobs = await db.generationJob.count();
    expect(await actions.planFromCardAction(null, form({ projectId: id }))).toEqual({ message: "Pick one of the ideas first." });
    expect(await actions.planFromCardAction(null, form({ projectId: id, pick: "7-7" }))).toEqual({ message: expect.stringMatching(/couldn't find that idea/) });
    expect(await actions.askForChangeAction(null, form({ projectId: id, version: "0", note: "  " }))).toEqual({ message: "Tell us what you'd like to change." });
    // A form with no version in it, or a wrong one, never means the first version.
    const now = await seen(id);
    for (const version of ["", "-1", "0.5", "first", "7"]) {
      expect(await actions.askForChangeAction(null, form({ projectId: id, version, note: "Add a goat", seen: now })), version).toEqual({ message: expect.stringMatching(/couldn't find that version/) });
      expect(await actions.saveStoryAction(null, form({ projectId: id, version, seen: now })), version).toEqual({ message: expect.stringMatching(/couldn't find that version/) });
    }
    // Nor does one that doesn't say what its page showed count as up to date.
    for (const action of [actions.askForChangeAction, actions.saveStoryAction]) expect(await action(null, form({ projectId: id, version: "0", note: "Add a goat" }))).toEqual({ message: expect.stringMatching(/changed in the meantime/) });
    expect(await actions.tryStoryAgainAction(null, form({ projectId: id }))).toEqual({ message: expect.stringMatching(/nothing to try again/) });
    expect(await db.generationJob.count()).toBe(jobs);
    expect(await db.theme.count({ where: { ownerId: admin.id } })).toBe(0);
  });

  it("all answer within the page's limit, and say so when the work takes longer", async () => {
    const id = await withOutline();
    const fields = form({ idea: IDEA, voice: "big-hearted", feel: "cozy", projectId: id, version: "0", note: "Add a goat", pick: "0-1" });
    for (const [name, action] of Object.entries(actions)) {
      vi.mocked(answerWithin).mockClear().mockImplementationOnce(async (_label, _work, late) => late);
      expect(await outcome(() => action(null, fields)), name).toEqual({ message: TAKING_LONGER });
      expect(answerWithin, name).toHaveBeenCalledTimes(1);
    }
    expect(await db.storyProject.count()).toBe(1);
  });

  it("Try again draws the same page again, with the step under way", async () => {
    const id = await withOutline();
    vi.spyOn(MockStoryProvider.prototype, "planStory").mockRejectedValueOnce(new RefusalError());
    await change(id, 0, "Add a goat");
    expect(await story(id)).toContain('data-testid="story-failed"');
    expect(await actions.tryStoryAgainAction(null, form({ projectId: id }))).toEqual({});
    expect(await story(id)).toContain('data-testid="story-working"');
  });
});

describe("Themes", () => {
  it("offers Create a story beside the one persimmon button, and lists no stories while there are none", async () => {
    const html = await themes();
    const create = part(html, "create-story");
    expect(words(create)).toBe("Create a story");
    expect(create).toContain('href="/themes/stories/new"');
    expect(create).toContain("ss-btn--secondary");
    expect(primary(html)).toEqual(["Create a theme"]);
    expect(html).not.toContain("Stories in progress");
  });

  it("lists every story above My themes, with where it is in plain words", async () => {
    const outline = await withOutline("One about a lantern, and a hill");
    const { id: saved } = await withTheme();
    const failed = await withOutline("Another about a kettle");
    vi.spyOn(MockStoryProvider.prototype, "planStory").mockRejectedValueOnce(new RefusalError());
    await change(failed, 0, "Add a goat");
    const cards = await withIdeas("A third about a very late bus");
    const working = await started("A fourth, about a snail that hums");
    const html = await themes();
    const list = part(html, "stories-in-progress");
    expect(html.indexOf("Stories in progress")).toBeLessThan(html.indexOf("My themes"));
    const rows = Object.fromEntries([...list.matchAll(/<a [^>]*href="\/themes\/stories\/([a-z0-9]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [m[1], words(m[2])]));
    expect(rows[working]).toBe("A fourth about a snail that hums Writing three ideas");
    expect(rows[cards]).toBe("A third about a very late bus Pick an idea");
    expect(rows[outline]).toMatch(/ Outline ready$/);
    expect(rows[saved]).toMatch(/ Saved as a theme$/);
    expect(rows[failed]).toMatch(/ Needs another try$/);
    expect(Object.keys(rows)).toHaveLength(5);
    expect(primary(html)).toEqual(["Create a theme"]);
    for (const h of headings(html)) expect(h).toMatch(/^[A-Z][^,]*$/);
  });

  it("has a word for every place a story can be", () => {
    const at = (o: Partial<Parameters<typeof storyStatus>[0]>) => storyStatus({ state: "ready", step: null, has: "outline", themeId: null, ...o });
    expect(at({ state: "working", step: "outline", has: "ideas" })).toBe("Writing your outline");
    expect(at({ state: "working", step: "change", themeId: "t" })).toBe("Making your change");
    expect(at({ state: "working", step: null })).toBe("Working on your story");
    // Its first ideas never came, and their job is gone.
    expect(at({ has: null })).toBe("Needs another try");
  });

  it("cuts a long idea without leaving a full stop before its dots", async () => {
    await started("A child finds a tiny door at the bottom of the old garden. Somebody very small lives behind it.");
    expect(words(part(await themes(), "stories-in-progress"))).toContain("A child finds a tiny door at the bottom of the old... ");
    await started("A child finds a tiny door behind the shed in the garden. Somebody very small lives there.");
    expect(words(part(await themes(), "stories-in-progress"))).toContain("behind the shed in the garden... ");
  });
});

describe("Create a story", () => {
  it("asks for the idea, a voice to hear and a feel, and says who the star is", async () => {
    const html = renderToStaticMarkup(await NewStory());
    expectHouseRules(html, "Show me three ideas");
    expect(html).toMatch(/<h1[^>]*>Create a story<\/h1>/);
    expect(html).toContain(`maxLength="${IDEA_MAX}"`);
    expect(html).toMatch(/<textarea[^>]*placeholder="A child [^"]{40,}"/);
    expect(words(html)).toContain("A child is always the star.");
    for (const v of HOUSE_VOICES) {
      const option = part(html, `voice-${v}`);
      expect(option).toContain(`name="voice"`);
      expect(option).toContain(`value="${v}"`);
      expect(words(option)).toContain(VOICES[v].label);
      expect(words(option)).toContain(words(VOICES[v].description));
      // The sample is shown as story text.
      expect(words(/<span class="story [^"]*">([\s\S]*?)<\/span>/.exec(option)![1])).toBe(VOICES[v].sample.replace(/\s+/g, " "));
    }
    for (const f of STORY_FEELS) expect(words(part(html, `feel-${f}`))).toBe(`${STORY_FEEL_LABELS[f]} ${STORY_FEEL_LINES[f]}`);
    // A voice can't be changed later, so none is chosen for the admin. The feel starts on the open one.
    expect(html.match(/<input[^>]*name="voice"[^>]*>/g)!.every((i) => /required/.test(i) && !/checked/.test(i))).toBe(true);
    expect(html.match(/<input[^>]*checked[^>]*>/g)).toEqual([expect.stringContaining('value="surprise"')]);
    expect(html).toContain('href="/themes"');
    // Nothing promises a time.
    expect(words(html)).not.toMatch(/\b(minutes?|seconds?|hours?)\b/i);
  });

  it("counts the characters left only near the limit", () => {
    const box = (n: number) => words(renderToStaticMarkup(createElement(WordsBox, { name: "idea", label: "Idea", max: 1000, defaultValue: "a".repeat(n) })).replace(/<textarea[\s\S]*<\/textarea>/, ""));
    expect(box(899)).toBe("Idea");
    expect(box(900)).toBe("Idea 100 characters left");
    expect(box(999)).toBe("Idea 1 character left");
    expect(box(1000)).toBe("Idea 0 characters left");
  });
});

describe("a story while its cards are the news", () => {
  it("says what is under way, watches for it, and offers nothing that would be refused", async () => {
    const id = await started();
    const html = await story(id);
    const panel = words(part(html, "story-working"));
    expect(panel).toBe("Writing three ideas You can close this page and come back.");
    expect(html).toContain(`data-watch="story ${id} true"`);
    expect(buttons(html)).toEqual([]);
    expect(html).not.toContain("<form");
    // What was typed can be read while waiting.
    expect(part(html, "your-idea")).toMatch(/^<details[^>]* open=""/);
    expect(words(part(html, "your-idea"))).toContain(IDEA);
    expectHouseRules(html, null);
  });

  it("brings that panel to someone who pressed a button far below it, and never moves the page otherwise", () => {
    const at = (top: number, bottom: number) => {
      const moves: string[] = [];
      bringIntoView({ getBoundingClientRect: () => ({ top, bottom }) as DOMRect, focus: () => void moves.push("focus"), scrollIntoView: () => void moves.push("scroll") }, 844);
      return moves;
    };
    expect(at(-3663, -3500)).toEqual(["focus", "scroll"]);
    expect(at(900, 1000)).toEqual(["focus", "scroll"]);
    for (const seen of [[360, 500], [-50, 60], [800, 950]]) expect(at(seen[0], seen[1])).toEqual([]);
  });

  it("shows three cards like the parents' own, with the fun and never the plot", async () => {
    const id = await withIdeas();
    const node = await pageOf(id);
    const html = renderToStaticMarkup(node);
    const { ideaSets } = await view(id);
    expectHouseRules(html, "Write this outline");
    expect(html).toMatch(/<h1[^>]*>Pick an idea<\/h1>/);
    expect(html).toContain(`data-watch="story ${id} false"`);
    for (const [i, card] of ideaSets[0].cards.entries()) {
      expect(words(html)).toContain(card.title);
      expect(words(html)).toContain(words(card.summary));
      expect(words(html)).toContain(`The fun: ${card.fun}`);
      expect(words(html)).toContain(card.trait);
      expect(html).toContain(`name="pick" value="0-${i}"`);
      expect(card.plot.length).toBeGreaterThan(40);
    }
    expect([...html.matchAll(/data-level="(\d)"/g)].map((m) => Number(m[1]))).toEqual(ideaSets[0].cards.map((c) => c.whimsy));
    // Not in the words, and not in anything the page hands to its parts (which the browser may be sent).
    const sent = JSON.stringify(node, (k, v) => (k.startsWith("_") ? undefined : v));
    expect(sent).toContain(ideaSets[0].cards[0].fun);
    for (const all of [html, sent]) {
      expect(all).not.toContain("plot");
      expect(all).not.toContain("puts it right with something from page five");
    }
    // Nothing is picked for the admin: an outline is paid for.
    expect(html).not.toMatch(/<input[^>]*name="pick"[^>]*checked/);
    expect(has(html, "earlier-ideas")).toBe(false);
  });

  it("keeps earlier ideas closed and still pickable, and counts the sets left", async () => {
    const id = await withIdeas();
    expect(words(part(await story(id), "more-ideas"))).toContain("You can have 2 more sets of three ideas.");
    await ok(moreIdeas(admin.id, id, "more adventurous"));
    await drainQueue();
    const html = await story(id);
    const { ideaSets } = await view(id);
    const latest = part(html, "latest-ideas");
    expect(words(latest)).toContain("You asked for: more adventurous");
    for (const c of ideaSets[1].cards) expect(words(latest)).toContain(c.title);
    const earlier = part(html, "earlier-ideas");
    expect(earlier).toMatch(/^<details(?![^>]*open)/);
    expect(words(earlier)).toMatch(/^Earlier ideas The first three /);
    for (const [i, c] of ideaSets[0].cards.entries()) {
      expect(words(earlier)).toContain(c.title);
      expect(earlier).toContain(`name="pick" value="0-${i}"`);
      expect(words(latest)).not.toContain(c.title);
    }
    // One form holds both, so a pick from either is the pick.
    expect(part(html, "pick-idea")).toContain(earlier);
    expect(buttons(part(html, "more-ideas"))).toEqual(["Show new ideas"]);
    expect(words(part(html, "more-ideas"))).toContain("You can have 1 more set of three ideas.");
    await ok(moreIdeas(admin.id, id));
    await drainQueue();
    const last = await story(id);
    expect(buttons(part(last, "more-ideas"))).toEqual([]);
    expect(words(part(last, "no-ideas-left"))).toBe("You've had all 3 sets of ideas for this story. Pick one of them, or start a new story.");
    expectHouseRules(last, "Write this outline");
  });

  it("can be read while the outline is written, and picked from again when that fails", async () => {
    const id = await withIdeas();
    await ok(planFromCard(admin.id, id, { set: 0, card: 1 }));
    const html = await story(id);
    expect(words(part(html, "story-working"))).toMatch(/^Writing your outline/);
    expect(words(html)).toContain((await view(id)).ideaSets[0].cards[2].title);
    expect(html).not.toMatch(/<form|<button|type="radio"/);
    expectHouseRules(html, null);
    vi.spyOn(MockStoryProvider.prototype, "planStory").mockRejectedValueOnce(new RefusalError("The AI service declined this request: secret detail"));
    await drainQueue();
    const failed = await story(id);
    expect(words(part(failed, "story-failed"))).toMatch(/^That didn't work We couldn't write that outline just now\. .* pick another idea\. Try again$/);
    expect(failed).not.toContain("secret detail");
    expect(failed.match(/name="pick"/g)).toHaveLength(3);
    expectHouseRules(failed, "Write this outline");
  });

  it("with no ideas at all, Try again is the main button, and a story whose step is gone can ask anew", async () => {
    const suggest = vi.spyOn(MockStoryProvider.prototype, "suggestStories").mockRejectedValueOnce(new RefusalError());
    const id = await withIdeas();
    expect(suggest).toHaveBeenCalledTimes(1);
    const html = await story(id);
    expectHouseRules(html, "Try again");
    expect(html).toContain('href="/themes/stories/new"');
    await db.generationJob.deleteMany();
    const gone = await story(id);
    expect(has(gone, "story-failed")).toBe(false);
    expect(words(part(gone, "first-ideas"))).toContain("There are no ideas for this story yet.");
    expectHouseRules(gone, "Show me three ideas");
  });
});

describe("an outline", () => {
  it("shows what every page does, with stand-ins for the family and the samples as story text", async () => {
    const id = await withOutline();
    const html = await story(id);
    const [{ theme, check }] = (await view(id)).versions;
    const s = theme.starters![0];
    expectHouseRules(html, "Save this story");
    expect(html).toMatch(new RegExp(`<h1[^>]*>${s.title}</h1>`));
    expect(words(part(html, "story-line"))).toBe(`Big-hearted adventures ${s.trait} Make-believe ${s.whimsy} of 5: A touch of wonder`);
    expect(words(html)).toContain(words(s.summary!));
    expect(headings(html)).toContain("Page by page");
    expect(words(part(html, "stand-ins"))).toBe(STAND_INS_LINE);
    expect(pagesShown(html)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    for (const [i, line] of s.plan!.pages.entries()) expect(words(part(html, `page-${i + 1}`))).toContain(`Page ${i + 1} ${withStandIns(line)}`);
    expect(words(part(html, "page-1"))).toContain("Every evening Theo and Mama look out at the hill");
    for (const sample of s.plan!.samples) {
      const text = /<p class="story [^"]*">([\s\S]*?)<\/p>/.exec(part(html, `page-${sample.page}`))![1];
      expect(words(text)).toBe(withStandIns(sample.text));
    }
    expect(html.match(/<p class="story /g)).toHaveLength(3);
    // No word of the plan's own shorthand is left on the page.
    expect(part(html, "page-by-page")).not.toMatch(/\{child\}|\{grownup\}|\bthe child\b/i);
    for (const line of check) expect(words(part(html, "things-to-check"))).toContain(line);
    expect(html.indexOf("Things to check")).toBeLessThan(html.indexOf("Page by page"));
    expect(words(part(html, "writer-notes"))).toContain("Never say who lights the lantern before page 17.");
    // The safety rules go into every book, so they can be read here too.
    const rules = part(html, "story-rules");
    expect(words(rules)).toMatch(/^Story rules These keep the story safe and gentle\. They go into every book too\./);
    for (const rule of theme.contentRules) expect(words(rules)).toContain(withStandIns(rule));
    // A first outline has nothing new in it, and nothing to go back to.
    expect(words(part(html, "page-by-page"))).not.toContain("New");
    for (const no of ["what-changed", "versions", "earlier-version", "story-failed", "story-working", "nothing-to-change"]) expect(has(html, no), no).toBe(false);
  });

  it("names the family parts plainly, and never puts Mama in a book with no grown-up", async () => {
    const html = await story(await withOutline());
    const parts = words(part(html, "family-parts"));
    for (const label of ["A grown-up", "A younger child", "An older child", "A book with no grown-up"]) expect(parts).toContain(label);
    expect(parts).toContain("leaves the finding out to Theo.");
    expect(parts).toContain("A book with no grown-up A grown-up's voice from the gate");
    expect(parts).not.toMatch(/Mama|withoutGrownUp|olderChild/);
    expect(words(part(html, "characters"))).toContain("Old Tansy");
    const world = part(html, "the-world");
    expect(world).toMatch(/^<details(?![^>]*open)/);
    expect(words(world)).toContain("A quiet village below a round hill");
    expect(words(world)).toContain("soft evening light");
  });

  it("marks what a change made new, in words as well as color, with the note that asked for it", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 9 make the hen a goat");
    const { versions } = await view(id);
    await setVersions(id, [versions[0], { ...versions[1], changedSamples: [20], changed: "Page 9 has a goat now, and the child waves." }]);
    const html = await story(id);
    expect([...Array(20)].map((_, i) => i + 1).filter((n) => /\bNew\b/.test(words(part(html, `page-${n}`))))).toEqual([9, 20]);
    expect(words(part(html, "page-9"))).toMatch(/^Page 9 New Theo does what was asked/);
    expect(part(html, "page-9")).toMatch(/^<li class="[^"]*bg-delft-wash/);
    // Only the sample is new on page 20, so the word stands by the sample.
    expect(words(part(html, "page-20"))).toMatch(/^Page 20 Theo plays .* New How it could sound/);
    expect(part(html, "page-20")).not.toMatch(/^<li class="[^"]*bg-delft-wash/);
    expect(words(part(html, "what-changed"))).toBe("What changed Page 9 has a goat now, and Theo waves. You asked: On page 9 make the hen a goat");
    // The admin's own words are quoted, not told.
    expect(part(html, "what-changed")).toMatch(/<q [^>]*>On page 9 make the hen a goat<\/q>/);
    expectHouseRules(html, "Save this story");
  });

  it("lists everything else a change moved, also when nothing on the pages did", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 9 make the hen a goat");
    expect(has(await story(id), "also-changed")).toBe(false);
    const { versions } = await view(id);
    const alsoChanged = ["A rule was taken out: the child never goes out alone in the evening", "The character Old Tansy was replaced by Captain Wick."];
    await setVersions(id, [versions[0], { ...versions[1], changed: "Page 9 has a goat now.", alsoChanged }]);
    const html = await story(id);
    expect(words(part(html, "what-changed"))).toBe("What changed Page 9 has a goat now. These changed too: A rule was taken out: Theo never goes out alone in the evening The character Old Tansy was replaced by Captain Wick. You asked: On page 9 make the hen a goat");
    expect(part(html, "also-changed").match(/<li/g)).toHaveLength(2);
    expectHouseRules(html, "Save this story");
    await setVersions(id, [versions[0], { ...versions[1], changed: null, alsoChanged }]);
    expect(words(part(await story(id), "what-changed"))).toMatch(/^What changed These changed too:/);
  });

  it("takes a change with an example to go by, and says how many are left", async () => {
    const id = await withOutline();
    let ask = part(await story(id), "ask-for-changes");
    expect(ask).toContain(`maxLength="${NOTE_MAX}"`);
    expect(ask).toMatch(/placeholder="On page 9 [^"]+"/);
    expect(buttons(ask)).toEqual(["Make this change"]);
    expect(ask).toMatch(/<button class="ss-btn ss-btn--secondary/);
    expect(hidden(ask, "version")).toBe("0");
    expect(words(ask)).toContain("3 of 3 changes left");
    await change(id, 0, "On page 3 add a hat");
    ask = part(await story(id), "ask-for-changes");
    expect(words(ask)).toContain("2 of 3 changes left");
    expect(hidden(ask, "version")).toBe("1");
    await change(id, 1, "On page 4 add a hat");
    await change(id, 2, "On page 5 add a hat");
    const html = await story(id);
    expect(words(part(html, "ask-for-changes"))).toBe("Ask for changes You've used all 3 changes. Save the story to get 3 more.");
    expect(html).not.toContain("Make this change");
    expectHouseRules(html, "Save this story");
    await ok(saveStory(admin.id, id, 3));
    expect(words(await story(id))).toContain("3 of 3 changes left");
  });

  it("stays readable while a change is made, with no button the service would refuse", async () => {
    const id = await withOutline();
    await ok(askForChange(admin.id, id, { version: 0, note: "On page 9 make the hen a goat" }));
    const html = await story(id);
    expect(words(part(html, "story-working"))).toBe("Making your change You asked: On page 9 make the hen a goat You can close this page and come back.");
    expect(html).toContain(`data-watch="story ${id} true"`);
    expect(pagesShown(html)).toHaveLength(20);
    expect(html).not.toMatch(/<form|<button/);
    for (const no of ["save-story", "ask-for-changes", "delete-story", "other-ideas"]) expect(has(html, no), no).toBe(false);
    expectHouseRules(html, null);
    // They would be: the service takes nothing while a step is on its way.
    expect(await saveStory(admin.id, id, 0)).toEqual({ ok: false, message: STORY_WORKING });
  });

  it("a change that failed can be tried again, or said another way without typing it again", async () => {
    const id = await withOutline();
    const plan = vi.spyOn(MockStoryProvider.prototype, "planStory").mockRejectedValueOnce(new RefusalError());
    await change(id, 0, "Make the bucket sing");
    const html = await story(id);
    expect(buttons(part(html, "story-failed"))).toEqual(["Try again"]);
    expect(words(part(html, "story-failed"))).toContain("It didn't use up one of your changes.");
    expect(part(html, "ask-for-changes")).toMatch(/<textarea[^>]*>Make the bucket sing<\/textarea>/);
    expectHouseRules(html, "Save this story");
    // Something a change never touches: trying the same again would only be paid for again.
    plan.mockRejectedValueOnce(new PermanentProviderError(OUT_OF_REACH));
    await change(id, 0, "Make it rhyme");
    const never = await story(id);
    expect(words(part(never, "story-failed"))).toContain(OUT_OF_REACH);
    expect(buttons(part(never, "story-failed"))).toEqual([]);
    expect(part(never, "ask-for-changes")).toMatch(/<textarea[^>]*>Make it rhyme<\/textarea>/);
    expectHouseRules(never, "Save this story");
  });

  it("leads back to the cards while outlines are left, and explains when there are none", async () => {
    const id = await withOutline();
    const html = await story(id);
    expect(html).toMatch(new RegExp(`href="/themes/stories/${id}\\?ideas=1"[^>]*>Write another idea&#x27;s outline instead<`));
    const cards = await story(id, { ideas: "1" });
    expectHouseRules(cards, "Write this outline");
    expect(words(part(cards, "back-link"))).toBe("← Back to the outline");
    expect(part(cards, "back-link")).toContain(`href="/themes/stories/${id}"`);
    expect(words(cards)).toContain("You can have 2 more outlines for this story.");
    // The card that has an outline says so.
    expect(cards.match(/Your latest outline/g)).toHaveLength(1);
    for (const card of [1, 2]) {
      await ok(planFromCard(admin.id, id, { set: 0, card }));
      await drainQueue();
    }
    expect(await story(id)).not.toContain("outline instead");
    const none = await story(id, { ideas: "1" });
    expect(words(part(none, "no-outlines-left"))).toBe("You've had all 3 outlines for this story. Ask for changes to one of them, or start a new story.");
    expect(none).not.toMatch(/type="radio"|Show new ideas|Write this outline/);
    expect(none.match(/data-testid="idea-card"/g)).toHaveLength(3);
    expectHouseRules(none, null);
  });

  it("asks before it deletes, without any code in the browser", async () => {
    const id = await withOutline();
    const del = part(await story(id), "delete-story");
    expect(del).toMatch(/^<details(?![^>]*open)/);
    expect(del).toMatch(/<summary class="ss-btn ss-btn--danger[^>]*>Delete this story<\/summary>/);
    expect(buttons(del)).toEqual(["Yes, delete it"]);
    expect(words(del)).toContain("You can't get them back.");
    expect(words(del)).not.toContain("theme you saved");
    await ok(saveStory(admin.id, id, 0));
    expect(words(part(await story(id), "delete-story"))).toContain("The theme you saved from it stays, and so do its books.");
  });
});

describe("saving, and what comes after", () => {
  it("a saved story with nothing new leads to the test book and the editor", async () => {
    const { id, themeId } = await withTheme();
    const html = await story(id);
    expectHouseRules(html, "Make test book");
    const saved = part(html, "story-saved");
    expect(words(saved)).toMatch(/^Saved This story is saved/);
    expect(saved).toMatch(new RegExp(`href="/books/new\\?story=${themeId}"`));
    expect(saved).toMatch(new RegExp(`href="/themes/${themeId}"[^>]*>Edit the story<`));
    expect(html).not.toContain("Save this story");
  });

  it("a change after that is not saved yet, and saving says what it does to the books already made", async () => {
    const { id, themeId } = await withTheme();
    await change(id, 0, "On page 3 add a hat");
    const html = await story(id);
    expectHouseRules(html, "Save this story");
    const save = part(html, "save-story");
    expect(hidden(save, "version")).toBe("1");
    expect(words(save)).toContain("Saving updates your saved story. Books you already made keep the old version. Make a new test book to see changes.");
    expect(save).toContain(`href="/themes/${themeId}"`);
    // The version that is saved still says so, and leads on.
    expectHouseRules(await story(id, { v: "0" }), "Make test book");
  });

  it("hand edits show as the newest version, and as saved", async () => {
    const { id, themeId } = await withTheme();
    await editByHand(themeId, 6, "The child whistles at the moon.");
    const html = await story(id);
    expectHouseRules(html, "Make test book");
    expect(words(part(html, "page-6"))).toBe("Page 6 New Theo whistles at the moon.");
    expect(words(part(html, "versions"))).toMatch(/Edited by hand Shown now Saved First outline/);
    // The version saved before the edits is not what the theme is now.
    expectHouseRules(await story(id, { v: "0" }), "Save this story");
    // Saved over with the first outline: the edits stay in the list, and that outline is the theme.
    await ok(saveStory(admin.id, id, 0));
    expect(await view(id)).toMatchObject({ themeVersion: 0 });
    expect((await view(id)).versions.map((v) => v.kind)).toEqual(["outline", "saved"]);
    expectHouseRules(await story(id), "Save this story");
    expectHouseRules(await story(id, { v: "0" }), "Make test book");
  });

  it("a saved theme that was deleted can be made again", async () => {
    const { id, themeId } = await withTheme();
    await db.theme.delete({ where: { id: themeId } });
    const html = await story(id);
    expectHouseRules(html, "Save this story");
    expect(words(part(html, "save-story"))).toContain("The theme you saved before was deleted, so this makes a new one.");
  });

  it("says what is missing from a saved theme with no page plan, no story or several, and never breaks", async () => {
    const { id, themeId } = await withTheme();
    const { config } = (await getOwnTheme(admin.id, themeId))!;
    const s = config.starters![0];
    const cases: Array<[object[], RegExp, string]> = [
      [[{ ...s, plan: undefined }], /^This story has no page plan any more/, "Make test book"],
      [[], /^This theme has no story in it any more/, "Edit the story"],
      [[s, { ...s, id: "two", title: "The Other One" }], /^This version has more than one story in it/, "Edit the story"],
    ];
    for (const [starters, why, main] of cases) {
      await putTheme(themeId, () => ({ starters }));
      const html = await story(id);
      expect(words(part(html, "nothing-to-change"))).toMatch(why);
      for (const no of ["page-by-page", "writer-notes", "ask-for-changes"]) expect(has(html, no), no).toBe(false);
      expectHouseRules(html, main);
      expect(html).toMatch(new RegExp(`<h1[^>]*>${s.title}</h1>`));
      expect(words(part(html, "versions"))).toContain("First outline");
      // The outline before it is still there to ask from.
      expect(has(await story(id, { v: "0" }), "ask-for-changes")).toBe(true);
    }
    // A family part, summary or character that is gone is left out.
    await putTheme(themeId, () => ({ starters: [{ id: s.id, title: "A bare one, really", idea: s.idea }], familyParts: undefined, supportingCast: [] }));
    const bare = await story(id);
    for (const no of ["family-parts", "characters"]) expect(has(bare, no), no).toBe(false);
    expect(bare).toMatch(/<h1[^>]*>A bare one really<\/h1>/);
    expectHouseRules(bare, "Make test book");
  });

  it("a story that can't be read any more shows what it can and offers only to start again", async () => {
    const id = await withOutline();
    await db.storyProject.update({ where: { id }, data: { versions: [{ kind: "outline" }] } });
    const html = await story(id);
    expect(words(part(html, "story-unreadable"))).toBe("This story can't be opened any more. Please start a new one.");
    expect(html.match(/data-testid="idea-card"/g)).toHaveLength(3);
    expect(buttons(html)).toEqual(["Yes, delete it"]);
    expect(html).not.toMatch(/type="radio"|You&#x27;ve had all/);
    expectHouseRules(html, null);
    // The other way round: the outline can be read and the cards can't.
    const other = await withOutline("Another idea about a kettle that sulks");
    await db.storyProject.update({ where: { id: other }, data: { ideaSets: [{ note: 1 }] } });
    const outline = await story(other);
    expect(pagesShown(outline)).toHaveLength(20);
    expect(has(outline, "story-unreadable")).toBe(true);
    expect(buttons(outline)).toEqual(["Yes, delete it"]);
  });
});

describe("versions", () => {
  it("lists them newest first with the note each came from, and an earlier one says it is one", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 9 make the hen a goat");
    await change(id, 1, "On page 12 add a puddle");
    const list = part(await story(id), "versions");
    expect(words(list)).toMatch(/^Versions Change 2 Shown now On page 12 add a puddle Change 1 On page 9 make the hen a goat First outline \S/);
    expect([...list.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([`/themes/stories/${id}?v=1`, `/themes/stories/${id}?v=0`]);
    const html = await story(id, { v: "1" });
    expect(words(part(html, "earlier-version"))).toBe("You're looking at an earlier version: Change 1. Saving, or asking for a change, works on this one. Open the newest");
    expect(part(html, "earlier-version")).toContain(`href="/themes/stories/${id}"`);
    expect(words(part(html, "page-9"))).toContain("New");
    expect(words(part(html, "page-12"))).not.toContain("puddle");
    // Both buttons work on the version shown.
    for (const box of ["save-story", "ask-for-changes"]) {
      expect(hidden(part(html, box), "version"), box).toBe("1");
      expect(words(part(html, box)), box).toContain("the version shown here: Change 1.");
    }
    expectHouseRules(html, "Save this story");
    // The newest needs no such line, however it is asked for.
    for (const v of ["2", "3", "-1", "x", "1.5", ""]) expect(has(await story(id, { v }), "earlier-version"), v).toBe(false);
  });

  it("are counted so that no two have the same name", () => {
    const of = (...kinds: StoryVersion["kind"][]) => versionLabels(kinds.map((kind) => ({ kind })));
    expect(of("outline", "change", "outline", "change", "saved", "outline")).toEqual(["First outline", "Change 1", "Second outline", "Change 2", "Edited by hand", "Third outline"]);
    expect(of("outline", "saved", "change", "saved")).toEqual(["First outline", "Edited by hand", "Change 1", "Edited by hand 2"]);
    expect(shownVersion([1, 2, 3], "0")).toBe(0);
    expect(shownVersion([1, 2, 3], undefined)).toBe(2);
    expect(shownVersion([1, 2, 3], ["0"])).toBe(2);
    expect(shownVersion([1, 2, 3], undefined, 1)).toBe(1);
    expect(shownVersion([1, 2, 3], "2", 1)).toBe(2);
    expect(readPick("2-1")).toEqual({ set: 2, card: 1 });
    for (const bad of [null, "", "2", "2-", "a-b", "-1-0", "1-1-1"]) expect(readPick(bad), String(bad)).toBeNull();
  });

  it("belong to the outline they come from, also when one doesn't say, or says something impossible", () => {
    const of = (...list: Array<[StoryVersion["kind"], number?]>) => list.map(([kind, from]) => ({ kind, ...(from === undefined ? {} : { from }) }));
    const mixed = of(["outline"], ["outline"], ["change", 0], ["saved", 2], ["change", 1], ["change", 3]);
    expect(mixed.map((_, i) => firstOutline(mixed, i))).toEqual([0, 1, 0, 0, 1, 0]);
    const old = of(["outline"], ["change"], ["outline"], ["change", 9], ["change", -1], ["change", 5]);
    expect(old.map((_, i) => firstOutline(old, i))).toEqual([0, 0, 2, 2, 2, 2]);
  });
});

describe("a saved story and the versions around it", () => {
  it("a change that isn't saved says so near the top, and leads to the one that is", async () => {
    const { id, themeId } = await withTheme();
    expect(has(await story(id), "not-the-saved-one")).toBe(false);
    await change(id, 0, "On page 3 add a hat");
    const html = await story(id);
    const top = part(html, "not-the-saved-one");
    expect(words(top)).toBe("This version isn't saved yet. The one in your themes is First outline. Open the saved one");
    expect(top).toContain(`href="/themes/stories/${id}?v=0"`);
    expect(html.indexOf("not-the-saved-one")).toBeLessThan(html.indexOf("Page by page"));
    // Where the saved theme's own page leads: the version it is, which says which one it is.
    const { version } = (await storyForTheme(admin.id, themeId))!;
    const saved = await story(id, { v: String(version) });
    expect(words(part(saved, "earlier-version"))).toBe("This is the version in your themes: First outline. There is a newer one that isn't saved. Asking for a change works on this one. Open the newest");
    expect(hidden(part(saved, "ask-for-changes"), "version")).toBe("0");
    expectHouseRules(saved, "Make test book");
  });

  it("another idea's outline says before the save that both stories stay, and saving it does that", async () => {
    const { id, themeId } = await withTheme();
    await ok(planFromCard(admin.id, id, { set: 0, card: 1 }));
    await drainQueue();
    const html = await story(id);
    const [first, second] = (await view(id)).versions.map((v) => v.theme.starters![0].title);
    expect(words(part(html, "another-story"))).toBe(`This is a different story from ${first}, which stays in your themes. Saving makes this one a theme too, with a story page of its own.`);
    expect(words(part(html, "not-the-saved-one"))).toBe(`This version isn't saved yet. The one in your themes is ${first}. Open the saved one`);
    expect(words(html)).not.toContain("Saving updates");
    expectHouseRules(html, "Save this story");
    const save = part(html, "save-story");
    const address = (await outcome(() => actions.saveStoryAction(null, form({ projectId: id, version: hidden(save, "version")!, seen: hidden(save, "seen")! })))) as string;
    expect(address).toMatch(/^\/themes\/[a-z0-9]+\?saved=1$/);
    expect(address).not.toContain(themeId);
    const list = words(await themes());
    for (const title of [first, second]) expect(list.match(new RegExp(title, "g"))!.length).toBeGreaterThanOrEqual(2);
    // The first one's page is as it was before the second outline.
    expectHouseRules(await story(id), "Make test book");
    expect(has(await story(id), "versions")).toBe(false);
    // The same card written twice is another outline of it, not a different story.
    await ok(planFromCard(admin.id, id, { set: 0, card: 0 }));
    await drainQueue();
    expect(words(part(await story(id), "another-story"))).toMatch(new RegExp(`^This is another outline of ${first}, which stays`));
  });

  it("the forms of a page left open are refused, and say to keep what was typed", async () => {
    const { id, themeId } = await withTheme();
    await change(id, 0, "On page 3 add a hat");
    const open = await story(id, { v: "0" });
    const ask = part(open, "ask-for-changes");
    const old = await story(id);
    const save = part(old, "save-story");
    await editByHand(themeId, 6, "The child whistles at the moon.");
    const jobs = await db.generationJob.count();
    checks.mockClear();
    const sent = (html: string) => ({ projectId: id, version: hidden(html, "version")!, seen: hidden(html, "seen")! });
    expect(await actions.askForChangeAction(null, form({ ...sent(ask), note: "On page 9 add a goat" }))).toEqual({ message: "This story changed in the meantime, so nothing was saved. Refresh the page, then try again. Copy your words first, because refreshing empties the box." });
    expect(await actions.saveStoryAction(null, form(sent(save)))).toEqual({ message: "This story changed in the meantime, so nothing was saved. Refresh the page, then try again." });
    expect(checks).not.toHaveBeenCalled();
    expect(await db.generationJob.count()).toBe(jobs);
    // Drawn again, the same buttons work.
    expect(await outcome(async () => actions.askForChangeAction(null, form({ ...sent(part(await story(id, { v: "2" }), "ask-for-changes")), note: "On page 9 add a goat" })))).toBe(`/themes/stories/${id}`);
  });

  it("a change written while the theme was edited by hand is shown, and says what it doesn't have", async () => {
    const { id, themeId } = await withTheme();
    await ok(askForChange(admin.id, id, { version: 0, note: "On page 9 add a goat" }));
    await editByHand(themeId, 6, "The child whistles at the moon.");
    await drainQueue();
    const html = await story(id);
    // The page opens on the answer that was paid for, not on the edits.
    expect(words(part(html, "what-changed"))).toContain("You asked: On page 9 add a goat");
    const without = part(html, "without-edits");
    expect(words(without)).toBe("Your own edits from the theme editor are not in this version, because it was written from an older copy. To have both, open your edits and ask for the change there. Open your edits");
    expect(without).toContain(`href="/themes/stories/${id}?v=1"`);
    expect(words(part(html, "edits-dropped"))).toBe("Your own edits from the theme editor are not in this version, so saving it takes them out of your theme. They stay here under Versions: Edited by hand.");
    expectHouseRules(html, "Save this story");
    // The outline they were made to is an earlier version: only saving it would take them out.
    const first = await story(id, { v: "0" });
    expect(has(first, "without-edits")).toBe(false);
    expect(has(first, "edits-dropped")).toBe(true);
    // Asked of the edits, a change has them.
    await change(id, 1, "On page 9 add a goat");
    const both = await story(id);
    for (const no of ["without-edits", "edits-dropped"]) expect(has(both, no), no).toBe(false);
    expect(words(part(both, "page-6"))).toContain("Theo whistles at the moon.");
  });

  it("a change asked of an earlier version stays on that version while it is made, and when it fails", async () => {
    const id = await withOutline();
    await change(id, 0, "On page 3 add a hat");
    await ok(askForChange(admin.id, id, { version: 0, note: "Make the bucket sing" }));
    const working = await story(id);
    expect(words(part(working, "earlier-version"))).toBe("You're looking at an earlier version: First outline. Open the newest");
    expect(part(working, "earlier-version")).toContain(`href="/themes/stories/${id}?v=1"`);
    expectHouseRules(working, null);
    const plan = vi.spyOn(MockStoryProvider.prototype, "planStory").mockRejectedValueOnce(new RefusalError());
    await drainQueue();
    const failed = await story(id);
    const ask = part(failed, "ask-for-changes");
    expect(ask).toMatch(/<textarea[^>]*>Make the bucket sing<\/textarea>/);
    expect(hidden(ask, "version")).toBe("0");
    expect(words(ask)).toContain("Your change starts from the version shown here: First outline.");
    // The newest is one tap away, and so is the way back.
    const newest = await story(id, { v: "1" });
    expect(hidden(part(newest, "ask-for-changes"), "version")).toBe("1");
    expect(part(newest, "versions")).toContain(`href="/themes/stories/${id}"`);
    expect(has(newest, "earlier-version")).toBe(false);
    // Once it works, the story opens on what is new.
    await ok(tryStoryAgain(admin.id, id));
    await drainQueue();
    expect(plan).toHaveBeenCalled();
    expect(words(part(await story(id), "what-changed"))).toContain("Make the bucket sing");
  });

  it("with no changes left, the saved version starts three new ones right there", async () => {
    const { id, themeId } = await withTheme();
    for (const n of [3, 4, 5]) await change(id, 0, `On page ${n} add a hat`);
    // A version that isn't saved has a Save button to press.
    const newest = await story(id);
    expect(words(part(newest, "no-changes-left"))).toBe("You've used all 3 changes. Save the story to get 3 more.");
    expect(buttons(part(newest, "ask-for-changes"))).toEqual([]);
    const html = await story(id, { v: "0" });
    const none = part(html, "no-changes-left");
    expect(words(none)).toBe("You've used all 3 changes. You can have 3 more, starting from this version: it is the one in your themes. Start 3 new changes");
    expect(none).toMatch(/<button class="ss-btn ss-btn--secondary/);
    expect(none).not.toMatch(/Save the story/);
    expectHouseRules(html, "Make test book");
    const theme = await getOwnTheme(admin.id, themeId);
    // It stays on the page, and the box is there.
    expect(await outcome(() => actions.saveStoryAction(null, form({ projectId: id, version: hidden(none, "version")!, seen: hidden(none, "seen")!, then: hidden(none, "then")! })))).toEqual({});
    const after = await story(id, { v: "0" });
    expect(words(part(after, "ask-for-changes"))).toContain("3 of 3 changes left");
    expect((await getOwnTheme(admin.id, themeId))!.config).toEqual(theme!.config);
    expect((await view(id)).versions).toHaveLength(4);
    // The same after a hand edit: the edited version is the saved one.
    for (const n of [6, 7, 8]) await change(id, 0, `On page ${n} add a hat`);
    await editByHand(themeId, 6, "The child whistles at the moon.");
    const edited = part(await story(id), "no-changes-left");
    expect(buttons(edited)).toEqual(["Start 3 new changes"]);
    expect(await outcome(() => actions.saveStoryAction(null, form({ projectId: id, version: hidden(edited, "version")!, seen: hidden(edited, "seen")!, then: "ask" })))).toEqual({});
    expect(await view(id)).toMatchObject({ changesLeft: 3, themeVersion: 7 });
  });
});

describe("a story whose steps keep failing", () => {
  it("rests: the outline page says why and until when, instead of any button that would be refused", async () => {
    const id = await withOutline();
    await untilItRests(id);
    const html = await story(id);
    const REST = "That didn't work 3 times in a row, and each try costs a little. You can try again in about an hour.";
    const failed = part(html, "story-failed");
    expect(words(failed)).toBe(`That didn't work We couldn't make that change just now. It didn't use up one of your changes. ${REST} You asked: Make the bucket sing`);
    expect(buttons(failed)).toEqual([]);
    expect(words(part(html, "ask-for-changes"))).toBe(`Ask for changes ${REST}`);
    expect(has(html, "other-ideas")).toBe(false);
    // What is there can still be saved.
    expect(buttons(html)).toEqual(["Save this story", "Yes, delete it"]);
    expectHouseRules(html, "Save this story");
    const cards = await story(id, { ideas: "1" });
    expect(words(part(cards, "story-failed"))).toContain(REST);
    expect(cards.match(/data-testid="idea-card"/g)).toHaveLength(3);
    expect(cards).not.toMatch(/type="radio"|You&#x27;ve had all/);
    expect(buttons(cards)).toEqual(["Yes, delete it"]);
    expectHouseRules(cards, null);
    // An hour later everything is back, with the note still in the box.
    await db.generationJob.updateMany({ where: { status: "failed" }, data: { finishedAt: new Date(Date.now() - 3601_000) } });
    const later = await story(id);
    expect(buttons(part(later, "story-failed"))).toEqual(["Try again"]);
    expect(part(later, "ask-for-changes")).toMatch(/<textarea[^>]*>Make the bucket sing<\/textarea>/);
  });

  it("with no ideas yet, leads to a new story instead", async () => {
    const suggest = vi.spyOn(MockStoryProvider.prototype, "suggestStories").mockRejectedValue(paidRefusal());
    const id = await withIdeas();
    for (let i = 1; i < MAX_TRIES; i++) {
      await ok(tryStoryAgain(admin.id, id));
      await drainQueue();
    }
    expect(suggest).toHaveBeenCalledTimes(MAX_TRIES);
    const html = await story(id);
    expect(words(part(html, "story-resting"))).toMatch(/^That didn't work 3 times in a row/);
    expect(buttons(html)).toEqual(["Yes, delete it"]);
    expect(html).toContain('href="/themes/stories/new"');
    expectHouseRules(html, null);
  });
});

describe("the offline writer", () => {
  it("never runs out of cards, however many stories an admin has", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const id = await withOutline(`Idea number ${i} about a lantern`);
      await ok(moreIdeas(admin.id, id));
      await drainQueue();
      const v = await view(id);
      expect(v.ideaSets).toHaveLength(2);
      expect(new Set(v.ideaSets.flatMap((x) => x.cards.map((c) => c.title))).size).toBe(6);
      seen.add(v.versions[0].theme.starters![0].title);
    }
    expect(seen.size).toBe(5);
  });
});
