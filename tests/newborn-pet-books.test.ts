import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild, createGrownUp, createPet } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { outlineFor, storyContextFor } from "@/lib/books/context";
import { BABY_AGAIN_LOOK, completeGuide, GROWING_BABY_SPECIES, NEWBORN_SPECIES } from "@/lib/books/appearance";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { artDirectionPrompt, blindReadPrompt, describeContext, editorPrompt, manuscriptPrompt, outlinePrompt, revisePrompt, rewritePrompt, whoTheyAre } from "@/lib/providers/anthropic/storyPrompts";
import { buildEditPrompt, buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { castRefsFor } from "@/lib/jobs/handlers/illustrate";
import { familyPartFor, familyPartLabels, HOUSE_STYLE, NEWBORN_PART, playsBaby } from "@/lib/schemas/theme";
import type { ThemeConfig } from "@/lib/schemas/theme";
import { notAGrandparent, type CastMemberSnapshot } from "@/lib/schemas/child";
import type { StoryContext } from "@/lib/providers/story/types";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { PageCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import type { ImageData } from "@/lib/providers/types";
import { makeUser, resetDb, sampleChild, sampleOptions, superhero } from "./helpers";

// The new book page reads the signed-in parent; the cast picker reads the page address from the app router.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
// The switch that shows the pet and "Add family members" wording (off on the live site until slice 4).
const features = vi.hoisted(() => ({ live: true }));
vi.mock("@/lib/features", () => ({
  get FAMILY_EXTRAS_LIVE() {
    return features.live;
  },
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/books/new",
  useSearchParams: () => new URLSearchParams("childId=hero"),
}));

import NewBook from "@/app/books/new/page";
import { SimpleBookForm } from "@/components/SimpleBookForm";
import { CastPicker, examplePart, type CastOption } from "@/components/CastPicker";
import { ChildForm, type ChildFormValues } from "@/components/ChildForm";

const none = { colors: [], animals: [], foods: [], activities: [] };
const baby = { hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive" };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
const scene = (action: string, characters: string[]) => ({ action, characters, setting: "home", mood: "warm", framing: "wide", mustShow: [], continuity: "" });
const page = async (childId?: string) => renderToStaticMarkup(await NewBook({ searchParams: Promise.resolve({ childId }) }));

describe("pets and newborns in books", () => {
  let userId: string;
  let oliverId: string;
  let themeId: string;
  beforeEach(async () => {
    resetProviders();
    features.live = true;
    await resetDb();
    await syncBuiltInThemes(true);
    const user = await makeUser();
    session.user = user;
    userId = user.id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const oliver = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", petName: "Biscuit", petType: "dog", favorites: none, friends: [] });
    if (!oliver.ok) throw new Error("setup");
    oliverId = oliver.id;
  });
  afterEach(() => resetProviders());

  it("a pet stars only in a story made for pets, and a child never in one; a grown-up stars only in a story made for grandparents", async () => {
    const pet = await createPet(userId, { firstName: "Biscuit", species: "beagle", about: "steals socks" });
    const mom = await createGrownUp(userId, { firstName: "Bina", relationship: "Mom", pronouns: "she" });
    if (!pet.ok || !mom.ok) throw new Error("setup");
    const saga = (await listThemesForUser(userId)).find((t) => t.slug === "hearthlight")!.id;
    const sagaOptions = { ...options, length: 24, readingLevel: "6-8", style: "painted-whimsy", starterId: "long-way-home" };
    expect(await createAndStartBook(userId, { childId: pet.id, themeId, options })).toMatchObject({ ok: false, message: "Biscuit is a pet, so Biscuit's book needs a story made for pets. Please pick one of those." });
    expect(await createAndStartBook(userId, { childId: oliverId, themeId: saga, options: sagaOptions })).toMatchObject({ ok: false, message: "That story is made for a pet to star in. Please pick another story for Oliver." });
    // A grown-up who is not a grandparent is told so first, whatever the story.
    for (const id of [saga, themeId]) expect(await createAndStartBook(userId, { childId: mom.id, themeId: id, options: id === saga ? sagaOptions : options })).toMatchObject({ ok: false, message: notAGrandparent("Bina") });

    // The pet's own book: the star's frozen details say what kind of animal it is.
    const made = await createAndStartBook(userId, { childId: pet.id, themeId: saga, options: { ...sagaOptions, cast: [{ profileId: oliverId }] } });
    if (!made.ok) throw new Error(made.message);
    const book = await db.book.findUniqueOrThrow({ where: { id: made.bookId } });
    expect(book.childSnapshot).toMatchObject({ kind: "pet", species: "beagle", about: "steals socks", firstName: "Biscuit", age: 0 });
    expect(storyContextFor(book).child).toMatchObject({ kind: "pet", species: "beagle" });

    const pick = await page();
    expect(pick).toContain("Whose book is it?");
    expect(pick).toContain(`/books/new?childId=${oliverId}`);
    // Pets are offered on their own: a story made for pets exists.
    expect(pick).toContain("Or a pet in its own adventure");
    expect(pick).toContain("Pick a child, or a pet for a story made for pets.");
    expect(pick).toContain(`childId=${pet.id}`);
    expect(pick).not.toContain(`childId=${mom.id}`);
    // A pet's page offers only the stories made for pets, starring the pet.
    const petPage = await page(pet.id);
    expect(petPage).toContain("A new book starring Biscuit");
    expect(petPage).toContain("The Long Way Home");
    expect(petPage).not.toContain("story-snow-house");
    expect(petPage).toContain('name="readingLevel" value="6-8"');
    expect(petPage).toContain('name="length" value="24"');
    // A budgie can't star in the saga (it walks, carries and digs): refused, and not offered.
    const kiwi = await createPet(userId, { firstName: "Kiwi", species: "budgie" });
    if (!kiwi.ok) throw new Error("setup");
    expect(await createAndStartBook(userId, { childId: kiwi.id, themeId: saga, options: sagaOptions })).toMatchObject({ ok: false, message: "Kiwi is a budgie. The stories made for pets star a four-legged pet like a dog or a cat, so Kiwi can join a child's book instead." });
    expect(await page()).not.toContain(`childId=${kiwi.id}`);
    expect(await page(kiwi.id)).toMatch(/Books star a child, and pets join in/);
    // A child's page never offers the pet saga; a grown-up's page says how grown-ups join a book.
    expect(await page(oliverId)).not.toContain("The Long Way Home");
    expect(await page(mom.id)).toMatch(/Books are made for a child/);
  });

  it("until the family page is live, the book pages keep the grown-up wording and the plain Add a grown-up link", async () => {
    features.live = false;
    const pick = await page();
    expect(pick).toContain("Pick one, then add grown-ups to the story in the next step.");
    expect(pick).not.toMatch(/pets/);
    // With his pet on the list there is someone to pick; without, nobody yet.
    expect(await page(oliverId)).not.toContain("No one else yet");
    await db.childProfile.update({ where: { id: oliverId }, data: { petName: null } });
    const book = await page(oliverId);
    expect(book).toMatch(/<a [^>]*href="\/people\/new"[^>]*>Add a grown-up<\/a>/);
    expect(book).not.toContain("returnTo");
    expect(book).not.toContain("Add family members");
    expect(book).toContain("No one else yet. Add a grown-up (like Mom or Grandpa) to make a story about them and Oliver together.");
    // Switched on, the same page offers the family page and comes back here afterwards.
    features.live = true;
    const live = await page(oliverId);
    expect(live).toMatch(/<a [^>]*href="\/people\/new\?returnTo=%2Fbooks%2Fnew%3FchildId%3Dhero%26story%3D[\w-]+"[^>]*>Add family members<\/a>/);
    expect(live).toContain("No one else yet. Add a grown-up (like Mom or Grandpa) or a pet to make a story about them and Oliver together.");
  });

  it("until pets are live, the child form never sends parents to add their pet in Family & friends", () => {
    const blank: ChildFormValues = { firstName: "", nickname: "", age: "", pronouns: "", colors: "", animals: "", foods: "", activities: "", petName: "", petType: "", friends: "", lesson: "", newborn: false, babyHair: "", babyHairColor: "", babyHairTexture: "", babyEyeColor: "", babySkinTone: "", babyDetails: "" };
    features.live = false;
    const off = renderToStaticMarkup(createElement(ChildForm, { initial: blank }));
    expect(off).not.toContain("To draw the pet from photos");
    expect(off).not.toContain("This is a newborn baby");
    expect(off).toContain('name="petType"');
    features.live = true;
    const on = renderToStaticMarkup(createElement(ChildForm, { initial: blank }));
    expect(on).toContain("To draw the pet from photos, add them in Family &amp; friends.");
    expect(on).toContain("This is a newborn baby");
  });

  it("a pet and a newborn in the cast keep who they are in the book's snapshot", async () => {
    const pet = await createPet(userId, { firstName: "Pepper", species: "Tabby cat", pronouns: "she" });
    const max = await createChild(userId, { firstName: "Max", age: 0, newborn: true, babyLook: baby, pronouns: "he", favorites: none, friends: [] });
    if (!pet.ok || !max.ok) throw new Error("setup");
    const res = await createAndStartBook(userId, { childId: oliverId, themeId, options: { ...options, cast: [{ profileId: pet.id }, { profileId: max.id }] } });
    if (!res.ok) throw new Error(res.message);
    const ctx = storyContextFor(await db.book.findUniqueOrThrow({ where: { id: res.bookId } }));
    expect(ctx.cast).toEqual([
      expect.objectContaining({ id: pet.id, kind: "pet", name: "Pepper", species: "Tabby cat" }),
      expect.objectContaining({ id: max.id, kind: "child", name: "Max", age: 0, newborn: true }),
    ]);
    expect(ctx.cast![0].age).toBeUndefined();
    expect(ctx.cast![0].newborn).toBeUndefined();
    expect(ctx.cast![1].species).toBeUndefined();

    // What the writer is told about them: a real animal that never talks, and a baby who is always held.
    const brief = JSON.parse(describeContext(ctx));
    expect(brief.otherPeopleInTheStory[0].whoTheyAre).toMatch(/^the family's real pet Tabby cat \(an animal, not a person: it does only what a real Tabby cat can do and never talks in words\)$/);
    expect(brief.otherPeopleInTheStory[0].theirPartInThisStory).toBeNull();
    expect(brief.otherPeopleInTheStory[1].whoTheyAre).toMatch(/^a newborn baby, Oliver's baby brother \(cannot walk, crawl, talk or hold things; always held, carried, in a pram or crib, or lying on a blanket\)$/);
    // A pet is never a grown-up: the story still follows the rule for no grown-up.
    expect(brief.family.ifNoGrownUp).toBeTruthy();
    const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
    const art = artDirectionPrompt(ctx, outline, [{ pageNumber: 1, text: "Hi." }]);
    expect(art).toContain("Pepper (the family Tabby cat, a real pet):");
    expect(art).toContain("Max (newborn baby, a real person):");
    expect(art).toContain("The hero: Oliver, age 5.");
    expect(art).toContain("Max is a newborn baby: in every scene, and on the cover, Max is held in someone's arms");
    expect(art).toContain("And a coverScene: the hero in a joyful pose");
  });

  it("the child's typed pet is left out when a pet with the same name or nickname is in the cast", async () => {
    const same = await createPet(userId, { firstName: "BISCUIT", species: "beagle" });
    const nick = await createPet(userId, { firstName: "Sir Biscuit", nickname: "biscuit", species: "beagle" });
    const other = await createPet(userId, { firstName: "Pepper", species: "cat" });
    if (!same.ok || !nick.ok || !other.ok) throw new Error("setup");
    const includePet = async (profileId: string) => {
      const res = await createAndStartBook(userId, { childId: oliverId, themeId, options: { ...options, includePet: true, cast: [{ profileId }] } });
      if (!res.ok) throw new Error(res.message);
      return storyContextFor(await db.book.findUniqueOrThrow({ where: { id: res.bookId } })).options.includePet;
    };
    expect(await includePet(same.id)).toBe(false);
    expect(await includePet(nick.id)).toBe(false);
    // A different animal: both come along.
    expect(await includePet(other.id)).toBe(true);
  });

  it("a book for a newborn: only the newborn story, the newborn rules for the writer, no opening planner, and pictures of a baby", async () => {
    const rosie = await createChild(userId, { firstName: "Rosie", age: 0, newborn: true, babyLook: baby, pronouns: "she", favorites: none, friends: [] });
    const pet = await createPet(userId, { firstName: "Pepper", species: "cat" });
    if (!rosie.ok || !pet.ok) throw new Error("setup");

    // The new book page offers a newborn only the newborn story, and lists the pet in the cast.
    const html = await page(rosie.id);
    expect(html).toContain('data-testid="story-welcome-little-one"');
    // First Year at Home follows the first year, so a newborn can pick it too.
    expect(html).toContain('data-testid="story-best-seat-in-the-house"');
    expect(html).toContain('data-testid="story-littlest-hat"');
    expect(html.match(/data-testid="story-/g)).toHaveLength(3);
    expect(html).toContain("Welcome Little One");
    expect(html).toContain('data-testid="cast-Pepper"');
    expect(html).toContain("/people/new?returnTo=%2Fbooks%2Fnew%3FchildId%3Dhero");
    // Older children never see it.
    const older = await page(oliverId);
    expect(older).not.toContain("story-welcome-little-one");
    expect(older).toContain("story-lumas-glow");

    // Count the opening planner's calls, and record every picture and picture check.
    const story = new MockStoryProvider();
    let setups = 0;
    const planSetup = story.planSetup.bind(story);
    story.planSetup = (...args) => {
      setups++;
      return planSetup(...args);
    };
    const reqs: IllustrationRequest[] = [];
    const checks: PageCheckInput[] = [];
    const image = new MockImageProvider();
    image.generateIllustration = async (req) => {
      reqs.push(req);
      const data = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#abcdef" } }).png().toBuffer();
      const value: ImageData = { data, mimeType: "image/png", width: 100, height: 100 };
      return { value, usage: { provider: "fake", costUsd: 0, imageCalls: 1 } };
    };
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      async checkPhoto() {
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } };
      },
      async checkPage(input) {
        checks.push(input);
        return { value: { likeness: null, story: { score: 1, missing: [] }, ok: true }, usage: { provider: "fake", costUsd: 0 } };
      },
    };
    resetProviders({ story, image, vision, upscaler: new MockUpscaler(), moderation: new MockModerationProvider() });

    const welcome = (await listThemesForUser(userId)).find((t) => t.slug === "welcome-little-one")!;
    const res = await createAndStartBook(userId, {
      childId: rosie.id,
      themeId: welcome.id,
      options: { length: 16, readingLevel: "2-4", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "quiet-wisdom", starterId: "welcome-little-one", cast: [{ profileId: pet.id }] },
    });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId } });
    expect(book.status).toBe("ready");
    expect(setups).toBe(0);
    const outline = outlineFor(book)!;
    expect(outline.setup).toBeUndefined();
    // The hero is locked as a newborn in the character guide, and the cast pet as its own kind.
    expect(outline.characters.find((c) => c.name === "Rosie")?.species).toBe(NEWBORN_SPECIES);
    expect(outline.characters.find((c) => c.name === "Pepper")?.species).toBe("a cat (always this same kind of animal)");

    // The frozen book parses, and every writing step carries the newborn rules.
    const ctx = storyContextFor(book);
    expect(ctx.child).toMatchObject({ firstName: "Rosie", age: 0, newborn: true, babyLook: expect.objectContaining({ hairAmount: "fuzz" }) });
    expect(JSON.parse(describeContext(ctx)).child.age).toBe("a newborn baby, a few weeks old");
    const pages = [{ pageNumber: 1, text: "Rosie yawned." }];
    for (const prompt of [outlinePrompt(ctx), editorPrompt(ctx, outline, pages), rewritePrompt(ctx, outline, pages, [], undefined, "parent", { from: 1, to: 1, note: "More cozy." })]) {
      expect(prompt).toContain("NEWBORN HERO: Rosie is a newborn baby and this book is read aloud to Rosie.");
      expect(prompt).toMatch(/Rosie never walks, crawls, talks, sits up alone, holds or fetches things/);
    }
    expect(editorPrompt(ctx, outline, pages)).toMatch(/^This is a draft picture book for a newborn baby \(/);
    expect(editorPrompt(ctx, outline, pages)).not.toMatch(/0-year-old|too babyish/);
    expect(blindReadPrompt(ctx, pages)).toMatch(/^A picture book for a newborn baby, read aloud\./);
    // The editor judges by the newborn rules: it never asks the baby to choose, set off or solve.
    expect(editorPrompt(ctx, outline, pages)).toContain("Judge this book by the NEWBORN HERO rules above: Rosie never chooses, sets off, tries or solves anything");
    // With no opening plan, the writer is never told the baby sets off.
    expect(manuscriptPrompt(ctx, outline)).toContain("- Open on Rosie's cozy everyday world and what Rosie loves before anything goes wrong.");
    expect(manuscriptPrompt(ctx, outline)).not.toMatch(/why they set off/);
    const art = artDirectionPrompt(ctx, outline, pages);
    expect(art).toContain("The hero: Rosie, a newborn baby.");
    expect(art).toContain("Rosie is a newborn baby: in every scene, and on the cover, Rosie is held in someone's arms, carried in a sling, or lying in a pram, a crib or on a blanket. Never plan Rosie standing, walking, crawling, sitting up alone or holding things.");
    expect(art).toContain("And a coverScene: Rosie snug and content, held close or lying on a soft blanket,");
    expect(art).not.toContain("joyful pose");
    // A parent's change to one page keeps the baby a baby.
    expect(revisePrompt("Rosie yawned.", null, "Make Rosie wave", ctx)).toContain('Rosie is a newborn baby: keep Rosie held, carried or lying down, never walking, crawling, talking, sitting up alone or holding things, and always just "Rosie", never "Baby Rosie".');
    // Books for older children are told nothing about newborns.
    const olderCtx = { ...ctx, child: sampleChild, cast: [] };
    expect(outlinePrompt(olderCtx)).not.toContain("NEWBORN HERO");
    expect(editorPrompt(olderCtx, outline, pages)).toMatch(/for a 5-year-old .*too babyish/s);
    expect(manuscriptPrompt(olderCtx, outline)).toContain("make clear why they set off before the adventure begins.");
    expect(artDirectionPrompt(olderCtx, outline, pages)).toContain("And a coverScene: the hero in a joyful pose");
    // (The outline here is still the newborn book's, so only the rules themselves are checked.)
    expect(artDirectionPrompt(olderCtx, outline, pages)).not.toMatch(/is a newborn baby: in every scene|The hero: Teddy, a newborn/);
    expect(revisePrompt("Teddy ran.", null, "Faster", olderCtx)).not.toMatch(/newborn/i);

    // Every picture and every picture check knows the hero is a newborn.
    expect(reqs.length).toBeGreaterThan(0);
    expect(reqs.every((r) => r.heroNewborn === true)).toBe(true);
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every((c) => c.heroNewborn === true)).toBe(true);
    expect(buildIllustrationPrompt(reqs[0])).toContain("Rosie is a tiny newborn baby on every page: held in someone's arms, carried in a sling, lying in a pram, crib or on a blanket; never standing, walking, crawling, sitting up alone or holding things; always dressed;");
  });

  it("First Year at Home with a newborn hero: the baby grows over the book, in the words, the plans, the pictures and the checks", async () => {
    const rosie = await createChild(userId, { firstName: "Rosalind", nickname: "Rosie", age: 0, newborn: true, babyLook: { hairAmount: "fuzz", hairColor: "brown", eyeColor: "brown", skinTone: "fair" }, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!rosie.ok) throw new Error(JSON.stringify(rosie));
    // Record every picture and picture check.
    const reqs: IllustrationRequest[] = [];
    const checks: PageCheckInput[] = [];
    const image = new MockImageProvider();
    image.generateIllustration = async (req) => {
      reqs.push(req);
      const data = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#abcdef" } }).png().toBuffer();
      const value: ImageData = { data, mimeType: "image/png", width: 100, height: 100 };
      return { value, usage: { provider: "fake", costUsd: 0, imageCalls: 1 } };
    };
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      async checkPhoto() {
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } };
      },
      async checkPage(input) {
        checks.push(input);
        return { value: { likeness: null, story: { score: 1, missing: [] }, ok: true }, usage: { provider: "fake", costUsd: 0 } };
      },
    };
    resetProviders({ story: new MockStoryProvider(), image, vision, upscaler: new MockUpscaler(), moderation: new MockModerationProvider() });
    const firstYear = (await listThemesForUser(userId)).find((t) => t.slug === "best-seat-in-the-house")!.id;
    const made = await createAndStartBook(userId, { childId: rosie.id, themeId: firstYear, options: { length: 12, readingLevel: "2-4", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!made.ok) throw new Error(made.message);
    for (let i = 0; i < 30; i++) {
      await drainQueue();
      const b = await db.book.findUniqueOrThrow({ where: { id: made.bookId } });
      if (b.status === "ready" || b.status === "failed") break;
    }
    const book = await db.book.findUniqueOrThrow({ where: { id: made.bookId } });
    expect(book.status).toBe("ready");
    const ctx = storyContextFor(book);
    const outline = outlineFor(book)!;
    const pages = [{ pageNumber: 1, text: "Rosie came home." }];
    // The words: a baby who grows through the year, led by the story's own rules, never walking or talking.
    for (const prompt of [outlinePrompt(ctx), editorPrompt(ctx, outline, pages)]) {
      expect(prompt).toContain("GROWING BABY: Rosie is a newborn baby and this book, read aloud to Rosie, follows Rosie's first year at home.");
      expect(prompt).toMatch(/later Rosie may sit up \(propped or in a high chair\), crawl/);
      expect(prompt).not.toContain("NEWBORN HERO");
    }
    expect(editorPrompt(ctx, outline, pages)).toContain("Judge this book by the GROWING BABY rules above and this story's own rules");
    expect(revisePrompt("Rosie crawled.", null, "Faster", ctx)).toContain("Rosie is a baby in the first year who grows over this book");
    // The plans: newborn at first, sitting and crawling only once the words say so.
    const art = artDirectionPrompt(ctx, outline, pages);
    expect(art).toContain("Rosie is a baby who grows over this book: plan Rosie at the age each page's words give");
    expect(art).not.toContain("Never plan Rosie standing, walking, crawling, sitting up alone or holding things.");
    // The character guide, every picture and every picture check.
    expect(outline.characters.find((c) => c.name === "Rosie")?.species).toBe(GROWING_BABY_SPECIES);
    expect(reqs.length).toBeGreaterThan(0);
    expect(reqs.every((r) => r.heroNewborn === true && r.heroGrows === true)).toBe(true);
    expect(checks.every((c) => c.heroNewborn === true && c.heroGrows === true)).toBe(true);
    const prompt = buildIllustrationPrompt(reqs[0]);
    expect(prompt).toContain("Rosie is a baby in the first year, drawn from the character sheet as a newborn and growing as this page's scene says");
    expect(prompt).not.toContain("Rosie is a tiny newborn baby on every page");
  });

  it("First Year at Home with an older star: they are the baby of the story in the plans, the pictures and the checks", async () => {
    const reqs: IllustrationRequest[] = [];
    const checks: PageCheckInput[] = [];
    const image = new MockImageProvider();
    const png = () => sharp({ create: { width: 100, height: 100, channels: 3, background: "#abcdef" } }).png().toBuffer();
    image.generateIllustration = async (req) => (reqs.push(req), { value: { data: await png(), mimeType: "image/png", width: 100, height: 100 }, usage: { provider: "fake", costUsd: 0, imageCalls: 1 } });
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      checkPhoto: async () => ({ value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } }),
      checkPage: async (input) => (checks.push(input), { value: { likeness: null, story: { score: 1, missing: [] }, ok: true }, usage: { provider: "fake", costUsd: 0 } }),
    };
    resetProviders({ story: new MockStoryProvider(), image, vision, upscaler: new MockUpscaler(), moderation: new MockModerationProvider() });
    // Oliver is five, and his approved drawing shows him so.
    const key = `users/${userId}/children/${oliverId}/sheets/oliver.png`;
    await getStorage().put(key, await png(), "image/png");
    const bible = { hair: "long red curls to the shoulders", eyes: "green", skinTone: "fair", faceShape: "oval", glasses: "round blue glasses", freckles: "many", signatureOutfit: "a striped shirt and jeans", otherDetails: "" };
    await db.characterSheet.create({ data: { childId: oliverId, style: HOUSE_STYLE, status: "approved", imageKeys: [key], selectedIndex: 0, approvedAt: new Date(), bibleStatus: "ready", bible } });
    const firstYear = (await listThemesForUser(userId)).find((t) => t.slug === "best-seat-in-the-house")!.id;
    const made = await createAndStartBook(userId, { childId: oliverId, themeId: firstYear, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!made.ok) throw new Error(made.message);
    // As the story is once its hard pages are tested: only then is an older star the baby in it (lib/books/newSteps.ts).
    const theme = (await db.book.findUniqueOrThrow({ where: { id: made.bookId } })).themeSnapshot as unknown as ThemeConfig;
    await db.book.update({ where: { id: made.bookId }, data: { themeSnapshot: { ...theme, starters: theme.starters!.map((s) => ({ ...s, hardPages: s.hardPages ?? [{ page: 11, ask: ["Is the baby in the picture held by someone?"] }] })) } as object } });
    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: made.bookId } });
    expect(book.status).toBe("ready");
    const ctx = storyContextFor(book);
    const art = artDirectionPrompt(ctx, outlineFor(book)!, [{ pageNumber: 1, text: "Oliver came home." }]);
    expect(art).toContain("The hero: Oliver, a baby in this story.");
    expect(art).toContain("Oliver is 5 now, but in this story Oliver is the baby, all through.");
    expect(art).toContain("And a coverScene: Oliver, a baby, snug and content, held close");
    expect(completeGuide([{ name: "Oliver", species: "a five-year-old boy", look: "round blue glasses" }], ctx)[0]).toMatchObject({ species: GROWING_BABY_SPECIES, look: BABY_AGAIN_LOOK });
    expect(reqs.every((r) => r.heroNewborn && r.heroGrows && r.heroOlderNow)).toBe(true);
    const painted = buildIllustrationPrompt(reqs.find((r) => r.bible)!);
    expect(painted).toContain("who is older there than in this story. Draw Oliver as the baby this child once was");
    expect(painted).toContain("never as old or as big as on the sheet");
    expect(painted).toContain("long red curls to the shoulders (only the color, never the length or style)");
    expect(painted).not.toMatch(/round blue glasses|striped shirt|exactly the same face/);
    const edit = buildEditPrompt({ instruction: "make the blanket blue", style: HOUSE_STYLE, childName: "Oliver", hasCharacterRef: true, textZone: null, heroNewborn: true, heroGrows: true, heroOlderNow: true });
    expect(edit).toContain("take only the hair color, eye color and skin tone from it");
    expect(edit).not.toContain("looking exactly like it");
    expect(checks.every((c) => c.heroNewborn && c.heroGrows)).toBe(true);
    expect(checks.find((c) => c.sheet)!.continuity).toContain("Looking younger and smaller than the sheet");
    // Nobody else is a baby again: the same child in another story, a newborn in this one, a pet or a grandparent.
    expect(playsBaby({ child: ctx.child, theme: superhero() })).toBe(false);
    for (const child of [{ ...ctx.child, newborn: true }, { ...ctx.child, kind: "pet" }, { ...ctx.child, kind: "grownup" }]) expect(playsBaby({ child, theme: ctx.theme })).toBe(false);
  });

  it("a newborn whose description can't be read gets a message to fix it, not an error", async () => {
    const rosie = await createChild(userId, { firstName: "Rosie", age: 0, newborn: true, babyLook: baby, pronouns: "she", favorites: none, friends: [] });
    if (!rosie.ok) throw new Error("setup");
    await db.childProfile.update({ where: { id: rosie.id }, data: { babyLook: { hairAmount: "spiky" } } });
    const res = await createAndStartBook(userId, { childId: rosie.id, themeId, options });
    expect(res).toEqual({ ok: false, message: "Tell us how Rosie looks first: edit Rosie's profile and pick their hair, eyes and skin tone." });
    expect(await db.book.count()).toBe(0);
  });
});

