/**
 * The worker's memory watch. In the one-service setup the website, the worker and the print
 * browser (Chromium) share one 2 GB container, and running out of it can stop the whole container,
 * website included. The worker and its browser take 0.8 to 1.2 GB during a print render. So the worker reads the container's
 * memory every few seconds:
 * - Above its limit (about 1.7 GB of 2 GB) it takes no new jobs until memory falls again. Jobs
 *   already running carry on, a print render too: it often peaks there and then finishes.
 * - Only near the container's own limit (CLOSE_SHARE of it, where the kernel would soon stop the
 *   container) does it close the print browser.
 * - If memory stays high with nothing running and little of it is the worker's (the website or the
 *   kernel holds it), pausing frees nothing, so it takes jobs again, but no print render until
 *   memory falls (see startMemoryWatch).
 *
 * The reading comes from the container's cgroup: memory.current (cgroup v2) or
 * memory.usage_in_bytes (v1), less the file cache the kernel can drop when it needs the room (file
 * cache other than shared memory, which Chromium uses and which can't be dropped). Without either
 * file (not Linux, or not in a container) the watch does nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { errorMessage, log } from "../log";

const MB = 1024 * 1024;
/** The share of the container's limit the worker stays under when WORKER_MEMORY_LIMIT_MB is unset. */
export const LIMIT_SHARE = 0.85;
/** Jobs start again once memory is back under this share of the limit, so the worker doesn't flip on and off. */
export const RESUME_SHARE = 0.9;
/** How often the watch reads the container's memory. */
export const CHECK_MS = 5000;
/** Memory high this long with no job running: the worker restarts to hand back what it holds, or takes jobs again (see startMemoryWatch). */
export const STUCK_MS = 2 * 60_000;
/** The share of the container's own limit above which the print browser is closed. */
export const CLOSE_SHARE = 0.95;
/** While jobs (or print renders) wait for memory, the log says so again this often. */
export const REMIND_MS = 10 * 60_000;

export type MemoryReading = { usedBytes: number; maxBytes: number | null; source: "cgroup v2" | "cgroup v1" };

/** One number from a cgroup memory.stat file (0 when it isn't there). */
function statValue(stat: string | null, name: string): number {
  const m = stat?.match(new RegExp(`^${name} (\\d+)$`, "m"));
  return m ? Number(m[1]) : 0;
}

/** The container's memory in use and its limit, or null when there is no cgroup to read. */
export function readContainerMemory(root = "/sys/fs/cgroup"): MemoryReading | null {
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(root, file), "utf8").trim();
    } catch {
      return null;
    }
  };
  // File cache the kernel can drop: all of it (active too) but shared memory, which counts as file cache.
  const droppable = (stat: string | null, file: string, shmem: string) => Math.max(0, statValue(stat, file) - statValue(stat, shmem));
  const v2 = read("memory.current");
  if (v2 !== null && /^\d+$/.test(v2)) {
    const max = read("memory.max");
    return { usedBytes: Math.max(0, Number(v2) - droppable(read("memory.stat"), "file", "shmem")), maxBytes: max && /^\d+$/.test(max) ? Number(max) : null, source: "cgroup v2" };
  }
  const v1 = read("memory/memory.usage_in_bytes");
  if (v1 !== null && /^\d+$/.test(v1)) {
    const max = Number(read("memory/memory.limit_in_bytes") ?? NaN);
    // Version 1 says "no limit" with a huge number instead of "max".
    return { usedBytes: Math.max(0, Number(v1) - droppable(read("memory/memory.stat"), "total_cache", "total_shmem")), maxBytes: Number.isFinite(max) && max < 2 ** 60 ? max : null, source: "cgroup v1" };
  }
  return null;
}

/**
 * The limit above which the worker steps back: WORKER_MEMORY_LIMIT_MB when it is set (0 turns the
 * watch off), else LIMIT_SHARE of the container's own limit. Null when neither is known, as on a
 * computer with no limit for the worker's group, where the reading is the whole machine's.
 */
