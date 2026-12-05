import crypto from "node:crypto";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { workerStatus } from "@/lib/jobs/heartbeat";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/** Whether `given` is HEALTH_TOKEN, compared in constant time. Always false while HEALTH_TOKEN is unset. */
function tokenMatches(given: string | null) {
  const want = getConfig().HEALTH_TOKEN;
  if (!want || !given) return false;
  const digest = (s: string) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(digest(given), digest(want));
}

/**
 * Used by the host's health check: the app is up and the database answers. A late background
 * worker never fails it, so the host doesn't restart the website over it.
 *
 * An outside uptime monitor can ask for /api/health?worker=1&token=<HEALTH_TOKEN>, which adds
 * "worker": "ok" or "late" and answers 503 while the worker is late. Without the right token that
 * address answers 403: whether background work (and with it every warning email) is running is
 * not something to tell the public.
 */
export async function GET(request: Request) {
  try {
    await db.user.count();
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: noStore });
  }
  const params = new URL(request.url).searchParams;
  if (params.get("worker") !== "1") return Response.json({ ok: true }, { headers: noStore });
  if (!tokenMatches(params.get("token"))) {
    return Response.json({ ok: false, error: "The worker status needs token=<HEALTH_TOKEN>." }, { status: 403, headers: noStore });
  }
  let workerOk = false;
  try {
    workerOk = (await workerStatus()).ok;
  } catch {
    // Counted as late.
  }
  return Response.json({ ok: true, worker: workerOk ? "ok" : "late" }, { status: workerOk ? 200 : 503, headers: noStore });
}
