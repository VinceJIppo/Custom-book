import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { TZ_COOKIE } from "@/lib/time/format";
import { makeUser, resetDb } from "./helpers";

// One page request: React's cache shares an answer within it (outside Next.js there is none, so this stands in).
const request = vi.hoisted(() => ({ memo: new Map<unknown, Map<string, unknown>>() }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const cache = <A extends unknown[], R>(fn: (...args: A) => R) =>
    ((...args: A) => {
      const byArgs = request.memo.get(fn) ?? new Map<string, unknown>();
      request.memo.set(fn, byArgs);
      const key = JSON.stringify(args);
      if (!byArgs.has(key)) byArgs.set(key, fn(...args));
      return byArgs.get(key) as R;
    }) as (...args: A) => R;
  return { ...real, cache };
});
// What runs once the page has gone out (next/server after): kept here until the test runs it.
const later = vi.hoisted(() => ({ work: [] as Array<() => unknown> }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => void later.work.push(fn) }));
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  cookies: async () => ({ get: (name: string) => (name in jar.cookies ? { name, value: jar.cookies[name] } : undefined), getAll: () => [] }),
  headers: async () => new Headers(),
}));
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, authMode: () => "email" }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/",
  notFound: () => {
    throw new Error("not found");
  },
}));

import RootLayout from "@/app/layout";
import BookPageRoute from "@/app/books/[id]/page";
import { getCredits } from "@/lib/credits";
import BookLoading from "@/app/books/[id]/loading";
import BookEditLoading from "@/app/books/[id]/edit/loading";
import BookOrderLoading from "@/app/books/[id]/order/loading";
import BookPrintLoading from "@/app/books/[id]/print/loading";
import BookPageEditLoading from "@/app/books/[id]/pages/[pageId]/loading";
import PersonLoading from "@/app/children/[id]/character/loading";
import PeopleLoading from "@/app/people/loading";
import FamilyFormLoading from "@/app/people/new/loading";

const ADMIN = "owner@storystar.test";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

beforeEach(async () => {
  await resetDb();
  request.memo.clear();
  later.work.length = 0;
  jar.cookies = {};
  session.user = null;
});
afterEach(() => {
  vi.restoreAllMocks();
  setEnv({ ADMIN_EMAILS: undefined, CREDITS_ENABLED: undefined });
});

describe("the top of every page (app/layout.tsx)", () => {
  it("looks up the header's credits and cart at the same time, not one after the other", async () => {
    setEnv({ CREDITS_ENABLED: "true" });
    session.user = await makeUser("parent@example.com");
    let cartAsked = false;
    let cartSeenByCredits = false;
    const aggregate = db.cartItem.aggregate.bind(db.cartItem);
    vi.spyOn(db.cartItem, "aggregate").mockImplementation(((args: Parameters<typeof aggregate>[0]) => {
      cartAsked = true;
      return aggregate(args);
    }) as unknown as typeof db.cartItem.aggregate);
    const findUnique = db.creditLot.findUnique.bind(db.creditLot);
    vi.spyOn(db.creditLot, "findUnique").mockImplementation((async (args: Parameters<typeof findUnique>[0]) => {
      // The credits' first lookup waits a moment: the cart's is already on its way by then.
      await new Promise((r) => setTimeout(r, 50));
      cartSeenByCredits = cartAsked;
      return findUnique(args);
    }) as unknown as typeof db.creditLot.findUnique);
    const html = renderToStaticMarkup(await RootLayout({ children: createElement("p", null, "the page") }));
    expect(html).toContain('data-testid="credit-balance"');
    expect(cartSeenByCredits).toBe(true);
  });

  it("shares its credit lookup with the page: the page's own getCredits reads nothing more", async () => {
    setEnv({ CREDITS_ENABLED: "true" });
    session.user = await makeUser("parent@example.com");
    const lots = vi.spyOn(db.creditLot, "findMany");
    await RootLayout({ children: null });
    const byLayout = lots.mock.calls.length;
    expect(byLayout).toBeGreaterThan(0);
    // The home, cart, order, account and credits pages ask for the same account's credits in the same request.
    const page = await getCredits(session.user.id);
    expect(page.balanceUsd).toBe(5);
    expect(lots).toHaveBeenCalledTimes(byLayout);
    // Another request reads afresh.
    request.memo.clear();
    await getCredits(session.user.id);
    expect(lots.mock.calls.length).toBeGreaterThan(byLayout);
  });

  it("saves an admin's new time zone only after the page has gone out, and nothing when nothing changed", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN });
    const admin = await makeUser(ADMIN);
    session.user = admin;
    jar.cookies = { [TZ_COOKIE]: "Asia/Tokyo" };
    await RootLayout({ children: null });
    // Not written while the page was made...
    expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).timeZone).toBeNull();
    expect(later.work).toHaveLength(1);
    // ...but once it has gone out.
    await later.work[0]();
    expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).timeZone).toBe("Asia/Tokyo");
    // The same zone again: nothing to do after the page.
    later.work.length = 0;
    request.memo.clear();
    session.user = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    await RootLayout({ children: null });
    expect(later.work).toHaveLength(0);
  });

  it("clears a customer's kept time zone after the page, and never reads a zone for one", async () => {
    const parent = await db.user.create({ data: { email: "parent@example.com", ageConfirmedAt: new Date(), timeZone: "Europe/Berlin" } });
    session.user = parent;
    jar.cookies = { [TZ_COOKIE]: "Asia/Tokyo" };
    await RootLayout({ children: null });
    expect((await db.user.findUniqueOrThrow({ where: { id: parent.id } })).timeZone).toBe("Europe/Berlin");
    await Promise.all(later.work.map((w) => w()));
    expect((await db.user.findUniqueOrThrow({ where: { id: parent.id } })).timeZone).toBeNull();
  });
});

