import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { type ReactElement } from "react";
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
import BookPage from "@/app/books/[id]/page";
import BookOrderPage from "@/app/books/[id]/order/page";
import AdminOrders from "@/app/admin/orders/page";
import AdminUsers from "@/app/admin/users/page";

const ADMIN = "owner@storystar.test";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

const html = async (page: Promise<ReactElement>) => renderToStaticMarkup(await page);
const testId = (markup: string, id: string) => new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)</`).exec(markup)?.[1] ?? null;

beforeEach(async () => {
  await resetDb();
  resetProviders({ email: new MockEmailProvider() });
  setEnv({ ADMIN_EMAILS: ADMIN, PAY_FIRST: "true" });
});
afterEach(() => {
  setEnv({ ADMIN_EMAILS: undefined, PAY_FIRST: "false", STRIPE_SECRET_KEY: undefined, ALLOW_LIVE_ORDERS: undefined });
  resetProviders();
});

describe("pages for disputed payments", () => {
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

});

describe("pages of a book that is bought before it is made", () => {
  const primaries = (page: string) => (page.match(/ss-btn--primary/g) ?? []).length;
  async function chosen(status = "unpaid") {
    const parent = await makeUser("parent@example.com");
    session.user = parent;
    const child = await db.childProfile.create({ data: { userId: parent.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: parent.id } });
    const book = await db.book.create({
      data: { userId: parent.id, childId: child.id, themeId: theme.id, themeSnapshot: { starters: [{ id: "s1", title: "Luma's Lost Glow" }] }, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: { starterId: "s1" }, status },
    });
    return { parent, book };
  }
  const page = (id: string) => html(BookPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
  const orderPage = (id: string, sp: { error?: string } = {}) => html(BookOrderPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }));

  it("a chosen book has one main button, to buy it", async () => {
    const { book } = await chosen();
    const p = await page(book.id);
    expect(p).toContain("Luma&#x27;s Lost Glow</h1>");
    expect(p).toContain(`href="/books/${book.id}/order"`);
    expect(primaries(p)).toBe(1);
    const o = await orderPage(book.id);
    expect(o).toContain("Buy Luma&#x27;s Lost Glow</h1>");
    expect(o).toContain("Nothing is printed before that.");
    expect(o).toContain("cancel for a full refund until you approve the words");
    expect(o).not.toMatch(/credit/i);
    expect(o).not.toContain('data-testid="approve-print"');
  });

  it("a paid one says how far it is, and is approved from the order page, not bought again", async () => {
    const { parent, book } = await chosen("ready");
    const order = await db.order.create({ data: { userId: parent.id, bookId: book.id, provider: "mock", bookTitle: "T", status: "paid", paidAt: new Date(), prepaid: true, productId: "hardcover-square-8.5" } });
    const o = await orderPage(book.id, { error: "Tick the box first." });
    expect(o).toContain('data-testid="approve-print"');
    expect(o).toContain("Tick the box first.");
    expect(o).toContain("nothing more to pay");
    expect(o).not.toContain('data-testid="buy-first"');
    const own = () => html(OrderPage({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));
    expect(await own()).toContain("Ready to approve");
    expect(await own()).not.toContain('data-testid="check-status"');
    for (const [status, label] of [["generating", "Paid, book being made"], ["story_review", "Story ready to read"], ["failed", "Book needs another try"]]) {
      await db.book.update({ where: { id: book.id }, data: { status } });
      expect(await own()).toContain(label);
    }
  });
});
