import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { startOfToday } from "@/lib/cost/siteBudget";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { createChild } from "@/lib/children/service";
import { DEFAULT_POOL_SIZE } from "@/lib/db";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
}));

import AdminSpend from "@/app/admin/spend/page";

const ADMIN = "owner@storystar.test";

/**
 * Counts the database calls in flight at once, across every model method the page and its helpers
 * use (a Prisma call holds one connection while it runs).
 */
function trackConcurrency() {
  let now = 0;
  const seen = { most: 0, calls: [] as string[] };
  const methods: Array<[object, string, string]> = [
    [db.spendLog, "findMany", "spendLog.findMany"],
    [db.spendLog, "groupBy", "spendLog.groupBy"],
    [db.signupEvent, "groupBy", "signupEvent.groupBy"],
    [db.user, "count", "user.count"],
    [db.user, "findMany", "user.findMany"],
    [db.book, "findMany", "book.findMany"],
    [db.generationJob, "findMany", "generationJob.findMany"],
    [db.generationJob, "groupBy", "generationJob.groupBy"],
    [db.order, "count", "order.count"],
    [db.creditPurchase, "count", "creditPurchase.count"],
  ];
  for (const [model, name, label] of methods) {
    const target = model as Record<string, (...args: unknown[]) => PromiseLike<unknown>>;
    const real = target[name].bind(model);
    vi.spyOn(target, name).mockImplementation((...args: unknown[]) => {
      now++;
      seen.most = Math.max(seen.most, now);
      seen.calls.push(label);
      return Promise.resolve(real(...args)).finally(() => now--) as never;
    });
  }
  return seen;
}

beforeEach(async () => {
  await resetDb();
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
  session.user = await makeUser(ADMIN);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
  session.user = null;
});

describe("the AI spend page (app/admin/spend)", () => {
  it("adds up today, each of the last 7 days and today's top spenders from one read of the week's spend", async () => {
    const today = startOfToday();
    const day = (n: number, hour = 1) => {
      const d = new Date(today);
      d.setDate(d.getDate() - n);
      d.setHours(hour);
      return d;
    };
    const free = await makeUser("free@example.com");
    const payer = await makeUser("payer@example.com");
    await db.spendLog.createMany({
      data: [
        { userId: free.id, costUsd: 1, kind: "book.pages", payer: false, admin: false, createdAt: day(0) },
        { userId: payer.id, costUsd: 1.5, kind: "page.illustrate", payer: true, admin: false, createdAt: day(0, 2) },
        { userId: payer.id, costUsd: 0.5, kind: "page.illustrate", payer: true, admin: false, createdAt: day(0, 3) },
        { userId: session.user!.id, costUsd: 0.5, kind: "book.cover", payer: false, admin: true, createdAt: day(0, 4) },
        { userId: null, costUsd: 0.1, kind: "moderate", payer: false, admin: false, createdAt: day(0, 5) },
        { userId: free.id, costUsd: 0.25, kind: "book.pages", payer: false, admin: false, createdAt: day(1) },
        { userId: payer.id, costUsd: 0.75, kind: "book.pages", payer: true, admin: false, createdAt: day(6) },
        // Before the week: never counted.
        { userId: payer.id, costUsd: 9.99, kind: "book.pages", payer: true, admin: false, createdAt: day(7, 23) },
      ],
    });
    const seen = trackConcurrency();
    const html = renderToStaticMarkup(await AdminSpend());
    // Today: $3.60 in all, $1.10 by free accounts, $2.00 by payers, $0.50 by admins.
    expect(html).toMatch(/data-testid="spend-today">.*?<p class="text-2xl tabular-nums">\$3\.60<\/p>/s);
    expect(html).toContain("$1.10 by accounts that haven&#x27;t paid");
    expect(html).toContain("$2.00 by paying customers, and $0.50 by admins&#x27; own use");
    // The week, newest first.
    const rows = [...html.matchAll(/<span class="text-ink-muted">free \$([\d.]+) · paying \$([\d.]+)(?: · admins \$([\d.]+))? · <span class="text-ink">\$([\d.]+)<\/span>/g)].map((m) => [m[1], m[2], m[3] ?? "", m[4]]);
    expect(rows).toEqual([
      ["1.10", "2.00", "0.50", "3.60"],
      ["0.25", "0.00", "", "0.25"],
      ["0.00", "0.00", "", "0.00"],
      ["0.00", "0.00", "", "0.00"],
      ["0.00", "0.00", "", "0.00"],
      ["0.00", "0.00", "", "0.00"],
      ["0.00", "0.75", "", "0.75"],
    ]);
    // Today's top spenders, most first (a call with no account too).
    const top = /data-testid="top-spenders">(.*?)<\/ul>/s.exec(html)?.[1] ?? "";
    expect([...top.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map((m) => m[1].replace("<span>@</span>", "@").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())).toEqual([
      "payer@example.com $2.00",
      "free@example.com $1.00",
      `${ADMIN} $0.50`,
      "No account $0.10",
    ]);
    // One read of the spend log, never a query per day.
    expect(seen.calls.filter((c) => c === "spendLog.findMany")).toHaveLength(1);
    expect(seen.calls).not.toContain("spendLog.groupBy");
  });

  it("never runs more queries at once than the website's pool has connections, with work under way for free accounts", async () => {
    await syncBuiltInThemes(true);
    const owners = await Promise.all([makeUser("a@example.com"), makeUser("b@example.com"), makeUser("c@example.com")]);
    const themeId = (await listThemesForUser(owners[0].id))[0].id;
    for (const owner of owners) {
      const child = await createChild(owner.id, { firstName: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      if (!child.ok) throw new Error("child");
      const book = await db.book.create({ data: { userId: owner.id, childId: child.id, themeId, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: {}, status: "generating", estimatedCostUsd: 1 } });
      await db.generationJob.create({ data: { type: "page.illustrate", status: "queued", payload: {}, userId: owner.id, bookId: book.id } });
      await db.spendLog.create({ data: { userId: owner.id, costUsd: 0.2, kind: "book.pages", payer: false, admin: false } });
    }
    const seen = trackConcurrency();
    const html = renderToStaticMarkup(await AdminSpend());
    // The free accounts' work under way is set aside ($3.00 in all, less what it has spent).
    expect(html).toMatch(/plus \$3\.00 set aside for their work under way/);
    // Each payer check (3 counts) ran, with everything else the page needs.
    expect(seen.calls.filter((c) => c === "order.count").length).toBeGreaterThanOrEqual(2 * owners.length);
    expect(seen.most).toBeLessThanOrEqual(DEFAULT_POOL_SIZE);
  });

  it("is not found for anyone who isn't an admin", async () => {
    session.user = await makeUser("parent@example.com");
    await expect(AdminSpend()).rejects.toThrow("not found");
  });
});
