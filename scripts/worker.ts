/**
 * Background worker: runs generation jobs from the DB queue.
 * Start with `npm run worker` (or `npm run dev`, which starts web + worker). In production
 * scripts/start-all.mjs starts it beside the website.
 *
 * Asked to stop (a deploy sends SIGTERM), it takes no new job, lets the running ones finish for as
 * long as the host allows (lib/jobs/shutdown.ts), gives back any still running so that the next worker
 * starts them within seconds, closes the print browser and the database, and exits.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

// The worker's database pool has its own size (lib/db.ts): DB_WORKER_POOL_SIZE, or 3 when unset,
// smaller than the website's (DB_POOL_SIZE), so the small database keeps its connections for
// visitors. Set before anything loads lib/db.ts.
process.env.DB_POOL_FOR = "worker";
// Its background thread pool (UV_THREADPOOL_SIZE=2) is set where it is started (scripts/start-all.mjs):
// set here it would come too late, after tsx's loader has already started the pool.

/** Waits for `work`, but at most `ms`. Never throws. */
const within = (work: Promise<unknown>, ms: number) => Promise.race([work.catch(() => undefined), new Promise((done) => setTimeout(done, ms))]);

async function main() {
  const { getConfig } = await import("../lib/config");
  const { db, tuneSqlite } = await import("../lib/db");
  const { createWorkerLoop, handBackJobs, reclaimEarlierWorkersJobs, workerIdFor } = await import("../lib/jobs/runner");
  const { EXIT_SECONDS, finishMs, HAND_BACK_SECONDS } = await import("../lib/jobs/shutdown");
  const { activeProviderNames } = await import("../lib/providers/registry");
  const { log } = await import("../lib/log");
  const { scheduleOrderChecks } = await import("../lib/orders/service");

  const config = getConfig();
  await tuneSqlite();
  // The host name in the id lets the next worker in this container take back this one's jobs at once if it stops.
  const workerId = workerIdFor();
  log.info(`StoryStar worker ${workerId} started`, { concurrency: config.WORKER_CONCURRENCY, providers: activeProviderNames() });
  // This start (and below, its stop) for /admin/health, to tell deploys from restarts. Not awaited
  // and never throws: a database problem never stops the worker from starting.
  const { recordBoot, markStoppedWithin } = await import("../lib/siteHealth/boots");
  const boot = recordBoot("worker");
  let stopNoted: Promise<void> | null = null;

  let stopping = false;
  // Non-zero when the worker stops itself to be started again (the memory watch below).
  let exitCode = 0;
  // The container's memory (lib/jobs/memoryWatch.ts): above its limit no slot takes a new job, and
  // while memory stays high but isn't the worker's, no slot starts a print render.
  const { closePrintBrowsers, startMemoryWatch } = await import("../lib/jobs/memoryWatch");
  let memory: ReturnType<typeof startMemoryWatch> = null;
  // The job slots (lib/jobs/runner.ts): an idle slot looks for work less often, up to every 5
  // seconds, and print renders run one at a time with only light jobs beside them.
  const loop = createWorkerLoop({ workerId, concurrency: config.WORKER_CONCURRENCY, leaseSeconds: config.JOB_LEASE_SECONDS, stopping: () => stopping, paused: () => !!memory?.high(), holdPrints: () => !!memory?.holdPrints() });
  // Ends the wait for running jobs: the time to stop has run out, or a second signal came.
  let giveUpWaiting = () => {};
  const outOfTime = new Promise<void>((done) => (giveUpWaiting = done));
  const stop = () => {
    if (stopping) return giveUpWaiting();
    stopping = true;
    stopNoted = markStoppedWithin(boot);
    log.info("Worker stopping", { jobsRunning: loop.running(), letsThemFinishForSeconds: finishMs() / 1000 });
    setTimeout(giveUpWaiting, finishMs()).unref();
    loop.wake(); // idle slots notice at once
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  memory = startMemoryWatch({
    limitMb: config.WORKER_MEMORY_LIMIT_MB,
    running: () => loop.running(),
    // Only near the container's own limit: a render often peaks above the watch's limit and then finishes.
    onCritical: () => closePrintBrowsers(),
    onLow: () => loop.wake(),
    // Exits with 1, so scripts/start-all.mjs (or the host, for a worker of its own) starts it again.
    onStuck: () => {
      exitCode = 1;
      stop();
    },
  });
  // Jobs an earlier worker in this container was running when it stopped, back in the queue now (or,
  // for an earlier worker with this one's process id, once their leases show nothing is renewing them).
  const reclaimed = await reclaimEarlierWorkersJobs(workerId).catch((err) => {
    log.error("Taking back an earlier worker's jobs failed", { err });
    return null;
  });
  reclaimed?.later
    ?.then((r) => {
      if (r.requeued) loop.wake();
    })
    .catch((err) => log.error("Taking back an earlier worker's jobs failed", { err }));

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
  const { lookOverPass } = await import("../lib/orders/lookOver");
  const { recordWorkerHeartbeat } = await import("../lib/jobs/heartbeat");
  const { pruneSiteHealth } = await import("../lib/siteHealth/reports");
  const { emptyOldJobsIfDue, emptyOldJobs } = await import("../lib/jobs/housekeeping");
  backfillSignupEvents().catch((err) => log.error("Sign-up log backfill failed", { err }));
  // Light screen copies of pictures drawn before copies existed, and then the face pictures of older
  // character drawings (lib/images/screenBackfill.ts): each once, until it has been through every
  // picture, here at the worker's low priority. They start a minute after start, carry on from where
  // they stopped, and once finished only read that they have. They work only while no job is running,
  // a few copies at a time with a rest between. A pass that fails (the database was busy) tries again
  // an hour later.
  const { fillMissingCopies } = await import("../lib/images/screenBackfill");
  let copying = false;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  const fillCopies = () => {
    copyTimer = null;
    if (copying || stopping) return;
    copying = true;
    const again = () => {
      if (!stopping) copyTimer = setTimeout(fillCopies, 3600_000);
    };
    fillMissingCopies({ stopping: () => stopping, busy: () => loop.running() > 0 || !!memory?.high() })
      .then((done) => {
        if (!done) again();
      })
      .catch((err) => {
        log.error("The catch-up for picture copies failed", { err });
        again();
      })
      .finally(() => (copying = false));
  };
  copyTimer = setTimeout(fillCopies, 60_000);
  // Print files and a FedEx booklet for every finished book in the admins' own accounts
  // (lib/books/printPackets.ts): two minutes after start, then an hour after each pass ends.
  const { makePrintPackets } = await import("../lib/books/printPackets");
  let packetTimer: ReturnType<typeof setTimeout> | null = null;
  const makePackets = () => {
    packetTimer = null;
    makePrintPackets({ stopping: () => stopping, busy: () => loop.running() > 0 || !!memory?.high() || !!memory?.holdPrints() })
      .catch((err) => log.error("Making print files for the admins' books failed", { err }))
      .finally(() => {
        if (!stopping) packetTimer = setTimeout(makePackets, 3600_000);
      });
  };
  packetTimer = setTimeout(makePackets, 120_000);
  // "Add your family from photos": runs nobody came back to, and their checked crops. One pass at a time.
  let pruningRuns = false;
  let lookingOver = false;
  // Finished jobs older than 90 days, emptied once a day at a quiet hour (lib/jobs/housekeeping.ts).
  let emptyingJobs = false;
  // Housekeeping every 5 minutes. Its tasks start a few seconds apart, so they never all reach the
  // database (or the processor) in the same second as each other.
  // The check-in comes from this timer and never at start-up, so a worker that crashes on every
  // start doesn't look alive. The website warns the admins when check-ins stop (lib/jobs/heartbeat.ts).
  const housekeeping: Array<() => void> = [
    () => recordWorkerHeartbeat().catch((err) => log.error("Worker heartbeat failed", { err })),
    () => scheduleOrderChecks().catch((err) => log.error("Order status scheduling failed", { err })),
    // Books that wait for their parents: reminders, and the ones whose time is up go to the printer (lib/orders/lookOver.ts).
    () => {
      if (lookingOver) return;
      lookingOver = true;
      lookOverPass({ stopping: () => stopping })
        .catch((err) => log.error("Looking after the books that wait for approval failed", { err }))
        .finally(() => (lookingOver = false));
    },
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
    () => {
      if (emptyingJobs) return;
      const run = emptyOldJobsIfDue(new Date(), () => emptyOldJobs({ stopping: () => stopping }));
      if (!run) return;
      emptyingJobs = true;
      run.catch((err) => log.error("Old job clean-up failed", { err })).finally(() => (emptyingJobs = false));
    },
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

  let finished = false;
  await Promise.race([loop.run().then(() => (finished = true)), outOfTime]);
  // Whatever happens from here, this process is gone well before a job it gives back may start.
  setTimeout(() => process.exit(exitCode), EXIT_SECONDS * 1000);
  clearInterval(guardTimer);
  for (const t of housekeepingSoon) clearTimeout(t);
  if (copyTimer) clearTimeout(copyTimer);
  if (packetTimer) clearTimeout(packetTimer);
  memory?.stop();
  const handedBack = finished ? 0 : await handBackJobs(workerId, HAND_BACK_SECONDS * 1000).catch((err) => {
    log.error("Giving running jobs back failed: they start again once their lease runs out", { err });
    return 0;
  });
  // The stop note was started when the signal came; it waits at most a second.
  await within(Promise.all([stopNoted, closePrintBrowsers()]), 1500);
  await within(db.$disconnect(), 1500);
  log.info("Worker stopped", { jobsGivenBack: handedBack });
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
