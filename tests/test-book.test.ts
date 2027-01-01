import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { approvedPlan } from "@/lib/providers/anthropic/storyPrompts";
import { listThemesForUser, syncBuiltInThemes, type ThemeListing } from "@/lib/themes";
import { asCustomTheme } from "@/lib/customThemes";
import { HOUSE_STYLE, type StoryPlan, type ThemeConfig } from "@/lib/schemas/theme";
import { createChild, createGrownUp, createPet } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { storyContextFor } from "@/lib/books/context";
import { plannedLines, storyHrefOf, testStoryOf } from "@/lib/books/testBook";
import { safeReturnTo } from "@/lib/family";
import { drainQueue } from "@/lib/jobs/runner";
import { SimpleBookForm } from "@/components/SimpleBookForm";
import { StoryReview } from "@/components/StoryReview";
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
  usePathname: () => "/books/new",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import NewBook from "@/app/books/new/page";
import BookPage from "@/app/books/[id]/page";
import { createBookAction } from "@/app/actions";

const ADMIN = "owner@storystar.test";
const OTHER_ADMIN = "second@storystar.test";
const PARENT = "parent@example.com";
/** Said nowhere else, so finding it on a page means the plan got there. */
const SECRET = "marmalade lighthouse";
const PLAN: StoryPlan = {
  pages: Array.from({ length: 20 }, (_, i) => (i === 1 ? `{grownup} shows {child} the ${SECRET}.` : `The child does planned thing ${i + 1} by the ${SECRET}.`)),
  samples: [{ page: 1, text: `{child} looked at the ${SECRET}.` }],
  notes: [`Never say who lights the ${SECRET}.`],
};
const kid = { firstName: "Lu", age: 5, pronouns: "they", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] };
const look = { hairAmount: "some", hairColor: "brown", hairTexture: "wavy", eyeColor: "blue", skinTone: "olive" };

let admin: User;
let otherAdmin: User;
let parent: User;
let moon: ThemeListing;
let checks: ReturnType<typeof vi.spyOn>;

