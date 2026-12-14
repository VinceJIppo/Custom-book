/**
 * Background worker: runs generation jobs from the DB queue.
 * Start with `npm run worker` (or `npm run dev`, which starts web + worker).
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import crypto from "node:crypto";

async function main() {
  const { getConfig } = await import("../lib/config");
  const { tuneSqlite } = await import("../lib/db");
  const { claimNext } = await import("../lib/jobs/queue");
  const { reclaimAbandonedJobs, runJob } = await import("../lib/jobs/runner");
  const { activeProviderNames } = await import("../lib/providers/registry");
  const { log } = await import("../lib/log");
  const { scheduleOrderChecks } = await import("../lib/orders/service");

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
  const stop = () => {
    // A second signal stops at once, once the stop note is written (it waits at most a second).
    if (stopping) {
      void (stopNoted ?? Promise.resolve()).then(() => process.exit(1));
      return;
    }
    stopping = true;
    stopNoted = markStoppedWithin(boot);
    log.info("Worker stopping after current jobs finish (Ctrl+C again to force)");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  // Polling fallback for print orders (webhooks usually arrive first).
  const pollTimer = setInterval(() => {
    if (!stopping) scheduleOrderChecks().catch((err) => log.error("Order status scheduling failed", { err }));
  }, 5 * 60_000);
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
  const { fillMissingScreenCopies } = await import("../lib/images/screenBackfill");
  let copying = false;
  const fillCopies = () => {
    if (copying || stopping) return;
    copying = true;
    fillMissingScreenCopies({ stopping: () => stopping })
      .catch((err) => log.error("Screen copy catch-up failed", { err }))
      .finally(() => (copying = false));
  };
  const firstCopies = setTimeout(fillCopies, 60_000);
  const copyTimer = setInterval(fillCopies, 6 * 3600_000);
  // "Add your family from photos": runs nobody came back to, and their checked crops. One pass at a time.
  let pruningRuns = false;
  // The check-in comes from this timer and never at start-up, so a worker that crashes on every
  // start doesn't look alive. The website warns the admins when check-ins stop (lib/jobs/heartbeat.ts).
  const guardTimer = setInterval(() => {
    if (stopping) return;
    recordWorkerHeartbeat().catch((err) => log.error("Worker heartbeat failed", { err }));
    checkSpendAlerts().catch((err) => log.error("Spend alert check failed", { err }));
    sendApprovalDigest().catch((err) => log.error("Approval digest failed", { err }));
    pruneRateEvents().catch((err) => log.error("Rate counter cleanup failed", { err }));
    // Old sign-in links (with the address they went to) and expired sessions (app/privacy/page.tsx).
    pruneSignInRecords().catch((err) => log.error("Sign-in record cleanup failed", { err }));
    if (!pruningRuns) {
      pruningRuns = true;
      pruneFamilyPhotoRuns()
        .catch((err) => log.error("Family photo clean-up failed", { err }))
        .finally(() => (pruningRuns = false));
    }
    thinSignupLog().catch((err) => log.error("Sign-up log thinning failed", { err }));
    repairStuckBooks().catch((err) => log.error("Stuck book repair failed", { err }));
    // Browsers' "didn't finish loading" reports (30 days, newest 5000) and starts (90 days) for /admin/health.
    pruneSiteHealth().catch((err) => log.error("Site health clean-up failed", { err }));
  }, 5 * 60_000);

  let lastReclaim = 0;
  const slot = async () => {
    while (!stopping) {
      try {
        if (Date.now() - lastReclaim > 30_000) {
          lastReclaim = Date.now();
          await reclaimAbandonedJobs();
        }
        const job = await claimNext(workerId, config.JOB_LEASE_SECONDS);
        if (!job) {
          await new Promise((r) => setTimeout(r, 700));
          continue;
        }
        await runJob(job);
      } catch (err) {
        log.error("Worker loop error", { err });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  };
  await Promise.all(Array.from({ length: config.WORKER_CONCURRENCY }, slot));
  clearInterval(pollTimer);
  clearInterval(guardTimer);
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
