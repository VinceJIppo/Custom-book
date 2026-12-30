/** The copy of a book or a character kept with some feedback (lib/feedback/record.ts) and how an admin reads it (lib/feedback/making.ts). */
import type { Prisma, User } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminFeedbackItem from "@/app/admin/feedback/[id]/page";
import HowItWasMade from "@/app/admin/feedback/[id]/made/[record]/page";
import { sortFeedbackAction } from "@/app/admin/feedback/actions";
import BookPage from "@/app/books/[id]/page";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { createAndStartBook } from "@/lib/books/service";
import { deleteCharacterSheet } from "@/lib/characters/service";
import { createChild, deleteChildEverything } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { asText, drawingFacts, making } from "@/lib/feedback/making";
import { recordOfBook, type BookRecord, type PersonRecord } from "@/lib/feedback/record";
import { QUESTIONS } from "@/lib/feedback/rules";
import { addFeedback, answerQuestion, booksToPick, feedbackBoard, giveBook, sendFeedback, type SentFeedback } from "@/lib/feedback/service";
import { startTesting } from "@/lib/feedback/testers";
import { drainQueue } from "@/lib/jobs/runner";
import { samplesUser } from "@/lib/samples/account";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), usePathname: () => "/", useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

const ADMIN = "boss@storystar.test";
let tester: User;
let admin: User;

beforeEach(async () => {
  await resetDb();
  await syncBuiltInThemes();
  vi.stubEnv("ADMIN_EMAILS", ADMIN);
  resetConfigCache();
  admin = await makeUser(ADMIN);
  await startTesting((await makeUser("tester@example.com")).id);
  tester = await db.user.findUniqueOrThrow({ where: { email: "tester@example.com" } });
  session.user = tester;
});

