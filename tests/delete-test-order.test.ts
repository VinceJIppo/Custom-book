import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { getStorage, keys } from "@/lib/storage";
import { resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { getBookProgress } from "@/lib/books/progress";
import { deleteTestOrder, testPaymentOf, testPaymentProblem, TEST_ORDER_BUSY, TEST_ORDER_MISSING } from "@/lib/orders/testOrders";
import { makeUser, resetDb } from "./helpers";

// The pages and the action read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw Object.assign(new Error(`redirect ${url}`), { url });
  },
  notFound: () => {
    throw new Error("not found");
  },
}));
// Needs the browser's app router, which isn't there when a page is rendered on its own.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

import AdminOrders from "@/app/admin/orders/page";
import OrderPage from "@/app/orders/[id]/page";
import { deleteTestOrderAction } from "@/app/admin/orders/actions";

const ADMIN = "owner@storystar.test";
const html = async (page: Promise<ReactElement>) => renderToStaticMarkup(await page);
const testSession = () => `cs_test_${crypto.randomBytes(12).toString("hex")}`;
const liveSession = () => `cs_live_${crypto.randomBytes(12).toString("hex")}`;

/** Where the action sent the browser. */
async function redirectOf(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    const url = (err as { url?: string }).url;
    if (url) return url;
    throw err;
  }
  throw new Error("no redirect");
}

const form = (data: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(data)) fd.set(k, v);
  return fd;
};

/** A finished book, with the child and story world it needs. */
async function makeBook(userId: string) {
  const child = await db.childProfile.create({ data: { userId, firstName: "Oliver", age: 5, pronouns: "he", favorites: {}, friends: [] } });
  const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: userId } });
  return db.book.create({ data: { userId, childId: child.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, title: "Oliver and the Stars", style: "crayon", trimSize: "square-8.5", options: {}, status: "ready" } });
}

