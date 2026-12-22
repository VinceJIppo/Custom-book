/**
 * Tells the owner when the background worker has stopped. Every warning the site sends comes
 * from the worker, so a stopped worker can't report itself: books stop being made, and the
 * spend alerts, the "accounts are waiting" email and the clean-ups all go quiet.
 *
 * The worker checks in every 5 minutes (scripts/worker.ts). The website, which the host keeps
 * running, looks at that check-in on its own timer (instrumentation.ts, in production only) and
 * emails the admins once a day while the worker hasn't checked in for 15 minutes. /admin/health
 * shows the same status, and so does /api/health?worker=1 for an uptime monitor that knows
 * HEALTH_TOKEN. Check-ins are RateEvent rows, pruned after two days.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { log } from "../log";
import { emailAdminsOnce } from "../adminMail";
import { DAY } from "../rateLimit";
import { brandedHtml } from "../email/layout";
import { adminEmails } from "../admin";
import { formatMoment } from "../time/format";
import { accountTimeZones } from "../time/accounts";

/** How often the worker checks in, and how often the website looks. */
export const HEARTBEAT_MS = 5 * 60_000;
/** A check-in older than this means the worker has stopped. It leaves room for a deploy's gap. */
export const WORKER_LATE_MS = 15 * 60_000;

const HEARTBEAT = { kind: "worker.heartbeat", key: "worker" } as const;
const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");

/**
 * The worker checks in. It does this on its 5-minute timer and never at start-up, so a worker
 * that crashes on every start never looks alive.
 */
export async function recordWorkerHeartbeat() {
  await db.rateEvent.create({ data: HEARTBEAT });
}

export type WorkerStatus = { lastSeen: Date | null; ok: boolean };

/** When the worker last checked in, and whether that was recent enough to count as running. */
export async function workerStatus(now = new Date()): Promise<WorkerStatus> {
  const last = await db.rateEvent.findFirst({ where: HEARTBEAT, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  const lastSeen = last?.createdAt ?? null;
  return { lastSeen, ok: !!lastSeen && now.getTime() - lastSeen.getTime() <= WORKER_LATE_MS };
}

/** When the job that has waited longest became due, or null when no job is waiting. */
export async function oldestWaitingJob(now = new Date()): Promise<Date | null> {
  const job = await db.generationJob.findFirst({ where: { status: "queued", runAfter: { lte: now } }, orderBy: { runAfter: "asc" }, select: { runAfter: true } });
  return job?.runAfter ?? null;
}

/** A moment in UTC, like "2026-11-30 14:05 UTC". */
export const formatUtc = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * A moment for an admin's email: in the time zone their account last browsed in, named, like
 * "Nov 30, 7:05 AM MST" (lib/time), or in UTC for an address with no account or no zone yet.
 */
export const formatForAdmin = (d: Date, zone: string | undefined) => (zone ? formatMoment(d, zone, "zoned") : formatUtc(d));

/**
 * Emails the admins when the worker hasn't checked in for 15 minutes: once a day for each outage
 * (if the worker comes back and stops again, that gets its own email). Returns whether an email
 * went out. Nothing is recorded until one did, so a failed send is tried again on the next look.
 * `webUpMs` is how long this website process has been running: just after it starts, a worker
 * started at the same time hasn't had its first check-in yet.
 */
export async function warnIfWorkerStopped({ webUpMs, now = new Date() }: { webUpMs: number; now?: Date }): Promise<boolean> {
  if (webUpMs < WORKER_LATE_MS) return false;
  const { lastSeen, ok } = await workerStatus(now);
  if (ok) return false;
  const key = `worker-stopped:${lastSeen?.toISOString() ?? "never"}`;
  const day = now.toISOString().slice(0, 10);
  const link = `${appUrl()}/admin/health`;
  // Each admin reads the time in their own zone, from their account (lib/time/accounts.ts).
  const zones = lastSeen ? await accountTimeZones(adminEmails()) : new Map<string, string>();
  const linesFor = (to: string) => {
    const since = lastSeen ? `The background worker last checked in at ${formatForAdmin(lastSeen, zones.get(to.toLowerCase()))}, more than 15 minutes ago.` : "The background worker hasn't checked in at all.";
    return [
      `${since} Until it runs again, no books are being made, and the spend alerts, the "accounts are waiting" email and the clean-ups have stopped.`,
      "Look at the worker's logs in Render: storystar-web if you run one service, storystar-worker if you run two.",
      "You get at most one of these emails a day while the worker is stopped.",
    ];
  };
  return emailAdminsOnce({
    kind: "admin.alert",
    key,
    windowMs: DAY,
    what: "Worker warning",
    summary: "the background worker has stopped",
    meta: { lastSeen: lastSeen?.toISOString() ?? null },
    build: (to) => {
      const lines = linesFor(to);
      return {
        subject: "[StoryStar] The background worker has stopped",
        text: `${lines.join("\n\n")}\n\nWorker status: ${link}`,
        html: brandedHtml({ eyebrow: "Admin alert", heading: "The background worker has stopped", lines, button: { label: "See the worker status", href: link } }),
        idempotencyKey: `${key}-${day}-${to}`,
      };
    },
  });
}

/**
 * Starts the website's watch on the worker: every 5 minutes it checks the worker's last check-in
 * and warns the admins if it is late. Runs once per process (instrumentation.ts calls it).
 */
export function startWorkerWatch() {
  const g = globalThis as { __storystarWorkerWatch?: boolean };
  if (g.__storystarWorkerWatch) return;
  g.__storystarWorkerWatch = true;
  const started = Date.now();
  setInterval(() => {
    warnIfWorkerStopped({ webUpMs: Date.now() - started }).catch((err) => log.error("Worker watch failed", { err }));
  }, HEARTBEAT_MS).unref();
}
