/** The copy of a book or a character kept with some feedback (lib/feedback/record.ts) and how an admin reads it (lib/feedback/making.ts). */
import type { Prisma, User } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminFeedbackItem from "@/app/admin/feedback/[id]/page";
import HowItWasMade from "@/app/admin/feedback/[id]/made/[record]/page";
import { sortFeedbackAction } from "@/app/admin/feedback/actions";
import BookPage from "@/app/books/[id]/page";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { movePage, requestNewCover, restoreVersion, updatePageText } from "@/lib/books/pages";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { approveSheetOption, deleteCharacterSheet } from "@/lib/characters/service";
import { createChild, deleteChildEverything } from "@/lib/children/service";
import { readOpening } from "@/lib/books/opening";
import { startPreview } from "@/lib/books/preview";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { asText, copyNote, drawingFacts, making } from "@/lib/feedback/making";
import { isWrittenAbout, pictureOf, recordOfBook, recordOfSample, STEP_NAMES, type BookRecord, type PersonRecord } from "@/lib/feedback/record";
import { QUESTIONS } from "@/lib/feedback/rules";
import { addFeedback, answerQuestion, booksToPick, feedbackBoard, giveBook, pagesToPick, sendFeedback, type SentFeedback } from "@/lib/feedback/service";
import { startTesting } from "@/lib/feedback/testers";
import { drainQueue } from "@/lib/jobs/runner";
import { samplesUser } from "@/lib/samples/account";
import { getStorage } from "@/lib/storage";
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
    const view = await buildBookView(await db.book.findUniqueOrThrow({ where: { id: sample.id }, include: { pages: { orderBy: { index: "asc" } } } }), { resolveUrl: (k) => `/samples/teddys-kite/v1/${k.split("/").at(-1)}` });
    await db.sampleBook.create({ data: { storyId: "teddys-kite", bookId: sample.id, title: "Sample", cover: "cover.webp", view: view as unknown as Prisma.InputJsonValue, version: "v1", contentKey: view.contentKey, publishedAt: new Date(Date.now() + 1000) } });
    for (const where of [{ path: "/examples/teddys-kite" }, { path: "/books/new", reading: "sample-teddys-kite" }]) {
      const f = await send({ ...where, storyPage: "2" });
      expect(f).toMatchObject({ bookId: sample.id, storyPage: 2, records: [{ bookId: null, data: { sample: true, title: "Sample", status: "ready", plan: expect.any(Object), cover: `samples/teddys-kite/v1/${sample.coverImageKey!.split("/").at(-1)}` } }] });
      expect(f.records[0].data).not.toHaveProperty("published");
    }
    // Its book is changed after it was published: everyone still reads the published words, with that book's plan.
    const words = sample.pages[1].text;
    await db.page.update({ where: { id: sample.pages[1].id }, data: { text: "New words nobody has read.", version: { increment: 1 } } });
    const changed = (await send({ path: "/examples/teddys-kite", storyPage: "2" })).records[0].data as unknown as BookRecord;
    expect(changed).toMatchObject({ published: "changed", title: "Sample", sample: true, plan: expect.any(Object) });
    expect(changed.pages.find((p) => p.number === 2)).toMatchObject({ words, picture: `samples/teddys-kite/v1/${sample.pages[1].imageKey!.split("/").at(-1)}`, scene: expect.any(Object) });
    expect(JSON.stringify(changed.pages)).not.toContain("New words nobody has read.");
    // The sample is made again from the start: what was said about the old one still shows it.
    await db.book.delete({ where: { id: sample.id } });
    expect(await db.feedbackRecord.count({ where: { bookId: null } })).toBe(3);
    const gone = await send({ path: "/examples/teddys-kite", storyPage: "2" });
    expect(gone).toMatchObject({ bookId: null, storyPage: 2, records: [{ data: { published: "gone", title: "Sample", star: { firstName: "Teddy" }, steps: [] } }] });
    session.user = admin;
    const html = await madePage(gone.id, gone.records[0].id);
    for (const s of ["deleted since, so how it was made isn&#x27;t here", "They meant this one"]) expect(html, s).toContain(s);
    // Never by its public address, which leads to the new picture once the sample is published again.
    expect(html).not.toMatch(/src="\/samples\//);
    expect(asText(gone, gone.records[0].data as unknown as BookRecord, () => "noon")).toMatch(/## The book then\nReady to read, copied noon\. One of/);
    expect(making(gone.records[0].data as unknown as BookRecord, String).pages).toHaveLength(17);
  });

  it("is never of someone else's book, and a page the book hasn't got is left out", async () => {
    const theirs = await made(await makeUser("parent@example.com"));
    for (const about of [{ path: `/books/${theirs.id}` }, { path: "/", reading: theirs.id }, { path: `/books/${theirs.id}/pages/${theirs.pages[0].id}` }]) expect(await send({ ...about, storyPage: "1" })).toMatchObject({ bookId: null, storyPage: null, records: [] });
    const mine = await made();
    for (const storyPage of ["99", "x", "-1", ""]) expect((await send({ path: `/books/${mine.id}`, storyPage })).storyPage, storyPage).toBeNull();
    // On the page where one of its pages is changed, that is the one, unless they say it is about the whole book.
    expect((await send({ path: `/books/${mine.id}/pages/${mine.pages[6].id}`, storyPage: "all" })).storyPage).toBeNull();
    expect(await pagesToPick(tester, `/books/${mine.id}/pages/${mine.pages[6].id}`)).toMatchObject({ ref: mine.id, page: 7 });
    expect(await pagesToPick(tester, `/books/${mine.id}`)).toMatchObject({ page: null });
    expect(await pagesToPick(tester, `/books/${theirs.id}`)).toBeNull();
    expect((await send({ path: `/books/${mine.id}/pages/${mine.pages[6].id}` })).storyPage).toBe(7);
  });

  it("follows a sample's pages that were moved after it was published, and says when its pictures were planned again", async () => {
    const book = await made(await samplesUser());
    const [one, two] = book.pages;
    const owner = book.userId;
    expect((await updatePageText(owner, one.id, "The first page has new words.")).ok).toBe(true);
    const whole = () => db.book.findUniqueOrThrow({ where: { id: book.id }, include: { pages: { orderBy: { index: "asc" } } } });
    const view = await buildBookView(await whole(), { resolveUrl: (k) => `/samples/teddys-kite/v1/${k.split("/").at(-1)}` });
    await db.sampleBook.create({ data: { storyId: "teddys-kite", bookId: book.id, title: "Sample", cover: "cover.webp", view: view as unknown as Prisma.InputJsonValue, version: "v1", contentKey: view.contentKey, publishedAt: new Date() } });
    await new Promise((r) => setTimeout(r, 5));
    expect((await movePage(owner, one.id, "down")).ok).toBe(true);
    await db.generationJob.create({ data: { type: "page.illustrate", status: "succeeded", finishedAt: new Date(), payload: { note: "since then" }, userId: owner, bookId: book.id, pageId: one.id } });
    // A cover that is painted by trying an old step again isn't the one they saw.
    await db.generationJob.updateMany({ where: { bookId: book.id, type: "book.cover" }, data: { finishedAt: new Date() } });
    await db.book.update({ where: { id: book.id }, data: { coverImageKey: "users/x/another-cover.png" } });
    const r = (await recordOfSample("teddys-kite"))!;
    const own = (key: string | null) => `samples/teddys-kite/v1/${key!.split("/").at(-1)}`;
    expect(r).toMatchObject({ published: "changed", status: "ready", cover: own(book.coverImageKey) });
    expect(r.steps.map((s) => s.type)).not.toContain("book.cover");
    const m = making(r, () => "noon");
    expect(m.pages[1]).toMatchObject({ words: "The first page has new words.", picture: own(one.imageKey), firstWords: one.text, earlier: [] });
    expect(m.pages[2]).toMatchObject({ words: two.text, picture: own(two.imageKey) });
    expect(m.pages.flatMap((p) => p.plan.filter(([n]) => n === "Moved"))).toEqual([]);
    // Each keeps its own steps, up to that day.
    expect(m.pages[1].history.filter((h) => h.includes("Painted the picture"))).toHaveLength(1);
    expect(m.steps.join()).not.toContain("since then");
    // Drawn again from new plans: the old pictures aren't shown beside those.
    await db.book.update({ where: { id: book.id }, data: { status: "generating", outline: { ...(book.outline as object), set: { world: "New hills" }, wholeRedraw: { n: 1, at: new Date().toISOString(), pending: true } } } });
    const again = (await recordOfSample("teddys-kite"))!;
    expect(again).toMatchObject({ published: "replanned", status: "ready" });
    expect(again.pages.every((p) => p.scene === null)).toBe(true);
    expect(making(again, String).set).toEqual([]);
    expect(copyNote(again)).toContain("planned again after that day");
    // The published copy's own files are read as they are, and never lead anywhere else.
    await getStorage().put("samples/teddys-kite/v1/cover.webp", Buffer.from("x"), "image/webp");
    expect(await pictureOf("samples/teddys-kite/v1/cover.webp")).toContain("samples/teddys-kite/v1/cover.webp");
  });

  it("keeps the cover they wrote about when a new one is painted, and only then", async () => {
    const [mine, quiet] = [await made(), await made()];
    await send({ path: `/books/${mine.id}`, storyPage: "0", about: "pictures" });
    expect([await isWrittenAbout(mine.id), await isWrittenAbout(quiet.id)]).toEqual([true, false]);
    for (const b of [mine, quiet]) expect(await requestNewCover(tester.id, b.id, "brighter")).toMatchObject({ ok: true });
    await drainQueue();
    const now = await db.book.findUniqueOrThrow({ where: { id: mine.id } });
    expect(now.coverImageKey).not.toBe(mine.coverImageKey);
    expect(await getStorage().get(mine.coverImageKey!)).toBeTruthy();
    expect(await getStorage().get(quiet.coverImageKey!)).toBeNull();
  });

  it("is kept of a sample that isn't published yet for the admin working on it, and for nobody else", async () => {
    const owner = await samplesUser();
    const draft = await made(owner);
    await db.sampleDraft.create({ data: { storyId: "teddys-kite", bookId: draft.id, round: "one" } as never });
    const about = { path: "/admin/samples/teddys-kite", reading: draft.id, storyPage: "3" };
    expect(await send({ ...about, user: { ...admin, testerAt: new Date() } })).toMatchObject({ bookId: draft.id, storyPage: 3, records: [{ data: { sample: true } }] });
    expect(await send(about)).toMatchObject({ bookId: null, storyPage: null, records: [] });
  });

  it("keeps nothing that was asked for the drawing of someone who is only in the story", async () => {
    const book = await made();
    const nana = await createChild(tester.id, { firstName: "Rose", nickname: "Nana", age: 7, pronouns: "she", favorites: {}, friends: [] } as never);
    const sheet = await db.characterSheet.create({ data: { childId: (nana as { id: string }).id, style: "bold-comic", note: "a zigzag plaster", status: "approved", imageKeys: ["n.png"], selectedIndex: 0 } });
    await db.book.update({ where: { id: book.id }, data: { castSnapshot: [{ name: "Nana", characterSheetId: sheet.id }] } });
    const { data } = (await send({ path: `/books/${book.id}` })).records[0];
    expect((data as unknown as BookRecord).drawings).toEqual(expect.arrayContaining([{ name: "Nana", picture: "n.png", style: "bold-comic", round: 1 }]));
    expect(JSON.stringify(data)).not.toContain("zigzag");
    // Deleted before they wrote: not shown as one that was never drawn.
    expect((await deleteCharacterSheet(tester.id, sheet.id)).ok).toBe(true);
    expect((await recordOfBook(book.id))!.drawings.map((d) => d.name)).not.toContain("Nana");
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
  it("keeps the drawings they wrote about when another is picked, until the drawing is deleted", async () => {
    const child = await createChild(tester.id, { firstName: "Theodore", age: 5, pronouns: "he", favorites: {}, friends: [] } as never);
    const id = (child as { id: string }).id;
    const draft = async (style: string, about: boolean) => {
      const pictures = [1, 2].map((n) => `users/${tester.id}/children/${id}/${style}-${n}.png`);
      for (const k of pictures) await getStorage().put(k, Buffer.from("x"), "image/png");
      const s = await db.characterSheet.create({ data: { childId: id, style, status: "draft", imageKeys: pictures } });
      if (about) await send({ path: `/children/${id}/character`, about: "pictures", message: "Neither looks like him" });
      expect(await approveSheetOption(tester.id, s.id, 1)).toMatchObject({ ok: true });
      return { sheet: s, first: pictures[0] };
    };
    const written = await draft("painted-whimsy", true);
    const other = await draft("bold-comic", false);
    expect(await getStorage().get(written.first)).toBeTruthy();
    expect(await getStorage().get(other.first)).toBeNull();
    expect((await deleteCharacterSheet(tester.id, written.sheet.id)).ok).toBe(true);
    expect(await getStorage().get(written.first)).toBeNull();
    expect(await db.feedbackRecord.count()).toBe(0);
  });

  it("holds each drawing with how it was asked for, without the ones deleted since, and goes with the last one", async () => {
    const child = await createChild(tester.id, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: {}, friends: [] } as never);
    if (!child.ok) throw new Error("no child");
    const sheet = await db.characterSheet.create({ data: { childId: child.id, style: "painted-whimsy", round: 2, note: "curlier hair", status: "approved", imageKeys: ["a.png", "b.png"], selectedIndex: 1, bible: { hair: "short brown curls", glasses: "none" } } });
    const older = await db.characterSheet.create({ data: { childId: child.id, style: "bold-comic", note: "a rounder chin", status: "approved", imageKeys: ["c.png"], selectedIndex: 0, createdAt: new Date(Date.now() - 60_000) } });
    await db.generationJob.create({ data: { type: "character.sheet", status: "succeeded", payload: { sheetId: older.id, note: "a rounder chin" }, userId: tester.id, childId: child.id } });
    const f = await send({ path: `/children/${child.id}/character`, about: "pictures", message: "His nose is wrong" });
    // One of two drawings is deleted: the copy keeps the other.
    expect((await deleteCharacterSheet(tester.id, older.id)).ok).toBe(true);
    f.records = await db.feedbackRecord.findMany();
    expect(JSON.stringify(f.records)).not.toMatch(/rounder chin|c\.png/);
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
    await db.book.update({ where: { id: book.id }, data: { outline: { ...PLAN, wordsNote: ["Page 7: The rope comes from nowhere."] } } });
    expect(making((await recordOfBook(book.id))!, () => "noon").checks.at(-1)).toMatchObject({ name: "Left for an admin to look at", issues: ["Page 7: The rope comes from nowhere."] });
    expect(m.pictureCheck).toEqual(["Page 1: Teddy: a green coat. Should be: a yellow coat", "Sent to be painted again: page 1"]);
    expect(m.pages).toHaveLength(17);
    expect(m.pages[0]).toMatchObject({ number: 0, label: "The cover", plan: [["The picture", "Teddy holds the kite up high"], ["Had to show", "the red kite"]] });
    // The opening's plan replaced the first one.
    expect(m.pages[1]).toMatchObject({ number: 1, words: book.first.text, issues: ["Story: the kite is missing", "Lowest score: 71% (for looking like the drawings, or for showing what the words say)"] });
    expect(m.pages[1].plan).toEqual(expect.arrayContaining([["What had to happen", "Teddy flies his kite"], ["Why it follows", "It is Saturday"], ["Had to show", "the red kite. a yellow coat"], ["Not in this picture", "Pip"]]));
    expect(m.pages[1].history.join()).toMatch(/noon: Painted the picture/);
    expect(m.steps[0]).toMatch(/^noon: Planned the story/);
  });

  it("follows a page that was moved, words that were changed twice and a picture that was replaced", async () => {
    const book = await withPlan();
    const [one, two] = book.pages;
    await db.book.update({ where: { id: book.id }, data: { dedication: "For Nana", backBlurb: "A windy day out.", outline: { ...PLAN, set: { world: "Low green hills", places: [{ id: "hill", name: "Windy Hill", layout: "one oak on top" }], props: [{ name: "The kite", look: "red with a white tail" }] } } } });
    for (const [version, text, imageKey] of [[1, "First words.", null], [2, "Second words.", "old.png"], [3, "Second words.", "old.png"]] as const) await db.pageVersion.create({ data: { pageId: one.id, version, text, layout: one.layout, textZone: one.textZone, imageKey, note: `Change ${version}` } });
    expect((await movePage(tester.id, one.id, "down")).ok).toBe(true);
    const r = (await recordOfBook(book.id))!;
    const m = making(r, () => "noon");
    const [at1, at2] = [m.pages[1], m.pages[2]];
    expect(at1).toMatchObject({ words: two.text });
    expect(at1.plan).toContainEqual(["Moved", "It was written as page 2"]);
    expect(at1.plan).not.toContainEqual(["What had to happen", "Teddy flies his kite"]);
    // Its plan and what the checks said about it went with it.
    expect(at2).toMatchObject({ words: one.text, firstWords: "First words.", earlier: [{ name: "Until noon", picture: "old.png" }] });
    expect(at2.plan).toEqual(expect.arrayContaining([["Moved", "It was written as page 1"], ["What had to happen", "Teddy flies his kite"]]));
    expect(m.checks[0].issues[0]).toMatch(/^Page 2: Nobody says/);
    expect(m.pictureCheck).toEqual(["Page 2: Teddy: a green coat. Should be: a yellow coat", "Sent to be painted again: page 2"]);
    expect(at2.history).toEqual(expect.arrayContaining(["noon: Change 1 (version 1 until then)", 'noon: Change 2 (version 2 until then)', 'noon: Change 3 (version 3 until then). The words before: "Second words."']));
    expect(m.set).toEqual([["The land", "Low green hills"], ["Windy Hill", "one oak on top"], ["The kite", "red with a white tail"]]);
    expect(m.around).toEqual([["Dedication", "For Nana"], ["Back cover", "A windy day out."]]);
    // The check of the pictures ran after the move, so it went by the new numbers.
    expect(making({ ...r, plan: { ...(r.plan as object), bookCheck: { ...PLAN.bookCheck, moved: { 1: 2, 2: 1 } } } }, String).pictureCheck[1]).toBe("Sent to be painted again: page 1");
    // Moved back: it is where it was written again.
    expect((await movePage(tester.id, one.id, "up")).ok).toBe(true);
    expect(making((await recordOfBook(book.id))!, String).pages.flatMap((p) => p.plan.filter(([n]) => n === "Moved"))).toEqual([]);
    // A picture put back has no score from the one it replaces.
    const old = await db.pageVersion.findFirstOrThrow({ where: { pageId: one.id, version: 2 } });
    expect((await restoreVersion(tester.id, one.id, old.id)).ok).toBe(true);
    expect(await db.page.findUniqueOrThrow({ where: { id: one.id } })).toMatchObject({ imageKey: "old.png", qaScore: null, qaIssues: [] });

    const f = await send({ path: `/books/${book.id}` });
    session.user = admin;
    const html = await madePage(f.id, f.records[0].id);
    for (const s of ["What the pictures share", "Windy Hill", "Its other words", "Pictures it had before"]) expect(html, s).toContain(s);
  });

  it("tells each step as it went, and leaves out what isn't about making the book", async () => {
    const book = await made();
    const job = (type: string, payload: object = {}, more: object = {}) => db.generationJob.create({ data: { type, payload, status: "succeeded", userId: tester.id, bookId: book.id, ...more } });
    await db.generationJob.deleteMany({ where: { bookId: book.id } });
    for (let i = 0; i < 5; i++) await job("book.batch.poll");
    await job("page.revise", { note: "make it rhyme", failed: "The writer was too busy" });
    await job("page.revise", { note: "make it shorter", unchanged: true });
    await job("page.illustrate", { fix: "Draw the coat yellow." }, { pageId: book.pages[0].id, result: { kept: true } });
    for (const type of ["order.submit", "order.status", "book.sweep", "export.booklet", "book.finalize"]) await job(type);
    const { steps } = making((await recordOfBook(book.id))!, () => "noon");
    expect(steps).toEqual([
      "noon: Looked for the overnight pictures (5 times)",
      "noon: Rewrote words when asked (failed). Asked for: make it rhyme. Error: The writer was too busy",
      "noon: Rewrote words when asked. Asked for: make it shorter. It changed nothing",
      "noon: Painted the picture for page 1. Asked for: Draw the coat yellow. The new picture wasn't better, so the old one was kept",
    ]);
    expect(Object.values(STEP_NAMES).every((n) => /^[A-Z][^.]*$/.test(n))).toBe(true);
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
    const copy = await db.feedbackRecord.findFirstOrThrow();
    expect(await madePage(id, copy.id)).toContain("when it was picked here");
    expect(asText(await f(), copy.data as unknown as BookRecord, () => "noon")).toContain("An admin picked the book later");
    // Saved again, or twice at once: still the one copy.
    const again = (o: Record<string, string>) => sortFeedbackAction(form({ id, status: "planned", kind: "confusing", about: "pictures", bookId: book.id, ...o })).then(() => "", (e: { digest?: string }) => decodeURIComponent(e.digest ?? ""));
    expect(await again({})).toContain("saved=1");
    expect(await db.feedbackRecord.findMany({ select: { id: true } })).toEqual([{ id: copy.id }]);
    // A note is kept even when what was picked beside it is gone.
    expect(await again({ adminNote: "Fix the opening", sameAsId: "gone", status: "fixed" })).toContain("The rest is saved");
    expect(await f()).toMatchObject({ status: "fixed" });
    expect(await again({ adminNote: "Fix the opening and the end", bookId: other.id })).toContain("isn't in their list");
    expect(await f()).toMatchObject({ adminNote: "Fix the opening and the end", bookId: book.id });
    // The wrong book was picked: another takes its place, or none.
    const second = await made();
    await again({ bookId: second.id });
    expect(await db.feedbackRecord.findMany({ select: { bookId: true } })).toEqual([{ bookId: second.id }]);
    await again({ bookId: "" });
    expect(await db.feedbackRecord.count()).toBe(0);
    // What is about the pictures can be read on its own.
    expect((await feedbackBoard("planned", "pictures")).rows.map((r) => r.id)).toEqual([id]);
    expect(await feedbackBoard("planned", "site")).toMatchObject({ rows: [], total: 0, counts: { planned: 0 } });
    const rose = await addFeedback(admin, { who: "Rose", kind: "idea", about: "site", message: "Hm" });
    expect(await booksToPick(await db.feedback.findUniqueOrThrow({ where: { id: (rose as { id: string }).id } }))).toEqual([]);
  });
});

