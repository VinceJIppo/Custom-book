import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { forgetFreeBudget, freeBudgetProblem, freeBudgetUsedUp, NEAR_BUDGET_SHARE } from "@/lib/cost/siteBudget";
import { SITE_BUSY, SITE_LOCK_WAIT_MS, SiteLockBusyError, withSiteLock } from "@/lib/spending/lock";
import { makeUser, resetDb } from "./helpers";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BUSY_TODAY = /very busy today/;

describe("the free accounts' budget check", () => {
  let user: { id: string; email: string };
  beforeEach(async () => {
    await resetDb();
    process.env.FREE_DAILY_BUDGET_USD = "10";
    resetConfigCache();
    forgetFreeBudget();
    user = await makeUser("free@example.com");
  });
  afterEach(() => {
    delete process.env.FREE_DAILY_BUDGET_USD;
    resetConfigCache();
    vi.restoreAllMocks();
  });
  const spend = (costUsd: number) => db.spendLog.create({ data: { userId: null, costUsd, kind: "test", payer: false } });

  it("reuses its look at today's spend for half a minute, then looks again", async () => {
    const reads = vi.spyOn(db.spendLog, "groupBy");
    expect(await freeBudgetUsedUp()).toBe(false);
    expect(await freeBudgetUsedUp()).toBe(false);
    expect(reads).toHaveBeenCalledTimes(1);
    await spend(12);
    // Still the answer from a moment ago.
    expect(await freeBudgetUsedUp()).toBe(false);
    expect(reads).toHaveBeenCalledTimes(1);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    expect(await freeBudgetUsedUp()).toBe(true);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("counts what it let through until it next looks", async () => {
    const reads = vi.spyOn(db.spendLog, "groupBy");
    expect(await freeBudgetProblem(user, 0)).toBeNull();
    // Far from the budget, the checks inside the lock reuse the look and add each estimate they let through.
    await withSiteLock(async () => {
      expect(await freeBudgetProblem(user, 4)).toBeNull();
      expect(await freeBudgetProblem(user, 3)).toBeNull();
    });
    expect(reads).toHaveBeenCalledTimes(1);
    // Work started outside the lock (a character drawing, a photo check) counts too.
    expect(await freeBudgetProblem(user, 0.5)).toBeNull();
    expect(reads).toHaveBeenCalledTimes(1);
    // So $7.5 is counted as set aside: $1 more comes near the $10, and it looks again.
    expect(await freeBudgetProblem(user, 1)).toBeNull();
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("looks afresh near the budget, so a check there is never stale", async () => {
    expect(NEAR_BUDGET_SHARE).toBe(0.2);
    const reads = vi.spyOn(db.spendLog, "groupBy");
    await spend(6);
    expect(await freeBudgetProblem(user, 0)).toBeNull();
    expect(reads).toHaveBeenCalledTimes(1);
    // Another process charged $3.5 since: the reused answer doesn't know.
    await spend(3.5);
    expect(await freeBudgetProblem(user, 1)).toBeNull();
    expect(reads).toHaveBeenCalledTimes(1);
    // $7 (with the $1 let through) and $1.5 more pass $8, within 20% of the $10: it looks again and sees $9.5.
    expect(await freeBudgetProblem(user, 1.5)).toMatch(BUSY_TODAY);
    expect(reads).toHaveBeenCalledTimes(2);
    // The same inside the site lock, the last check before a book is saved.
    await withSiteLock(async () => {
      expect(await freeBudgetProblem(user, 0.4)).toBeNull();
      expect(await freeBudgetProblem(user, 0.6)).toMatch(BUSY_TODAY);
    });
    expect(reads).toHaveBeenCalledTimes(4);
  });

  it("still counts what it let through while a fresh look was on its way", async () => {
    await spend(1);
    // A book being made holds $5: the first look sees $6.
    const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: user.id } });
    const book = await db.book.create({ data: { userId: user.id, childId: child.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: {}, status: "generating", estimatedCostUsd: 5 } });
    expect(await freeBudgetProblem(user, 0)).toBeNull();
    // It failed, so really only $1 is committed now.
    await db.book.update({ where: { id: book.id }, data: { status: "failed" } });
    const original = db.spendLog.groupBy.bind(db.spendLog);
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const reads = vi.spyOn(db.spendLog, "groupBy").mockImplementationOnce((async (...args: Parameters<typeof original>) => {
      await gate;
      return original(...args);
    }) as never);
    // $6 and $2.5 come near the $10: a fresh look starts, and is slow.
    const near = freeBudgetProblem(user, 2.5);
    while (!reads.mock.calls.length) await sleep(2);
    // Meanwhile $1.5 more is let through on the reused $6, and its work isn't saved before the look reads.
    expect(await freeBudgetProblem(user, 1.5)).toBeNull();
    open();
    expect(await near).toBeNull();
    expect(reads).toHaveBeenCalledTimes(1);
    // $1 seen, plus the $1.5 and the $2.5: $3.4 more comes near the budget, so it looks again.
    expect(await freeBudgetProblem(user, 3.4)).toBeNull();
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("makes sure before the worker holds work until tomorrow", async () => {
    // A book being made holds $12 of today's budget.
    const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: user.id } });
    const book = await db.book.create({ data: { userId: user.id, childId: child.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: {}, status: "generating", estimatedCostUsd: 12 } });
    expect(await freeBudgetUsedUp()).toBe(true);
    // It failed, so its hold is gone: the reused answer still says $12, and a fresh look says otherwise.
    await db.book.update({ where: { id: book.id }, data: { status: "failed" } });
    expect(await freeBudgetUsedUp()).toBe(false);
  });

  it("never holds up an admin or a paying customer", async () => {
    process.env.ADMIN_EMAILS = "owner@example.com";
    resetConfigCache();
    try {
      await spend(50);
      expect(await freeBudgetProblem(user, 1)).toMatch(BUSY_TODAY);
      expect(await freeBudgetProblem({ id: "x", email: "owner@example.com" }, 1)).toBeNull();
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
  });
});

describe("the site lock", () => {
  it("runs one section at a time, and a request that waits too long gets a clear answer while the queue stays in order", async () => {
    expect(SITE_LOCK_WAIT_MS).toBe(10_000);
    const order: string[] = [];
    const first = withSiteLock(async () => {
      order.push("first started");
      await sleep(300);
      order.push("first ended");
      return "first";
    });
    const gaveUp = withSiteLock(async () => "never", { busy: "busy", waitMs: 50 });
    const threw = withSiteLock(async () => "never", { waitMs: 50 });
    const third = withSiteLock(async () => {
      order.push("third started");
      return "third";
    });
    expect(await gaveUp).toBe("busy");
    await expect(threw).rejects.toBeInstanceOf(SiteLockBusyError);
    await expect(threw).rejects.toThrow(SITE_BUSY);
    expect(SITE_BUSY).toMatch(/nothing was started/);
    expect(await first).toBe("first");
    expect(await third).toBe("third");
    // The requests that gave up never let the next one in while the first was still running.
    expect(order).toEqual(["first started", "first ended", "third started"]);
  });

  it("goes on to the next section after one fails", async () => {
    await expect(withSiteLock(async () => Promise.reject(new Error("save failed")))).rejects.toThrow("save failed");
    expect(await withSiteLock(async () => "next")).toBe("next");
  });
});