const idOf = (r: { ok: boolean; id?: string }) => {
  if (!r.ok || !r.id) throw new Error(`setup: ${JSON.stringify(r)}`);
  return r.id;
};
const newChild = async (user: User, input: object = kid) => idOf(await createChild(user.id, input));
/** One of the user's own stories: Telling the Moon under another name, with changes. */
async function ownStory(user: User, patch: Partial<ThemeConfig> = {}, starter: object = { plan: PLAN }, slug = "lantern-hill") {
  const config = { ...asCustomTheme(moon.config, { id: slug, name: "Lantern Hill" }), starters: [{ ...moon.config.starters![0], plan: undefined, hardPages: undefined, id: slug, title: "Lantern Hill", ...starter }], ...patch };
  return (await db.theme.create({ data: { slug, name: "Lantern Hill", config: config as unknown as Prisma.InputJsonValue, ownerId: user.id, isBuiltIn: false } })).id;
}
const newBookPage = (user: User, sp: { childId?: string; advanced?: string; story?: string | string[] }) => {
  session.user = user;
  return NewBook({ searchParams: Promise.resolve(sp) });
};
const newBook = async (user: User, sp: Parameters<typeof newBookPage>[1]) => renderToStaticMarkup(await newBookPage(user, sp));
const bookPage = (user: User, id: string) => {
  session.user = user;
  return BookPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
};
/** The props a page passes to one of its components (what the browser is sent). */
function propsOf<P>(node: ReactNode, component: (props: P) => ReactNode): P {
  const find = (n: ReactNode): P | null => {
    if (Array.isArray(n)) return n.map(find).find(Boolean) ?? null;
    if (!isValidElement(n)) return null;
    const el = n as ReactElement<P & { children?: ReactNode }>;
    return el.type === component ? el.props : find(el.props.children);
  };
  const props = find(node);
  if (!props) throw new Error("not on the page");
  return props;
}
/** Everything a page passes to any of its components, as text. */
const sent = (node: unknown) => JSON.stringify(node, (key, value) => (key === "type" || key.startsWith("_") ? undefined : value));
const cards = (html: string) => [...html.matchAll(/data-testid="story-([a-z0-9-]+)"/g)].map((m) => m[1]);
const kidLinks = (html: string) => [...html.matchAll(/href="(\/books\/new\?childId=[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
/** What a browser would send for the short form as shown. */
function shownForm(html: string): FormData {
  const form = /<form[^>]*data-testid="simple-book-form"[\s\S]*?<\/form>/.exec(html)![0];
  const fd = new FormData();
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) {
    const name = / name="([^"]*)"/.exec(tag)?.[1];
    if (!name || (/ type="(radio|checkbox)"/.test(tag) && !/ checked=""/.test(tag))) continue;
    fd.append(name, / value="([^"]*)"/.exec(tag)?.[1] ?? "");
  }
  return fd;
}
/** House rules: no dashes, every heading starts with a capital and has no comma. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  const headings = [...html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)].map((m) => m[1]);
  expect(headings.length).toBeGreaterThan(0);
  for (const h of headings) expect(h).toMatch(/^(\d\. )?[A-Z][^,]*$/);
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = `${ADMIN},${OTHER_ADMIN}`;
  process.env.STORY_REVIEW = "true";
  resetConfigCache();
  resetProviders({ moderation: new MockModerationProvider() });
  checks = vi.spyOn(MockModerationProvider.prototype, "check");
  await resetDb();
  await syncBuiltInThemes(true);
  admin = await makeUser(ADMIN);
  otherAdmin = await makeUser(OTHER_ADMIN);
  parent = await makeUser(PARENT);
  moon = (await listThemesForUser(admin.id)).find((t) => t.slug === "telling-the-moon")!;
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAILS;
  process.env.STORY_REVIEW = "false";
  resetConfigCache();
  resetProviders();
  session.user = null;
});

describe("a test book of an admin's own story", () => {
  it("opens the parents' own form with only that story in it, filled in just as a house story is", async () => {
    const child = await newChild(admin);
    const story = await ownStory(admin, { maxCast: 5 }, { plan: PLAN, voice: "quiet-wisdom", length: 24 });
    const html = await newBook(admin, { childId: child, story });
    expect(html).toContain('data-testid="simple-book-form"');
    expect(cards(html)).toEqual(["lantern-hill"]);
    expect(html).toMatch(/<h1[^>]*>A test book for Lu<\/h1>/);
    expect(html).toMatch(new RegExp(`This test book is for your story <a [^>]*href="/themes/${story}">Lantern Hill</a>`));
    // The button waits for "Who else is in the story?", so nothing is primary yet.
    expect(html.match(/ss-btn--primary/g)).toBeNull();
    expect(html).toContain('data-testid="create-book"');
    // Going to add someone and coming back keeps the test book, not only its story's short name.
    expect(html).toContain(encodeURIComponent(`story=${story}`));
    expectHouseRules(html);
    // The same card as the house story it was copied from, except for what the copy changed.
    const house = propsOf(await newBookPage(admin, { childId: child }), SimpleBookForm);
    const test = propsOf(await newBookPage(admin, { childId: child, story }), SimpleBookForm);
    const houseCard = house.stories.find((s) => s.themeId === moon.id)!;
    expect(houseCard.maxCast).toBe(3);
    expect(test.stories).toEqual([
      { ...houseCard, id: "lantern-hill", themeId: story, title: "Lantern Hill", voice: "quiet-wisdom", voiceLabel: test.stories[0].voiceLabel, length: 24, maxCast: 5, picture: null },
    ]);
    expect(test.stories[0].voiceLabel).not.toBe(houseCard.voiceLabel);
    expect(test.stories[0].familyParts).toEqual(moon.config.familyParts);
    expect(test.testStory).toBe(story);
    expect({ ...test, stories: [], startWith: undefined, testStory: undefined }).toEqual({ ...house, stories: [], startWith: undefined });
    // The browser gets the card, never the plan.
    expect(JSON.stringify(test)).not.toContain(SECRET);
  });

  it("has a card without a picture, washed in the story's own colors", async () => {
    const child = await newChild(admin);
    const story = await ownStory(admin);
    const html = await newBook(admin, { childId: child, story });
    const card = /<div[^>]*data-testid="story-lantern-hill"[\s\S]*?<\/label>/.exec(html)![0];
    expect(card).not.toContain("<img");
    const wash = /<span[^>]*data-testid="wash-lantern-hill"[^>]*>/.exec(card)![0];
    expect(wash).toMatch(/class="[^"]*aspect-square[^"]*"/);
    for (const c of moon.config.artDirection.palette.slice(0, 2)) expect(wash).toContain(c);
    // The rest of the card is there too.
    for (const part of ["Lantern Hill", "trait-lantern-hill", 'data-testid="whimsy-meter"']) expect(card).toContain(part);
  });

  it("sends its story, voice and length to the book, which is written with this story's plan", async () => {
    const child = await newChild(admin);
    const story = await ownStory(admin);
    const fd = shownForm(await newBook(admin, { childId: child, story }));
    expect(Object.fromEntries(fd)).toMatchObject({ childId: child, themeId: story, starterId: "lantern-hill", voice: moon.config.starters![0].voice, length: "20", style: HOUSE_STYLE });
    const url = await createBookAction(null, fd).then(
      (r) => JSON.stringify(r),
      (err: { url?: string }) => err.url ?? String(err),
    );
    const book = await db.book.findFirstOrThrow({ where: { userId: admin.id } });
    expect(url).toBe(`/books/${book.id}`);
    expect(book.themeId).toBe(story);
    expect(book.options).toMatchObject({ starterId: "lantern-hill", voice: moon.config.starters![0].voice, length: 20 });
    expect((book.themeSnapshot as unknown as ThemeConfig).starters![0].plan).toEqual(PLAN);
    // What the writer is told, from the book as it was saved.
    expect(approvedPlan(storyContextFor(book), "write")).toContain(`Page 20: The child does planned thing 20 by the ${SECRET}.`);
  });

  it("wins over All options, and leaves the link to them", async () => {
    const child = await newChild(admin);
    const story = await ownStory(admin);
    const html = await newBook(admin, { childId: child, story, advanced: "1" });
    expect(cards(html)).toEqual(["lantern-hill"]);
    expect(html).toContain(`href="/books/new?childId=${child}&amp;advanced=1"`);
  });

  it("asks which child, keeps the story in each link, and offers nobody who can't star in it", async () => {
    const story = await ownStory(admin);
    const lu = await newChild(admin);
    const mia = await newChild(admin, { ...kid, firstName: "Mia" });
    const rosie = await newChild(admin, { ...kid, firstName: "Rosie", age: 0, newborn: true, babyLook: look });
    const dog = idOf(await createPet(admin.id, { firstName: "Biscuit", species: "beagle" }));
    const nana = idOf(await createGrownUp(admin.id, { firstName: "Linda", relationship: "Grandma", pronouns: "she" }));
    // Each of them is offered a book of their own on the ordinary page.
    const ordinary = kidLinks(await newBook(admin, {}));
    expect(ordinary.sort()).toEqual([lu, mia, rosie, dog, nana].map((id) => `/books/new?childId=${id}`).sort());
    const html = await newBook(admin, { story });
    expect(kidLinks(html).sort()).toEqual([lu, mia].map((id) => `/books/new?childId=${id}&story=${story}`).sort());
    expect(html).toMatch(/This test book is for your story <a [^>]*>Lantern Hill<\/a>\. Pick the child who stars in it\./);
    expect(html).not.toMatch(/pet for a story|grandparent|newborn/i);
    expect(html).not.toContain("Add a child first");
    // Adding someone comes back to the same test book.
    const back = /href="\/people\/new\?returnTo=([^"&]+)"/.exec(html)![1];
    expect(safeReturnTo(decodeURIComponent(back))).toBe(`/books/new?story=${story}`);
    expectHouseRules(html);
  });

  it("says to add a child when nobody can star in it, with a link that comes back", async () => {
    const story = await ownStory(admin);
    const empty = await newBook(admin, { story });
    expect(empty).toMatch(/This test book is for your story <a [^>]*>Lantern Hill<\/a>\.<\/p>/);
    const add = /Add a child first: <a [^>]*href="([^"]+)"[^>]*>tell us about the child<\/a>\.<\/p>/.exec(empty)![1].replace(/&amp;/g, "&");
    const url = new URL(add, "https://storystar.test");
    expect([url.pathname, url.searchParams.get("add"), url.searchParams.get("returnTo")]).toEqual(["/people/new", "child", `/books/new?story=${story}`]);
    // A grandparent and a newborn don't count, though each has books of their own.
    await newChild(admin, { ...kid, firstName: "Rosie", age: 0, newborn: true, babyLook: look });
    await createGrownUp(admin.id, { firstName: "Linda", relationship: "Grandma", pronouns: "she" });
    const html = await newBook(admin, { story });
    expect(html).toContain("Add a child first");
    expect(html).toContain("A newborn can&#x27;t star in this story.");
    expect(kidLinks(html)).toEqual([]);
  });

  it("gives a newborn, a pet or a grandparent their ordinary page", async () => {
    const story = await ownStory(admin);
    const rosie = await newChild(admin, { ...kid, firstName: "Rosie", age: 0, newborn: true, babyLook: look });
    const dog = idOf(await createPet(admin.id, { firstName: "Biscuit", species: "beagle" }));
    const nana = idOf(await createGrownUp(admin.id, { firstName: "Linda", relationship: "Grandma", pronouns: "she" }));
    const mom = idOf(await createGrownUp(admin.id, { firstName: "Bina", relationship: "Mom", pronouns: "she" }));
    for (const childId of [rosie, dog, nana, mom]) {
      const html = await newBook(admin, { childId, story });
      expect(html).toBe(await newBook(admin, { childId }));
      expect(html).not.toContain("Lantern Hill");
    }
  });
});

describe("?story= for anyone or anything else", () => {
  it("shows a parent the ordinary page, whoever's story it names, and says nothing", async () => {
    const child = await newChild(parent);
    const admins = await ownStory(admin);
    // A theme the parent made before the builder was locked: theirs, and still not theirs to test.
    const old = await ownStory(parent, {}, { plan: PLAN }, "old-parent-theme");
    for (const sp of [{}, { childId: child }, { childId: child, advanced: "1" }]) {
      const ordinary = await newBook(parent, sp);
      for (const story of [admins, old, "no-such-story"]) expect(await newBook(parent, { ...sp, story })).toBe(ordinary);
      expect(ordinary).not.toMatch(/Lantern Hill|test book|story=/i);
    }
  });

  it("shows an admin the ordinary page for another admin's story, a built-in one, a missing one or two at once", async () => {
    const child = await newChild(admin);
    const mine = await ownStory(admin);
    const theirs = await ownStory(otherAdmin, {}, { plan: PLAN }, "their-story");
    for (const sp of [{}, { childId: child }, { childId: child, advanced: "1" }]) {
      const ordinary = await newBook(admin, sp);
      expect(ordinary).not.toContain('data-testid="test-story"');
      for (const story of [theirs, moon.id, "no-such-story", "", [mine, mine]]) expect(await newBook(admin, { ...sp, story })).toBe(ordinary);
    }
    // The other admin's own page has it.
    expect(cards(await newBook(otherAdmin, { childId: await newChild(otherAdmin), story: theirs }))).toEqual(["their-story"]);
  });

  it("shows the ordinary page for a story made for a newborn, a pet or a grandparent, and for none or two in one theme", async () => {
    const child = await newChild(admin);
    const one = moon.config.starters![0];
    const cases: Array<Partial<ThemeConfig>> = [{ forNewborns: true }, { forPets: true }, { forGrandparents: true }, { starters: [] }, { starters: undefined }, { starters: [one, { ...one, id: "second" }] }];
    for (const [i, patch] of cases.entries()) {
      const story = await ownStory(admin, patch, {}, `not-this-${i}`);
      expect(await newBook(admin, { childId: child, story }), JSON.stringify(patch)).toBe(await newBook(admin, { childId: child }));
      expect(await newBook(admin, { story }), JSON.stringify(patch)).toBe(await newBook(admin, {}));
      expect(testStoryOf({ config: { ...moon.config, ...patch } })).toBeNull();
    }
    // A story that follows the first year is for older children too.
    expect(testStoryOf({ config: { ...moon.config, newbornGrows: true } })?.starter.id).toBe(one.id);
  });
});

describe("a book started with a story that isn't one of its theme's", () => {
  const options = { length: 20, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, instructions: "Please add a red kite." };

  it("is refused in plain words before anything is checked, saved or paid for", async () => {
    const childId = await newChild(parent);
    const refused = { ok: false, message: "We can't find that story any more. Refresh the page and pick a story again." };
    const adminChild = await newChild(admin);
    const garden = (await listThemesForUser(parent.id)).find((t) => t.slug === "wishing-garden")!;
    await ownStory(admin);
    const bare = await ownStory(admin, { starters: undefined }, {}, "bare");
    checks.mockClear();
    // Another theme's story, one that never was, and a story of the admin's.
    for (const starterId of [garden.config.starters![0].id, "no-such-story", "lantern-hill"]) {
      expect(await createAndStartBook(parent.id, { childId, themeId: moon.id, options: { ...options, starterId } })).toEqual(refused);
    }
    // A theme with no ready-made stories has none to pick.
    expect(await createAndStartBook(admin.id, { childId: adminChild, themeId: bare, options: { ...options, starterId: "anything" } })).toEqual(refused);
    expect(checks).not.toHaveBeenCalled();
    expect([await db.book.count(), await db.generationJob.count(), await db.spendLog.count(), await db.rateEvent.count({ where: { kind: "book.start" } })]).toEqual([0, 0, 0, 0]);
  });

  it("starts with one of its own stories, or with none for a brand-new one", async () => {
    const childId = await newChild(parent);
    const own = moon.config.starters![0].id;
    checks.mockClear();
    for (const starterId of [own, undefined]) {
      const res = await createAndStartBook(parent.id, { childId, themeId: moon.id, options: { ...options, starterId } });
      if (!res.ok) throw new Error(res.message);
      expect(storyContextFor(await db.book.findUniqueOrThrow({ where: { id: res.bookId } })).options.starterId).toBe(starterId);
    }
    // These two were checked (the parent's note), so the refusals above really came first.
    expect(checks).toHaveBeenCalledTimes(2);
  });
});

describe("the planned lines on the review screen", () => {
  const NOTE = "Planned lines are from this story&#x27;s outline. Only admins see them. The words are written fresh for each child, so they follow the outline&#x27;s events and not its exact words.";
  /** A book of the user's own planned story, written and waiting to be read. */
  async function reviewed(user: User, { starter = { plan: PLAN } as object, length = 20, theme = undefined as string | undefined } = {}) {
    const childId = await newChild(user);
    const mama = idOf(await createGrownUp(user.id, { firstName: "Bina", nickname: "Mama", relationship: "Mom", pronouns: "she" }));
    const themeId = theme ?? (await ownStory(user, {}, starter, `story-${user.id.slice(-6)}`));
    const starterId = (await listThemesForUser(user.id)).find((t) => t.id === themeId)!.config.starters![0].id;
    const res = await createAndStartBook(user.id, { childId, themeId, options: { length, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "big-hearted", starterId, cast: [{ profileId: mama }] } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: res.bookId } })).status).toBe("story_review");
    return res.bookId;
  }

  it("show an admin what the outline planned under each page's words, with the family's names", async () => {
    const id = await reviewed(admin);
    const html = renderToStaticMarkup(await bookPage(admin, id));
    expect(html.split(NOTE)).toHaveLength(2);
    expect(html.indexOf(NOTE)).toBeLessThan(html.indexOf('data-testid="review-page-1"'));
    for (let n = 1; n <= 20; n++) {
      const card = new RegExp(`<li[^>]*data-testid="review-page-${n}">[\\s\\S]*?</li>`).exec(html)![0];
      const line = /<p class="([^"]*)" data-testid="planned-(\d+)">([^<]*)<\/p>/.exec(card)!;
      expect(line[1].split(" ")).toEqual(expect.arrayContaining(["text-sm", "text-ink-muted"]));
      expect([line[2], line[3]]).toEqual([String(n), n === 2 ? `Planned: Mama shows Lu the ${SECRET}.` : `Planned: The child does planned thing ${n} by the ${SECRET}.`]);
      // Under the words, not over them.
      expect(card.indexOf("planned-")).toBeGreaterThan(card.indexOf('<p class="story'));
    }
    // Word for word what the writer was given.
    const book = await db.book.findUniqueOrThrow({ where: { id } });
    const told = approvedPlan(storyContextFor(book), "write");
    for (const [i, line] of plannedLines(book, 20)!.entries()) expect(told).toContain(`Page ${i + 1}: ${line}\n`);
    // Editing the story afterwards changes nothing: the book has its own copy.
    await db.theme.update({ where: { id: book.themeId }, data: { config: { ...moon.config, id: "changed" } as unknown as Prisma.InputJsonValue } });
    expect(renderToStaticMarkup(await bookPage(admin, id))).toBe(html);
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expectHouseRules(html);
  });

  it("come with a way back to the story, for a book made from one of the admin's own", async () => {
    const note = (html: string) => /<p[^>]*data-testid="story-note"[\s\S]*?<\/p>/.exec(html)?.[0];
    const id = await reviewed(admin);
    const { themeId } = await db.book.findUniqueOrThrow({ where: { id } });
    const open = async () => renderToStaticMarkup(await bookPage(admin, id));
    const html = await open();
    const said = note(html)!;
    expect(said.replace(/<[^>]*>/g, "")).toBe("Changes here are only for this book. To change the story itself, open the story.");
    expect(said).toMatch(new RegExp(`<a class="[^"]*min-h-11[^"]*" href="/themes/${themeId}">open the story</a>`));
    expect(html.indexOf(said)).toBeLessThan(html.indexOf('data-testid="review-page-1"'));
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    // A story without a plan has no planned lines, and what is changed here stays here all the same.
    const bare = await ownStory(admin, {}, {}, "no-plan");
    const plain = renderToStaticMarkup(await bookPage(admin, await reviewed(admin, { theme: bare })));
    expect(plain).not.toContain('data-testid="planned-note"');
    expect(note(plain)).toContain(`href="/themes/${bare}"`);
    // A built-in story, and a brand-new one written in the world of their theme, have no story of theirs behind them.
    expect(note(renderToStaticMarkup(await bookPage(admin, await reviewed(admin, { theme: moon.id }))))).toBeUndefined();
    const book = await db.book.findUniqueOrThrow({ where: { id } });
    expect(storyHrefOf(book, { id: themeId, config: moon.config })).toBe(`/themes/${themeId}`);
    expect(storyHrefOf(book, null)).toBeNull();
    expect(storyHrefOf({ options: { ...(book.options as object), starterId: undefined } }, { id: themeId, config: moon.config })).toBeNull();
    // Theirs no longer: the theme now belongs to someone else.
    await db.theme.update({ where: { id: themeId }, data: { ownerId: otherAdmin.id } });
    expect(note(await open())).toBeUndefined();
  });

  it("never reach a parent, in the page or in what the browser is sent", async () => {
    // A parent's book of a story with a plan, as every book of a published one will be.
    const id = await reviewed(parent);
    expect(JSON.stringify((await db.book.findUniqueOrThrow({ where: { id } })).themeSnapshot)).toContain(SECRET);
    const page = await bookPage(parent, id);
    const html = renderToStaticMarkup(page);
    expect(html).toContain('data-testid="review-page-20"');
    expect(html).not.toMatch(/planned|outline|open the story|only for this book|href="\/themes/i);
    expect(html).not.toContain(SECRET);
    // The parent's own old theme, even: the way to it is for admins.
    expect(sent(page)).not.toMatch(/storyHref|\/themes/);
    // Every prop on the page, and StoryReview's own: the pages carry nothing but their words.
    expect(sent(page)).toContain('"storyNumber":20');
    expect(sent(page)).not.toContain(SECRET);
    for (const p of propsOf(page, StoryReview).pages) expect(Object.keys(p).sort()).toEqual(["id", "storyNumber", "text"]);
    // The same while the pictures are drawn.
    await db.book.update({ where: { id }, data: { status: "generating" } });
    expect(sent(await bookPage(parent, id))).not.toContain(SECRET);
    // The same book, had its owner been an admin, has them: the account is what makes the difference.
    await db.book.update({ where: { id }, data: { status: "story_review" } });
    process.env.ADMIN_EMAILS = PARENT;
    resetConfigCache();
    const now = await bookPage(parent, id);
    expect(renderToStaticMarkup(now)).toContain(SECRET);
    expect(sent(now)).toContain(SECRET);
  });

  it("are left out for a story with no plan, or a plan for another number of pages", async () => {
    for (const id of [await reviewed(admin, { theme: await ownStory(admin, {}, {}, "no-plan-either") }), await reviewed(admin, { length: 12 })]) {
      const html = renderToStaticMarkup(await bookPage(admin, id));
      expect(html).toContain('data-testid="review-page-12"');
      expect(html).not.toMatch(/data-testid="planned-|Planned lines/);
      expect(html).not.toContain(SECRET);
    }
  });

  it("never stop the page from opening when the book's copy of its story can't be read", async () => {
    const id = await reviewed(admin);
    const book = await db.book.findUniqueOrThrow({ where: { id } });
    expect(plannedLines(book, 20)).toHaveLength(20);
    expect(plannedLines(book, 19)).toBeNull();
    expect(plannedLines({ ...book, themeSnapshot: { id: "??" } }, 20)).toBeNull();
  });
});