describe("a book that isn't bought yet, with its first pages painted", () => {
  const opened = async () => {
    vi.stubEnv("PAY_FIRST", "true");
    vi.stubEnv("FREE_PREVIEW", "on");
    resetConfigCache();
    const child = await createChild(tester.id, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] } as never);
    if (!child.ok) throw new Error("no child");
    const theme = (await listThemesForUser(tester.id)).find((t) => t.slug === "superhero-squad")!;
    const res = await createAndStartBook(tester.id, { childId: child.id, themeId: theme.id, options: { length: 12, readingLevel: "4-6", style: "bold-comic", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    expect(await startPreview(tester.id, res.bookId)).toEqual({ ok: true });
    await drainQueue();
    return db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { preview: true } });
  };

  it("keeps their words, pictures and plans, and how they were made", async () => {
    const book = await opened();
    const opening = readOpening(book.preview!.opening)!;
    const r = (await recordOfBook(book.id))!;
    expect(r).toMatchObject({ title: opening.title, status: "unpaid", cover: book.preview!.coverKey });
    expect(r.pages.map((p) => [p.number, p.words, p.picture, p.status])).toEqual([
      [1, opening.pages[0].text, book.preview!.page1Key, "ready"],
      [2, opening.pages[1].text, book.preview!.page2Key, "ready"],
    ]);
    expect(r.pages[0].scene).toMatchObject({ action: opening.pages[0].scene.action });
    const m = making(r, () => "noon");
    expect(m.pages.map((p) => p.number)).toEqual([0, 1, 2]);
    expect(m.steps.join(" ")).toContain(STEP_NAMES["preview.words"]);
    const painted = (record: BookRecord) => record.steps.filter((s) => s.type === "preview.picture").map((s) => s.page);
    expect(painted(r).sort()).toEqual([0, 1, 2]);
    // Old jobs are emptied: then nobody can tell which picture it was.
    await db.generationJob.updateMany({ where: { type: "preview.picture" }, data: { payload: {} } });
    expect(painted((await recordOfBook(book.id))!).every((p) => p === null)).toBe(true);
    // The book itself is as it was.
    expect(await db.page.count({ where: { bookId: book.id } })).toBe(0);
  });

  it("lets them say which of the two pages it is about", async () => {
    const book = await opened();
    const opening = readOpening(book.preview!.opening)!;
    expect(await pagesToPick(tester, `/books/${book.id}`)).toEqual({ ref: book.id, pages: opening.pages.map((p) => ({ number: p.pageNumber, words: p.text })), page: null });
    expect(await pagesToPick(await makeUser("someone@example.com"), `/books/${book.id}`)).toBeNull();
    expect((await send({ path: `/books/${book.id}`, storyPage: "2" })).storyPage).toBe(2);
    expect((await send({ path: `/books/${book.id}`, storyPage: "7" })).storyPage).toBeNull();
  });
  afterEach(() => {
    vi.stubEnv("PAY_FIRST", "false");
    vi.stubEnv("FREE_PREVIEW", "off");
    resetConfigCache();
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
    // With two pages open it asks which.
    const open = renderToStaticMarkup(createElement(FeedbackForm, { path: "/books/x", reading: { ref: "book1", pages, page: [1, 2] } }));
    expect(open).toMatch(/<select name="storyPage" required=""[^>]*><option value="" disabled="" selected="">Page 1 or page 2\?<\/option><option value="all">/);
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
