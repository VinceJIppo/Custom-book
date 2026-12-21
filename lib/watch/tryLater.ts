/**
 * The quick answers a polled route gives when the database is struggling, instead of a 500 that
 * tells the browser nothing: 503 with Retry-After, so the page waits and asks again later
 * (components/AutoRefresh.tsx, components/BookLive.tsx). Also a time budget for a route that does
 * its work in stages, so a request nobody waits for any more stops between them.
 */
import { NextResponse } from "next/server";

/** How long a browser is asked to wait before it asks again. */
export const TRY_LATER_SECONDS = 10;

/**
 * The book progress check's time budget (app/api/books/[id]/status). The book page gives up on an
 * ask a little sooner (components/BookLive.tsx ASK_LIMIT_MS) and aborts it, so the work stops at the
 * next stage once the abort arrives, or at the latest once this budget is spent when a proxy
 * (Cloudflare) never passes the abort on.
 */
export const STATUS_BUDGET_MS = 10_000;

/**
 * Prisma's codes for "the database didn't answer in time": it can't be reached (P1001), it timed out
 * connecting or working (P1002, P1008), it closed the connection (P1017), no connection came free in
 * the pool's wait (P2024), or a save couldn't start or finish in time (P2028).
 */
const BUSY_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2028"]);

/** Whether `err` is the database not answering in time (a busy moment), not a bug or bad data. */
export function isDatabaseBusy(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; errorCode?: unknown; message?: unknown };
  // A query error carries `code`; a client that couldn't connect carries `errorCode`.
  for (const code of [e.code, e.errorCode]) if (typeof code === "string" && BUSY_CODES.has(code)) return true;
  return typeof e.message === "string" && /Timed out fetching a new connection|Can't reach database server|Server has closed the connection/i.test(e.message);
}

/** 503 with Retry-After: the browser keeps what it shows and asks again later. */
export function tryLater(seconds = TRY_LATER_SECONDS) {
  return NextResponse.json({ error: "Busy, try again shortly" }, { status: 503, headers: { "Retry-After": String(seconds), "Cache-Control": "no-store" } });
}

/** Thrown between stages once a request is past its time budget or the browser has left. */
export class OutOfTime extends Error {
  constructor(why: "budget" | "left") {
    super(why === "left" ? "The browser stopped waiting" : "Past the time budget");
    this.name = "OutOfTime";
  }
}

/**
 * A request's time budget, checked between stages. A browser that gave up usually aborts the request
 * (signal.aborted), but behind a proxy (Cloudflare) the abort may never reach this server, so the
 * clock stops it too.
 */
export function timeBudget(ms: number, signal?: AbortSignal, now: () => number = Date.now) {
  const start = now();
  return {
    /** Throws OutOfTime when the browser left or the budget is spent. */
    check() {
      if (signal?.aborted) throw new OutOfTime("left");
      if (now() - start > ms) throw new OutOfTime("budget");
    },
    elapsed: () => now() - start,
  };
}
