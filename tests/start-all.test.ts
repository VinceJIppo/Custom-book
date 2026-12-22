import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_SHUTDOWN_SECONDS, EXIT_SECONDS, finishMs, HAND_BACK_SECONDS, shutdownSeconds } from "@/lib/jobs/shutdown";

/**
 * scripts/start-all.mjs itself, run in a folder of its own where the website and the worker are small
 * stand-ins: each says what it was started with, prints on, and does what its file in the folder says.
 */
const STAND_IN = (name: string) => `
import fs from "node:fs";
const doing = (() => { try { return fs.readFileSync("${name}.txt", "utf8").trim(); } catch { return ""; } })();
console.log("${name} started", process.pid, JSON.stringify(process.argv.slice(2)), process.env.UV_THREADPOOL_SIZE ?? "-", process.env.MALLOC_ARENA_MAX, process.env.SHUTDOWN_SECONDS);
process.stdout.write("one\\ntwo\\nand a hal");
setTimeout(() => process.stdout.write("f line\\n"), 100);
console.error("${name} to stderr");
let stops = 0;
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => {
  console.log("${name} got", s, ++stops);
  if (doing === "ignore") return;
  setTimeout(() => { process.stdout.write("${name} finished its work"); process.exit(0); }, doing === "busy" ? 700 : 0);
});
if (doing === "crash") { fs.rmSync("${name}.txt"); setTimeout(() => process.exit(3), 300); }
setInterval(() => {}, 1000);
`;

const root = process.cwd();
const dirs: string[] = [];
const running: ChildProcess[] = [];