describe("the book page (app/books/[id]/page.tsx)", () => {
  it("reads the book once and gives the same book to the newer-drawing offer and the progress", async () => {
    await syncBuiltInThemes(true);
    resetProviders();
    const parent = await makeUser("parent@example.com");
    session.user = parent;
    const themeId = (await listThemesForUser(parent.id)).find((t) => t.slug === "red-rock-loop")!.id;
    const child = await createChild(parent.id, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(parent.id, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const findFirst = vi.spyOn(db.book, "findFirst");
    const findUnique = vi.spyOn(db.book, "findUnique");
    const storyPages = vi.spyOn(db.page, "findMany");
    const page = await BookPageRoute({ params: Promise.resolve({ id: res.bookId }), searchParams: Promise.resolve({}) });
    expect(page).toBeTruthy();
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findUnique).not.toHaveBeenCalled();
    expect(storyPages).not.toHaveBeenCalled();
  });
});

describe("loading screens", () => {
  const screens = { book: BookLoading, bookEdit: BookEditLoading, bookOrder: BookOrderLoading, bookPrint: BookPrintLoading, pageEdit: BookPageEditLoading, person: PersonLoading, people: PeopleLoading, familyForm: FamilyFormLoading };

  it("are where the slowest pages are, never around every page (a page's own redirect would then come too late to be a real one)", () => {
    for (const file of ["app/books/[id]/loading.tsx", "app/children/[id]/character/loading.tsx", "app/people/loading.tsx", "app/people/new/loading.tsx"]) expect(fs.existsSync(path.join(process.cwd(), file)), file).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "app/loading.tsx"))).toBe(false);
    // /children/{id} only sends the visitor on to the character page: nothing to show while it does.
    expect(fs.existsSync(path.join(process.cwd(), "app/children/[id]/loading.tsx"))).toBe(false);
  });

  it("match the page that arrives: no back link where the page has none, and the flipbook only on the book page", () => {
    const form = renderToStaticMarkup(createElement(FamilyFormLoading));
    const edit = renderToStaticMarkup(createElement(PeopleLoading));
    // The back link's bar sits in a 44px row (min-h-11) above the heading.
    expect(edit).toContain("min-h-11");
    expect(form).not.toContain("min-h-11");
    for (const Screen of [BookEditLoading, BookOrderLoading, BookPrintLoading, BookPageEditLoading]) {
      const html = renderToStaticMarkup(createElement(Screen));
      expect(html).toContain('data-testid="loading-page"');
      expect(html).not.toContain("aspect-square");
    }
  });

  it("are quiet branded blocks in the shape of the page: token colors only, no button, no persimmon, still for anyone who asks for less motion", () => {
    for (const [name, Screen] of Object.entries(screens)) {
      const html = renderToStaticMarkup(createElement(Screen));
      // Said to screen readers once; the blocks themselves are hidden from them.
      expect(html, name).toMatch(/^<div class="space-y-6" role="status" aria-busy="true" data-testid="loading-[a-z]+"><span class="sr-only">Loading<\/span><div class="[^"]*" aria-hidden="true">/);
      expect(html).toContain("motion-safe:animate-pulse");
      expect(html).not.toMatch(/(?<!motion-safe:)animate-pulse/);
      expect(html).toContain("bg-paper-sunk");
      expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(html).not.toMatch(/persimmon|ss-btn|<button|<a /);
      // No words to read but "Loading", so no heading rules to break, and nothing wider than a phone.
      expect(html).not.toMatch(/<h[1-6]/);
      expect(html).not.toMatch(/\bw-\[\d{3,}px\]|\bmin-w-\[/);
    }
    expect(renderToStaticMarkup(createElement(BookLoading))).toContain("aspect-square w-full max-w-md sm:aspect-[2/1]");
    expect(renderToStaticMarkup(createElement(PeopleLoading))).toContain("h-[52px] w-full");
  });
});
