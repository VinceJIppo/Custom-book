import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { DEFAULT_POOL_SIZE, DEFAULT_POOL_TIMEOUT_SECONDS, DEFAULT_WORKER_POOL_SIZE, db, poolSetup, WEB_IDLE_SECONDS } from "@/lib/db";

const PG = "postgresql://storystar:secret@db.internal:5432/storystar";

describe("the database pool settings", () => {
  it("adds a fixed pool to a Postgres URL: 5 connections, 20 seconds' wait by default, named for the website", () => {
    expect(DEFAULT_POOL_SIZE).toBe(5);
    expect(DEFAULT_POOL_TIMEOUT_SECONDS).toBe(20);
    expect(poolSetup(PG, {})).toEqual({
      url: `${PG}?connection_limit=5&pool_timeout=20&max_idle_connection_lifetime=1200&application_name=storystar-web`,
      pool: { connections: 5, waitSeconds: 20, connectionsFrom: "DB_POOL_SIZE", waitFrom: "DB_POOL_TIMEOUT_SECONDS", name: "storystar-web" },
      problems: [],
    });
    // After the URL's own settings, and with blank settings (copied from .env.example) as unset.
    expect(poolSetup(`${PG}?sslmode=require`, { DB_POOL_SIZE: " ", DB_POOL_TIMEOUT_SECONDS: "" }).url).toBe(`${PG}?sslmode=require&connection_limit=5&pool_timeout=20&max_idle_connection_lifetime=1200&application_name=storystar-web`);
    expect(poolSetup(`${PG}?`, {}).url).toBe(`${PG}?connection_limit=5&pool_timeout=20&max_idle_connection_lifetime=1200&application_name=storystar-web`);
  });

  it("keeps the website's unused connections for 20 minutes, and leaves the worker's at Prisma's 5", () => {
    expect(WEB_IDLE_SECONDS).toBe(20 * 60);
    expect(poolSetup(PG, {}).url).toContain("&max_idle_connection_lifetime=1200");
    expect(poolSetup(PG, { DB_POOL_FOR: "worker" }).url).not.toContain("max_idle_connection_lifetime");
  });

  it("takes DB_POOL_SIZE and DB_POOL_TIMEOUT_SECONDS", () => {
    expect(poolSetup(PG, { DB_POOL_SIZE: "3", DB_POOL_TIMEOUT_SECONDS: "30" })).toMatchObject({ url: `${PG}?connection_limit=3&pool_timeout=30&max_idle_connection_lifetime=1200&application_name=storystar-web`, pool: { connections: 3, waitSeconds: 30 }, problems: [] });
  });

  it("keeps a connection name the URL sets", () => {
    expect(poolSetup(`${PG}?application_name=by%20hand`, {})).toMatchObject({ url: `${PG}?application_name=by%20hand&connection_limit=5&pool_timeout=20&max_idle_connection_lifetime=1200`, pool: { name: "by hand" } });
  });

  it("gives the worker's process its own size: DB_WORKER_POOL_SIZE, 3 by default, never the website's DB_POOL_SIZE", () => {
    expect(DEFAULT_WORKER_POOL_SIZE).toBe(3);
    const worker = { DB_POOL_FOR: "worker", DB_POOL_SIZE: "2" };
    expect(poolSetup(PG, worker)).toEqual({
      url: `${PG}?connection_limit=3&pool_timeout=20&application_name=storystar-worker`,
      pool: { connections: 3, waitSeconds: 20, connectionsFrom: "DB_WORKER_POOL_SIZE", waitFrom: "DB_POOL_TIMEOUT_SECONDS", name: "storystar-worker" },
      problems: [],
    });
    // An operator lowers each process's pool on its own; the wait is shared.
    expect(poolSetup(PG, { ...worker, DB_WORKER_POOL_SIZE: "1", DB_POOL_TIMEOUT_SECONDS: "30" })).toMatchObject({ url: `${PG}?connection_limit=1&pool_timeout=30&application_name=storystar-worker`, pool: { connections: 1, waitSeconds: 30 } });
    expect(poolSetup(PG, { DB_POOL_SIZE: "2", DB_WORKER_POOL_SIZE: "1" }).pool?.connections).toBe(2);
    // A setting it can't use is named as it is, and the worker's default is used.
    expect(poolSetup(PG, { ...worker, DB_WORKER_POOL_SIZE: "lots" })).toMatchObject({
      pool: { connections: 3 },
      problems: ['DB_WORKER_POOL_SIZE must be a whole number from 1 to 100 (it is "lots"), so 3 is used'],
    });
    // A URL that sets its own pool wins in the worker too.
    expect(poolSetup(`${PG}?connection_limit=4`, { ...worker, DB_WORKER_POOL_SIZE: "1" }).pool).toMatchObject({ connections: 4, connectionsFrom: "connection_limit in DATABASE_URL" });
  });

  it("never overrides a URL that sets its own pool", () => {
    expect(poolSetup(`${PG}?connection_limit=10`, { DB_POOL_SIZE: "3" })).toEqual({
      url: `${PG}?connection_limit=10&pool_timeout=20&max_idle_connection_lifetime=1200&application_name=storystar-web`,
      pool: { connections: 10, waitSeconds: 20, connectionsFrom: "connection_limit in DATABASE_URL", waitFrom: "DB_POOL_TIMEOUT_SECONDS", name: "storystar-web" },
      problems: [],
    });
    const both = `${PG}?pool_timeout=15&schema=public&connection_limit=7&max_idle_connection_lifetime=60&application_name=storystar-web`;
    expect(poolSetup(both, { DB_POOL_SIZE: "3", DB_POOL_TIMEOUT_SECONDS: "30" })).toMatchObject({ url: both, pool: { connections: 7, waitSeconds: 15 } });
  });

  it("uses the default for a setting it can't use, and says so", () => {
    for (const bad of ["abc", "0", "1.5", "101", "-2"]) {
      const setup = poolSetup(PG, { DB_POOL_SIZE: bad });
      expect(setup.pool?.connections, bad).toBe(5);
      expect(setup.problems).toEqual([`DB_POOL_SIZE must be a whole number from 1 to 100 (it is "${bad}"), so 5 is used`]);
    }
    expect(poolSetup(PG, { DB_POOL_TIMEOUT_SECONDS: "999" }).problems).toEqual(['DB_POOL_TIMEOUT_SECONDS must be a whole number from 1 to 300 (it is "999"), so 20 is used']);
  });

  it("leaves SQLite as it is", () => {
    expect(poolSetup("file:./.data/dev.db", { DB_POOL_SIZE: "3" })).toEqual({ url: "file:./.data/dev.db", pool: null, problems: [] });
  });
});

