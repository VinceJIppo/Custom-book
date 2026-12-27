/**
 * The sorter's photo checks, one at a time (no React): each job cuts its crop in the browser, sends
 * it to the server's check (checkCropAction), and reports the result for its pick. It waits and
 * tries again when another paid call of the account is running, pauses for the hourly check limit
 * until the time the server gave (never a guessed one), and stops for the daily cap, the free allowance, a run
 * that has ended, a full run, and photo checks paused on our side (never sent again on its own).
 * components/familyPhotos/useCheckQueue.ts drives it.
 */
import { CHECK_BUSY_NOTE, CUT_FAILED_NOTE } from "@/lib/familyPhotos/checks";
import {
  BUSY_RETRIES,
  BUSY_RETRY_MS,
  type CheckCropResult,
  type CheckJob,
  type CheckQueue,
  type CheckQueueDeps,
  type PickResult,
} from "@/lib/familyPhotos/contract";

/** After the hourly limit, the queue sends again this long after the server's time (and waits at least this long). */
export const HOURLY_SLACK_MS = 1000;

/** A job in the queue, with the crop already cut (and whether it is the one re-cut) when it was paused for the hourly limit. */
interface Entry {
  job: CheckJob;
  blob?: Blob;
  recutUsed?: boolean;
}

export function createCheckQueue(deps: CheckQueueDeps): CheckQueue {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const wait =
    deps.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          timers.delete(t);
          resolve();
        }, ms);
        timers.add(t);
      }));
  const now = deps.now ?? Date.now;

  let queue: Entry[] = [];
  /** The job being cut or sent. */
  let current: CheckJob | null = null;
  /** The job being cut or sent was cancelled: it sends nothing more (an answer already on its way still reports). */
  let cancelledCurrent = false;
  /** Paused for the hourly limit: the job to send again (null once cancelled) and the server's time. */
  let paused: { entry: Entry | null; until: string } | null = null;
  /** Stopped (daily cap, the free allowance, run gone, full run): every new job gets this error at once. */
  let stopped: { note: string; retry: boolean; paused?: true } | null = null;
  let running = false;
  let disposed = false;
  let waiters: Array<() => void> = [];

  const isIdle = () => disposed || paused !== null || (queue.length === 0 && current === null);
  function settle() {
    if (!isIdle()) return;
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  }

  function report(pickId: string, result: PickResult | { status: "checking" }) {
    if (!disposed) deps.update(pickId, result);
  }

  /** The daily cap, the free allowance, a run that has ended or a full run: this job and every queued one get the error. */
  function stop(job: CheckJob, note: string, retry: boolean, paused?: true) {
    stopped = { note, retry, ...(paused ? { paused } : {}) };
    const result: PickResult = { status: "error", note, retry, ...(paused ? { paused } : {}) };
    report(job.pickId, result);
    const rest = queue;
    queue = [];
    for (const e of rest) report(e.job.pickId, result);
  }

  /** The hourly limit, with the server's time: everything waits until then, and this job is sent again first (unless it was cancelled). */
  function pause(entry: Entry, until: string) {
    paused = { entry: cancelledCurrent ? null : entry, until };
    const result: PickResult = { status: "waiting", until };
    report(entry.job.pickId, result);
    for (const e of queue) report(e.job.pickId, result);
    const at = Date.parse(until);
    const ms = Number.isFinite(at) ? Math.max(HOURLY_SLACK_MS, at + HOURLY_SLACK_MS - now()) : HOURLY_SLACK_MS;
    void wait(ms).then(() => {
      if (disposed || !paused) return;
      const again = paused.entry;
      paused = null;
      if (again) queue.unshift(again);
      pump();
    });
  }

  /**
   * Sends one crop, following the answer until the job has a result (or is paused or stopped). A job
   * cancelled meanwhile (its face left its card or became a baby face) sends nothing more: it is
   * checked before every request, after the cut, a busy wait, the hourly wait and before a re-cut.
   */
  async function check(entry: Entry): Promise<void> {
    const { job } = entry;
    const over = () => disposed || cancelledCurrent;
    report(job.pickId, { status: "checking" });
    let blob: Blob;
    if (entry.blob) blob = entry.blob;
    else {
      try {
        blob = await job.cut();
      } catch {
        report(job.pickId, { status: "error", note: CUT_FAILED_NOTE, retry: true });
        return;
      }
    }
    let busy = 0;
    // One re-cut per job, even across an hourly pause (the paused crop may be the re-cut one).
    let recutLeft = !!job.recut && !entry.recutUsed;
    let hourlyAgain = true;
    for (;;) {
      if (over()) return;
      let res: CheckCropResult;
      try {
        res = await deps.send(job.subject, blob);
      } catch {
        report(job.pickId, { status: "error", note: CHECK_BUSY_NOTE, retry: true });
        return;
      }
      if (disposed) return;
      if (res.plan) deps.plan(res.plan);
      if (res.ok) {
        report(job.pickId, { status: "passed", cropId: res.cropId });
        return;
      }
      switch (res.reason) {
        case "refused": {
          if (res.crop && recutLeft && job.recut && !cancelledCurrent) {
            // One tighter crop around what the checker saw, sent at once as part of this job.
            recutLeft = false;
            let tighter: Blob | null = null;
            try {
              tighter = await job.recut(res.crop);
            } catch {
              tighter = null;
            }
            if (over()) return;
            if (tighter) {
              blob = tighter;
              busy = 0;
              continue;
            }
          }
          report(job.pickId, { status: "refused", message: res.problems[0] ?? res.message });
          return;
        }
        case "busy":
          if (busy < BUSY_RETRIES) {
            busy++;
            await wait(BUSY_RETRY_MS);
            continue;
          }
          report(job.pickId, { status: "error", note: CHECK_BUSY_NOTE, retry: true });
          return;
        case "hourly": {
          const until = res.plan?.nextCheckAt ?? null;
          if (until) {
            pause({ job, blob, recutUsed: !recutLeft }, until);
            return;
          }
          // No time: a check left the window between the refusal and the plan read, so more are
          // already allowed. Send once more; no time is shown, and none is ever guessed.
          if (hourlyAgain) {
            hourlyAgain = false;
            await wait(HOURLY_SLACK_MS);
            continue;
          }
          report(job.pickId, { status: "error", note: res.message, retry: true });
          return;
        }
        case "daily":
        case "allowance":
          stop(job, res.message, true);
          return;
        case "run":
        case "full":
          // Another request would be refused again (RUN_GONE and CONSENT_STALE say to reload): no "Check again".
          stop(job, res.message, false);
          return;
        case "unavailable":
          // Photo checks are paused on our side (StoryStar's AI account was refused): every check would get
          // the same answer until it's fixed, so nothing more is sent and there is no "Check again". Marked
          // paused, so the card doesn't tell the parent to pick another photo.
          stop(job, res.message, false, true);
          return;
        case "unreadable":
          report(job.pickId, { status: "error", note: res.message, retry: false });
          return;
        case "failed":
        default:
          report(job.pickId, { status: "error", note: res.message, retry: true });
          return;
      }
    }
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (!disposed && !stopped && !paused && queue.length) {
        const entry = queue.shift()!;
        current = entry.job;
        cancelledCurrent = false;
        try {
          await check(entry);
        } finally {
          current = null;
        }
      }
    } finally {
      running = false;
      settle();
    }
  }

  const queued = (pickId: string) => queue.some((e) => e.job.pickId === pickId);
  const has = (pickId: string) => current?.pickId === pickId || paused?.entry?.job.pickId === pickId || queued(pickId);

  return {
    add(job) {
      if (disposed || has(job.pickId)) return;
      if (stopped) {
        report(job.pickId, { status: "error", note: stopped.note, retry: stopped.retry, ...(stopped.paused ? { paused: stopped.paused } : {}) });
        return;
      }
      if (paused) {
        // Never "queued" while paused: that would show "Checking photos" for up to an hour.
        report(job.pickId, { status: "waiting", until: paused.until });
        queue.push({ job });
        return;
      }
      queue.push({ job });
      void pump();
    },
    cancel(pickId) {
      queue = queue.filter((e) => e.job.pickId !== pickId);
      // The job paused for the hourly limit has no request in flight: it is dropped too.
      if (paused?.entry?.job.pickId === pickId) paused.entry = null;
      // The job in flight sends nothing more; an answer already on its way still reports.
      if (current?.pickId === pickId) cancelledCurrent = true;
      settle();
    },
    has,
    pending: () => queue.length + (current ? 1 : 0) + (paused?.entry ? 1 : 0),
    idle() {
      if (isIdle()) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.push(resolve));
    },
    resume() {
      if (disposed || !stopped) return;
      stopped = null;
      void pump();
    },
    dispose() {
      disposed = true;
      queue = [];
      paused = null;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      settle();
    },
  };
}
