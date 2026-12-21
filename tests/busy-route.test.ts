import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { isDatabaseBusy, TRY_LATER_SECONDS } from "@/lib/watch/tryLater";
import { familyIds } from "@/lib/watch/stamps";
import { makeUser, resetDb } from "./helpers";

// The route reads the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getOptionalUser: async () => session.user, getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { GET } from "@/app/api/busy/route";

const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: [], foods: [], activities: ["biking"] }, friends: [] };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };

/** One ask of app/api/busy, as components/AutoRefresh.tsx makes it. */
async function ask(what: string, id = "") {
  const res = await GET(new Request(`http://localhost/api/busy?${new URLSearchParams({ what, id }).toString()}`));
  return { code: res.status, retryAfter: res.headers.get("Retry-After"), cache: res.headers.get("Cache-Control"), body: (await res.json()) as { busy?: boolean; stamp?: string } };
}

/** Lets updatedAt move on (it has millisecond steps). */
const tick = () => new Promise((r) => setTimeout(r, 5));

let parent: User;
let bookId: string;
let childId: string;

beforeEach(async () => {
  await resetDb();
  await syncBuiltInThemes(true);
  resetConfigCache();
  resetProviders();
  parent = await makeUser("parent@example.com");
  const themeId = (await listThemesForUser(parent.id)).find((t) => t.slug === "red-rock-loop")!.id;
  const child = await createChild(parent.id, childInput);
  if (!child.ok) throw new Error("child");
  childId = child.id;
  const res = await createAndStartBook(parent.id, { childId, themeId, options });
  if (!res.ok) throw new Error(res.message);
  bookId = res.bookId;
  await drainQueue();
  session.user = parent;
});
afterEach(() => {
  vi.restoreAllMocks();
  session.user = null;
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
});