/** A paid order at the printer, with its one book as an item. Paid with a Stripe test card unless `data` says otherwise. */
function makeOrder(userId: string, bookId: string, data: Partial<Prisma.OrderUncheckedCreateInput> = {}) {
  return db.order.create({
    data: {
      userId,
      bookId,
      bookTitle: "Oliver and the Stars",
      provider: "lulu",
      providerOrderId: "372038",
      status: "created",
      paidAt: new Date(),
      totalCents: 4000,
      paymentProvider: "stripe",
      checkoutSessionId: testSession(),
      paymentRef: `pi_${crypto.randomBytes(8).toString("hex")}`,
      live: false,
      address: { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" },
      items: { create: [{ bookId, bookTitle: "Oliver and the Stars", quantity: 1 }] },
      ...data,
    },
    include: { items: true },
  });
}

const orderJob = (userId: string, bookId: string | null, orderId: string, type: "order.submit" | "order.status", status: string) =>
  db.generationJob.create({ data: { type, status, payload: { orderId }, userId, bookId, error: status === "failed" ? "Lulu: HTTP 404 Not Found" : null } });

beforeEach(async () => {
  await resetDb();
  resetProviders({ email: new MockEmailProvider() });
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
  session.user = null;
});
afterEach(() => {
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
  resetProviders();
  vi.restoreAllMocks();
});

describe("which orders are test orders (lib/orders/testOrders.ts)", () => {
  const base = { provider: "lulu", live: false, paymentProvider: "stripe", checkoutSessionId: "cs_test_a1b2", paymentRef: "pi_3Q" };

  it("a Stripe test checkout or the offline checkout, never live", () => {
    expect(testPaymentOf(base)).toBe("stripe-test");
    expect(testPaymentOf({ ...base, paymentRef: null })).toBe("stripe-test");
    expect(testPaymentOf({ provider: "lulu", live: false, paymentProvider: "mock", checkoutSessionId: "mock_cs_1", paymentRef: "mock_pi_1" })).toBe("mock");
    expect(testPaymentOf({ provider: "lulu", live: false, paymentProvider: "mock", checkoutSessionId: null, paymentRef: null })).toBe("mock");
    // Placed with a test coupon: the practice printer has it.
    const coupon = { provider: "test", live: false, paymentProvider: "coupon", checkoutSessionId: null, paymentRef: "coupon-o1" };
    expect(testPaymentOf(coupon)).toBe("coupon");
    expect(testPaymentOf({ ...coupon, provider: "lulu" })).toBeNull();
  });

  it("refuses live payments and payment ids that don't prove a test", () => {
    // Stripe said the payment was real money, whatever the ids look like.
    expect(testPaymentProblem({ ...base, live: true })).toMatch(/took real money/);
    expect(testPaymentProblem({ ...base, paymentProvider: "mock", live: true })).toMatch(/took real money/);
    // A live-mode checkout, or a Stripe order without a test checkout: its pi_ id can't tell.
    expect(testPaymentProblem({ ...base, checkoutSessionId: "cs_live_a1b2" })).toMatch(/live keys/);
    expect(testPaymentProblem({ ...base, checkoutSessionId: null })).toMatch(/cs_test_/);
    expect(testPaymentProblem({ ...base, checkoutSessionId: "cs_a1b2" })).toMatch(/cs_test_/);
    // An offline order carrying a Stripe id isn't clearly a test.
    expect(testPaymentProblem({ provider: "lulu", live: false, paymentProvider: "mock", checkoutSessionId: null, paymentRef: "pi_3Q" })).toMatch(/Stripe payment id/);
    // Credits can be bought with real money; an unknown provider is never assumed to be a test.
    expect(testPaymentProblem({ provider: "lulu", live: false, paymentProvider: "credits", checkoutSessionId: null, paymentRef: "credits_o1" })).toMatch(/credits/);
    expect(testPaymentProblem({ provider: "lulu", live: false, paymentProvider: "paypal", checkoutSessionId: null, paymentRef: "x" })).toMatch(/Only test orders/);
    for (const o of [{ ...base, live: true }, { ...base, checkoutSessionId: "cs_live_a1b2" }, { ...base, checkoutSessionId: null }]) expect(testPaymentOf(o)).toBeNull();
  });
});

describe("deleting a test order", () => {
  it("refuses live orders and orders with a real payment id, and leaves them whole", async () => {
    const user = await makeUser("parent@example.com");
    const book = await makeBook(user.id);
    const refused = [
      await makeOrder(user.id, book.id, { live: true, checkoutSessionId: liveSession() }),
      // Stripe said real money was taken: that alone refuses it, whatever the checkout id says.
      await makeOrder(user.id, book.id, { live: true }),
      // Not marked live, but placed through Stripe with live keys.
      await makeOrder(user.id, book.id, { checkoutSessionId: liveSession() }),
      // A Stripe payment with no test checkout to prove it.
      await makeOrder(user.id, book.id, { checkoutSessionId: null }),
      await makeOrder(user.id, book.id, { paymentProvider: "credits", checkoutSessionId: null, paymentRef: "credits_x" }),
    ];
    for (const o of refused) {
      await orderJob(user.id, book.id, o.id, "order.status", "failed");
      const r = await deleteTestOrder(o.id);
      expect(r.ok).toBe(false);
      expect(await db.order.count({ where: { id: o.id } })).toBe(1);
      expect(await db.orderItem.count({ where: { orderId: o.id } })).toBe(1);
    }
    expect(await db.generationJob.count()).toBe(refused.length);
    expect(await deleteTestOrder("no-such-order")).toEqual({ ok: false, message: TEST_ORDER_MISSING });
  });

  it("deletes the order, its items and its own jobs, and leaves the book, other orders and their jobs alone", async () => {
    const user = await makeUser("parent@example.com");
    const book = await makeBook(user.id);
    const test = await makeOrder(user.id, book.id);
    const other = await makeOrder(user.id, book.id, { live: true, checkoutSessionId: liveSession() });
    const otherTest = await makeOrder(user.id, book.id);
    // The test order's sending (done long ago) and the status checks that keep failing at the real printer.
    await orderJob(user.id, null, test.id, "order.submit", "succeeded");
    await orderJob(user.id, book.id, test.id, "order.status", "failed");
    await orderJob(user.id, book.id, test.id, "order.status", "failed");
    await orderJob(user.id, book.id, test.id, "order.status", "queued");
    // Other orders' jobs and the book's own work stay.
    const kept = [
      await orderJob(user.id, book.id, other.id, "order.status", "queued"),
      await orderJob(user.id, null, otherTest.id, "order.submit", "queued"),
      await db.generationJob.create({ data: { type: "page.illustrate", status: "succeeded", payload: { orderId: test.id }, userId: user.id, bookId: book.id } }),
    ];
    // A contact message about it, and the credits it came with.
    const contact = await db.supportRequest.create({ data: { reference: "SS-T3ST", userId: user.id, email: user.email, category: "where", priority: "P3", message: "Where is it?", orderId: test.id, bookId: book.id } });
    const lot = await db.creditLot.create({ data: { userId: user.id, kind: "order", amountUsd: 5, remainingUsd: 5, expiresAt: new Date(Date.now() + 86_400_000), sourceKey: `order:${test.id}` } });
    const entry = await db.creditEntry.create({ data: { userId: user.id, kind: "grant", amountUsd: 5, orderId: test.id, note: "Thanks for ordering a book" } });
    // The order's own copy of the print files, and the book's print files it was copied from.
    const storage = getStorage();
    const frozen = keys.orderFile(user.id, book.childId, book.id, test.id, "interior", 1);
    const exported = `users/${user.id}/children/${book.childId}/books/${book.id}/exports/e1-interior.pdf`;
    await storage.put(frozen, Buffer.from("%PDF-order"), "application/pdf");
    await storage.put(exported, Buffer.from("%PDF-book"), "application/pdf");
    await db.orderItem.update({ where: { id: test.items[0].id }, data: { interiorPdfKey: frozen } });
    // Before: two of its checks failed. The book itself is finished, so its page never counts them.
    expect(await db.generationJob.count({ where: { bookId: book.id, type: "order.status", status: "failed" } })).toBe(2);
    expect((await getBookProgress(book.id, 12)).failedJobs).toBe(0);

    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await deleteTestOrder(test.id);
    expect(r).toEqual({ ok: true, items: 1, jobs: 4, contacts: 1 });
    const lines = logged.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("Test order deleted"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[info\] /);
    expect(lines[0]).toContain(test.id);

    expect(await db.order.count({ where: { id: test.id } })).toBe(0);
    expect(await db.orderItem.count({ where: { orderId: test.id } })).toBe(0);
    expect((await db.generationJob.findMany({ orderBy: { createdAt: "asc" } })).map((j) => j.id)).toEqual(kept.map((j) => j.id));
    expect((await getBookProgress(book.id, 12)).failedJobs).toBe(0);
    // The book and the other orders (with their items) are untouched.
    expect(await db.book.findUniqueOrThrow({ where: { id: book.id } })).toEqual(book);
    expect(await db.order.count({ where: { id: { in: [other.id, otherTest.id] } } })).toBe(2);
    expect(await db.orderItem.count({ where: { orderId: { in: [other.id, otherTest.id] } } })).toBe(2);
    // The contact message stays, without the link; the credits are exactly as they were.
    expect(await db.supportRequest.findUniqueOrThrow({ where: { id: contact.id } })).toMatchObject({ orderId: null, bookId: book.id, message: "Where is it?" });
    expect(await db.creditLot.findUniqueOrThrow({ where: { id: lot.id } })).toEqual(lot);
    expect(await db.creditEntry.findUniqueOrThrow({ where: { id: entry.id } })).toEqual(entry);
    // Only the order's own copy of the files went.
    expect(await storage.exists(frozen)).toBe(false);
    expect(await storage.exists(exported)).toBe(true);
    // Deleting it again is a plain "not found".
    expect(await deleteTestOrder(test.id)).toEqual({ ok: false, message: TEST_ORDER_MISSING });
  });

  it("deletes an order from the offline test checkout too", async () => {
    const user = await makeUser("parent@example.com");
    const book = await makeBook(user.id);
    const o = await makeOrder(user.id, book.id, { provider: "mock", providerOrderId: "mock-o-1", paymentProvider: "mock", checkoutSessionId: "mock_cs_abc", paymentRef: "mock_pi_abc" });
    await orderJob(user.id, null, o.id, "order.submit", "queued");
    expect(await deleteTestOrder(o.id)).toMatchObject({ ok: true, items: 1, jobs: 1 });
    expect(await db.generationJob.count()).toBe(0);
  });

  it("waits while one of its jobs is running, so the worker never finishes against a missing order", async () => {
    const user = await makeUser("parent@example.com");
    const book = await makeBook(user.id);
    const o = await makeOrder(user.id, book.id);
    const running = await orderJob(user.id, book.id, o.id, "order.status", "running");
    expect(await deleteTestOrder(o.id)).toEqual({ ok: false, message: TEST_ORDER_BUSY });
    expect(await db.order.count({ where: { id: o.id } })).toBe(1);
    await db.generationJob.update({ where: { id: running.id }, data: { status: "failed" } });
    expect((await deleteTestOrder(o.id)).ok).toBe(true);
  });

  it("changes nothing when the worker starts the order's queued submit just after the first look", async () => {
    const user = await makeUser("parent@example.com");
    const book = await makeBook(user.id);
    const o = await makeOrder(user.id, book.id);
    const submit = await orderJob(user.id, book.id, o.id, "order.submit", "queued");
    const status = await orderJob(user.id, book.id, o.id, "order.status", "failed");
    const look = db.generationJob.findMany.bind(db.generationJob);
    // The worker claims the submit right after deleteTestOrder has seen it queued.
    vi.spyOn(db.generationJob, "findMany").mockImplementationOnce((async (args: Parameters<typeof look>[0]) => {
      const seen = await look(args);
      await db.generationJob.update({ where: { id: submit.id }, data: { status: "running" } });
      return seen;
    }) as unknown as typeof db.generationJob.findMany);
    expect(await deleteTestOrder(o.id)).toEqual({ ok: false, message: TEST_ORDER_BUSY });
    // All undone: the order, its item and both jobs are still there.
    expect(await db.order.count({ where: { id: o.id } })).toBe(1);
    expect(await db.orderItem.count({ where: { orderId: o.id } })).toBe(1);
    expect(await db.generationJob.count({ where: { id: { in: [submit.id, status.id] } } })).toBe(2);
    // Once it has finished, the delete goes through.
    await db.generationJob.update({ where: { id: submit.id }, data: { status: "succeeded" } });
    expect(await deleteTestOrder(o.id)).toMatchObject({ ok: true, jobs: 2 });
  });
});

describe("the admin's Delete test order action", () => {
  it("refuses anyone who isn't an admin, even for their own test order", async () => {
    const parent = await makeUser("parent@example.com");
    const book = await makeBook(parent.id);
    const o = await makeOrder(parent.id, book.id);
    session.user = parent;
    expect(await redirectOf(() => deleteTestOrderAction(form({ orderId: o.id, back: "/admin/orders" })))).toBe("/orders");
    expect(await db.order.count({ where: { id: o.id } })).toBe(1);
  });

  it("deletes a test order and says so, and sends a refusal back where the button was", async () => {
    const parent = await makeUser("parent@example.com");
    const book = await makeBook(parent.id);
    const test = await makeOrder(parent.id, book.id);
    const live = await makeOrder(parent.id, book.id, { live: true, checkoutSessionId: liveSession() });
    session.user = await makeUser(ADMIN);

    const refused = await redirectOf(() => deleteTestOrderAction(form({ orderId: live.id, back: `/orders/${live.id}` })));
    expect(refused).toMatch(new RegExp(`^/orders/${live.id}\\?error=`));
    expect(decodeURIComponent(refused)).toMatch(/took real money/);
    // A "back" that isn't the admin list or this order's page is never followed.
    expect(await redirectOf(() => deleteTestOrderAction(form({ orderId: live.id, back: "https://example.com/" })))).toMatch(/^\/admin\/orders\?error=/);
    expect(await redirectOf(() => deleteTestOrderAction(form({ orderId: live.id, back: "/admin/orders?status=created" })))).toMatch(/^\/admin\/orders\?status=created&error=/);
    expect(await db.order.count({ where: { id: live.id } })).toBe(1);

    expect(await redirectOf(() => deleteTestOrderAction(form({ orderId: test.id, back: `/orders/${test.id}` })))).toBe(`/admin/orders?deleted=${test.id.slice(-8).toUpperCase()}`);
    expect(await db.order.count({ where: { id: test.id } })).toBe(0);
  });
});

describe("the admin pages show the label and the control only for test orders", () => {
  it("admin orders list: Test payment label and Delete test order on test orders only", async () => {
    const parent = await makeUser("parent@example.com");
    const book = await makeBook(parent.id);
    const test = await makeOrder(parent.id, book.id);
    const offline = await makeOrder(parent.id, book.id, { paymentProvider: "mock", checkoutSessionId: "mock_cs_1", paymentRef: "mock_pi_1" });
    const live = await makeOrder(parent.id, book.id, { live: true, checkoutSessionId: liveSession() });
    const unproven = await makeOrder(parent.id, book.id, { checkoutSessionId: null });
    session.user = await makeUser(ADMIN);
    const page = await html(AdminOrders({ searchParams: Promise.resolve({}) }));
    const row = (id: string) => new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*?/orders/${id}"[\\s\\S]*?</tr>`).exec(page)?.[0] ?? "";
    for (const o of [test, offline]) {
      expect(row(o.id)).toContain('data-testid="test-payment"');
      expect(row(o.id)).toContain('data-testid="delete-test-order"');
    }
    for (const o of [live, unproven]) {
      expect(row(o.id)).not.toBe("");
      expect(row(o.id)).not.toContain('data-testid="test-payment"');
      expect(row(o.id)).not.toContain('data-testid="delete-test-order"');
    }
    expect(page.match(/data-testid="test-payment"/g)).toHaveLength(2);
    // The control is a quiet button, never persimmon.
    expect(/<button[^>]*class="([^"]*)"[^>]*data-testid="delete-test-order"/.exec(page)?.[1]).toMatch(/ss-btn--secondary/);
    expect(/<button[^>]*class="([^"]*)"[^>]*data-testid="delete-test-order"/.exec(page)?.[1]).not.toMatch(/ss-btn--(primary|danger)/);

    // After a delete: the note, by its short order number.
    const after = await html(AdminOrders({ searchParams: Promise.resolve({ deleted: "AB12CD34" }) }));
    expect(after).toMatch(/data-testid="test-order-deleted"[^>]*>Test order AB12CD34 deleted/);
    expect(await html(AdminOrders({ searchParams: Promise.resolve({ deleted: "<b>x</b>" }) }))).not.toContain('data-testid="test-order-deleted"');
  });

  it("order page: an admin sees Delete test order on a test order, never on a live one, and the parent never does", async () => {
    const parent = await makeUser("parent@example.com");
    const book = await makeBook(parent.id);
    const test = await makeOrder(parent.id, book.id);
    const live = await makeOrder(parent.id, book.id, { live: true, checkoutSessionId: liveSession() });
    const view = (id: string) => html(OrderPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
    session.user = await makeUser(ADMIN);
    const adminTest = await view(test.id);
    expect(adminTest).toContain('data-testid="test-order-admin"');
    expect(adminTest).toContain('data-testid="delete-test-order"');
    expect(await view(live.id)).not.toContain('data-testid="delete-test-order"');
    // Nothing about deleting on a live order, nor on a test order that can be deleted.
    expect(await view(live.id)).not.toContain('data-testid="test-order-refused"');
    expect(adminTest).not.toContain('data-testid="test-order-refused"');
    // Not live, but not proven a test (paid with credits, a Stripe checkout without a cs_test_ id): the admin is told why there is no Delete.
    const credits = await makeOrder(parent.id, book.id, { paymentProvider: "credits", checkoutSessionId: null, paymentRef: "credits_x" });
    const unproven = await makeOrder(parent.id, book.id, { checkoutSessionId: null });
    for (const [o, why] of [
      [credits, /paid with account credits, which can come from real money, so it can&#x27;t be deleted\./],
      [unproven, /Only orders paid with a Stripe test card \(a cs_test_ checkout\) can be deleted\./],
    ] as const) {
      const page = await view(o.id);
      const card = /<section[^>]*data-testid="test-order-refused"[^>]*>[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
      expect(card).toContain('<h2 class="title">Deleting this order</h2>');
      expect(card).toMatch(why);
      expect(card).toContain("Only admins see this.");
      expect(card).not.toContain("<button");
      expect(card).not.toMatch(/[\u2013\u2014]/);
      expect(page).not.toContain('data-testid="delete-test-order"');
    }
    session.user = parent;
    expect(await view(test.id)).not.toContain('data-testid="test-order-admin"');
    expect(await view(test.id)).not.toContain('data-testid="delete-test-order"');
    expect(await view(credits.id)).not.toContain('data-testid="test-order-refused"');
  });
});