export function memoryLimitBytes(reading: MemoryReading | null, configuredMb?: number): number | null {
  if (!reading) return null;
  if (configuredMb !== undefined) return configuredMb > 0 ? configuredMb * MB : null;
  return reading.maxBytes ? Math.floor(reading.maxBytes * LIMIT_SHARE) : null;
}

/** Where the print browser is closed: CLOSE_SHARE of the container's limit, never below the watch's own limit. */
export function closeLimitBytes(reading: MemoryReading, limitBytes: number): number {
  return reading.maxBytes ? Math.max(limitBytes, Math.floor(reading.maxBytes * CLOSE_SHARE)) : limitBytes;
}

// Print browsers open in this process (lib/jobs/handlers/export.ts), so the watch can close them.
const printBrowsers = new Map<{ close(): Promise<void> }, { closedForMemory: boolean }>();

/**
 * Notes a print browser while it renders. Returns `done` (call it when the render ends) and
 * `closedForMemory`, true once the watch closed this browser to free memory.
 */
export function trackPrintBrowser(browser: { close(): Promise<void> }) {
  const state = { closedForMemory: false };
  printBrowsers.set(browser, state);
  return { done: () => void printBrowsers.delete(browser), closedForMemory: () => state.closedForMemory };
}

/** Closes every print browser open in this process. Their renders stop, and their jobs wait for memory (lib/jobs/runner.ts). */
export async function closePrintBrowsers(): Promise<number> {
  const open = [...printBrowsers];
  for (const [, state] of open) state.closedForMemory = true;
  await Promise.all(open.map(([b]) => b.close().catch((err) => log.warn("Couldn't close the PDF renderer to free memory", { err: errorMessage(err) }))));
  return open.length;
}

export interface MemoryWatch {
  /** True while no new job may start: memory is over the limit (and until it is back under RESUME_SHARE of it). */
  high(): boolean;
  /** True while memory is still high but little of it is the worker's: jobs start again, print renders don't. */
  holdPrints(): boolean;
  /** Reads memory now and acts on it (the timer calls this every CHECK_MS). */
  check(now?: number): Promise<void>;
  stop(): void;
  readonly limitBytes: number;
}

/**
 * Starts the watch, or returns null when there is nothing to watch (no cgroup reading, or no limit).
 * - onHigh: once per episode, when memory first goes over the limit (no new job starts from then).
 * - onCritical: once per episode, when memory goes over closeLimitBytes (the worker closes its print
 *   browser). Ready again once memory is back under the limit.
 * - onLow: when jobs may start again (the worker wakes its idle job slots).
 * - onStuck: once, when memory has stayed high for STUCK_MS with no job running and the worker itself
 *   holds at least a quarter of the limit. Memory a process has freed often stays with it, so the
 *   worker then restarts (start:all, or the host, starts it again) and hands it back.
 * - When it has stayed high for STUCK_MS with no job running and the worker holds less than that, the
 *   memory is the website's or the kernel's, and waiting frees nothing: jobs start again (onLow), but
 *   no print render (holdPrints) until memory is back under RESUME_SHARE of the limit. If the worker
 *   then grows to hold a quarter of the limit while memory is over it, it stops taking jobs again.
 */