describe("one database client per process", () => {
  const g = globalThis as unknown as { prisma?: PrismaClient };
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    DB_POOL_SIZE: process.env.DB_POOL_SIZE,
    DB_WORKER_POOL_SIZE: process.env.DB_WORKER_POOL_SIZE,
    DB_POOL_FOR: process.env.DB_POOL_FOR,
  };
  const env = process.env as Record<string, string | undefined>;
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    g.prisma = db;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("is shared through globalThis in production too, so every bundle of lib/db.ts uses the same pool", async () => {
    expect(g.prisma).toBe(db);
    env.NODE_ENV = "production";
    vi.resetModules();
    const again = (await import("@/lib/db")).db;
    expect(again).toBe(db);
  });

  it("logs its pool once, when the process makes its client", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    env.NODE_ENV = "production";
    env.DATABASE_URL = PG;
    env.DB_POOL_SIZE = "3";
    delete g.prisma;
    vi.resetModules();
    const first = (await import("@/lib/db")).db;
    vi.resetModules();
    const second = (await import("@/lib/db")).db;
    expect(second).toBe(first);
    expect(first).not.toBe(db);
    const lines = info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("Database pool"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[info] Database pool: 3 connections, a query waits up to 20 seconds for one");
    expect(lines[0]).toContain('"connectionsFrom":"DB_POOL_SIZE"');
  });

  it("in the worker's process (marked as scripts/worker.ts does), uses and logs the worker's own size", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    env.NODE_ENV = "production";
    env.DATABASE_URL = PG;
    env.DB_POOL_SIZE = "2";
    delete env.DB_WORKER_POOL_SIZE;
    env.DB_POOL_FOR = "worker";
    delete g.prisma;
    vi.resetModules();
    await import("@/lib/db");
    const lines = info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("Database pool"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[info] Database pool: 3 connections, a query waits up to 20 seconds for one");
    expect(lines[0]).toContain('"connectionsFrom":"DB_WORKER_POOL_SIZE"');
  });
});
