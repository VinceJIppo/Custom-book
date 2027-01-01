import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { ADMIN_ONLY, wholeRedrawEstimate } from "@/lib/books/redraw";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

// The page and the action read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`redirect ${url}`), { url });
  },
  notFound: () => {
    throw new Error("not found");
  },
  // lib/time asks it when there is no request to read the viewer's time zone from.
  unstable_rethrow: () => undefined,
}));
// Needs the browser's app router, which isn't there when a page is rendered on its own.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

import EditBook from "@/app/books/[id]/edit/page";
import { redrawWholeBookAction } from "@/app/actions";

const ADMIN = "owner@storystar.test";
const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: [], foods: [], activities: ["biking"] }, friends: [] };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };

const page = async (bookId: string, sp: Record<string, string> = {}) => renderToStaticMarkup(await EditBook({ params: Promise.resolve({ id: bookId }), searchParams: Promise.resolve(sp) }));
const card = (html: string) => /<section[^>]*data-testid="redraw-book"[\s\S]*?<\/section>/.exec(html)?.[0] ?? null;
const redirectOf = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as { url?: string }).url ?? `threw: ${String(err)}`;
  }
  return "no redirect";
};
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

describe("the Redraw the whole book card and action", () => {
  let admin: User;
  let parent: User;
  let adminBook: string;
  let parentBook: string;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    process.env.ADMIN_EMAILS = ADMIN;
    resetConfigCache();
    resetProviders();
    admin = await makeUser(ADMIN);
    parent = await makeUser("parent@example.com");
    const book = async (u: User) => {
      const themeId = (await listThemesForUser(u.id)).find((t) => t.slug === "red-rock-loop")!.id;
      const child = await createChild(u.id, childInput);
      if (!child.ok) throw new Error("child");
      const res = await createAndStartBook(u.id, { childId: child.id, themeId, options });
      if (!res.ok) throw new Error(res.message);
      return res.bookId;
    };
    adminBook = await book(admin);
    parentBook = await book(parent);
    await drainQueue();
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    resetProviders();
  });

  it("admins see a small card with the estimate and a secondary button behind a confirm; nobody else sees it", async () => {
    session.user = admin;
    const html = await page(adminBook);
    const c = card(html)!;
    const usd = wholeRedrawEstimate(12).totalUsd.toFixed(2);
    expect(c).toContain("Admin only");
    expect(c).toContain('<h2 class="title mt-2">Redraw the whole book</h2>');
    // With the test run's settings: no set picture, and the offline checker never looks at a whole book.
    expect(c).toContain(`Plans every picture again from the words as they are now, then draws every page and the cover, for about $${usd}.`);
    process.env.SET_PICTURE = "true";
    resetConfigCache();
    resetProviders({ vision: { name: "fake", model: "m", checkPhoto: async () => ({ value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } }), checkPage: async () => ({ value: { likeness: null, story: { score: 1, missing: [] }, ok: true }, usage: { provider: "fake", costUsd: 0 } }) } });
    try {
      expect(card(await page(adminBook))).toContain(`then draws the places, clothes and made-up characters its pages copy, every page and the cover and looks over the whole book at the end, for about $${wholeRedrawEstimate(12).totalUsd.toFixed(2)}.`);
    } finally {
      process.env.SET_PICTURE = "false";
      resetConfigCache();
      resetProviders();
    }
    expect(c).toContain('name="seen" value="0"');
    expect(c).toMatch(/<button[^>]*class="ss-btn ss-btn--secondary ss-btn--sm w-full sm:w-auto"[^>]*data-testid="redraw-book-submit"[^>]*>Redraw the whole book<\/button>/);
    // Never a persimmon button: the page keeps its one primary, Save changes in the title and cover form.
    expect(c).not.toContain("ss-btn--primary");
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*class="ss-btn ss-btn--primary[^"]*"[^>]*data-testid="save-title-cover"/);
    expect(c).not.toMatch(/[—–]/);

    session.user = parent;
    expect(card(await page(parentBook))).toBeNull();
  });

  it("says why it can't start while the book is busy, and shows the refusal it was sent back with", async () => {
    session.user = admin;
    await db.book.update({ where: { id: adminBook }, data: { status: "generating" } });
    const busy = card(await page(adminBook, { redrawError: "Something went wrong." }))!;
    expect(busy).toContain("This book is being made or redrawn right now. It can be redrawn again once it&#x27;s ready.");
    expect(busy).toContain("Something went wrong.");
    expect(busy).not.toContain("redraw-book-submit");
  });

  it("the action refuses anyone who isn't an admin, and sends an admin to the book's progress", async () => {
    session.user = parent;
    const refused = await redirectOf(() => redrawWholeBookAction(form({ bookId: parentBook, seen: "0" })));
    expect(refused).toBe(`/books/${parentBook}/edit?redrawError=${encodeURIComponent(ADMIN_ONLY)}`);
    expect(await db.generationJob.count({ where: { bookId: parentBook, type: "book.artdirect" } })).toBe(0);
    expect((await db.book.findUniqueOrThrow({ where: { id: parentBook } })).status).toBe("ready");

    session.user = admin;
    expect(await redirectOf(() => redrawWholeBookAction(form({ bookId: adminBook, seen: "0" })))).toBe(`/books/${adminBook}`);
    expect((await db.book.findUniqueOrThrow({ where: { id: adminBook } })).status).toBe("generating");
    // The same form sent again comes back with a plain message and starts nothing more.
    const again = await redirectOf(() => redrawWholeBookAction(form({ bookId: adminBook, seen: "0" })));
    expect(again).toMatch(new RegExp(`^/books/${adminBook}/edit\\?redrawError=`));
    expect(await db.generationJob.count({ where: { bookId: adminBook, type: "book.artdirect" } })).toBe(1);
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: adminBook } })).status).toBe("ready");
  });
});
