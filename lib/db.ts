import { PrismaClient, type Prisma } from "@prisma/client";
import { log } from "./log";

/** Connections the website keeps open to the database (DB_POOL_SIZE). */
export const DEFAULT_POOL_SIZE = 5;
/** Connections the worker keeps open (DB_WORKER_POOL_SIZE): fewer, so the small database keeps its connections for visitors. */
export const DEFAULT_WORKER_POOL_SIZE = 3;
/** How long a query waits for a free connection before it fails (DB_POOL_TIMEOUT_SECONDS). */
export const DEFAULT_POOL_TIMEOUT_SECONDS = 20;
/**
 * How long one of the website's connections may sit unused before the next query opens a new one
 * instead (Prisma's own limit is 5 minutes), so the first page after a quiet spell doesn't wait for
 * its connections. Safe with Render Postgres: its log shows connections of the site that stayed open
 * for hours, through long quiet spells, and still closed properly, and Prisma tests one that has been
 * unused for 15 seconds before it uses it, so one lost to a database restart is replaced unnoticed.
 * The worker keeps Prisma's 5 minutes.
 */
export const WEB_IDLE_SECONDS = 20 * 60;
/** How long a save of several things together (a transaction) may run once it has its connection. */
export const TRANSACTION_TIMEOUT_MS = 15_000;
/** A query that takes longer than this (waiting for a connection included) is logged, with its model and action only. */
export const SLOW_QUERY_MS = 1000;

export type PoolSetup = {
  /** DATABASE_URL with the pool settings added. */
  url: string;
  /**
   * The pool as it will be, and where each number came from, or null for SQLite (left at Prisma's own
   * pool). `name` is the connections' application_name, which the database shows for each connection.
   */
  pool: { connections: number; waitSeconds: number; connectionsFrom: string; waitFrom: string; name: string } | null;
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
 * machine's core count and fails a query after 10 seconds of waiting. The website's connections may
 * also sit unused for WEB_IDLE_SECONDS (max_idle_connection_lifetime). Each connection is also named
 * (application_name storystar-web or storystar-worker), so the database's own views of its
 * connections and slow statements say which process they came from. A SQLite URL (file:) is left as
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
  const ownName = param(url, "application_name");
  const name = ownName === undefined ? (worker ? "storystar-worker" : "storystar-web") : decodeURIComponent(ownName);
  if (ownSize === undefined) add.push(`connection_limit=${size}`);
  if (ownWait === undefined) add.push(`pool_timeout=${wait}`);
  if (!worker && param(url, "max_idle_connection_lifetime") === undefined) add.push(`max_idle_connection_lifetime=${WEB_IDLE_SECONDS}`);
  if (ownName === undefined) add.push(`application_name=${name}`);
  const joiner = !url.includes("?") ? "?" : /[?&]$/.test(url) ? "" : "&";
  return {
    url: add.length ? `${url}${joiner}${add.join("&")}` : url,
    pool: {
      connections: ownSize === undefined ? size : Number(ownSize),
      waitSeconds: ownWait === undefined ? wait : Number(ownWait),
      connectionsFrom: ownSize === undefined ? sizeName : "connection_limit in DATABASE_URL",
      waitFrom: ownWait === undefined ? "DB_POOL_TIMEOUT_SECONDS" : "pool_timeout in DATABASE_URL",
      name,
    },
    problems,
  };
}

/**
 * The client's defaults for saves of several things together ($transaction), unless a call sets its
 * own. Prisma's own (2 seconds to start, 5 to finish) made those saves fail while plain reads still
 * waited for a connection, so a busy moment turned a sign-up, an approval or a paid order into an
 * error. A save now waits for a connection as long as a read does (the pool wait), and may then
 * take TRANSACTION_TIMEOUT_MS.
 */
export function transactionOptions(setup: PoolSetup, env: Record<string, string | undefined> = process.env): { maxWait: number; timeout: number } {
  // SQLite has no pool, so its saves wait as long as DB_POOL_TIMEOUT_SECONDS says too.
  const waitSeconds = setup.pool?.waitSeconds ?? whole("DB_POOL_TIMEOUT_SECONDS", env.DB_POOL_TIMEOUT_SECONDS, DEFAULT_POOL_TIMEOUT_SECONDS, 1, 300, []);
  return { maxWait: waitSeconds * 1000, timeout: TRANSACTION_TIMEOUT_MS };
}

/**
 * Logs a query that took longer than SLOW_QUERY_MS, by its model and action (findMany, update, a raw
 * query), never its values. A timer around each query, so it costs next to nothing.
 */
function withSlowQueryLog(client: PrismaClient): PrismaClient {
  const extended = client.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        const started = performance.now();
        let failed = false;
        try {
          return await query(args);
        } catch (err) {
          failed = true;
          throw err;
        } finally {
          const ms = Math.round(performance.now() - started);
          if (ms > SLOW_QUERY_MS) log.warn("Slow database query", { model: model ?? null, action: operation, ms, ...(failed ? { failed } : {}) });
        }
      },
    },
  });
  // The same client with the timer added: everything else is typed and behaves as before.
  return extended as unknown as PrismaClient;
}

/** A new client from DATABASE_URL, set up as above. The process keeps one (`db`, below); tests make their own. */
export function createClient(): PrismaClient {
  const raw = process.env.DATABASE_URL;
  // Without a URL Prisma reports the missing setting itself, as before.
  if (!raw) return withSlowQueryLog(new PrismaClient({ log: ["warn", "error"] }));
  const setup = poolSetup(raw);
  // Once per process, when this file is first imported (not while `next build` collects pages).
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    for (const problem of setup.problems) log.warn(`Database pool: ${problem}`);
    if (setup.pool) {
      const { connections, waitSeconds, connectionsFrom, waitFrom } = setup.pool;
      log.info(`Database pool: ${connections} connections, a query waits up to ${waitSeconds} seconds for one`, { connectionsFrom, waitFrom, name: setup.pool.name, pid: process.pid });
    }
  }
  // An unchanged URL (SQLite, or one that sets everything itself) is left to Prisma exactly as before.
  const options: Prisma.PrismaClientOptions = { log: ["warn", "error"], transactionOptions: transactionOptions(setup) };
  if (setup.url !== raw) options.datasourceUrl = setup.url;
  return withSlowQueryLog(new PrismaClient(options));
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
