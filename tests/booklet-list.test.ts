import type { User } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import AdminBooklets from "@/app/admin/booklets/page";
import AdminHomePrinting from "@/app/admin/home-printing/page";
import { fileNameOf, listBooklets } from "@/lib/books/booklets";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { createChild } from "@/lib/children/service";
import { db } from "@/lib/db";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { HOUSE_STYLE, HOUSE_THEME_ID } from "@/lib/schemas/theme";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

const OWNER = "owner@storystar.test";

async function finishedBook(userId: string, firstName: string) {
  const themeId = (await listThemesForUser(userId)).find((t) => t.slug === HOUSE_THEME_ID)!.id;
  const child = await createChild(userId, { firstName, age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
  if (!child.ok) throw new Error("child");
  const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: "lumas-glow", voice: "quiet-wisdom" } });
  if (!res.ok) throw new Error(res.message);
  await drainQueue();
  return res.bookId;
}
/** Print files (and a booklet) for the book as it is now. */
async function files(bookId: string, data: Record<string, unknown> = {}) {
  const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
  const { contentKey } = await buildBookView(book);
  const home = { large: { fileKey: `test/${bookId}-l.pdf`, sheets: 15, widthIn: 7.5, heightIn: 7.5 }, small: { fileKey: `test/${bookId}-s.pdf`, sheets: 8, widthIn: 5, heightIn: 5 } };
  const booklet = { fileKey: `test/${bookId}-b.pdf`, sheets: 8, widthIn: 8, heightIn: 8, home };
  return db.bookExport.create({ data: { bookId, userId: book.userId, productId: "hardcover-square-8.5", provider: "mock", sku: "s", status: "ready", preflightOk: true, contentKey, bookletStatus: "ready", booklet, ...data } });
}