/** A whole book, made by the offline writer and painter. */
async function made(user: User = tester) {
  const child = await createChild(user.id, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: ["otters"], foods: [], activities: [] }, friends: [], lesson: "bravery" } as never);
  if (!child.ok) throw new Error("no child");
  const theme = (await listThemesForUser(user.id)).find((t) => t.slug === "superhero-squad")!;
  const res = await createAndStartBook(user.id, { childId: child.id, themeId: theme.id, options: { length: 16, readingLevel: "4-6", style: "bold-comic", trimSize: "square-8.5", includePet: false, includeFriend: false, instructions: "Let him find a red kite" } });
  if (!res.ok) throw new Error(res.message);
  await drainQueue();
  return db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: { where: { kind: "story" }, orderBy: { index: "asc" } } } });
}
const send = async (more: Partial<SentFeedback>) => {
  const res = await sendFeedback({ user: tester, kind: "confusing", about: "story", message: "Where did the kite come from?", ...more });
  if (!res.ok) throw new Error(res.message);
  return db.feedback.findUniqueOrThrow({ where: { id: res.id }, include: { records: true } });
};
const page = async (el: Promise<unknown>) => renderToStaticMarkup((await el) as never);
const item = (id: string) => page(AdminFeedbackItem({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
const madePage = (id: string, record: string) => page(HowItWasMade({ params: Promise.resolve({ id, record }) }));
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

describe("the copy kept with feedback about a book", () => {
  it("holds the story as they read it, what was chosen, the plan and every step, whatever happens to the book later", async () => {
    vi.stubEnv("RENDER_GIT_COMMIT", "0123456789abcdef");
    const book = await made();
    const page4 = book.pages[3];
    // The tester changed page 4 before writing about it.
    await db.pageVersion.create({ data: { pageId: page4.id, version: 1, text: "The first words of page 4.", layout: page4.layout, textZone: page4.textZone, note: "Text edited" } });
    const f = await send({ path: `/books/${book.id}`, reading: book.id, storyPage: "4" });
    expect(f).toMatchObject({ bookId: book.id, about: "story", storyPage: 4 });
    expect(f.records).toMatchObject([{ bookId: book.id, childId: null }]);
    await db.page.update({ where: { id: page4.id }, data: { text: "Changed since." } });
    await db.generationJob.deleteMany({ where: { bookId: book.id } });

    const r = f.records[0].data as unknown as BookRecord;
    expect(r).toMatchObject({ kind: "book", sample: false, title: book.title, status: "ready", style: "bold-comic", options: { instructions: "Let him find a red kite" }, theme: { id: "superhero-squad" }, star: { nickname: "Teddy", age: 5 } });
    expect(r.pages.filter((p) => p.kind === "story")).toHaveLength(16);
    expect(r.pages.find((p) => p.number === 4)).toMatchObject({ words: page4.text, picture: page4.imageKey, scene: page4.scene, changes: [{ note: "Text edited", words: "The first words of page 4." }] });
    expect(r.plan).toMatchObject({ premise: expect.any(String), pages: expect.any(Array) });
    expect(r.cover).toBe(book.coverImageKey);
    expect(r.steps.map((s) => s.type)).toEqual(expect.arrayContaining(["book.outline", "book.pages", "page.illustrate", "book.cover"]));
    expect(r.steps.find((s) => s.type === "page.illustrate" && s.page === 4)).toMatchObject({ status: "succeeded", tries: 1, model: expect.any(String), site: "0123456789ab" });
    // Never a photo, nor anyone's address.
    expect(JSON.stringify(r)).not.toMatch(/tester@example\.com|\/photos\//);
  });

  it("is kept with an answer, with every book in an order, and with a sample book, which holds nobody real", async () => {
    const book = await made();
    expect(await answerQuestion({ user: tester, question: "pictures", id: book.id, skip: false, message: "His hair changes", storyPage: "0" })).toMatchObject({ ok: true });
    expect(await db.feedback.findFirstOrThrow({ include: { records: true } })).toMatchObject({ source: "pictures", kind: "problem", about: "pictures", storyPage: 0, bookId: book.id, records: [{ bookId: book.id }] });

    const other = await db.book.create({ data: { ...(await db.book.findUniqueOrThrow({ where: { id: book.id }, omit: { id: true } })), title: "Another", outline: {}, options: {} } as unknown as Prisma.BookUncheckedCreateInput });
    const order = await db.order.create({
      data: { userId: tester.id, bookId: book.id, provider: "mock", providerOrderId: "L1", bookTitle: "Two books", status: "delivered", paidAt: new Date(), totalCents: 9000, items: { create: [book, other].map((b) => ({ bookId: b.id, bookTitle: b.title ?? "", quantity: 1 })) as never } },
    });
    expect((await send({ path: `/orders/${order.id}`, about: "print" })).records.map((r) => r.bookId).sort()).toEqual([book.id, other.id].sort());

    const sample = await made(await samplesUser());
    await db.sampleBook.create({ data: { storyId: "teddys-kite", bookId: sample.id, title: "Sample", cover: "cover.webp", view: {}, version: "v1", contentKey: "k" } });
    for (const where of [{ path: "/examples/teddys-kite" }, { path: "/books/new", reading: "sample-teddys-kite" }]) {
      const f = await send({ ...where, storyPage: "2" });
      expect(f).toMatchObject({ bookId: sample.id, storyPage: 2, records: [{ bookId: null, data: { sample: true } }] });
    }
    // The sample is made again from the start: what was said about the old one still shows it.
    await db.book.delete({ where: { id: sample.id } });
    expect(await db.feedbackRecord.count({ where: { bookId: null } })).toBe(2);
    expect((await send({ path: "/examples/teddys-kite" })).records).toEqual([]);
  });

  it("is never of someone else's book, and a page the book hasn't got is left out", async () => {
    const theirs = await made(await makeUser("parent@example.com"));
    for (const about of [{ path: `/books/${theirs.id}` }, { path: "/", reading: theirs.id }, { path: `/books/${theirs.id}/pages/${theirs.pages[0].id}` }]) expect(await send({ ...about, storyPage: "1" })).toMatchObject({ bookId: null, storyPage: null, records: [] });
    const mine = await made();
    for (const storyPage of ["99", "x", "-1", ""]) expect((await send({ path: `/books/${mine.id}`, storyPage })).storyPage, storyPage).toBeNull();
    // On the page where one of its pages is changed, that is the one.
    expect((await send({ path: `/books/${mine.id}/pages/${mine.pages[6].id}` })).storyPage).toBe(7);
  });

  it("goes with the book and with the child, while what was said stays", async () => {
    const [one, two] = [await made(), await made()];
    const about = [await send({ path: `/books/${one.id}` }), await send({ path: `/books/${two.id}` })];
    await db.book.delete({ where: { id: one.id } });
    expect((await db.feedbackRecord.findMany()).map((r) => r.feedbackId)).toEqual([about[1].id]);
    expect((await deleteChildEverything(tester.id, two.childId)).ok).toBe(true);
    expect(await db.feedbackRecord.count()).toBe(0);
    expect(await db.feedback.count()).toBe(2);
  });

  it("never keeps the words from being saved", async () => {
    const book = await made();
    const broken = vi.spyOn(db.feedbackRecord, "create").mockRejectedValue(new Error("the database is busy"));
    const f = await send({ path: `/books/${book.id}` });
    broken.mockRestore();
    expect(f).toMatchObject({ message: "Where did the kite come from?", records: [] });
  });
});

describe("the copy kept with feedback about a character", () => {
  it("holds each drawing with how it was asked for, and goes when a drawing or the person is deleted", async () => {
    const child = await createChild(tester.id, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: {}, friends: [] } as never);
    if (!child.ok) throw new Error("no child");
    const sheet = await db.characterSheet.create({ data: { childId: child.id, style: "painted-whimsy", round: 2, note: "curlier hair", status: "approved", imageKeys: ["a.png", "b.png"], selectedIndex: 1, bible: { hair: "short brown curls", glasses: "none" } } });
    const f = await send({ path: `/children/${child.id}/character`, about: "pictures", message: "His nose is wrong" });
    expect(f).toMatchObject({ bookId: null, records: [{ childId: child.id, bookId: null }] });
    const r = f.records[0].data as unknown as PersonRecord;
    const { who, drawings } = drawingFacts(r, (iso) => iso.slice(0, 4));
    expect(who).toEqual(expect.arrayContaining([["Name", "Teddy"], ["Who", "age 5"]]));
    expect(drawings).toMatchObject([{ name: "Hand-painted whimsy (try 2)", pictures: ["a.png", "b.png"], chosen: 1 }]);
    expect(drawings[0].facts).toEqual(expect.arrayContaining([["Asked for", "curlier hair"], ["State", "picked"], ["How the illustrator was told they look", "hair: short brown curls; glasses: none"]]));
    session.user = admin;
    expect(await item(f.id)).toContain("See how it was made");
    const html = await madePage(f.id, f.records[0].id);
    expect(html).toContain("The one they picked");
    expect((await deleteCharacterSheet(tester.id, sheet.id)).ok).toBe(true);
    expect(await db.feedbackRecord.count()).toBe(0);
    // Someone else's child is never copied.
    session.user = tester;
    const other = await createChild(admin.id, { firstName: "Ava", age: 4, pronouns: "she", favorites: {}, friends: [] } as never);
    expect((await send({ path: `/children/${(other as { id: string }).id}` })).records).toEqual([]);
  });
});

/** A plan and checks as the real writer leaves them. */
const PLAN = {
  premise: "Teddy chases a red kite to the top of Windy Hill.",
  problem: "The kite's string snapped because the wind was too strong.",
  attempts: [{ attempt: "He climbs the oak", whyItFails: "the branch is too thin" }],
  kidSummary: ["Teddy wants his kite.", "But the string snaps."],
  characters: [{ name: "Pip", species: "a small red fox", look: "a blue scarf, no glasses" }],
  pages: [{ pageNumber: 1, beat: "Old plan", summary: "The old first page", causeFromPrevious: "", characters: [] }],
  setup: { homeWorld: "A house by the hill", incitingIncident: "One day the string snapped", pages: [{ pageNumber: 1, beat: "Home", summary: "Teddy flies his kite", causeFromPrevious: "It is Saturday", characters: ["Teddy"] }] },
  editorNotes: [
    {
      verdict: "revise",
      round: "draft",
      overall: "Warm, but the kite appears from nowhere.",
      retellingMatch: 0.62,
      retelling: "He wanted a kite. I don't know why it broke.",
      issues: [
        { page: 0, problem: "The ending rushes.", fix: "Slow it down.", severity: "minor" },
        { page: 1, problem: "Nobody says where the kite came from.", fix: "Show him making it.", severity: "major" },
      ],
    },
    { verdict: "pass", round: "rewrite", overall: "Clear now.", issues: [] },
  ],
  coverScene: { action: "Teddy holds the kite up high", mustShow: ["the red kite"] },
  bookCheck: { breaks: [{ page: 1, subject: "Teddy", seen: "a green coat", expected: "a yellow coat", fix: "Draw it yellow." }], redrawn: [1], flagged: [] },
};

describe("how it was made in plain words", () => {
  const withPlan = async () => {
    const book = await made();
    const first = book.pages[0];
    await db.book.update({ where: { id: book.id }, data: { outline: PLAN } });
    await db.page.update({ where: { id: first.id }, data: { qaScore: 0.71, qaIssues: ["Story: the kite is missing"], scene: { action: "Teddy runs with his kite", characters: ["Teddy", "Pip"], setting: "a grassy hill", mood: "windy", framing: "from below", mustShow: ["the red kite", "a yellow coat"], plan: { lines: ["Teddy: on the hill, facing right."], away: ["Pip"], changed: [] } } } });
    return { ...book, first };
  };

  it("says what the plan was, what a first-time listener understood, what each page had to show and what went wrong", async () => {
    const book = await withPlan();
    const m = making((await recordOfBook(book.id))!, () => "noon");
    expect(m.chosen).toEqual(expect.arrayContaining([["Their own wishes", "Let him find a red kite"], ["Reading level", "Ages 4 to 6"], ["Pictures", "Bold comic"]]));
    expect(m.people).toEqual([["Teddy", "age 5; loves colors: green; animals: otters"]]);
    expect(m.plan).toEqual(expect.arrayContaining([["What goes wrong", PLAN.problem], ["Try 1", "He climbs the oak It fails: the branch is too thin"], ["As a child would tell it", "Teddy wants his kite. But the string snaps."], ["Pip looks like", "a small red fox. a blue scarf, no glasses"]]));
    expect(m.checks).toEqual([
      { name: "First draft: sent back to be fixed", match: "62% of the plan came through to a first-time listener", overall: "Warm, but the kite appears from nowhere.", retelling: "He wanted a kite. I don't know why it broke.", issues: ["Page 1: Nobody says where the kite came from. Fix: Show him making it. (serious)", "The ending rushes. Fix: Slow it down."] },
      { name: "Second draft: passed", match: "", overall: "Clear now.", retelling: "", issues: [] },
    ]);
    expect(m.pictureCheck).toEqual(["Page 1: Teddy: a green coat. Should be: a yellow coat", "Painted again because of it: page 1"]);
    expect(m.pages).toHaveLength(17);
    expect(m.pages[0]).toMatchObject({ number: 0, label: "The cover", plan: [["The picture", "Teddy holds the kite up high"], ["Had to show", "the red kite"]] });
    // The opening's plan replaced the first one.
    expect(m.pages[1]).toMatchObject({ number: 1, words: book.first.text, issues: ["Story: the kite is missing", "Looks like the drawings: 71%"] });
    expect(m.pages[1].plan).toEqual(expect.arrayContaining([["What had to happen", "Teddy flies his kite"], ["Why it follows", "It is Saturday"], ["Had to show", "the red kite. a yellow coat"], ["Not in this picture", "Pip"]]));
    expect(m.pages[1].history.join()).toMatch(/noon: Painted the picture/);
    expect(m.steps[0]).toMatch(/^noon: Planned the story/);
  });

  it("reads a copy with nothing in it, as from a book that never got written", async () => {
    const book = await made();
    await db.page.deleteMany({ where: { bookId: book.id } });
    await db.book.update({ where: { id: book.id }, data: { title: null, outline: {}, options: {}, childSnapshot: {}, castSnapshot: [], themeSnapshot: {}, coverImageKey: null, status: "failed" } });
    const m = making((await recordOfBook(book.id))!, () => "noon");
    expect(m).toMatchObject({ title: "Not named yet", state: "Needs attention", people: [], plan: [], checks: [], pictureCheck: [], pages: [{ number: 0, picture: null }] });
  });

  it("an admin sees the page they meant, all of it on a page of its own, and can copy it as text", async () => {
    const book = await withPlan();
    const f = await send({ path: `/books/${book.id}`, storyPage: "1", screen: "390x844 app bedtime", trail: JSON.stringify([{ at: "2026-12-30T10:00:00Z", path: "/books/new?x=1" }, { at: "2026-12-30T10:01:00Z", error: "Server error 123" }, { at: "never", path: "/" }, { at: "2026-12-30T10:02:00Z", path: "//evil.example" }, null]) });
    expect(f.device).toMatch(/390 x 844, from the home screen, Bedtime$/);
    expect(f.trail).toEqual([{ at: "2026-12-30T10:00:00.000Z", path: "/books/new" }, { at: "2026-12-30T10:01:00.000Z", error: "Server error 123" }]);
    const record = f.records[0].id;
    await expect(madePage(f.id, record)).rejects.toThrow();
    session.user = admin;
    const html = await item(f.id);
    for (const s of ["The story, page 1", book.title!, `/admin/feedback/${f.id}/made/${record}#page-1`, "Making a new book", "Error: Server error 123"]) expect(html, s).toContain(s);
    const all = await madePage(f.id, record);
    for (const s of ["They meant this one", "Where did the kite come from?", "Nobody says where the kite came from.", "I don&#x27;t know why it broke.", "Copy everything", 'id="page-16"']) expect(all, s).toContain(s);
    for (const h of [html, all]) {
      expect(h).not.toMatch(/[\u2013\u2014]/);
      expect(h.match(/ss-btn--primary/g)).toHaveLength(1);
      for (const [, heading] of h.matchAll(/<h[1-3][^>]*>([^<]*)/g)) expect(heading).toMatch(/^[A-Z][^,]*$/);
    }
    await expect(madePage("another", record)).rejects.toThrow();

    const text = asText(f, f.records[0].data as unknown as BookRecord, () => "noon");
    for (const s of ["## What the tester said\nConfusing, about: The story (Page 1)\nWhere did the kite come from?", "## The plan", "What a first-time listener understood: He wanted a kite.", `## Page 1\n${book.first.text}\n`, "## Every step"]) expect(text, s).toContain(s);
    expect(text).not.toMatch(/undefined|\[object|null|tester@example/);
  });

  it("an admin says which book something they were told is about, and gets the same copy", async () => {
    const book = await made();
    const other = await made(await makeUser("parent@example.com"));
    const told = await addFeedback(admin, { who: "tester@example.com", kind: "confusing", about: "story", message: "I got lost" });
    const id = (told as { id: string }).id;
    const f = () => db.feedback.findUniqueOrThrow({ where: { id } });
    expect((await booksToPick(await f())).map((b) => b.id)).toEqual([book.id]);
    expect(await giveBook(id, other.id)).toMatchObject({ ok: false });
    session.user = admin;
    expect(await item(id)).toContain('data-testid="give-book"');
    await sortFeedbackAction(form({ id, status: "planned", kind: "confusing", about: "pictures", bookId: book.id })).catch(() => undefined);
    expect(await f()).toMatchObject({ bookId: book.id, status: "planned", about: "pictures" });
    expect(await db.feedbackRecord.findMany({ select: { bookId: true, feedbackId: true } })).toEqual([{ bookId: book.id, feedbackId: id }]);
    expect(await item(id)).not.toContain('data-testid="give-book"');
    // What is about the pictures can be read on its own.
    expect((await feedbackBoard("planned", "pictures")).rows.map((r) => r.id)).toEqual([id]);
    expect(await feedbackBoard("planned", "site")).toMatchObject({ rows: [], total: 0, counts: { planned: 0 } });
    const rose = await addFeedback(admin, { who: "Rose", kind: "idea", about: "site", message: "Hm" });
    expect(await booksToPick(await db.feedback.findUniqueOrThrow({ where: { id: (rose as { id: string }).id } }))).toEqual([]);
  });
});

describe("what a tester is offered", () => {
  it("the form asks which page when there is a story, with the one in view picked and its first words shown", async () => {
    const pages = [{ number: 1, words: "Teddy had a kite." }, { number: 2, words: "It was as red as a berry and it pulled and pulled at its long string." }];
    const at = (path: string, page: number | null, story = true) => renderToStaticMarkup(createElement(FeedbackForm, { path, reading: story ? { ref: "book1", pages, page } : null }));
    const html = at("/books/x", 2);
    expect(html).toContain('<option value="2" selected="">Page 2: It was as red as a berry and it pulled and pu...</option>');
    expect(html).toContain('<input type="hidden" name="reading" value="book1"/>');
    expect(html).not.toMatch(/name="about"[^>]*checked/);
    expect(html).toContain("a copy of this book as it is now and how it was made");
    // Anywhere else it is about the website, unless they say otherwise.
    const cart = at("/cart", null, false);
    expect(cart).not.toContain('name="storyPage"');
    expect(cart).toMatch(/<input[^>]*name="about"[^>]*checked=""[^>]*value="site"|<input[^>]*value="site"[^>]*checked=""/);
    expect(cart).not.toContain("a copy of");
  });

  it("the finished book asks about its pictures, beside the question about its story", async () => {
    const book = await made();
    const read = () => page(BookPage({ params: Promise.resolve({ id: book.id }), searchParams: Promise.resolve({}) }));
    const shown = await read();
    expect(shown).toContain(QUESTIONS.pictures.ask.slice(0, 20));
    expect(shown).toContain(QUESTIONS.story.ask);
    await answerQuestion({ user: tester, question: "pictures", id: book.id, skip: true, message: "" });
    expect(await read()).not.toContain(QUESTIONS.pictures.ask.slice(0, 20));
    session.user = await db.user.update({ where: { id: tester.id }, data: { testerAt: null } });
    expect(await read()).not.toContain(QUESTIONS.story.ask);
  });
});
