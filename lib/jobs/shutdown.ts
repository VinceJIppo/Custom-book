/**
 * How the background worker spends the time it gets to stop (scripts/worker.ts). At a deploy the host
 * sends a stop signal and kills the app SHUTDOWN_SECONDS later (maxShutdownDelaySeconds in render.yaml;
 * scripts/start-all.mjs kills what is left 10 seconds before that).
 * - The worker finishes the jobs it is running for all of that time but the last HAND_BACK_SECONDS.
 * - Then it gives back the ones still running (lib/jobs/runner.ts handBackJobs) and is gone within
 *   EXIT_SECONDS. A job given back may only start HAND_BACK_SECONDS later, which is never before the
 *   host has killed this process for certain, so two workers never run the same job at once.
 */
export const DEFAULT_SHUTDOWN_SECONDS = 270;
export const HAND_BACK_SECONDS = 20;
export const EXIT_SECONDS = 5;

/** The time the host gives the app to stop: SHUTDOWN_SECONDS (20 to 300), or 270 when it is unset or can't be used. */
export function shutdownSeconds(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.SHUTDOWN_SECONDS?.trim() || DEFAULT_SHUTDOWN_SECONDS);
  return Number.isInteger(n) && n >= HAND_BACK_SECONDS && n <= 300 ? n : DEFAULT_SHUTDOWN_SECONDS;
}

/** How long the worker lets its running jobs finish after the stop signal, in milliseconds. */
export const finishMs = (env?: Record<string, string | undefined>) => (shutdownSeconds(env) - HAND_BACK_SECONDS) * 1000;
