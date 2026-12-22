import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createClient, DEFAULT_POOL_TIMEOUT_SECONDS, poolSetup, SLOW_QUERY_MS, TRANSACTION_TIMEOUT_MS, transactionOptions } from "@/lib/db";

const PG = "postgresql://storystar:secret@db.internal:5432/storystar";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("saves of several things together", () => {
  it("wait for a connection as long as a read does, and may then take 15 seconds", () => {
    expect(TRANSACTION_TIMEOUT_MS).toBe(15_000);
    expect(transactionOptions(poolSetup(PG, {}))).toEqual({ maxWait: DEFAULT_POOL_TIMEOUT_SECONDS * 1000, timeout: 15_000 });
    expect(transactionOptions(poolSetup(PG, { DB_POOL_TIMEOUT_SECONDS: "45" }))).toEqual({ maxWait: 45_000, timeout: 15_000 });
    // A pool wait set in the URL by hand is the save's wait too.
    expect(transactionOptions(poolSetup(`${PG}?pool_timeout=7`, {}))).toEqual({ maxWait: 7000, timeout: 15_000 });
    // SQLite has no pool settings in its URL: DB_POOL_TIMEOUT_SECONDS, or 20 seconds.
    expect(transactionOptions(poolSetup("file:./x.db", {}), {})).toEqual({ maxWait: 20_000, timeout: 15_000 });
    expect(transactionOptions(poolSetup("file:./x.db", {}), { DB_POOL_TIMEOUT_SECONDS: "9" })).toEqual({ maxWait: 9000, timeout: 15_000 });
  });

  describe("on a real database with one connection", () => {
    const savedUrl = process.env.DATABASE_URL;
    let client: PrismaClient | null = null;
    /**
     * The process's client as lib/db.ts makes it, on the test database with a single connection. The
     * setting stays until the test ends: Prisma reads it when the client first connects.
     */
    const oneConnection = () => {
      process.env.DATABASE_URL = `${savedUrl}?connection_limit=1`;
      client = createClient();
      return client;
    };
    afterEach(async () => {
      process.env.DATABASE_URL = savedUrl;
      await client?.$disconnect();
      client = null;
      vi.restoreAllMocks();
    });

    it("a save waits past Prisma's 2 seconds for the connection another save holds, instead of failing", async () => {
      const c = oneConnection();
      const first = c.$transaction(async (tx) => {
        await tx.user.count();
        await sleep(2400);
        return "first";
      });
      await sleep(100);
      const started = Date.now();
      // Prisma's own limit failed this with "Unable to start a transaction in the given time" at 2 seconds.
      const second = await c.$transaction(async (tx) => {
        await tx.user.count();
        return "second";
      });
      expect(second).toBe("second");
      expect(Date.now() - started).toBeGreaterThan(2000);
      expect(await first).toBe("first");
    }, 15_000);

    it("a save may run past Prisma's 5 seconds", async () => {
      const c = oneConnection();
      // Prisma's own limit closed this one at 5 seconds ("The timeout for this transaction was 5000 ms").
      const r = await c.$transaction(async (tx) => {
        await tx.user.count();
        await sleep(5400);
        return tx.user.count();
      });
      expect(typeof r).toBe("number");
    }, 15_000);

    it("logs a query that took over a second, with its model and action and never its values", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const c = oneConnection();
      await c.user.count();
      expect(warn.mock.calls.filter((call) => String(call[0]).includes("Slow database query"))).toHaveLength(0);
      // The only connection is busy, so the lookup waits for it: that wait counts, as it does for a visitor.
      const holding = c.$transaction(async (tx) => {
        await tx.user.count();
        await sleep(SLOW_QUERY_MS + 300);
      });
      await sleep(50);
      await c.user.findFirst({ where: { email: "secret-parent@example.com" } });
      await holding;
      const lines = warn.mock.calls.map((call) => String(call[0])).filter((l) => l.includes("Slow database query"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('"model":"User"');
      expect(lines[0]).toContain('"action":"findFirst"');
      expect(lines[0]).toMatch(/"ms":1\d{3}/);
      expect(lines[0]).not.toContain("secret-parent");
    }, 15_000);
  });
});