describe("the admin's list of FedEx booklets", () => {
  let owner: User;
  beforeEach(async () => {
    resetProviders();
    process.env.ADMIN_EMAILS = OWNER;
    resetConfigCache();
    await resetDb();
    await syncBuiltInThemes(true);
    owner = await makeUser(OWNER);
    session.user = owner;
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    session.user = null;
  });
  const states = async () => (await listBooklets(owner.id)).map((l) => [l.bookId, l.state]);

  it("lists every finished book of the admin's own account, newest first, with its download", async () => {
    const [first, second] = [await finishedBook(owner.id, "Isla"), await finishedBook(owner.id, "Theo")];
    const parent = await makeUser("parent@storystar.test");
    await files(await finishedBook(parent.id, "Noa"));
    await files(first);
    await files(second);
    expect(await states()).toEqual([[second, "ready"], [first, "ready"]]);

    const html = renderToStaticMarkup(await AdminBooklets());
    expect(html).toContain("2 of 2 finished books ready to print.");
    expect(html).not.toContain("Noa");
    const links = [...html.matchAll(/<a href="([^"]*)"[^>]*data-testid="booklet-download"/g)].map((m) => m[1]);
    expect(links).toHaveLength(2);
    for (const l of links) expect(l).toContain("-booklet.pdf");
    expect(html).toContain(`href="/books/${second}/print"`);
    expect(html.replace(/<!-- -->/g, "")).toMatch(/8 x 8 inches · 8 sheets with the cover/);
    expect(html).toContain("Finished size 8 x 8 inches.");
    // House rules: no persimmon button is needed here, no long dashes, headings with a capital and no comma.
    expect(html).not.toContain("ss-btn--primary");
    expect(html).not.toMatch(/[\u2013\u2014]/);
    for (const [, h] of html.matchAll(/<(?:h[1-3]|summary)[^>]*>([^<]*)</g)) expect(h).toMatch(/^[A-Z][^,]*$/);
  }, 60_000);

  it("never offers a booklet from before the book's last change, and says where each book stands", async () => {
    const bookId = await finishedBook(owner.id, "Isla");
    const only = async () => (await listBooklets(owner.id))[0];
    expect(await only()).toMatchObject({ state: "waiting" });

    // From when the cover and the inside were two files: the worker makes it again as one.
    const two = await files(bookId, { booklet: { coverKey: "c", insideKey: "i", insideSheets: 7, widthIn: 8, heightIn: 8 } });
    expect(await only()).toMatchObject({ state: "waiting" });
    await db.bookExport.delete({ where: { id: two.id } });

    const old = await files(bookId);
    expect(await only()).toMatchObject({ state: "ready", booklet: { sheets: 8 } });
    await db.book.update({ where: { id: bookId }, data: { version: { increment: 1 } } });
    expect(await only()).toMatchObject({ state: "waiting" });
    const html = renderToStaticMarkup(await AdminBooklets());
    expect(html).toContain("0 of 1 finished book ready to print.");
    expect(html).not.toContain(`${bookId}-b.pdf`);
    expect(html).not.toContain('data-testid="booklet-download"');

    // Its counter steps would name a size no book shows.
    expect(html).not.toContain("What to tell the counter");

    // Softcover files, or files for the book before its change, aren't this booklet: neither being made nor finished.
    const softcover = await files(bookId, { productId: "softcover-square-8.5" });
    expect(await only()).toMatchObject({ state: "waiting" });
    const job = await db.generationJob.create({ data: { type: "book.export", status: "running", payload: {}, userId: owner.id, bookId } });
    await db.bookExport.update({ where: { id: softcover.id }, data: { status: "rendering" } });
    expect(await only()).toMatchObject({ state: "waiting" });
    // Its new files are being drawn, then its booklet.
    const drawn = await files(bookId, { status: "rendering", preflightOk: false, bookletStatus: "none", booklet: undefined });
    expect(await only()).toMatchObject({ state: "making" });
    await db.generationJob.delete({ where: { id: job.id } });
    await db.bookExport.delete({ where: { id: drawn.id } });
    const fresh = await files(bookId, { bookletStatus: "making", booklet: undefined });
    await db.generationJob.create({ data: { type: "export.booklet", status: "queued", payload: { exportId: fresh.id }, userId: owner.id, bookId } });
    expect(await only()).toMatchObject({ state: "making" });

    // What needs a look says so in plain words, never with the raw error.
    await db.bookExport.update({ where: { id: fresh.id }, data: { bookletStatus: "failed", booklet: { error: "connect ETIMEDOUT" } } });
    expect(await only()).toMatchObject({ state: "problem", message: "Making the booklet failed. It is tried again on its own within a few hours." });
    expect(renderToStaticMarkup(await AdminBooklets())).not.toContain("ETIMEDOUT");
    await db.bookExport.update({ where: { id: fresh.id }, data: { preflightOk: false } });
    expect(await only()).toMatchObject({ state: "problem", message: "A page still needs a fix before it can print." });
    await db.bookExport.update({ where: { id: fresh.id }, data: { status: "failed", error: "connect ETIMEDOUT" } });
    expect(await only()).toMatchObject({ state: "problem", message: expect.stringMatching(/^Making the print files failed\./) });
    expect(renderToStaticMarkup(await AdminBooklets())).not.toContain("ETIMEDOUT");
    // The old files are still there, only not offered here.
    expect(await db.bookExport.count({ where: { id: old.id } })).toBe(1);
  }, 60_000);

  it("offers each book for letter paper in two sizes, once the worker has made them", async () => {
    const [first, second] = [await finishedBook(owner.id, "Isla"), await finishedBook(owner.id, "Theo")];
    const parent = await makeUser("parent@storystar.test");
    await files(await finishedBook(parent.id, "Noa"));
    await files(first);
    // Made before there were files for home: still fine for FedEx, not ready here.
    await files(second, { booklet: { fileKey: `test/${second}-b.pdf`, sheets: 8, widthIn: 8, heightIn: 8 } });

    const html = renderToStaticMarkup(await AdminHomePrinting()).replace(/<!-- -->/g, "");
    expect(html).toContain("1 of 2 finished books ready for regular 8.5 x 11 paper.");
    expect(html).not.toContain("Noa");
    const links = [...html.matchAll(/<a href="([^"]*)"[^>]*data-testid="(home-[a-z]+)"/g)].map((m) => [m[2], m[1]]);
    expect(links.map(([id]) => id)).toEqual(["home-large", "home-small"]);
    expect(links[0][1]).toContain(`${first}-l.pdf`);
    expect(links[0][1]).toContain("-home-large.pdf");
    expect(links[1][1]).toContain(`${first}-s.pdf`);
    expect(links[1][1]).toContain("-home-small.pdf");
    expect(html).toContain("Large: 7.5 x 7.5 inches, 15 sheets");
    expect(html).toContain("Small: 5 x 5 inches, 8 sheets");
    expect(html.match(/Not ready yet\./g)).toHaveLength(1);
    // Which edge to flip on is the one thing that spoils a whole book.
    expect(html).toMatch(/>Large<.*Flip on the long edge.*>Small<.*Flip on the short edge/s);
    expect(html).not.toContain("ss-btn--primary");
    expect(html).not.toMatch(/[\u2013\u2014]/);
    for (const [, h] of html.matchAll(/<(?:h[1-3]|summary)[^>]*>([^<]*)</g)) expect(h).toMatch(/^[A-Z][^,]*$/);

    // Adding them failed: said here in plain words, and FedEx still has its file.
    await db.bookExport.updateMany({ where: { bookId: second }, data: { booklet: { fileKey: `test/${second}-b.pdf`, sheets: 8, widthIn: 8, heightIn: 8, homeError: "connect ETIMEDOUT" } } });
    const failed = renderToStaticMarkup(await AdminHomePrinting());
    expect(failed).toContain("Making the files for home failed. It is tried again on its own within a few hours.");
    expect(failed).not.toContain("ETIMEDOUT");
    expect(renderToStaticMarkup(await AdminBooklets())).toContain("2 of 2 finished books ready to print.");
    // Changed since: nothing old is offered, and nothing says how to print it.
    await db.book.update({ where: { id: first }, data: { version: { increment: 1 } } });
    const after = renderToStaticMarkup(await AdminHomePrinting());
    expect(after).toContain("0 of 2 finished books ready");
    expect(after).not.toMatch(/data-testid="home-(large|small|steps)"/);
  }, 60_000);

  it("one book that can't be printed or read doesn't hide the others", async () => {
    const [good, oldSize, broken] = [await finishedBook(owner.id, "Isla"), await finishedBook(owner.id, "Theo"), await finishedBook(owner.id, "Wren")];
    await files(good);
    await db.book.update({ where: { id: oldSize }, data: { trimSize: "portrait-8x10" } });
    await db.book.update({ where: { id: broken }, data: { childSnapshot: { nothing: "readable" } } });
    expect(await states()).toEqual([[broken, "problem"], [oldSize, "problem"], [good, "ready"]]);
    const html = renderToStaticMarkup(await AdminBooklets());
    expect(html).toContain("1 of 3 finished books ready to print.");
    expect(html).toContain("This book&#x27;s size can&#x27;t be printed as a hardcover.");
    expect(html).toContain("This book couldn&#x27;t be checked. Open its Print files page.");
    expect(html).toContain('data-testid="booklet-download"');
  }, 60_000);

  it("leaves out books still being made, only reads, and is for admins", async () => {
    const bookId = await finishedBook(owner.id, "Isla");
    await db.generationJob.deleteMany();
    for (const page of [AdminBooklets, AdminHomePrinting]) renderToStaticMarkup(await page());
    expect(await db.generationJob.count()).toBe(0);
    expect(await db.bookExport.count()).toBe(0);
    await db.book.update({ where: { id: bookId }, data: { status: "generating" } });
    expect(await listBooklets(owner.id)).toEqual([]);
    for (const page of [AdminBooklets, AdminHomePrinting]) expect(renderToStaticMarkup(await page())).toContain("No finished books in your account yet.");
    session.user = await makeUser("parent@storystar.test");
    for (const page of [AdminBooklets, AdminHomePrinting]) await expect(page()).rejects.toThrow("not found");
  }, 60_000);

  it("names files after the book", () => {
    expect(fileNameOf("Riley and the Puddle Full of Sky!")).toBe("Riley-and-the-Puddle-Full-of-Sky");
    expect(fileNameOf(null)).toBe("book");
    expect(fileNameOf("???")).toBe("book");
  });
});
