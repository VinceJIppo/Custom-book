import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import type { CreditSummary } from "@/lib/credits";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { makeUser, resetDb } from "./helpers";

// The pages read the signed-in person from the session; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
// Needs the browser's app router, which isn't there when a page is rendered on its own.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

import OrderPage from "@/app/orders/[id]/page";
import AdminOrders from "@/app/admin/orders/page";
import CreditsPage from "@/app/credits/page";
import AdminUsers from "@/app/admin/users/page";
import { CreditsCard } from "@/components/CreditsCard";

const ADMIN = "owner@storystar.test";
const PROD = { NODE_ENV: "production", APP_URL: "https://storystar.test", STORAGE_SIGNING_SECRET: "s".repeat(32), STORAGE_ENCRYPTION_KEY: "k".repeat(32) };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  setEnv(vars);
  try {
    return await fn();
  } finally {
    setEnv(before);
  }
}

const html = async (page: Promise<ReactElement>) => renderToStaticMarkup(await page);
const testId = (markup: string, id: string) => new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)</`).exec(markup)?.[1] ?? null;

beforeEach(async () => {
  await resetDb();
  resetProviders({ email: new MockEmailProvider() });
  setEnv({ ADMIN_EMAILS: ADMIN, CREDITS_ENABLED: "true" });
});
afterEach(() => {
  setEnv({ ADMIN_EMAILS: undefined, CREDITS_ENABLED: undefined, STRIPE_SECRET_KEY: undefined, ALLOW_LIVE_ORDERS: undefined });
  resetProviders();
});

describe("pages for disputed payments and credits", () => {
  it("a parent's disputed order says so, points to billing help and hides the printer status", async () => {
    const parent = await makeUser("parent@example.com");
    const order = await db.order.create({
      data: { userId: parent.id, provider: "mock", bookTitle: "Oliver and the Stars", status: "disputed", paidAt: new Date(), paymentProvider: "mock", paymentRef: "pi_1", providerOrderId: "mock-o-1-abc" },
    });
    session.user = parent;
    const page = await html(OrderPage({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));
    expect(testId(page, "disputed-note")).toMatch(/Your bank has told us this payment is disputed/);
    expect(page).toContain(`/contact?topic=billing&amp;order=${order.id}`);
    expect(page).not.toContain('data-testid="check-status"');

    // An admin still sees the printer job (it's the evidence for the bank).
    session.user = await makeUser(ADMIN);
    const admin = await html(OrderPage({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));
    expect(admin).toContain('data-testid="check-status"');
  });

  it("the admin totals leave out refunded and disputed orders, and a disputed order can be closed by hand", async () => {
    const parent = await makeUser("parent@example.com");
    const paid = (status: string, totalCents: number) => db.order.create({ data: { userId: parent.id, provider: "mock", bookTitle: "T", status, paidAt: new Date(), totalCents, paymentProvider: "mock", paymentRef: `pi_${status}` } });
    await paid("shipped", 4000);
    await paid("refunded", 3000);
    await paid("disputed", 2000);
    session.user = await makeUser(ADMIN);
    const page = await html(AdminOrders({ searchParams: Promise.resolve({}) }));
    expect(page).toMatch(/3 shown · \$40\.00 paid · [^·]+ margin · 1 need attention/);
    expect(page).toContain("Dispute won");
    expect(page).toContain("Dispute lost");
  });

  it("the Credits page says credits pay for the digital work only, not printing or shipping", async () => {
    session.user = await makeUser("parent@example.com");
    const page = await html(CreditsPage({ searchParams: Promise.resolve({}) }));
    expect(page).toContain("Credits pay only for the digital work behind your books");
    expect(page).toContain("Printing and shipping are not part of that: they are priced separately when you order a printed book.");
  });

  it("the admin customer list shows paying status, with no tiers, rewards or character resets", async () => {
    const parent = await makeUser("parent@example.com");
    await db.order.create({ data: { userId: parent.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), totalCents: 3000, paymentProvider: "mock", paymentRef: "pi_paid" } });
    await makeUser("new@example.com");
    session.user = await makeUser(ADMIN);
    const page = await html(AdminUsers({ searchParams: Promise.resolve({}) }));
    expect(page).toContain("Paying customer");
    expect(page).toContain("Not yet");
    expect(page).toContain("1 printed order(s)");
    expect(page).not.toMatch(/Tier|Rewards|\+ books|\+ characters|\+ redraws|unlimited|Reset character/);
  });

  it("the Credits page and the home page card show no levels or tiers", async () => {
    session.user = await makeUser("parent@example.com");
    for (const env of [{}, PROD, { ...PROD, STRIPE_SECRET_KEY: "sk_live_x", ALLOW_LIVE_ORDERS: "true" }]) {
      await withEnv(env, async () => {
        const page = await html(CreditsPage({ searchParams: Promise.resolve({}) }));
        expect(page).not.toContain('data-testid="levels-note"');
        expect(page).not.toMatch(/\blevels?\b|Starter|character tries/i);
      });
    }
    const c: CreditSummary = { enabled: true, balanceUsd: 5, lots: [], expiringSoonUsd: 0, nextExpiry: null, redeemableUsd: 0 };
    const card = renderToStaticMarkup(createElement(CreditsCard, { c, canBuy: false }));
    expect(card).not.toMatch(/level|Member|Starter/i);
    // Credits are for the digital work only: never read as the price of a printed book.
    expect(card).toContain("Credits pay only for the digital work of making a book: writing the story and drawing the pictures, usually $1 to $3 of credits a book.");
    expect(card).toContain("Printing and shipping a printed copy are priced separately when you order it.");
  });
});
