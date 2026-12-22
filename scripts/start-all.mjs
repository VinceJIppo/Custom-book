/**
 * Starts the website and the background worker together in one container. render.yaml's dockerCommand
 * runs this file directly (npm run start:all does the same on a computer): run through npm, the host's
 * stop signal ended npm alone, and the website and the worker were then cut off in the middle of
 * whatever they were doing.
 * - Every line either one prints is passed on with [web] or [worker] in front.
 * - One that stops by itself is started again after 5 seconds; the other keeps running.
 * - Asked to stop (SIGTERM at a deploy, Ctrl+C on a computer), it passes the signal on, waits until both
 *   have finished what they were doing, and exits. What is still running 10 seconds before the host
 *   would kill the container is killed first.
 * - If this file itself fails, it takes both down and exits with an error, so the host starts the
 *   container again.
 * Plain Node on purpose: nothing else has to load for the site to start.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESTART_MS = 5000;

// How long the host waits between its stop signal and killing the container: SHUTDOWN_SECONDS, or 270.
// The same number as maxShutdownDelaySeconds in render.yaml. The worker plans its own stop inside it
// (lib/jobs/shutdown.ts), from the value passed on below.
const asked = Number(process.env.SHUTDOWN_SECONDS?.trim() || 270);
const shutdownSeconds = Number.isInteger(asked) && asked >= 20 && asked <= 300 ? asked : 270;
const STOP_LIMIT_MS = (shutdownSeconds - 10) * 1000;

const parts = [
  { name: "web", command: process.execPath, args: ["node_modules/next/dist/bin/next", "start", "--keepAliveTimeout", "120000"], env: {} },
  {
    name: "worker",
    // At lower priority and with one image thread, so the website stays quick while it draws and prints.
    command: "nice",
    args: ["-n", "10", process.execPath, "--import", "tsx", "scripts/worker.ts"],
    // The last one hands large blocks of memory back to the system as soon as they are freed.
    env: { UV_THREADPOOL_SIZE: "2", VIPS_CONCURRENCY: "1", GLIBC_TUNABLES: "glibc.malloc.mmap_threshold=131072" },
  },
];

/** Stop signals so far. */
let stops = 0;
let limit;

const say = (text) => process.stdout.write(`[start] ${text}\n`);

/** Passes on what a part prints, a whole line at a time. */
function passOn(name, stream) {
  let rest = "";
  const print = (lines) => process.stdout.write(lines.map((line) => `[${name}] ${line}\n`).join(""));
  stream.setEncoding("utf8");
  stream.on("data", (text) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop();
    // A line that never ends isn't collected forever.
    if (rest.length > 100_000) {
      lines.push(rest);
      rest = "";
    }
    if (lines.length) print(lines);
  });
  stream.on("end", () => {
    if (rest) print([rest]);
    rest = "";
  });
  stream.on("error", () => {});
}

function start(part) {
  // Each in a process group of its own, so Ctrl+C in a terminal reaches them once, through this file,
  // and so everything a part started can be killed with it.
  const child = spawn(part.command, part.args, {
    cwd: root,
    env: { ...process.env, MALLOC_ARENA_MAX: "2", SHUTDOWN_SECONDS: String(shutdownSeconds), ...part.env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  part.child = child;
  passOn(part.name, child.stdout);
  passOn(part.name, child.stderr);
  const gone = (how) => {
    if (part.child !== child) return;
    part.child = undefined;
    if (stops) {
      say(`${part.name} ${how}`);
      if (!parts.some((p) => p.child)) process.exit(0);
      return;
    }
    say(`${part.name} ${how} by itself: it starts again in ${RESTART_MS / 1000} seconds`);
    part.again = setTimeout(() => start(part), RESTART_MS);
  };
  child.on("error", (err) => {
    // Also sent when a signal couldn't be delivered: only a part that never started is gone.
    if (child.pid === undefined) gone(`couldn't be started (${err.message})`);
  });
  child.on("exit", (code, signal) => {
    const how = `stopped (${signal ?? `code ${code}`})`;
    // Its last lines first: "close" comes once they have all been read, within a second here.
    const wait = setTimeout(() => gone(how), 1000);
    child.once("close", () => {
      clearTimeout(wait);
      gone(how);
    });
  });
}

/** Ends this process, and with it (below, on "exit") whatever is still running. */
function giveUp() {
  say(`Out of time: ${parts.filter((p) => p.child).map((p) => p.name).join(" and ")} killed`);
  process.exit(0);
}

function stop(signal) {
  stops++;
  if (stops === 1) say(`${signal}: stopping, for at most ${STOP_LIMIT_MS / 1000} seconds`);
  for (const part of parts) {
    clearTimeout(part.again);
    part.child?.kill(signal);
  }
  if (!parts.some((p) => p.child)) process.exit(0);
  // A second signal means now: the worker gives its jobs back at once, and both have 10 seconds.
  if (stops > 2) return;
  clearTimeout(limit);
  limit = setTimeout(giveUp, stops === 1 ? STOP_LIMIT_MS : 10_000);
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("SIGHUP", () => stop("SIGTERM"));
for (const event of ["uncaughtException", "unhandledRejection"]) {
  process.on(event, (err) => {
    process.stderr.write(`[start] Failed, so the website and the worker stop too: ${err?.stack ?? err}\n`);
    process.exit(1);
  });
}
// However this process ends, nothing it started is left behind.
process.on("exit", () => {
  for (const { child } of parts) {
    if (!child?.pid) continue;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});
// Nobody reading the output any more is no reason to take the site down.
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

for (const part of parts) start(part);