export function startMemoryWatch(opts: {
  limitMb?: number;
  read?: () => MemoryReading | null;
  running: () => number;
  ownBytes?: () => number;
  onHigh?: () => unknown;
  onCritical?: () => unknown;
  onLow: () => unknown;
  onStuck: () => unknown;
  everyMs?: number;
}): MemoryWatch | null {
  const read = opts.read ?? (() => readContainerMemory());
  const first = read();
  const limitBytes = memoryLimitBytes(first, opts.limitMb);
  if (!first || !limitBytes) return null;
  const closeBytes = closeLimitBytes(first, limitBytes);
  const ownBytes = opts.ownBytes ?? (() => process.memoryUsage().rss);
  let high = false;
  let holdPrints = false;
  let critical = false;
  let since = 0;
  let noted = 0;
  let idleSince: number | null = null;
  let stuck = false;
  const mb = (n: number) => Math.round(n / MB);
  const act = async (what: string, fn?: () => unknown) => {
    try {
      await fn?.();
    } catch (err) {
      log.error(what, { err: errorMessage(err) });
    }
  };
  /** No new job from now (set before anything is awaited, so a slot never claims in between). */
  const goHigh = (r: MemoryReading, now: number) => {
    high = true;
    holdPrints = false;
    since = noted = now;
    idleSince = null;
    log.warn("Memory is running low: the worker takes no new jobs until it falls", { usedMb: mb(r.usedBytes), limitMb: mb(limitBytes), containerMb: r.maxBytes ? mb(r.maxBytes) : null, from: r.source });
    return act("Acting on low memory failed", opts.onHigh);
  };
  /** A line in the log every REMIND_MS while work waits, so a long wait is never down to one early warning. */
  const remind = (r: MemoryReading, now: number) => {
    if (now - noted < REMIND_MS) return;
    noted = now;
    log.warn(holdPrints ? "Memory is still high: print files still wait for it to fall" : "Memory is still high: the worker still takes no new jobs", { usedMb: mb(r.usedBytes), workerMb: mb(ownBytes()), waitingMinutes: Math.round((now - since) / 60_000) });
  };

  const check = async (now = Date.now()) => {
    const r = read();
    if (!r) return;
    // Close to the container's own limit: the print browser goes, before the kernel stops the container.
    const closing = !critical && r.usedBytes > closeBytes;
    if (closing) critical = true;
    else if (critical && r.usedBytes < limitBytes) critical = false;
    const acting = step(r, now);
    if (closing) {
      log.warn("Memory is nearly used up: the worker closes its print browser", { usedMb: mb(r.usedBytes), closeAtMb: mb(closeBytes) });
      await act("Freeing memory failed", opts.onCritical);
    }
    await acting;
  };

  /** Whether jobs and print renders may start, from this reading. */
  const step = (r: MemoryReading, now: number): Promise<void> | void => {
    if (holdPrints) {
      if (r.usedBytes < limitBytes * RESUME_SHARE) {
        holdPrints = false;
        log.info("Memory has fallen again: print files are made again", { usedMb: mb(r.usedBytes), waitedSeconds: Math.round((now - since) / 1000) });
        opts.onLow();
      } else if (r.usedBytes > limitBytes && ownBytes() >= limitBytes / 4) return goHigh(r, now);
      else remind(r, now);
      return;
    }
    if (!high && r.usedBytes > limitBytes) return goHigh(r, now);
    if (high && r.usedBytes < limitBytes * RESUME_SHARE) {
      high = false;
      stuck = false;
      log.info("Memory has fallen again: the worker takes new jobs", { usedMb: mb(r.usedBytes), pausedSeconds: Math.round((now - since) / 1000) });
      opts.onLow();
      return;
    }
    if (!high || stuck) return;
    remind(r, now);
    if (opts.running() > 0) {
      idleSince = null;
      return;
    }
    idleSince ??= now;
    if (now - idleSince < STUCK_MS) return;
    const own = ownBytes();
    if (own >= limitBytes / 4) {
      stuck = true;
      log.warn("Memory stayed high with no job running: the worker restarts to hand back the memory it holds", { usedMb: mb(r.usedBytes), workerMb: mb(own) });
      opts.onStuck();
      return;
    }
    // Waiting frees nothing the worker doesn't hold: books, orders and drawings go on; print files wait.
    high = false;
    holdPrints = true;
    noted = now;
    log.warn("Memory stays high, but little of it is the worker's: it takes jobs again, but makes no print files until memory falls", { usedMb: mb(r.usedBytes), workerMb: mb(own), limitMb: mb(limitBytes) });
    opts.onLow();
  };

  let checking = false;
  const tick = () => {
    if (checking) return;
    checking = true;
    void check().finally(() => (checking = false));
  };
  const timer = setInterval(tick, opts.everyMs ?? CHECK_MS);
  timer.unref?.();
  log.info("Watching the container's memory", { limitMb: mb(limitBytes), nowMb: mb(first.usedBytes), from: first.source });
  // The first look now, so a worker that starts short of memory takes no job before the timer's first look.
  tick();
  return { high: () => high, holdPrints: () => holdPrints, check, stop: () => clearInterval(timer), limitBytes };
}
