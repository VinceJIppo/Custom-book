import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { deleteBook } from "@/lib/books/deleteBook";
import { storiesOf, storyCounts, storyTotals } from "@/lib/books/storyCounts";
import { deleteChildEverything } from "@/lib/children/service";
import { SAMPLES_EMAIL } from "@/lib/samples/account";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));

import AdminStories from "@/app/admin/stories/page";
import AdminStoriesOf from "@/app/admin/stories/[id]/page";
import AdminUsers from "@/app/admin/users/page";

const ADMIN = "owner@storystar.test";
let themeId: string;
const child = (userId: string) => db.childProfile.create({ data: { userId, firstName: "Theo", age: 5, pronouns: "he", favorites: {}, friends: [] } });

/** A book, with its words written unless `written` is false. */
async function book(userId: string, childId: string, o: { title?: string; status?: string; written?: boolean; at?: string } = {}) {
  const b = await db.book.create({
    data: { userId, childId, themeId, themeSnapshot: {}, childSnapshot: {}, style: "bold-comic", trimSize: "square-8.5", options: {}, title: o.title, status: o.status ?? "ready", ...(o.at ? { createdAt: new Date(o.at) } : {}) },
  });
  // The front pages alone aren't a story.
  await db.page.create({ data: { bookId: b.id, index: 0, kind: "title", layout: "title", text: "Title", textZone: "top" } });
  if (o.written !== false) await db.page.createMany({ data: [1, 2].map((n) => ({ bookId: b.id, index: n, kind: "story", storyNumber: n, layout: "fullBleed", text: "Words", textZone: "bottom" })) });
  return b;
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const list = async (find?: string) => renderToStaticMarkup(await AdminStories({ searchParams: Promise.resolve({ find }) }));
const one = async (id: string) => renderToStaticMarkup(await AdminStoriesOf({ params: Promise.resolve({ id }) }));

beforeEach(async () => {
  await resetDb();
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
  themeId = (await db.theme.create({ data: { slug: `t-${Math.random()}`, name: "The Pinecone Pond", config: {}, isBuiltIn: true } })).id;
  session.user = await makeUser(ADMIN);
});

describe("how many stories an account had written", () => {
  it("counts each book once its words are written, the most stories first", async () => {
    const [ann, bea, cat] = [await makeUser("ann@example.com"), await makeUser("bea@example.com"), await makeUser("cat@example.com")];
    const [a, b] = [await child(ann.id), await child(bea.id)];
    await book(ann.id, a.id, { at: "2026-12-01T12:00:00Z" });
    for (const status of ["ready", "story_review", "failed"]) await book(bea.id, b.id, { status, at: "2026-12-20T12:00:00Z" });
    // Not stories yet.
    await book(bea.id, b.id, { status: "unpaid", written: false });
    await book(bea.id, b.id, { status: "generating", written: false });
    await book(cat.id, (await child(cat.id)).id, { status: "unpaid", written: false });
    const r = await storyCounts();
    expect(r.rows.map((x) => [x.email, x.stories])).toEqual([["bea@example.com", 3], ["ann@example.com", 1]]);
    expect(r).toMatchObject({ accounts: 2, stories: 4 });
    expect(r.none).toBe((await db.user.count({ where: { deletedAt: null, email: { not: SAMPLES_EMAIL } } })) - 2);
    expect(await storiesOf(bea.id)).toMatchObject({ stories: 3, kept: 3, deleted: 0, unpaid: 1, writing: 1 });
    expect([...(await storyTotals([ann.id, bea.id, cat.id]))].sort()).toEqual([[ann.id, 1], [bea.id, 3]].sort());
    expect((await storyTotals([])).size).toBe(0);
  });

  it("leaves out the sample books and deleted accounts", async () => {
    const samples = (await db.user.findUnique({ where: { email: SAMPLES_EMAIL } })) ?? (await makeUser(SAMPLES_EMAIL));
    const gone = await makeUser("gone@example.com");
    await book(samples.id, (await child(samples.id)).id);
    await db.user.update({ where: { id: gone.id }, data: { deletedAt: new Date(), storiesDeleted: 2 } });
    expect((await storyCounts()).rows).toEqual([]);
    expect((await storyCounts("example")).rows).toEqual([]);
    expect(await storiesOf(samples.id)).toBeNull();
    expect(await storiesOf(gone.id)).toBeNull();
  });

  it("keeps counting a story whose book, or whose child, is deleted", async () => {
    const ann = await makeUser("ann@example.com");
    const [theo, mia] = [await child(ann.id), await child(ann.id)];
    const [first] = [await book(ann.id, theo.id), await book(ann.id, theo.id)];
    const unwritten = await book(ann.id, theo.id, { status: "unpaid", written: false });
    await book(ann.id, mia.id);
    await book(ann.id, mia.id);
    await book(ann.id, mia.id, { status: "unpaid", written: false });
    expect(await deleteBook(ann.id, first.id)).toMatchObject({ ok: true });
    expect(await deleteBook(ann.id, unwritten.id)).toMatchObject({ ok: true });
    expect(await storiesOf(ann.id)).toMatchObject({ stories: 4, kept: 3, deleted: 1, unpaid: 1 });
    expect(await deleteChildEverything(ann.id, mia.id)).toMatchObject({ ok: true });
    expect(await storiesOf(ann.id)).toMatchObject({ stories: 4, kept: 1, deleted: 3, unpaid: 0 });
    expect(await deleteChildEverything(ann.id, theo.id)).toMatchObject({ ok: true });
    // With every book gone it is still listed.
    expect((await storyCounts()).rows).toMatchObject([{ email: "ann@example.com", stories: 4, latest: null }]);
    expect((await storyTotals([ann.id])).get(ann.id)).toBe(4);
    expect(text(await list())).toContain("All deleted since");
  });

  it("counts a story while it is written over, when that fails, and when the book is deleted then", async () => {
    const ann = await makeUser("ann@example.com");
    const b = await book(ann.id, (await child(ann.id)).id, { status: "story_review" });
    // As rewriteWholeStory leaves it: no pages until the new words are there.
    await db.page.deleteMany({ where: { bookId: b.id } });
    await db.book.update({ where: { id: b.id }, data: { status: "generating", storyRewrites: { increment: 1 } } });
    expect(await storiesOf(ann.id)).toMatchObject({ stories: 1, writing: 0 });
    await db.book.update({ where: { id: b.id }, data: { status: "failed" } });
    expect((await storyCounts()).rows).toMatchObject([{ email: "ann@example.com", stories: 1 }]);
    expect(await deleteBook(ann.id, b.id)).toMatchObject({ ok: true });
    expect((await storyTotals([ann.id])).get(ann.id)).toBe(1);
  });

  it("finds an account by part of its email, in any case, with or without stories", async () => {
    const ann = await makeUser("ann@example.com");
    await makeUser("bea.annex@example.com");
    await book(ann.id, (await child(ann.id)).id);
    expect((await storyCounts(" ANN ")).rows.map((r) => [r.email, r.stories])).toEqual([["ann@example.com", 1], ["bea.annex@example.com", 0]]);
    await makeUser("jane_doe@example.com");
    await makeUser("janexdoe@example.com");
    expect((await storyCounts("jane_doe"))).toMatchObject({ accounts: 1, rows: [{ email: "jane_doe@example.com" }] });
    expect((await storyCounts("%")).rows).toEqual([]);
    const page = text(await list("Ann"));
    expect(page).toContain('2 accounts with "Ann" in the email.');
    expect(page).toContain("No story yet");
    expect(text(await list("nobody"))).toContain("No account has that in its email.");
  });
});

describe("the pages", () => {
  it("say how many and which, without pictures, words or links to a parent's books", async () => {
    const ann = await makeUser("ann@example.com");
    await db.user.update({ where: { id: ann.id }, data: { testerAt: new Date() } });
    const theo = await child(ann.id);
    const kept = await book(ann.id, theo.id, { title: "Theo and the Pinecone Pond", at: "2026-12-20T18:00:00Z" });
    await book(ann.id, theo.id, { status: "unpaid", written: false });
    const html = await list();
    expect(text(html)).toContain("1 story written for 1 account.");
    expect(text(html)).toMatch(/Tester · Latest started Dec(ember)? 20/);
    expect(html).toContain(`href="/admin/stories/${ann.id}"`);
    const detail = await one(ann.id);
    expect(text(detail)).toMatch(/1 story written .*Theo and the Pinecone Pond The Pinecone Pond · started Dec(ember)? 20/);
    expect(text(detail)).toContain("Not counted: 1 book chosen but not bought yet.");
    expect(text(detail)).toContain("Ready to read");
    expect(detail).not.toContain(kept.id);
    expect(detail).not.toContain("<img");
    expect(html + detail).not.toMatch(/[\u2014\u2013]/);
    // The Users page has each account's count too.
    const users = renderToStaticMarkup(await AdminUsers({ searchParams: Promise.resolve({}) }));
    expect(users).toMatch(new RegExp(`href="/admin/stories/${ann.id}"[^>]*>1 story written<`));
    expect(users).toMatch(new RegExp(`href="/admin/stories/${session.user!.id}"[^>]*>0 stories written<`));
  });

  it("are for admins only", async () => {
    const ann = await makeUser("ann@example.com");
    session.user = ann;
    await expect(list()).rejects.toThrow();
    await expect(one(ann.id)).rejects.toThrow();
    session.user = await db.user.findFirstOrThrow({ where: { email: ADMIN } });
    await expect(one("nobody")).rejects.toThrow();
  });
});
