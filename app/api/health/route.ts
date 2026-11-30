import { db } from "@/lib/db";
import { workerStatus } from "@/lib/jobs/heartbeat";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/**
 * Used by the host's health check: the app is up and the database answers. It also says whether
 * the background worker has checked in lately ("worker": "ok" or "late"), but a late worker never
 * fails the host's check, so the host doesn't restart the website over it. An outside uptime
 * monitor can ask for /api/health?worker=1, which answers 503 while the worker is late.
 */
export async function GET(request: Request) {
  try {
    await db.user.count();
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: noStore });
  }
  let workerOk = false;
  try {
    workerOk = (await workerStatus()).ok;
  } catch {
    // Counted as late.
  }
  const strict = new URL(request.url).searchParams.get("worker") === "1";
  return Response.json({ ok: true, worker: workerOk ? "ok" : "late" }, { status: strict && !workerOk ? 503 : 200, headers: noStore });
}
