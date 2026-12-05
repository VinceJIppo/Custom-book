/**
 * Runs once when a Next.js server starts. In production the website watches the background
 * worker and emails the admins if it stops checking in (lib/jobs/heartbeat.ts). It is off in
 * development, where the website often runs without the worker (npm run dev:web), and while
 * building.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startWorkerWatch } = await import("./lib/jobs/heartbeat");
    startWorkerWatch();
  }
}
