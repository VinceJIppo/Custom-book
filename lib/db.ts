import { PrismaClient, type Prisma } from "@prisma/client";
import { log } from "./log";

/** Connections the website keeps open to the database (DB_POOL_SIZE). */
export const DEFAULT_POOL_SIZE = 5;
/** Connections the worker keeps open (DB_WORKER_POOL_SIZE): fewer, so the small database keeps its connections for visitors. */
export const DEFAULT_WORKER_POOL_SIZE = 3;
/** How long a query waits for a free connection before it fails (DB_POOL_TIMEOUT_SECONDS). */
export const DEFAULT_POOL_TIMEOUT_SECONDS = 20;

export type PoolSetup = {
  /** DATABASE_URL with the pool settings added. */
  url: string;
  /** The pool as it will be, and where each number came from, or null for SQLite (left at Prisma's own pool). */
  pool: { connections: number; waitSeconds: number; connectionsFrom: string; waitFrom: string } | null;
  /** Settings that were set but couldn't be used (their default is used instead). */
  problems: string[];
};

/** A whole number setting from `min` to `max`; blank or unset gives the default, anything else a problem. */
function whole(name: string, raw: string | undefined, fallback: number, min: number, max: number, problems: string[]): number {
  const v = raw?.trim();
  if (!v) return fallback;
  const n = Number(v);
  if (Number.isInteger(n) && n >= min && n <= max) return n;
  problems.push(`${name} must be a whole number from ${min} to ${max} (it is "${v.slice(0, 20)}"), so ${fallback} is used`);
  return fallback;
}

/** The value of `name` in the URL's query, or undefined. */
function param(url: string, name: string): string | undefined {
  const query = url.split("?")[1];
  if (!query) return undefined;
  for (const pair of query.split("&")) {
    const [k, v = ""] = pair.split("=");
    if (k === name) return v;
  }
  return undefined;
}

/**
 * DATABASE_URL with a fixed pool: connection_limit from DB_POOL_SIZE (default 5) for the website, or
 * from DB_WORKER_POOL_SIZE (default 3) in the worker's process (DB_POOL_FOR is "worker"), and
 * pool_timeout from DB_POOL_TIMEOUT_SECONDS (default 20) for both, each added unless the URL already
 * sets it (a URL tuned by hand wins, in both processes). Without them Prisma sizes each pool from the
 * machine's core count and fails a query after 10 seconds of waiting. A SQLite URL (file:) is left as
 * it is: it is a file on this computer, not a server with a connection limit.
 */
export function poolSetup(url: string, env: Record<string, string | undefined> = process.env): PoolSetup {
  const problems: string[] = [];
  if (url.startsWith("file:")) return { url, pool: null, problems };
  // scripts/worker.ts sets DB_POOL_FOR to "worker" in its own process before it loads this file.
  const worker = env.DB_POOL_FOR === "worker";
  const sizeName = worker ? "DB_WORKER_POOL_SIZE" : "DB_POOL_SIZE";
  const size = whole(sizeName, env[sizeName], worker ? DEFAULT_WORKER_POOL_SIZE : DEFAULT_POOL_SIZE, 1, 100, problems);
  const wait = whole("DB_POOL_TIMEOUT_SECONDS", env.DB_POOL_TIMEOUT_SECONDS, DEFAULT_POOL_TIMEOUT_SECONDS, 1, 300, problems);
  const add: string[] = [];
  const ownSize = param(url, "connection_limit");
  const ownWait = param(url, "pool_timeout");
  if (ownSize === undefined) add.push(`connection_limit=${size}`);
  if (ownWait === undefined) add.push(`pool_timeout=${wait}`);
  const joiner = !url.includes("?") ? "?" : /[?&]$/.test(url) ? "" : "&";
  return {
    url: add.length ? `${url}${joiner}${add.join("&")}` : url,
    pool: {
      connections: ownSize === undefined ? size : Number(ownSize),
      waitSeconds: ownWait === undefined ? wait : Number(ownWait),
      connectionsFrom: ownSize === undefined ? sizeName : "connection_limit in DATABASE_URL",
      waitFrom: ownWait === undefined ? "DB_POOL_TIMEOUT_SECONDS" : "pool_timeout in DATABASE_URL",
    },
    problems,
  };
}

function createClient(): PrismaClient {
  const raw = process.env.DATABASE_URL;
  // Without a URL Prisma reports the missing setting itself, as before.
  if (!raw) return new PrismaClient({ log: ["warn", "error"] });
  const setup = poolSetup(raw);
  // Once per process, when this file is first imported (not while `next build` collects pages).
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    for (const problem of setup.problems) log.warn(`Database pool: ${problem}`);
    if (setup.pool) {
      const { connections, waitSeconds, connectionsFrom, waitFrom } = setup.pool;
      log.info(`Database pool: ${connections} connections, a query waits up to ${waitSeconds} seconds for one`, { connectionsFrom, waitFrom, pid: process.pid });
    }
  }
  // An unchanged URL (SQLite, or one that sets both itself) is left to Prisma exactly as before.
  const options: Prisma.PrismaClientOptions = { log: ["warn", "error"] };
  if (setup.url !== raw) options.datasourceUrl = setup.url;
  return new PrismaClient(options);
}

/**
 * One client (and so one connection pool) per process, kept on globalThis in production too: the
 * website's build bundles this file into several server chunks, and each would otherwise make its
 * own client with its own pool. The worker is another process with its own client, and its own pool
 * size (DB_WORKER_POOL_SIZE): it sets DB_POOL_FOR to "worker" before it first imports this file.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const db: PrismaClient = globalForPrisma.prisma ?? (globalForPrisma.prisma = createClient());

/** Enable WAL on SQLite so the web app and the worker can write concurrently. */
export async function tuneSqlite() {
  if (!(process.env.DATABASE_URL ?? "file:").startsWith("file:")) return;
  await db.$queryRawUnsafe("PRAGMA journal_mode=WAL;");
  await db.$queryRawUnsafe("PRAGMA busy_timeout=5000;");
}
