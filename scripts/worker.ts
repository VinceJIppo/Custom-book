/**
 * Background worker: runs generation jobs from the DB queue.
 * Start with `npm run worker` (or `npm run dev`, which starts web + worker).
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

// The worker's database pool has its own size (lib/db.ts): DB_WORKER_POOL_SIZE, or 3 when unset,
// smaller than the website's (DB_POOL_SIZE), so the small database keeps its connections for
// visitors. Set before anything loads lib/db.ts.
process.env.DB_POOL_FOR = "worker";
// Its background thread pool (UV_THREADPOOL_SIZE=2) is set on its command line (package.json,
// start:all): set here it would come too late, after tsx's loader has already started the pool.

import crypto from "node:crypto";
import fs from "node:fs";

// If the machine runs out of memory, the kernel stops the worker first and the website survives.
// The print browsers the worker starts inherit this. Best effort: logged once in main().
let oomNote: string | null = null;
try {
  fs.writeFileSync("/proc/self/oom_score_adj", "900");
} catch (err) {
  oomNote = err instanceof Error ? err.message : String(err);
}

async function main() {
  const { getConfig } = await import("../lib/config");
  const { tuneSqlite } = await import("../lib/db");
  const { createWorkerLoop } = await import("../lib/jobs/runner");
  const { activeProviderNames } = await import("../lib/providers/registry");
  const { log } = await import("../lib/log");
  const { scheduleOrderChecks } = await import("../lib/orders/service");

  if (oomNote) log.info("Couldn't mark the worker to be stopped first when memory runs out", { err: oomNote });
  else log.info("The worker is the first to be stopped when memory runs out (oom_score_adj 900)");

  const config = getConfig();
  await tuneSqlite();
  const workerId = `worker-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
  log.info(`StoryStar worker ${workerId} started`, { concurrency: config.WORKER_CONCURRENCY, providers: activeProviderNames() });
  // This start (and below, its stop) for /admin/health, to tell deploys from restarts. Not awaited
  // and never throws: a database problem never stops the worker from starting.
  const { recordBoot, markStoppedWithin } = await import("../lib/siteHealth/boots");
  const boot = recordBoot("worker");
  let stopNoted: Promise<void> | null = null;

  let stopping = false;
  // The job slots (lib/jobs/runner.ts): an idle slot looks for work less often, up to every 5
  // seconds, and print renders run one at a time while the other slots carry on.
  const loop = createWorkerLoop({ workerId, concurrency: config.WORKER_CONCURRENCY, leaseSeconds: config.JOB_LEASE_SECONDS, stopping: () => stopping });
  const stop = () => {
    // A second signal stops at once, once the stop note is written (it waits at most a second).
    if (stopping) {
      void (stopNoted ?? Promise.resolve()).then(() => process.exit(1));
      return;
    }
    stopping = true;
    stopNoted = markStoppedWithin(boot);
    log.info("Worker stopping after current jobs finish (Ctrl+C again to force)");
    loop.wake(); // idle slots notice at once
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  // Polling fallback for print orders (webhooks usually arrive first): now, then with the housekeeping below.
  scheduleOrderChecks().catch((err) => log.error("Order status scheduling failed", { err }));

  // Spend and sign-up alerts for the admins, and tidying old rate-limit counters.
  const { checkSpendAlerts } = await import("../lib/cost/alerts");
  const { pruneRateEvents } = await import("../lib/rateLimit");
  const { pruneSignInRecords } = await import("../lib/auth/magicLink");
  const { pruneFamilyPhotoRuns } = await import("../lib/familyPhotos/service");
  const { backfillSignupEvents, thinSignupLog } = await import("../lib/accounts/signupLog");
  const { sendApprovalDigest } = await import("../lib/accounts/approval");
  const { repairStuckBooks } = await import("../lib/jobs/aiJobs");
  const { recordWorkerHeartbeat } = await import("../lib/jobs/heartbeat");
  const { pruneSiteHealth } = await import("../lib/siteHealth/reports");
  backfillSignupEvents().catch((err) => log.error("Sign-up log backfill failed", { err }));
  // Light screen copies of pictures drawn before copies existed (lib/images/screenBackfill.ts): a
  // minute after start, then every 6 hours, one pass at a time, here at the worker's low priority.
  // The pass works only while no job is running, a few copies at a time with a rest between.
  const { fillMissingScreenCopies } = await import("../lib/images/screenBackfill");
  let copying = false;
  const fillCopies = () => {
    if (copying || stopping) return;
    copying = true;
    fillMissingScreenCopies({ stopping: () => stopping, busy: () => loop.running() > 0 })
      .catch((err) => log.error("Screen copy catch-up failed", { err }))
      .finally(() => (copying = false));
  };
  const firstCopies = setTimeout(fillCopies, 60_000);
  const copyTimer = setInterval(fillCopies, 6 * 3600_000);
  // "Add your family from photos": runs nobody came back to, and their checked crops. One pass at a time.
  let pruningRuns = false;
  // Housekeeping every 5 minutes. Its tasks start a few seconds apart, so they never all reach the
  // database (or the processor) in the same second as each other.
  // The check-in comes from this timer and never at start-up, so a worker that crashes on every
  // start doesn't look alive. The website warns the admins when check-ins stop (lib/jobs/heartbeat.ts).
  const housekeeping: Array<() => void> = [
    () => recordWorkerHeartbeat().catch((err) => log.error("Worker heartbeat failed", { err })),
    () => scheduleOrderChecks().catch((err) => log.error("Order status scheduling failed", { err })),
    () => checkSpendAlerts().catch((err) => log.error("Spend alert check failed", { err })),
    () => sendApprovalDigest().catch((err) => log.error("Approval digest failed", { err })),
    () => pruneRateEvents().catch((err) => log.error("Rate counter cleanup failed", { err })),
    // Old sign-in links (with the address they went to) and expired sessions (app/privacy/page.tsx).
    () => pruneSignInRecords().catch((err) => log.error("Sign-in record cleanup failed", { err })),
    () => {
      if (pruningRuns) return;
      pruningRuns = true;
      pruneFamilyPhotoRuns()
        .catch((err) => log.error("Family photo clean-up failed", { err }))
        .finally(() => (pruningRuns = false));
    },
    () => thinSignupLog().catch((err) => log.error("Sign-up log thinning failed", { err })),
    () => repairStuckBooks().catch((err) => log.error("Stuck book repair failed", { err })),
    // Browsers' "didn't finish loading" reports (30 days, newest 5000) and starts (90 days) for /admin/health.
    () => pruneSiteHealth().catch((err) => log.error("Site health clean-up failed", { err })),
  ];
  const HOUSEKEEPING_GAP_MS = 3000;
  const housekeepingSoon = new Set<ReturnType<typeof setTimeout>>();
  const guardTimer = setInterval(() => {
    housekeeping.forEach((task, i) => {
      const t = setTimeout(() => {
        housekeepingSoon.delete(t);
        if (!stopping) task();
      }, i * HOUSEKEEPING_GAP_MS);
      housekeepingSoon.add(t);
    });
  }, 5 * 60_000);

  await loop.run();
  clearInterval(guardTimer);
  for (const t of housekeepingSoon) clearTimeout(t);
  clearTimeout(firstCopies);
  clearInterval(copyTimer);
  // The stop note was started when the signal came; it waits at most a second.
  await stopNoted;
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
