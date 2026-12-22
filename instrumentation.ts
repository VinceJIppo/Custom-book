/**
 * Runs once when a Next.js server starts.
 * - Every start of the website is recorded, and its stop when it is asked to stop, so /admin/health
 *   can tell deploys from restarts (lib/siteHealth/boots.ts). Not awaited and never throws: a
 *   database problem never holds up or stops the start.
 * - In production the website watches the background worker and emails the admins if it stops
 *   checking in (lib/jobs/heartbeat.ts). It is off in development, where the website often runs
 *   without the worker (npm run dev:web).
 * - Every HTML page tells Cloudflare to pass it on unchanged (lib/noTransform.ts).
 * - Every request slower than 5 seconds, and every form post that is refused, is logged
 *   (lib/siteHealth/slowRequests.ts).
 * None of them runs while building.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { sendPagesUnchanged } = await import("./lib/noTransform");
    sendPagesUnchanged();
    const { watchSlowRequests } = await import("./lib/siteHealth/slowRequests");
    watchSlowRequests();
    try {
      const { recordWebsiteStart } = await import("./lib/siteHealth/boots");
      void recordWebsiteStart();
    } catch (err) {
      console.warn("[warn] Couldn't record the website's start", err instanceof Error ? err.message : err);
    }
    if (process.env.NODE_ENV === "production") {
      const { startWorkerWatch } = await import("./lib/jobs/heartbeat");
      startWorkerWatch();
    }
  }
}
