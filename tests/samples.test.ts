import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sitemap from "@/app/sitemap";
import { GET as wholeBook } from "@/app/api/samples/[story]/route";
import { GET as picture } from "@/app/samples/[story]/[version]/[file]/route";
import { Landing } from "@/components/Landing";
import { SimpleBookForm, type StoryCard } from "@/components/SimpleBookForm";
import { db } from "@/lib/db";
import { placeholderBook } from "@/lib/samplePlaceholders";
import { allStories, forgetSamples, hasSample, sampleBook, sampleHref, sampleHrefs, sampleStories } from "@/lib/samples";
import { sampleStar } from "@/lib/samples/about";
import { SAMPLES_EMAIL } from "@/lib/samples/account";
import { peopleIn, SAMPLE_PEOPLE } from "@/lib/samples/people";
import { checkFieldsForProtectedNames } from "@/lib/safety/protectedNames";
import { buildCharacterSheetPrompt } from "@/lib/providers/image/prompt";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { babyLookText, canStarInGrandparentStory, canStarInPetStory } from "@/lib/schemas/child";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { getStorage } from "@/lib/storage";
import { resetDb } from "./helpers";

// The form reads the page's address, which only a real page has.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/books/new",
  useSearchParams: () => new URLSearchParams("childId=c1"),
}));

const VERSION = "mabc123def456";
const get = async (story: string, version: string, file: string) => picture(new Request("http://localhost/"), { params: Promise.resolve({ story, version, file }) });
const publish = (storyId: string, version = VERSION) =>
  db.sampleBook.create({ data: { storyId, bookId: "book_1", title: `The ${storyId} book`, cover: "cover.webp", view: { title: `The ${storyId} book`, pages: [] }, version, contentKey: "k" } });
const landing = async () => renderToStaticMarkup(createElement(Landing, { signedIn: false, startHref: "/signin", samples: await sampleHrefs() }));