describe("what a waiting page asks (app/api/busy)", () => {
  it("a book's pictures: busy while a story page waits for its picture, with a stamp that moves when any page changes", async () => {
    const done = await ask("book", bookId);
    expect(done).toMatchObject({ code: 200, cache: "no-store", body: { busy: false, stamp: expect.any(String) } });
    // Nothing changed: the same stamp, so the page isn't drawn again.
    expect((await ask("book", bookId)).body.stamp).toBe(done.body.stamp);
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
    await tick();
    await db.page.update({ where: { id: page.id }, data: { imageStatus: "pending" } });
    const drawing = await ask("book", bookId);
    expect(drawing.body.busy).toBe(true);
    expect(drawing.body.stamp).not.toBe(done.body.stamp);
    await tick();
    await db.page.update({ where: { id: page.id }, data: { imageStatus: "ready" } });
    const again = await ask("book", bookId);
    expect(again.body).toMatchObject({ busy: false });
    expect(again.body.stamp).not.toBe(drawing.body.stamp);
  });

  it("a quiet ask is one small read: never the page words, scenes or pictures", async () => {
    const findFirst = vi.spyOn(db.book, "findFirst");
    const pages = vi.spyOn(db.page, "findMany");
    await ask("book", bookId);
    expect(findFirst).toHaveBeenCalledTimes(1);
    const args = findFirst.mock.calls[0][0] as { select?: { pages?: { select?: Record<string, boolean> } }; include?: unknown };
    expect(args.include).toBeUndefined();
    expect(Object.keys(args.select?.pages?.select ?? {}).sort()).toEqual(["id", "imageStatus", "kind", "updatedAt"]);
    expect(pages).not.toHaveBeenCalled();
  });

  it("one page's picture: busy while it waits, and its last picture job's end (a failure shows a note) moves the stamp", async () => {
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
    await db.page.update({ where: { id: page.id }, data: { imageStatus: "pending" } });
    const job = await db.generationJob.create({ data: { type: "page.edit", status: "running", payload: {}, userId: parent.id, bookId, pageId: page.id } });
    const first = await ask("page", page.id);
    expect(first.body.busy).toBe(true);
    await db.generationJob.update({ where: { id: job.id }, data: { status: "failed" } });
    const failed = await ask("page", page.id);
    expect(failed.body.stamp).not.toBe(first.body.stamp);
    // Another page's job changes nothing here.
    const other = await db.page.findFirstOrThrow({ where: { bookId, kind: "story", id: { not: page.id } } });
    await db.generationJob.create({ data: { type: "page.illustrate", status: "running", payload: {}, userId: parent.id, bookId, pageId: other.id } });
    expect((await ask("page", page.id)).body.stamp).toBe(failed.body.stamp);
  });

  it("print files: busy only while a job is making them (as the order page counts it) or the printer checks them", async () => {
    expect((await ask("print", bookId)).body.busy).toBe(false);
    const exp = await db.bookExport.create({ data: { bookId, userId: parent.id, productId: "hardcover", provider: "mock", sku: "s", status: "rendering", contentKey: "k" } });
    // A rendering file with no job on it is a try that stopped: not busy, so the page looks again and starts anew.
    const stopped = await ask("print", bookId);
    expect(stopped.body.busy).toBe(false);
    const job = await db.generationJob.create({ data: { type: "book.export", status: "queued", payload: {}, userId: parent.id, bookId } });
    const making = await ask("print", bookId);
    expect(making.body.busy).toBe(true);
    expect(making.body.stamp).not.toBe(stopped.body.stamp);
    await db.generationJob.update({ where: { id: job.id }, data: { status: "succeeded" } });
    await db.bookExport.update({ where: { id: exp.id }, data: { status: "ready", validationStatus: "running" } });
    const checking = await ask("print", bookId);
    expect(checking.body.busy).toBe(true);
    await db.bookExport.update({ where: { id: exp.id }, data: { validationStatus: "passed" } });
    const ready = await ask("print", bookId);
    expect(ready.body.busy).toBe(false);
    expect(ready.body.stamp).not.toBe(checking.body.stamp);
  });

  it("a person's drawings: busy while one is drawn or a chosen one's details are written", async () => {
    expect((await ask("drawing", childId)).body.busy).toBe(false);
    const sheet = await db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, imageKeys: [], status: "generating" } });
    const drawing = await ask("drawing", childId);
    expect(drawing.body.busy).toBe(true);
    await db.characterSheet.update({ where: { id: sheet.id }, data: { status: "draft", imageKeys: ["a.png"] } });
    const ready = await ask("drawing", childId);
    expect(ready.body.busy).toBe(false);
    expect(ready.body.stamp).not.toBe(drawing.body.stamp);
    await db.characterSheet.update({ where: { id: sheet.id }, data: { status: "approved", selectedIndex: 0, bibleStatus: "pending" } });
    expect((await ask("drawing", childId)).body.busy).toBe(true);
  });

  it("a family's drawings: only the people asked about (everyone when none are), and a drawing that starts moves the stamp", async () => {
    const other = await createChild(parent.id, { ...childInput, firstName: "Maya", nickname: undefined });
    if (!other.ok) throw new Error("child");
    const sheet = await db.characterSheet.create({ data: { childId: other.id, style: HOUSE_STYLE, imageKeys: [], status: "generating" } });
    expect((await ask("family", childId)).body.busy).toBe(false);
    expect((await ask("family", `${childId},${other.id}`)).body.busy).toBe(true);
    expect((await ask("family", "")).body.busy).toBe(true);
    const waiting = await ask("family", other.id);
    const job = await db.generationJob.create({ data: { type: "character.sheet", status: "queued", payload: { sheetId: sheet.id }, userId: parent.id, childId: other.id } });
    const queued = await ask("family", other.id);
    expect(queued.body.stamp).not.toBe(waiting.body.stamp);
    // Started: the card says it is being drawn now.
    await db.generationJob.update({ where: { id: job.id }, data: { status: "running" } });
    expect((await ask("family", other.id)).body.stamp).not.toBe(queued.body.stamp);
    // The list is read as the family pages read it: ids only, at most 24.
    expect(familyIds(`${"a".repeat(8)},bad id,${"b".repeat(8)}`)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
    expect(familyIds(Array.from({ length: 30 }, (_, i) => `person${String(i).padStart(4, "0")}`).join(","))).toHaveLength(24);
  });

  it("the cart: busy while a book in it has print files being made", async () => {
    const empty = await ask("cart");
    expect(empty.body.busy).toBe(false);
    await db.cartItem.create({ data: { userId: parent.id, bookId } });
    const added = await ask("cart");
    expect(added.body.stamp).not.toBe(empty.body.stamp);
    await db.bookExport.create({ data: { bookId, userId: parent.id, productId: "hardcover", provider: "mock", sku: "s", status: "rendering", contentKey: "k" } });
    await db.generationJob.create({ data: { type: "book.export", status: "running", payload: {}, userId: parent.id, bookId } });
    expect((await ask("cart")).body.busy).toBe(true);
    // Someone else's cart never shows here.
    session.user = await makeUser("other@example.com");
    expect((await ask("cart")).body).toMatchObject({ busy: false });
  });

  it("an order: busy while it waits for its payment or the printer; its owner and admins may ask", async () => {
    const order = await db.order.create({ data: { userId: parent.id, provider: "mock", bookTitle: "T" } });
    const waiting = await ask("order", order.id);
    expect(waiting.body.busy).toBe(true);
    await tick();
    await db.order.update({ where: { id: order.id }, data: { status: "paid" } });
    const paid = await ask("order", order.id);
    expect(paid.body.busy).toBe(true);
    expect(paid.body.stamp).not.toBe(waiting.body.stamp);
    await db.order.update({ where: { id: order.id }, data: { status: "submitted" } });
    expect((await ask("order", order.id)).body.busy).toBe(false);
    session.user = await makeUser("other@example.com");
    expect((await ask("order", order.id)).code).toBe(404);
    process.env.ADMIN_EMAILS = "owner@example.com";
    resetConfigCache();
    session.user = await makeUser("owner@example.com");
    expect((await ask("order", order.id)).code).toBe(200);
  });

  it("answers 401 signed out, 404 for someone else's book, page, person or order, and 400 for something it doesn't watch", async () => {
    const page = await db.page.findFirstOrThrow({ where: { bookId } });
    session.user = null;
    expect((await ask("book", bookId)).code).toBe(401);
    session.user = await makeUser("other@example.com");
    for (const [what, id] of [["book", bookId], ["page", page.id], ["print", bookId], ["drawing", childId]]) expect((await ask(what, id)).code, what).toBe(404);
    expect((await ask("everything", bookId)).code).toBe(400);
  });

  it("a busy database answers 503 with Retry-After, and the page keeps what it shows", async () => {
    vi.spyOn(db.book, "findFirst").mockRejectedValueOnce(Object.assign(new Error("Timed out fetching a new connection from the connection pool."), { code: "P2024" }));
    const busy = await ask("book", bookId);
    expect(busy.code).toBe(503);
    expect(busy.retryAfter).toBe(String(TRY_LATER_SECONDS));
    // Anything else is logged and answers 500, still without a page of its own.
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    vi.spyOn(db.book, "findFirst").mockRejectedValueOnce(new Error("boom"));
    expect((await ask("book", bookId)).code).toBe(500);
    expect(error).toHaveBeenCalledWith("Couldn't tell a page whether its work changed", { what: "book", err: "boom" });
  });
});

describe("which database errors mean busy (lib/watch/tryLater.ts)", () => {
  it("takes Prisma's connection and timeout codes, and the messages without one", () => {
    for (const code of ["P1001", "P1002", "P1008", "P1017", "P2024", "P2028"]) expect(isDatabaseBusy({ code }), code).toBe(true);
    expect(isDatabaseBusy({ errorCode: "P1001" })).toBe(true);
    expect(isDatabaseBusy(new Error("Timed out fetching a new connection from the connection pool."))).toBe(true);
    expect(isDatabaseBusy(new Error("Can't reach database server at `db:5432`"))).toBe(true);
    for (const other of [{ code: "P2002" }, { code: "P2025" }, new Error("Unique constraint failed"), null, "P2024", undefined]) expect(isDatabaseBusy(other)).toBe(false);
  });
});