/** Starts it in a fresh folder; `web` and `worker` say how each stand-in behaves. */
function startAll(opts: { web?: string; worker?: string; env?: Record<string, string>; nodeArgs?: string[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-all-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.mkdirSync(path.join(dir, "node_modules/next/dist/bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }');
  fs.copyFileSync(path.join(root, "scripts/start-all.mjs"), path.join(dir, "scripts/start-all.mjs"));
  fs.symlinkSync(path.join(root, "node_modules/tsx"), path.join(dir, "node_modules/tsx"));
  fs.writeFileSync(path.join(dir, "node_modules/next/package.json"), '{ "type": "module" }');
  fs.writeFileSync(path.join(dir, "node_modules/next/dist/bin/next"), STAND_IN("web"));
  fs.writeFileSync(path.join(dir, "scripts/worker.ts"), STAND_IN("worker"));
  if (opts.web) fs.writeFileSync(path.join(dir, "web.txt"), opts.web);
  if (opts.worker) fs.writeFileSync(path.join(dir, "worker.txt"), opts.worker);
  // Started from elsewhere on purpose: it finds its own folder.
  const env = { ...process.env, SHUTDOWN_SECONDS: "", ...opts.env } as unknown as NodeJS.ProcessEnv;
  const child = spawn(process.execPath, [...(opts.nodeArgs ?? []), path.join(dir, "scripts/start-all.mjs")], { cwd: os.tmpdir(), env, stdio: ["ignore", "pipe", "pipe"] });
  running.push(child);
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const ended = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  const lines = () => out.split("\n");
  const pid = (name: string, nth = 0) => Number([...out.matchAll(new RegExp(`\\[${name}\\] ${name} started (\\d+)`, "g"))][nth]?.[1]);
  const until = async (check: () => unknown, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`Timed out waiting. Its output:\n${out}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const bothUp = () => until(() => pid("web") && pid("worker") && out.split("and a half line").length === 3);
  return { child, ended, lines, out: () => out, pid, until, bothUp };
}

/** Whether a process is still there (a zombie waiting to be collected isn't). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === "win32")("scripts/start-all.mjs", () => {
  beforeAll(() => {
    expect(fs.existsSync(path.join(root, "node_modules/tsx"))).toBe(true);
  });
  afterAll(() => {
    for (const c of running) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it.concurrent("starts both with their settings, passes on each line with its name, and on SIGTERM waits for both, then exits 0", async () => {
    const s = startAll({ worker: "busy" });
    await s.bothUp();
    expect(s.lines()).toContain(`[web] web started ${s.pid("web")} ["start","--keepAliveTimeout","120000"] - 2 270`);
    expect(s.lines()).toContain(`[worker] worker started ${s.pid("worker")} [] 2 2 270`);
    for (const line of ["[web] one", "[web] two", "[web] and a half line", "[worker] and a half line", "[web] web to stderr", "[worker] worker to stderr"]) expect(s.lines()).toContain(line);
    // The worker runs at a lower priority than the website.
    if (process.platform === "linux") expect(os.getPriority(s.pid("worker")) - os.getPriority(s.pid("web"))).toBeGreaterThan(0);
    const asked = Date.now();
    s.child.kill("SIGTERM");
    expect(await s.ended).toBe(0);
    expect(Date.now() - asked).toBeGreaterThan(600);
    // Each heard it once, and even an unfinished last line isn't lost.
    expect(s.out().match(/got SIGTERM/g)).toHaveLength(2);
    expect(s.lines()).toContain("[worker] worker finished its work");
    expect(s.lines()).toContain("[start] SIGTERM: stopping, for at most 260 seconds");
    expect(s.lines()).toContain("[start] worker stopped (code 0)");
    expect(alive(s.pid("web")) || alive(s.pid("worker"))).toBe(false);
  }, 30_000);

  it.concurrent("starts one that stopped by itself again after 5 seconds, and leaves the other running", async () => {
    const s = startAll({ worker: "crash" });
    await s.bothUp();
    await s.until(() => s.out().includes("[start] worker stopped (code 3) by itself: it starts again in 5 seconds"));
    const stopped = Date.now();
    await s.until(() => s.pid("worker", 1));
    expect(Date.now() - stopped).toBeGreaterThan(4500);
    expect(alive(s.pid("web"))).toBe(true);
    // The website killed outright, as when memory runs out, comes back too.
    process.kill(s.pid("web"), "SIGKILL");
    await s.until(() => s.out().includes("[start] web stopped (SIGKILL) by itself: it starts again in 5 seconds"));
    // Asked to stop while the website is waiting to start again: it stays down.
    s.child.kill("SIGTERM");
    expect(await s.ended).toBe(0);
    expect(s.pid("web", 1)).toBeNaN();
    expect(alive(s.pid("worker", 1))).toBe(false);
  }, 30_000);

  it.concurrent("kills what hasn't stopped 10 seconds before the host would, and still exits 0", async () => {
    const s = startAll({ worker: "ignore", env: { SHUTDOWN_SECONDS: "20" } });
    await s.bothUp();
    const asked = Date.now();
    s.child.kill("SIGTERM");
    expect(await s.ended).toBe(0);
    expect(Date.now() - asked).toBeGreaterThan(9500);
    expect(Date.now() - asked).toBeLessThan(15_000);
    expect(s.lines()).toContain("[start] Out of time: worker killed");
    await s.until(() => !alive(s.pid("worker")));
    expect(alive(s.pid("web"))).toBe(false);
  }, 30_000);

  it.concurrent("passes a second signal on, so the worker can stop at once", async () => {
    const s = startAll({ worker: "busy" });
    await s.bothUp();
    s.child.kill("SIGINT");
    await s.until(() => s.out().includes("worker got SIGINT 1"));
    s.child.kill("SIGINT");
    await s.until(() => s.out().includes("worker got SIGINT 2"));
    expect(await s.ended).toBe(0);
  }, 30_000);

  it.concurrent("takes both down and exits with an error when it fails itself, so the host starts the container again", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-all-fail-"));
    dirs.push(dir);
    const failing = path.join(dir, "fail.mjs");
    fs.writeFileSync(failing, 'process.on("SIGUSR2", () => { throw new Error("something unforeseen"); });');
    const s = startAll({ worker: "ignore", nodeArgs: ["--import", failing] });
    await s.bothUp();
    s.child.kill("SIGUSR2");
    expect(await s.ended).toBe(1);
    expect(s.out()).toContain("[start] Failed, so the website and the worker stop too: Error: something unforeseen");
    await s.until(() => !alive(s.pid("web")) && !alive(s.pid("worker")));
  }, 30_000);
});

describe("the time to stop", () => {
  it("is the same in render.yaml, the starter and the worker, and leaves the worker time to give jobs back", () => {
    const starter = fs.readFileSync("scripts/start-all.mjs", "utf8");
    expect(starter).toContain(`process.env.SHUTDOWN_SECONDS?.trim() || ${DEFAULT_SHUTDOWN_SECONDS}`);
    const one = fs.readFileSync("render.yaml", "utf8");
    expect(one).toMatch(/^ {4}dockerCommand: node scripts\/start-all\.mjs$/m);
    expect(one).toContain(`\n    maxShutdownDelaySeconds: ${DEFAULT_SHUTDOWN_SECONDS}\n`);
    const [web, worker] = fs.readFileSync("render.two-services.yaml", "utf8").split("- type: worker");
    expect(worker).toContain(`\n    maxShutdownDelaySeconds: ${DEFAULT_SHUTDOWN_SECONDS}\n`);
    expect(worker).toMatch(/^ {4}dockerCommand: node --import tsx scripts\/worker\.ts$/m);
    expect(web).toMatch(/^ {4}dockerCommand: node node_modules\/next\/dist\/bin\/next start --keepAliveTimeout 120000$/m);
    // The same commands npm runs.
    const { scripts } = JSON.parse(fs.readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(scripts["start:all"]).toBe("node scripts/start-all.mjs");
    expect(scripts.worker).toBe("node --import tsx scripts/worker.ts");
    // A job given back can't start before this process has been killed for certain, and it is gone long before.
    expect(finishMs({}) / 1000 + HAND_BACK_SECONDS).toBe(DEFAULT_SHUTDOWN_SECONDS);
    expect(EXIT_SECONDS).toBeLessThan(HAND_BACK_SECONDS - 10);
    expect(DEFAULT_SHUTDOWN_SECONDS).toBeLessThanOrEqual(300);
  });

  it("follows SHUTDOWN_SECONDS, and falls back to 270 for a value it can't use", () => {
    expect(finishMs({ SHUTDOWN_SECONDS: "120" })).toBe(100_000);
    expect(finishMs({ SHUTDOWN_SECONDS: "20" })).toBe(0);
    for (const bad of ["", " ", "abc", "19", "301", "60.5"]) expect(shutdownSeconds({ SHUTDOWN_SECONDS: bad }), bad).toBe(270);
  });
});