describe("parts, labels and kinds for pets and newborns", () => {
  const parts = { grownUp: "Waits at the door.", youngerChild: "Holds the bucket.", olderChild: "Cheers from the step.", withoutGrownUp: "A voice from the doorway." };
  const pet: CastMemberSnapshot = { id: "p1", kind: "pet", name: "Biscuit", species: "dog", pronouns: "he", characterSheetId: null };
  const max: CastMemberSnapshot = { id: "p2", kind: "child", name: "Max", age: 0, newborn: true, pronouns: "he", characterSheetId: null };
  const mila: CastMemberSnapshot = { id: "p3", kind: "child", name: "Mila", age: 0, newborn: true, pronouns: "she", look: "a newborn baby with no hair yet" };

  it("a newborn always gets the newborn part and a pet gets none", () => {
    expect(familyPartFor(parts, { kind: "pet" }, 5)).toBeUndefined();
    expect(familyPartFor(parts, { kind: "child", age: 0, newborn: true }, 5)).toBe(NEWBORN_PART);
    expect(familyPartFor(undefined, { kind: "child", age: 0, newborn: true }, 5)).toBe(NEWBORN_PART);
    expect(NEWBORN_PART).toMatch(/snuggled in a sling or a pram/);
    // An older brother in a newborn's book plays the older child's part.
    expect(familyPartFor(parts, { kind: "child", age: 4 }, 0)).toBe("Cheers from the step.");
    // Nobody is younger than a newborn, so their book never asks for a younger child.
    expect(familyPartLabels(parts, { heroNewborn: true })).toEqual(["a grown-up", "an older child"]);
    expect(familyPartLabels(parts)).toEqual(["a grown-up", "a younger child", "an older child"]);
  });

  it("a newborn without a drawing is asked to be drawn from the description, not for photos", () => {
    const form = (newborn: boolean) =>
      renderToStaticMarkup(
        createElement(SimpleBookForm, {
          child: { id: "c1", name: "Rosie", age: newborn ? 0 : 4, newborn, petName: null, friend: null },
          style: HOUSE_STYLE,
          readingLevel: "2-4",
          stories: [],
          people: [],
          needsCharacter: true,
          heroReady: false,
        }),
      );
    const baby = form(true);
    expect(baby).toContain("First let&#x27;s draw Rosie from your description. It takes about a minute, and you only do it once.");
    expect(baby).toMatch(/<a [^>]*href="\/children\/c1\/character"[^>]*>Draw Rosie<\/a>/);
    expect(baby).not.toContain("Add photos of Rosie");
    // Greyed out until the drawing is done and the question of who else is in the story has its answer.
    expect(baby).not.toContain("ss-btn--primary");
    expect(baby).toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-book"/);
    expect(form(false)).toContain("Add photos of Rosie");
  });

  it("tells the writer who each one is", () => {
    expect(whoTheyAre(pet, "Oliver")).toBe("the family's real pet dog (an animal, not a person: it does only what a real dog can do and never talks in words)");
    expect(whoTheyAre(mila, "Oliver")).toMatch(/^a newborn baby, Oliver's baby sister \(cannot walk/);
    expect(whoTheyAre({ ...mila, pronouns: "they" }, "Oliver")).toMatch(/^a newborn baby, the new baby in Oliver's family/);
    expect(whoTheyAre({ id: "p4", kind: "child", name: "Ada", age: 7, pronouns: "she" }, "Oliver")).toBe("a child aged 7");
    expect(whoTheyAre({ id: "p5", kind: "grownup", name: "Sam", relationship: "Dad", pronouns: "he" }, "Oliver")).toBe("Dad (a real grown-up in Oliver's life)");
  });

  it("matches a pet in a scene by its name only, never by the word for its kind, and labels each one", async () => {
    const ctx = { child: sampleChild, cast: [pet, max, mila], theme: superhero(), options: sampleOptions } as StoryContext;
    expect(await castRefsFor(ctx, scene("A dog barks at the gate while Teddy waves", ["Teddy", "a dog"]), "Teddy")).toEqual([]);
    const refs = await castRefsFor(ctx, scene("Biscuit naps beside Max and Mila", ["Teddy", "Biscuit", "Max", "Mila"]), "Teddy");
    expect(refs).toEqual([
      { name: "Biscuit", label: "Teddy's dog", kind: "pet", species: "dog", image: null, bible: null },
      { name: "Max", label: "Teddy's baby brother", kind: "child", newborn: true, image: null, bible: null },
      { name: "Mila", label: "Teddy's baby sister", kind: "child", newborn: true, image: null, bible: null, look: "a newborn baby with no hair yet" },
    ]);
    // With no he or she, the label says whose family the baby is in (never "Teddy's new baby").
    const sibling = await castRefsFor({ ...ctx, cast: [{ ...max, name: "Sam", pronouns: "they" }] }, scene("Sam sleeps", ["Teddy", "Sam"]), "Teddy");
    expect(sibling.map((r) => r.label)).toEqual(["the new baby in Teddy's family"]);
    const prompt = buildIllustrationPrompt({
      characterRef: null,
      bible: null,
      childName: "Teddy",
      scene: scene("Biscuit naps beside Max and Mila", ["Teddy", "Biscuit", "Max", "Mila"]),
      style: "crayon",
      aspect: 1,
      textZone: "bottom",
      palette: [],
      label: "Page 1",
      cast: refs,
    });
    expect(prompt).toContain("Biscuit, Teddy's dog, looks like this: a friendly dog. Keep them looking the same on every page. Biscuit is always a real dog with natural animal anatomy, the same size next to Teddy, no clothes unless the scene says so.");
    expect(prompt).toContain("Max, Teddy's baby brother, looks like this: a tiny newborn baby. Keep them looking the same on every page. Max is a tiny newborn baby on every page:");
    expect(prompt).toContain("Mila, Teddy's baby sister, looks like this: a newborn baby with no hair yet.");
    // A hero who is no baby gets no newborn rule.
    expect(prompt).not.toContain("Teddy is a tiny newborn baby");
  });

  it("example parts never ask a newborn hero to help, show or lead anyone", () => {
    const biscuit: CastOption = { id: "p1", name: "Biscuit", label: "dog", kind: "pet", approvedStyles: [], hasLook: true };
    const mom: CastOption = { id: "p2", name: "Bina", label: "Mom", kind: "grownup", approvedStyles: [], hasLook: true };
    for (let i = 0; i < 6; i++) {
      for (const p of [biscuit, mom]) {
        const part = examplePart(p, i, "Rosie", true);
        expect(part).toMatch(/^(Biscuit|Bina) /);
        expect(part).not.toMatch(/adventure|has to help|shows|brave|clue/);
      }
    }
    expect(examplePart(biscuit, 3, "Oliver")).toBe("Biscuit gets into a little mischief, and Oliver has to help.");
    // The picker for a newborn hero renders with the baby's parts in the hint.
    const html = renderToStaticMarkup(
      createElement(CastPicker, { onAnswered: () => {}, heroId: "h", heroName: "Rosie", heroAge: 0, heroNewborn: true, people: [biscuit, mom], style: HOUSE_STYLE, needsCharacter: false, showAbout: false, step: 2, storyParts: { grownUp: "Holds the baby.", youngerChild: "Snuggles close.", olderChild: "Fetches the blanket." } }),
    );
    expect(html).toContain("Choose one or more below. This story has a part for a grown-up and an older child if you add them. We never make up family members.");
    expect(html).toContain("We recommend adding a grown-up.</strong> Stories turn out best with at least one adult in them, like a parent or a grandparent.");
    expect(html).not.toContain("Optional");
    // A grown-up on the list is marked; with none yet, the advice brings its own button.
    expect(html.match(/Recommended/g)).toHaveLength(1);
    expect(html).toMatch(new RegExp(`data-testid="cast-${mom.name}".*Recommended`));
    expect(html).not.toContain("add-grown-up");
    const picker = (over: object) => renderToStaticMarkup(createElement(CastPicker, { onAnswered: () => {}, heroId: "h", heroName: "Theo", heroAge: 5, people: [], style: HOUSE_STYLE, needsCharacter: false, showAbout: false, step: 2, ...over }));
    expect(picker({})).toMatch(/data-testid="no-additional-characters"/);
    expect(picker({ people: [biscuit], storyId: "snow-house" })).toMatch(/href="\/people\/new\?returnTo=[^"]*story%3Dsnow-house"[^>]*data-testid="add-grown-up"|data-testid="add-grown-up"[^>]*href="\/people\/new\?returnTo=[^"]*story%3Dsnow-house"/);
    expect(picker({})).not.toContain("Choose one or more below");
    // The pet and best friend typed on the profile are choices too, once each when they have a profile of their own.
    const typed = picker({ petName: "Biscuit", petType: "dog", friend: "Nico" });
    expect(typed).toContain("Choose one or more below");
    expect(typed).toMatch(/name="includePet"[^>]*>.*Biscuit.*dog.*name="includeFriend"[^>]*>.*Nico.*best friend/);
    expect(typed).not.toMatch(/name="include(Pet|Friend)"[^>]*checked/);
    expect(typed).not.toContain("No one else yet");
    expect(picker({ people: [biscuit], petName: "biscuit ", friend: "Nico" })).not.toContain("includePet");
    expect(picker({ people: [{ ...biscuit, name: "Bis", firstName: "Biscuit" }], petName: "Biscuit" })).not.toContain("includePet");
    // Someone else who only shares the name is not the pet.
    expect(picker({ people: [{ ...mom, name: "Max" }], petName: "Max" })).toContain("includePet");
    // A story led by the family's own dog asks for it.
    expect(typed).not.toContain("your dog too");
    expect(picker({ petName: "Biscuit", familyDog: true })).toContain("so choose your dog too.");
    expect(picker({ people: [mom], familyDog: true })).toContain("so add your dog too.");
  });

  it("the guide locks a newborn hero listed under their first name, not a second entry under the nickname", () => {
    const guide = completeGuide([{ name: "Rosalind", species: "a little girl", look: "yellow sleepsuit" }], {
      child: { ...sampleChild, firstName: "Rosalind", nickname: "Rosie", newborn: true, petName: undefined },
      options: { ...sampleOptions, includePet: false },
      theme: { ...superhero(), supportingCast: [] },
      cast: [{ ...pet, name: "Biscuit", nickname: "Bis" }],
    });
    expect(guide).toEqual([
      { name: "Rosalind", species: NEWBORN_SPECIES, look: "yellow sleepsuit" },
      { name: "Bis", species: "a dog (always this same kind of animal)", look: "the same colors, size and markings on every page" },
    ]);
  });

  it("the guide locks a cast pet's kind and drops the child's typed pet when it is the same animal", () => {
    const ctx = { child: sampleChild, options: { ...sampleOptions, includePet: true }, theme: { ...superhero(), supportingCast: [] } };
    const typedOnly = completeGuide([], ctx);
    expect(typedOnly.filter((c) => c.name === "Biscuit").map((c) => c.species)).toEqual(["a puppy (always this same kind of animal)"]);
    const both = completeGuide([{ name: "Biscuit", species: "a small brown puppy", look: "floppy ears" }], { ...ctx, cast: [{ ...pet, species: "beagle" }] });
    expect(both.filter((c) => c.name === "Biscuit")).toEqual([{ name: "Biscuit", species: "a beagle (always this same kind of animal)", look: "floppy ears" }]);
  });

  it("a pet in the cast joins the offline story when the child has no typed pet", async () => {
    const p = new MockStoryProvider();
    const ctx = { child: { ...sampleChild, petName: undefined, petType: undefined }, cast: [pet], theme: superhero(), options: { ...sampleOptions, includePet: false } } as StoryContext;
    const res = (await p.generatePages((await p.generateOutline(ctx)).value, ctx)).value;
    expect(res.pages.some((pg) => pg.text.includes("Biscuit"))).toBe(true);
    const newborn = { ...ctx, child: { ...sampleChild, age: 0, newborn: true } };
    expect((await p.generateOutline(newborn)).value.characters[0]).toMatchObject({ name: "Teddy", species: "a newborn baby" });
  });
});