describe("the published sample books", () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());

  it("a story has no link until its sample is published, and then the homepage, the list and the sitemap have it", async () => {
    expect(await sampleHref("lumas-glow")).toBeNull();
    expect(await sampleStories()).toEqual([]);
    expect(await landing()).not.toContain("landing-sample-");

    await publish("before-the-tide");
    await publish("lumas-glow");
    await publish("no-longer-offered");
    // Asked for often, so the list is remembered for a moment. Publishing clears it.
    expect(await hasSample("lumas-glow")).toBe(false);
    forgetSamples();
    expect(await sampleHref("lumas-glow")).toBe("/examples/lumas-glow");
    const order = allStories().map((s) => s.starter.id).filter((id) => ["lumas-glow", "before-the-tide"].includes(id));
    expect((await sampleStories()).map((s) => s.id)).toEqual(order);
    expect((await sampleStories()).find((s) => s.id === "lumas-glow")).toEqual({ id: "lumas-glow", title: "The lumas-glow book", href: "/examples/lumas-glow", cover: `/samples/lumas-glow/${VERSION}/cover.webp` });
    const html = await landing();
    expect(html).toContain('data-testid="landing-sample-lumas-glow"');
    expect(html).not.toContain('data-testid="landing-sample-monster-of-pinecone-pond"');
    const urls = (await sitemap()).map((u) => new URL(u.url).pathname);
    expect(urls).toEqual(expect.arrayContaining(["/examples/lumas-glow", "/examples/before-the-tide"]));
    expect(urls).not.toContain("/examples/no-longer-offered");
  });

  it("reads the list without the books themselves, once for many visitors", async () => {
    await publish("lumas-glow");
    forgetSamples();
    const read = vi.spyOn(db.sampleBook, "findMany");
    await Promise.all([sampleHrefs(), sampleStories(), hasSample("lumas-glow")]);
    await sampleHrefs();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]?.select).toEqual({ storyId: true, title: true, cover: true, version: true });
  });

  it("the homepage shows no samples when the database fails or doesn't answer, and has them again afterwards", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await publish("lumas-glow");
    forgetSamples();
    const read = vi.spyOn(db.sampleBook, "findMany").mockRejectedValueOnce(new Error("Can't reach database server"));
    expect(await landing()).not.toContain("landing-sample-");
    expect(await landing()).toContain("landing-sample-lumas-glow");
    forgetSamples();
    read.mockReturnValueOnce(new Promise(() => undefined) as never);
    const from = Date.now();
    expect(await sampleHrefs()).toEqual({});
    expect(Date.now() - from).toBeLessThan(4000);
  });

  it("what was read before a publish is never remembered after it", async () => {
    let answer!: (rows: unknown[]) => void;
    forgetSamples();
    vi.spyOn(db.sampleBook, "findMany").mockReturnValueOnce(new Promise((r) => (answer = r)) as never);
    const early = sampleHrefs();
    await publish("lumas-glow");
    forgetSamples();
    answer([]);
    expect(await early).toEqual({});
    expect(await sampleHrefs()).toEqual({ "lumas-glow": "/examples/lumas-glow" });
  });

  it("reads one whole book by its story, and nothing for a made-up name", async () => {
    await publish("lumas-glow");
    expect((await sampleBook("lumas-glow"))?.title).toBe("The lumas-glow book");
    expect(await sampleBook("no-such-story")).toBeNull();
    expect(await sampleBook("../../package")).toBeNull();
  });

  it("gives the reader over the form the whole book and who its star is, and 404 when there is none", async () => {
    await publish("lumas-glow");
    const ask = (story: string) => wholeBook(new Request("http://localhost/"), { params: Promise.resolve({ story }) });
    const ok = await ask("lumas-glow");
    expect([ok.status, ok.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await ok.json()).toEqual({ book: { title: "The lumas-glow book", pages: [] }, madeUp: "a made-up child" });
    for (const story of ["before-the-tide", "no-such-story", "../../package"]) expect((await ask(story)).status, story).toBe(404);
  });

  it("gives out the pictures of the version that is public, to keep for good, and nothing else", async () => {
    const storage = getStorage();
    await publish("lumas-glow");
    const old = "mold1234567890";
    for (const key of [`samples/lumas-glow/${VERSION}/cover.webp`, `samples/lumas-glow/${old}/cover.webp`, `samples/lumas-glow/${VERSION}/notes.txt`, "samples/secret.webp", "users/u1/children/c1/photos/p1.jpg"]) await storage.put(key, Buffer.from("a picture"), "image/webp");
    const ok = await get("lumas-glow", VERSION, "cover.webp");
    expect(ok.status).toBe(200);
    expect(Object.fromEntries(ok.headers)).toMatchObject({ "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
    expect(Buffer.from(await ok.arrayBuffer()).toString()).toBe("a picture");
    const refused: Array<[string, string, string]> = [
      ["lumas-glow", VERSION, "page-03.webp"],
      ["lumas-glow", VERSION, "notes.txt"],
      ["lumas-glow", old, "notes.txt"],
      ["lumas-glow", old, "../../secret.webp"],
      ["lumas-glow", VERSION, "../../secret.webp"],
      ["lumas-glow", VERSION, "cover.webp/../../../secret.webp"],
      ["lumas-glow", "..", "secret.webp"],
      ["lumas-glow", `${VERSION}/..`, "cover.webp"],
      ["..", VERSION, "cover.webp"],
      ["before-the-tide", VERSION, "cover.webp"],
      ["lumas-glow", "", ""],
    ];
    const asked = vi.spyOn(storage, "get");
    for (const parts of refused) {
      const res = await get(...parts);
      expect(res.status, parts.join("/")).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    // An earlier version's picture isn't given out: a page opened before the change is sent to the public one's.
    const moved = await get("lumas-glow", old, "cover.webp");
    expect([moved.status, moved.headers.get("location"), moved.headers.get("cache-control"), await moved.text()]).toEqual([307, `/samples/lumas-glow/${VERSION}/cover.webp`, "no-store", ""]);
    // Only a well-formed name of the public version is ever looked for in storage.
    expect(asked.mock.calls.map((c) => c[0])).toEqual([`samples/lumas-glow/${VERSION}/page-03.webp`]);
  });
});

describe("reading a sample while starting a book", () => {
  const card = (id: string, sampleHref: string | null): StoryCard => ({ id, themeId: "t1", title: `The ${id} story`, summary: "s", voice: "classic", voiceLabel: "Classic", trait: null, whimsy: null, length: 16, familyParts: null, picture: null, sampleHref, palette: [] });

  it("each story with a sample has the button on its own card, chosen or not, and the others have none", () => {
    const html = renderToStaticMarkup(
      createElement(SimpleBookForm, {
        child: { id: "c1", name: "Rosie", age: 4, petName: null, friend: null },
        style: HOUSE_STYLE,
        readingLevel: "2-4",
        stories: [card("first", null), card("second", "/examples/second"), card("third", "/examples/third")],
        people: [],
        needsCharacter: false,
        heroReady: true,
      }),
    );
    expect([...html.matchAll(/data-testid="read-sample-([a-z]+)"/g)].map((m) => m[1])).toEqual(["second", "third"]);
    // It works as a plain link before the page's code runs, and isn't inside the label that picks the story.
    expect(html).toMatch(/<\/label><a href="\/examples\/second"[^>]*>Read a sample<span class="sr-only"> of The second story<\/span><\/a>/);
    // The reader isn't open, and the button waits for who else is in the story.
    expect(html).not.toContain("sample-reader");
    expect(html).not.toContain("ss-btn--primary");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-book"/);
  });

  it("says who the made-up star is, for each kind of story", () => {
    const kinds = allStories().map(({ theme, starter }) => ({ id: starter.id, kind: theme.forPets ? "pet" : theme.forGrandparents ? "grandparent" : SAMPLE_PEOPLE[starter.id].star.baby ? "baby" : "child" }));
    expect(new Set(kinds.map((k) => k.kind))).toEqual(new Set(["pet", "grandparent", "baby", "child"]));
    for (const { id, kind } of kinds) {
      const { madeUp, yours } = sampleStar(id);
      expect(yours, id).toBe(`the ${kind} you love`);
      expect(madeUp, id).toBe(`a made-up ${kind === "pet" ? SAMPLE_PEOPLE[id].star.species : kind}`);
    }
  });
});

describe("the made-up people", () => {
  const stories = allStories();
  it("every story has its people chosen, and nobody is in two books", () => {
    expect(stories.map((s) => s.starter.id).filter((id) => !SAMPLE_PEOPLE[id])).toEqual([]);
    const names = Object.values(SAMPLE_PEOPLE).flatMap(peopleIn).map((p) => p.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });
  it.each(Object.entries(SAMPLE_PEOPLE))("%s: people the story can use, with no name it already has", (id, plan) => {
    const story = stories.find((s) => s.starter.id === id);
    expect(story, "the story is offered").toBeTruthy();
    const { theme, starter } = story!;
    // The star its story is made for: a child, or a newborn, a pet or a grandparent.
    expect([plan.star.kind, !!plan.star.baby]).toEqual(theme.forPets ? ["pet", false] : theme.forGrandparents ? ["grownup", false] : ["child", !!theme.forNewborns || !!theme.newbornGrows]);
    if (plan.star.kind === "pet") expect(canStarInPetStory(plan.star.species)).toBe(true);
    if (plan.star.kind === "grownup") expect(canStarInGrandparentStory(plan.star)).toBe(true);
    if (plan.star.kind === "child" && !plan.star.baby) expect(plan.star.age).toBeGreaterThanOrEqual(theme.ageRange[0]);
    expect((plan.family ?? []).length).toBeLessThanOrEqual(3);
    const people = peopleIn(plan);
    const names = people.flatMap((p) => [p.name, ...(p.nickname ?? "").split(" ")]).filter(Boolean);
    const taken = `${starter.title} ${starter.idea} ${theme.supportingCast.map((c) => c.name).join(" ")}`.split(/[^A-Za-z]+/);
    for (const n of names.filter((x) => !["Grandpa", "Grandma", "Nana", "Abuela", "Mom", "Mama", "Dad", "Papa", "Uncle"].includes(x))) expect(taken, n).not.toContain(n);
    for (const p of people) {
      expect(p.look.length, p.name).toBeLessThanOrEqual(240);
      expect((p.about ?? "").length).toBeLessThanOrEqual(300);
      if (p.kind === "grownup") {
        expect(p.relationship).toBeTruthy();
        expect(theme.familyParts?.grownUp).toBeTruthy();
      } else if (p.kind === "pet") {
        expect(p.species).toBeTruthy();
      } else {
        expect(p.age).toEqual(expect.any(Number));
        expect(p.look).toBe(p.baby ? babyLookText(p.baby) : p.look);
        expect(p.baby ?? p.age).toBeTruthy();
      }
    }
    expect(plan.dedication).not.toMatch(/[,\u2013\u2014]/);
    expect(checkFieldsForProtectedNames({ dedication: plan.dedication, looks: people.map((p) => p.look) })).toBeNull();
  });
});

describe("the placeholders for samples still to be made", () => {
  it("every story has one with its own cover picture, page count and a blank for each picture", () => {
    const stories = allStories();
    expect(stories.length).toBeGreaterThanOrEqual(19);
    for (const s of stories) {
      const b = placeholderBook(s);
      expect(b.warnings, b.title).toEqual([]);
      // Still waiting for its picture (npm run theme-samples): until then its card is a wash of its own colors.
      if (s.starter.id === "littlest-hat") expect(b.cover.imageUrl).toBeNull();
      else expect(fs.existsSync(path.join(process.cwd(), "public", b.cover.imageUrl!)), b.title).toBe(true);
      const pages = b.pages.filter((p) => p.kind === "story");
      expect(pages.map((p) => p.storyNumber)).toEqual(Array.from({ length: s.starter.length ?? DEFAULT_STORY_LENGTH }, (_, i) => i + 1));
      expect(pages.every((p) => p.imageUrl?.startsWith("data:image/svg+xml,"))).toBe(true);
      expect(b.pages.length % 2).toBe(0);
    }
  });
});

describe("the samples account's address", () => {
  it("can never exist", () => expect(SAMPLES_EMAIL).toMatch(/\.invalid$/));
});

describe("how the made-up people are drawn", () => {
  it("asks for the same three-view sheet as a customer's character, from the words alone", () => {
    for (const person of Object.values(SAMPLE_PEOPLE).flatMap(peopleIn)) {
      const prompt = buildCharacterSheetPrompt({ subject: person.baby ? "newborn" : person.kind, description: person.look, species: person.species, pronouns: person.pronouns, style: HOUSE_STYLE, variant: 0, hasPhotos: false });
      expect(prompt, person.name).toContain("three times side by side on a plain light background");
      expect(prompt, person.name).toContain(person.look);
      expect(prompt, person.name).toContain("There are no photos.");
      expect(prompt, person.name).not.toMatch(/attached|real (child|grown-up)|neutral everyday|jeans and a/);
      expect(prompt, person.name).not.toContain("..");
    }
  });
});
