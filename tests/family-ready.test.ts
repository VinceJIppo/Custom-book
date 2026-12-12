import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetProviders } from "@/lib/providers/registry";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import { createChild, createGrownUp } from "@/lib/children/service";
import { addPhoto, startCharacterSheet } from "@/lib/characters/service";
import { approveMany, charactersWaiting, drawingsWaiting } from "@/lib/characters/ready";
import { drainQueue } from "@/lib/jobs/runner";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {} }),
}));
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

import FamilyReady from "@/app/family/ready/page";
import { approveAllAction } from "@/app/family/ready/actions";
import Home from "@/app/page";

const none = { colors: [], animals: [], foods: [], activities: [] };
const STYLE = "painted-whimsy";
const photo = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();
let user: User;

beforeEach(async () => {
  await resetDb();
  user = await makeUser();
  session.user = user;
  resetProviders({ moderation: new MockModerationProvider(), story: new MockStoryProvider(), image: new MockImageProvider(), vision: new MockVisionProvider() });
});
afterEach(() => resetProviders());

async function created(run: Promise<{ ok: boolean; id?: string }>) {
  const res = await run;
  if (!res.ok || !res.id) throw new Error(JSON.stringify(res));
  return res.id;
}

/** A child or grown-up with a photo, whose first drawing is started (and drawn, unless `wait`). */
async function person(name: string, opts: { grownUp?: boolean; wait?: boolean } = {}) {
  const id = opts.grownUp
    ? await created(createGrownUp(user.id, { firstName: name, relationship: "Mom", pronouns: "she" }))
    : await created(createChild(user.id, { firstName: name, age: 5, pronouns: "she", favorites: none, friends: [] }));
  expect((await addPhoto(user.id, id, await photo(), true)).ok).toBe(true);
  const start = await startCharacterSheet(user.id, id, { style: STYLE });
  if (!start.ok) throw new Error(start.message);
  if (!opts.wait) await drainQueue();
  return { id, sheetId: start.sheetId };
}

const form = (entries: Array<[string, string]>) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};
const page = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await FamilyReady({ searchParams: Promise.resolve(sp) }));

describe("who is waiting", () => {
  it("lists each person's newest try: ready, being drawn or failed today, and never a chosen character", async () => {
    const mia = await person("Mia");
    const anna = await person("Anna", { grownUp: true });
    const ben = await person("Ben");
    expect((await approveMany(user.id, [`${ben.sheetId}:0`])).approved).toEqual([ben.id]);
    // A failed try from today shows; one from last week doesn't.
    const ivy = await created(createChild(user.id, { firstName: "Ivy", age: 3, pronouns: "she", favorites: none, friends: [] }));
    await db.characterSheet.create({ data: { childId: ivy, style: STYLE, status: "failed", error: "The artist was busy.", round: 1, imageKeys: [] as unknown as Prisma.InputJsonValue } });
    const old = await created(createChild(user.id, { firstName: "Old", age: 3, pronouns: "he", favorites: none, friends: [] }));
    await db.characterSheet.create({ data: { childId: old, style: STYLE, status: "failed", error: "x", round: 1, imageKeys: [] as unknown as Prisma.InputJsonValue, createdAt: new Date(Date.now() - 8 * 86_400_000) } });

    // Started last, so it is still waiting to be drawn.
    const leo = await person("Leo", { wait: true });
    const cards = await charactersWaiting(user.id);
    expect(cards.map((c) => [c.name, c.status])).toEqual([
      ["Mia", "draft"],
      ["Anna", "draft"],
      ["Ivy", "failed"],
      ["Leo", "generating"],
    ]);
    expect(cards.find((c) => c.childId === mia.id)?.urls).toHaveLength(1);
    expect(cards.find((c) => c.childId === anna.id)).toMatchObject({ subject: "grownup", canDraw: true });
    expect(cards.find((c) => c.childId === leo.id)).toMatchObject({ started: false, urls: [] });
    expect(cards.find((c) => c.childId === ivy)).toMatchObject({ error: "The artist was busy.", canDraw: false });
    expect(await drawingsWaiting(user.id)).toBe(2);
  });

  it("just the people the family screen saved, when it says so, and they stay scoped once used", async () => {
    const mia = await person("Mia");
    const leo = await person("Leo");
    expect((await charactersWaiting(user.id, { only: [leo.id] })).map((c) => c.name)).toEqual(["Leo"]);
    const html = await page({ people: leo.id });
    expect(html).toContain("Use this drawing");
    expect(html).not.toContain(">Mia<");
    expect(html).toContain(`name="people" value="${leo.id}"`);
    // Used: the family view shows Leo as ready, though Mia is still waiting elsewhere on the account.
    const res = await approveAllAction(null, form([["use", `${leo.sheetId}:0`], ["people", leo.id]]));
    expect(res?.done).toBe(`/family/ready?approved=${leo.id}&people=${leo.id}`);
    expect(await page({ approved: leo.id, people: leo.id })).toContain("Your family is ready");
    void mia;
  });

  it("a redraw of someone who already has a character is marked, starts unticked and isn't counted as new", async () => {
    const mia = await person("Mia");
    expect((await approveMany(user.id, [`${mia.sheetId}:0`])).approved).toEqual([mia.id]);
    // Mia's character stays; a new try with a change waits on her page.
    const again = await startCharacterSheet(user.id, mia.id, { style: STYLE, note: "add freckles" });
    if (!again.ok) throw new Error(again.message);
    await drainQueue();
    const [card] = await charactersWaiting(user.id);
    expect(card).toMatchObject({ name: "Mia", status: "draft", replaces: true });
    expect(await drawingsWaiting(user.id)).toBe(0);
    const html = await page();
    expect(html).toContain("Mia already has a character. Using this one replaces it.");
    const box = new RegExp(`<input[^>]*data-testid="use-${mia.id}"[^>]*>`).exec(html)?.[0] ?? "";
    expect(box).not.toContain("checked");
    expect(html).toContain("Tick a drawing to use it");
  });

  it("only this account's people", async () => {
    await person("Mia");
    session.user = user = await makeUser("other@example.com");
    expect(await charactersWaiting(user.id)).toEqual([]);
  });
});

