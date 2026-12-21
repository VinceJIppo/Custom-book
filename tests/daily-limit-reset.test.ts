import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import { createChild } from "@/lib/children/service";
import { addPhoto, startCharacterSheet } from "@/lib/characters/service";
import { draftCustomTheme, THEMES_ADMIN_ONLY } from "@/lib/customThemes";
import { dailyLimitStart, dailyUsage, resetDailyLimit } from "@/lib/cost/usage";
import { logSpend, startOfToday } from "@/lib/cost/siteBudget";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import AdminUsers from "@/app/admin/users/page";
import { resetDailyLimitAction } from "@/app/admin/users/actions";

const ADMIN = "owner@storystar.test";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

/** Where a server action redirected to. */
async function redirectOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    const digest = (e as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
    throw e;
  }
  throw new Error("no redirect");
}

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

/** A spend log row at a given moment (the log is only ever added to; tests may date a row). */
async function spentAt(userId: string, usd: number, at: Date) {
  await logSpend(userId, usd, "character.sheet");
  const row = await db.spendLog.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } });
  await db.spendLog.update({ where: { id: row.id }, data: { createdAt: at } });
}

const none = { colors: [], animals: [], foods: [], activities: [] };
const photo = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();

async function childWithPhoto(userId: string) {
  const res = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] });
  if (!res.ok || !res.id) throw new Error(JSON.stringify(res));
  expect((await addPhoto(userId, res.id, await photo(), true)).ok).toBe(true);
  return res.id;
}

beforeEach(async () => {
  await resetDb();
  resetProviders({ email: new MockEmailProvider(), moderation: new MockModerationProvider(), story: new MockStoryProvider(), image: new MockImageProvider(), vision: new MockVisionProvider() });
  setEnv({ ADMIN_EMAILS: ADMIN, DAILY_COST_CAP_USD: "1" });
});
afterEach(() => {
  setEnv({ ADMIN_EMAILS: undefined, DAILY_COST_CAP_USD: undefined });
  resetProviders();
});

describe("resetting one account's daily limits", () => {
  it("counts today's spend and books from the reset, and deletes nothing", async () => {
    const parent = await makeUser("parent@example.com");
    const earlier = new Date(Date.now() - 60_000);
    await spentAt(parent.id, 0.9, earlier);
    await db.rateEvent.create({ data: { kind: "book.start", key: parent.id, createdAt: earlier } });
    expect(await dailyUsage(parent.id)).toEqual({ costUsd: 0.9, books: 1 });

    expect(await resetDailyLimit(parent.id)).toBe(true);
    expect(await dailyUsage(parent.id)).toEqual({ costUsd: 0, books: 0 });
    // Spending after the reset counts again.
    await logSpend(parent.id, 0.25, "character.sheet");
    expect((await dailyUsage(parent.id)).costUsd).toBeCloseTo(0.25);
    // The log keeps every row.
    expect(await db.spendLog.count({ where: { userId: parent.id } })).toBe(2);
  });

  it("a reset from an earlier day changes nothing today: the day starts at midnight again", async () => {
    const parent = await makeUser("parent@example.com");
    const yesterday = new Date(startOfToday().getTime() - 3_600_000);
    await db.user.update({ where: { id: parent.id }, data: { dailyLimitFrom: yesterday } });
    expect((await dailyLimitStart(parent.id)).getTime()).toBe(startOfToday().getTime());
  });

  it("a parent at the daily limit can draw again once an admin resets it", async () => {
    const parent = await makeUser("parent@example.com");
    const teddy = await childWithPhoto(parent.id);
    await spentAt(parent.id, 1.5, new Date(Date.now() - 60_000));
    expect(await startCharacterSheet(parent.id, teddy, { style: "painted-whimsy" })).toEqual({ ok: false, message: "This would go over today's generation budget of $1.00." });
    await resetDailyLimit(parent.id);
    expect(await startCharacterSheet(parent.id, teddy, { style: "painted-whimsy" })).toMatchObject({ ok: true });
  });
});

describe("admins are charged but never held to the daily limit", () => {
  it("an admin over the limit can still draw a character and write a custom story", async () => {
    const admin = await makeUser(ADMIN);
    const teddy = await childWithPhoto(admin.id);
    await spentAt(admin.id, 5, new Date(Date.now() - 60_000));
    expect(await startCharacterSheet(admin.id, teddy, { style: "painted-whimsy" })).toMatchObject({ ok: true });
    const theme = await draftCustomTheme(admin.id, { description: "A girl who loves trains and builds a tiny railway across the garden.", childAge: 5 });
    expect(theme.ok, JSON.stringify(theme)).toBe(true);
  });

  it("anyone else is refused a custom story outright, over the limit or not (custom themes are for admins only)", async () => {
    const parent = await makeUser("parent@example.com");
    await spentAt(parent.id, 1, new Date(Date.now() - 60_000));
    expect(await draftCustomTheme(parent.id, { description: "A girl who loves trains and builds a tiny railway across the garden.", childAge: 5 })).toEqual({ ok: false, message: THEMES_ADMIN_ONLY });
    // Refused before any check or draft: only the spend the test made is on the account.
    expect(await db.spendLog.count({ where: { userId: parent.id } })).toBe(1);
    expect(await db.generationJob.count({ where: { userId: parent.id } })).toBe(0);
    expect(await db.theme.count({ where: { ownerId: parent.id } })).toBe(0);
  });
});

