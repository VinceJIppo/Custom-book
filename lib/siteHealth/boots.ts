/**
 * Each start of the website (instrumentation.ts) and the worker (scripts/worker.ts), and its stop
 * when it is asked to stop (SIGTERM or SIGINT). On /admin/health a start is a Deploy (the first of
 * its build) or a Restart; a Restart in the same container as a start that never stopped cleanly
 * usually means the process crashed or ran out of memory. Recording is best effort: a database problem
 * never stops a process from starting, and the stop note never holds up a shutdown by more than about
 * a second.
 */
import { db } from "../db";
import { errorMessage, log } from "../log";
import { HOUR } from "../rateLimit";
import { instanceName, LOCAL_BUILD, serverBuild } from "./build";
import { bootLabel, type BootLabel } from "./describe";

export type BootProcess = "web" | "worker";

/**
 * At most this many starts of one process and build are recorded an hour. A process that crashes on
 * every start is restarted every 5 seconds (scripts/start-all.mjs): that shows plainly with 30,
 * without thousands of rows a day. Counted per build, so the first start of a new build (its Deploy)
 * is always recorded, even within an hour of another build's crash loop.
 */
export const BOOTS_PER_HOUR = 30;
/** The longest a stop note may hold up a shutdown. */
export const STOP_WAIT_MS = 1000;

/** Records a start. Returns the row's id, or null when it wasn't recorded. Never throws. */
export async function recordBoot(proc: BootProcess, now = new Date()): Promise<string | null> {
  try {
    const build = serverBuild() ?? LOCAL_BUILD;
    const recent = await db.serverBoot.count({ where: { process: proc, build, startedAt: { gte: new Date(now.getTime() - HOUR) } } });
    if (recent >= BOOTS_PER_HOUR) {
      log.warn("Started again: not recorded, the last hour already has many starts of this build", { process: proc, build, starts: recent });
      return null;
    }
    const row = await db.serverBoot.create({ data: { process: proc, build, instance: instanceName(), startedAt: now } });
    return row.id;
  } catch (err) {
    log.warn("Couldn't record the start", { process: proc, err: errorMessage(err) });
    return null;
  }
}

/** Notes that a start was asked to stop. */
export async function markStopped(id: string, now = new Date()) {
  await db.serverBoot.updateMany({ where: { id, stoppedAt: null }, data: { stoppedAt: now } });
}

/** Notes the stop, waiting at most `ms` for it. Never throws. */
export function markStoppedWithin(boot: Promise<string | null>, ms = STOP_WAIT_MS): Promise<void> {
  const write = boot
    .then((id) => (id ? markStopped(id) : undefined))
    .catch((err) => log.warn("Couldn't record the stop", { err: errorMessage(err) }));
  return Promise.race([write, new Promise<void>((resolve) => setTimeout(resolve, ms).unref())]);
}

/** Waits for `work`, but at most `ms`. Never throws. */
function within(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    const end = () => {
      clearTimeout(timer);
      done();
    };
    void work.then(end, end);
  });
}

/**
 * The first call to process.exit waits for `done`, then for what `last` starts (at most `ms` for each;
 * the process stays alive meanwhile), and then exits with the code it was given. Calls after it do nothing.
 */
export function holdExitUntil(done: Promise<void>, ms = STOP_WAIT_MS, last: () => Promise<unknown> = async () => undefined) {
  const exit = process.exit;
  let asked = false;
  const held = ((code?: number | string | null) => {
    if (asked) return undefined as never;
    asked = true;
    void within(done, ms)
      .then(() => within(Promise.resolve().then(last), ms))
      .then(() => {
        if (process.exit === held) process.exit = exit;
        exit.call(process, code);
      });
    return undefined as never;
  }) as typeof process.exit;
  process.exit = held;
}

/**
 * The website: records this start once per process, and its stop on SIGTERM or SIGINT. Next.js
 * has its own handlers for both, which keep working: they answer the requests on their way, close the
 * server and call process.exit, in production within a tick or two of the signal when nobody is
 * waiting. So this handler runs first, and that exit waits for the note, at most a second, and then
 * closes the database connections (cut off instead, each left an error in the database's log). If
 * nothing else handles the signal (NEXT_MANUAL_SIG_HANDLE), the process stops as the signal would have
 * made it, once the note is written or a second has passed.
 */
export function recordWebsiteStart(): Promise<string | null> {
  const g = globalThis as { __storystarWebBoot?: Promise<string | null> };
  if (g.__storystarWebBoot) return g.__storystarWebBoot;
  const boot = recordBoot("web");
  g.__storystarWebBoot = boot;
  const onSignal = (signal: NodeJS.Signals) => {
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
    const noted = markStoppedWithin(boot);
    if (process.listenerCount(signal) === 0) void noted.then(() => process.kill(process.pid, signal));
    else holdExitUntil(noted, STOP_WAIT_MS, () => db.$disconnect());
  };
  const onTerm = () => onSignal("SIGTERM");
  const onInt = () => onSignal("SIGINT");
  // First in line, so the hold on process.exit is in place before Next.js's handler starts.
  process.prependListener("SIGTERM", onTerm);
  process.prependListener("SIGINT", onInt);
  return boot;
}

export type BootView = {
  id: string;
  process: BootProcess;
  build: string;
  instance: string | null;
  startedAt: Date;
  stoppedAt: Date | null;
  label: BootLabel;
  /**
   * A Restart whose process's previous start in the same container (in this list) never noted a clean
   * stop: likely a crash or running out of memory. A start in a new container isn't one: the host
   * replaced the old one (a deploy, a settings change), which may still be finishing its work.
   */
  afterUncleanStop: boolean;
};

/** The newest starts of the website and the worker, each labelled Deploy or Restart. */
export async function latestBoots(limit = 30): Promise<BootView[]> {
  const rows = await db.serverBoot.findMany({ orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: limit });
  if (!rows.length) return [];
  const firsts = await db.serverBoot.groupBy({ by: ["process", "build"], where: { build: { in: [...new Set(rows.map((r) => r.build))] } }, _min: { startedAt: true } });
  const first = new Map(firsts.map((f) => [`${f.process} ${f.build}`, f._min.startedAt ?? undefined]));
  return rows.map((r, i) => {
    const label = bootLabel(r.startedAt, first.get(`${r.process} ${r.build}`));
    const before = r.instance ? rows.slice(i + 1).find((o) => o.process === r.process && o.instance === r.instance) : undefined;
    return {
      id: r.id,
      process: r.process === "worker" ? "worker" : "web",
      build: r.build,
      instance: r.instance,
      startedAt: r.startedAt,
      stoppedAt: r.stoppedAt,
      label,
      afterUncleanStop: label === "Restart" && !!before && !before.stoppedAt,
    };
  });
}