describe("using several drawings at once", () => {
  it("each becomes that person's character, photos deleted as on their own page, and the rest say why", async () => {
    const mia = await person("Mia");
    const anna = await person("Anna", { grownUp: true });
    const someoneElse = await makeUser("other@example.com");
    const theirs = await created(createChild(someoneElse.id, { firstName: "Zed", age: 4, pronouns: "he", favorites: none, friends: [] }));
    const theirSheet = await db.characterSheet.create({ data: { childId: theirs, style: STYLE, status: "draft", round: 1, imageKeys: ["x"] as unknown as Prisma.InputJsonValue } });

    const res = await approveMany(user.id, [`${mia.sheetId}:0`, `${anna.sheetId}:0`, `${theirSheet.id}:0`, "nonsense"]);
    expect(res.approved).toEqual([mia.id, anna.id]);
    expect(res.failed).toEqual({ [theirSheet.id]: "That drawing can't be used any more." });
    for (const id of [mia.id, anna.id]) {
      const p = await db.childProfile.findUniqueOrThrow({ where: { id }, include: { photos: true } });
      expect(p.photos).toEqual([]);
      expect(p.activeCharacterSheetId).not.toBeNull();
    }
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: theirSheet.id } })).toMatchObject({ status: "draft" });
    // Each queued its description, as approving on the character page does.
    expect(await db.generationJob.count({ where: { type: "character.bible", status: "queued" } })).toBe(2);
  });

  it("the button: all used goes to the ready family (keeping where to go next); nothing ticked says so", async () => {
    const mia = await person("Mia");
    const leo = await person("Leo");
    expect(await approveAllAction(null, form([["returnTo", "/books/new"]]))).toEqual({ failed: {}, approved: [], message: "Tick the drawings you want to use first." });
    // The page moves itself (a redirect would remount it and re-tick what was left unticked).
    const res = await approveAllAction(null, form([["use", `${mia.sheetId}:0`], ["use", `${leo.sheetId}:0`], ["returnTo", "/books/new?step=2"]]));
    expect(res).toEqual({ failed: {}, approved: [mia.id, leo.id], done: `/family/ready?approved=${mia.id}%2C${leo.id}&returnTo=%2Fbooks%2Fnew%3Fstep%3D2` });
  });

  it("some not used: the others are, and the list of who was used so far carries on", async () => {
    const mia = await person("Mia");
    const res = await approveAllAction(null, form([["use", `${mia.sheetId}:0`], ["use", "cmxbogusbogusbogus00000:0"], ["approvedBefore", "cmxearlierearlier0000000"]]));
    expect(res).toEqual({
      failed: { cmxbogusbogusbogus00000: "That drawing can't be used any more." },
      approved: ["cmxearlierearlier0000000", mia.id],
      message: "We used the others. The ones still here say why they weren't used.",
    });
  });
});

describe("the page", () => {
  it("shows every new drawing ticked, one Use button for all of them, and who is still being drawn", async () => {
    const mia = await person("Mia");
    await person("Anna", { grownUp: true });
    await person("Leo", { wait: true });
    const html = await page();
    expect(html).toContain("Your new characters");
    expect(html).toContain("Drawing 1 character");
    expect(html.match(/data-testid="ready-draft"/g)).toHaveLength(2);
    expect(html.match(/data-testid="ready-generating"/g)).toHaveLength(1);
    expect(html).toContain("Leo is next in line.");
    const box = new RegExp(`<input[^>]*data-testid="use-${mia.id}"[^>]*>`).exec(html)?.[0] ?? "";
    expect(box).toContain('form="approve-all"');
    expect(box).toContain(`value="${mia.sheetId}:0"`);
    expect(box).toContain('checked=""');
    expect(html).toMatch(/<button class="ss-btn ss-btn--primary" data-testid="use-all">Use these 2<\/button>/);
    // One persimmon button on the page.
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(html).toContain(`href="/children/${mia.id}/character"`);
  });

  it("once used, shows the family with their characters and the way to a book", async () => {
    const mia = await person("Mia");
    const leo = await person("Leo");
    await approveMany(user.id, [`${mia.sheetId}:0`, `${leo.sheetId}:0`]);
    let html = await page({ approved: `${mia.id},${leo.id}` });
    expect(html).toContain("Your family is ready");
    expect(html).toContain('alt="Mia&#x27;s character"');
    expect(html).toContain('alt="Leo&#x27;s character"');
    expect(html).toMatch(/href="\/books\/new"[^>]*>Start a book</);
    html = await page({ approved: mia.id, returnTo: "/books/new?step=2" });
    expect(html).toMatch(/href="\/books\/new\?step=2"[^>]*>Back to your book</);
    // Someone else's ids show nobody.
    session.user = await makeUser("other@example.com");
    html = await page({ approved: `${mia.id},${leo.id}` });
    expect(html).toContain("Nothing is waiting");
    expect(html).not.toContain("Mia");
  });

  it("the home page says how many drawings are waiting, with a link to them", async () => {
    await person("Mia");
    await person("Leo");
    const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }));
    expect(html).toMatch(/2 new drawings are ready for you to look at\.\s*<a class="ss-link" href="\/family\/ready">See them<\/a>/);
  });
});
