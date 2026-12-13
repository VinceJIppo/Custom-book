import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { log } from "@/lib/log";

/**
 * Where a browser reports that a page's code didn't start (components/brand/codeGuard.ts), so the
 * server log says why: still downloading, a file that failed, or files that arrived but never ran.
 * It only writes a log line: no account, no database, no names or page content. Open to every
 * visitor (signed-out pages have the guard too), so it takes small bodies and at most 30 a minute.
 */
const Report = z.object({
  kind: z.literal("code-stuck"),
  why: z.enum(["slow", "failed", "not-running"]),
  path: z.string().max(200),
  ms: z.number().int().min(0).max(86_400_000),
  hiddenMs: z.number().int().min(0).max(86_400_000),
  readyState: z.string().max(20),
  pending: z.array(z.string().max(120)).max(10),
  failed: z.array(z.string().max(120)).max(10),
  nav: z.string().max(30).optional(),
  conn: z.string().max(20).optional(),
  ua: z.string().max(250),
});

const MAX_BODY = 4_000;
const PER_MINUTE = 30;
let windowStart = 0;
let count = 0;

const quiet = () => new NextResponse(null, { status: 204 });

export async function POST(req: NextRequest) {
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    count = 0;
  }
  if (++count > PER_MINUTE) return quiet();
  // A report is a few hundred bytes: anything announced as bigger is never read.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return quiet();
  const text = await req.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return quiet();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return quiet();
  }
  const parsed = Report.safeParse(body);
  if (!parsed.success) return quiet();
  const r = parsed.data;
  // Paths and file names only: anything else is dropped so the log line stays clean.
  const clean = (s: string) => s.replace(/[^\w/.\-]/g, "");
  log.warn("A page's code didn't start in the browser", {
    why: r.why,
    path: clean(r.path),
    seconds: Math.round(r.ms / 1000),
    hiddenSeconds: Math.round(r.hiddenMs / 1000),
    readyState: clean(r.readyState),
    pending: r.pending.map(clean),
    failed: r.failed.map(clean),
    nav: r.nav ? clean(r.nav) : undefined,
    connection: r.conn ? clean(r.conn) : undefined,
    browser: r.ua.replace(/[^\w ./;:()-]/g, ""),
  });
  return quiet();
}