describe("the admin Customers page", () => {
  it("offers Reset today's limit to anyone who spent today, admins too, and shows what counts since", async () => {
    const admin = await makeUser(ADMIN);
    const parent = await makeUser("parent@example.com");
    const quiet = await makeUser("quiet@example.com");
    await spentAt(parent.id, 0.8, new Date(Date.now() - 60_000));
    await spentAt(admin.id, 0.5, new Date(Date.now() - 60_000));
    session.user = admin;
    let html = renderToStaticMarkup(await AdminUsers({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('data-testid="reset-limit-parent@example.com"');
    // Admins too: they still have the daily book limit, and the spend limit for redrawing a whole book.
    expect(html).toContain(`data-testid="reset-limit-${ADMIN}"`);
    expect(html).not.toContain('data-testid="reset-limit-quiet@example.com"');
    expect(html).not.toContain("Daily limit reset at");

    expect(await redirectOf(resetDailyLimitAction(form({ userId: parent.id })))).toBe("/admin/users?reset=parent%40example.com");
    await logSpend(parent.id, 0.2, "character.sheet");
    html = renderToStaticMarkup(await AdminUsers({ searchParams: Promise.resolve({ reset: "parent@example.com" }) }));
    expect(html).toContain("Reset today&#x27;s limit for parent@example.com.");
    // The reset's moment (lib/time): in UTC, labelled UTC, while no browser has said its time zone (as here).
    expect(html).toMatch(/Daily limit reset at <time dateTime="[^"]+">\d{1,2}:\d{2} [AP]M UTC<\/time>: \$0\.20 of \$1\.00 used since/);
    // The day's real spend is still shown in full.
    expect(html).toContain("AI spend $1.00 today");
    void quiet;
  });

  it("reads every account listed with a few grouped queries, however many there are", async () => {
    const admin = await makeUser(ADMIN);
    session.user = admin;
    const parents: User[] = [];
    for (let i = 0; i < 40; i++) parents.push(await makeUser(`parent${i}@example.com`));
    // Two accounts reset at different times today: each counts only what it spent after its own reset.
    // Moments in today (UTC) so far: a third and two thirds of the way from midnight to now.
    const midnight = startOfToday().getTime();
    const at = (part: number) => new Date(midnight + Math.max(3, Date.now() - midnight) * part);
    const early = at(1 / 3);
    const late = at(2 / 3);
    await db.user.update({ where: { id: parents[0].id }, data: { dailyLimitFrom: early } });
    await db.user.update({ where: { id: parents[1].id }, data: { dailyLimitFrom: late } });
    await spentAt(parents[0].id, 0.3, at(1 / 2));
    await spentAt(parents[1].id, 0.3, at(1 / 2));
    await spentAt(parents[1].id, 0.25, at(5 / 6));
    await db.order.create({ data: { userId: parents[2].id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), paymentProvider: "mock" } });
    const perAccount = [vi.spyOn(db.spendLog, "aggregate"), vi.spyOn(db.order, "count"), vi.spyOn(db.creditPurchase, "count")];
    const grouped = vi.spyOn(db.order, "groupBy");
    let html: string;
    try {
      html = renderToStaticMarkup(await AdminUsers({ searchParams: Promise.resolve({}) }));
      for (const spy of perAccount) expect(spy).not.toHaveBeenCalled();
      expect(grouped).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
    expect(html).toMatch(/data-testid="limit-reset-parent0@example.com">Daily limit reset at <time [^>]+>[^<]+ UTC<\/time>: \$0\.30 of \$1\.00 used since/);
    expect(html).toMatch(/data-testid="limit-reset-parent1@example.com">Daily limit reset at <time [^>]+>[^<]+ UTC<\/time>: \$0\.25 of \$1\.00 used since/);
    expect(html).not.toContain('data-testid="limit-reset-parent2@example.com"');
    expect(html.match(/Paying customer/g) ?? []).toHaveLength(1);
    expect(html.match(/<tr class="border-t/g) ?? []).toHaveLength(41);
  });

  it("only an admin can reset, and only an account that exists", async () => {
    const parent = await makeUser("parent@example.com");
    session.user = parent;
    expect(await redirectOf(resetDailyLimitAction(form({ userId: parent.id })))).toBe("/");
    expect((await db.user.findUniqueOrThrow({ where: { id: parent.id } })).dailyLimitFrom).toBeNull();
    session.user = await makeUser(ADMIN);
    expect(await redirectOf(resetDailyLimitAction(form({ userId: "nobody" })))).toBe("/admin/users?error=user");
  });
});
