import { describe, expect, it } from "vitest";
import { createCheckQueue } from "@/components/familyPhotos/checkQueue";
import { CHECK_BUSY_NOTE, CUT_FAILED_NOTE } from "@/lib/familyPhotos/checks";
import {
  BUSY_RETRIES,
  BUSY_RETRY_MS,
  type CheckCropResult,
  type CheckFailReason,
  type CheckJob,
  type CheckPlan,
  type CheckSubject,
  type CropHint,
  type PickResult,
} from "@/lib/familyPhotos/contract";

const CROP = "f".repeat(32);
const PLAN: CheckPlan = { checksLeft: null, nextCheckAt: null, drawingsCovered: null };
const ok = (cropId = CROP, plan: CheckPlan = PLAN): CheckCropResult => ({ ok: true, cropId, plan });
const no = (reason: CheckFailReason, message = `No: ${reason}.`, extra: { problems?: string[]; crop?: CropHint; plan?: CheckPlan | null } = {}): CheckCropResult => ({
  ok: false,
  reason,
  message,
  problems: extra.problems ?? [],
  ...(extra.crop ? { crop: extra.crop } : {}),
  plan: extra.plan ?? null,
});
const blobOf = (name: string) => new Blob([name], { type: "image/jpeg" });
const job = (pickId: string, extra: Partial<CheckJob> = {}): CheckJob => ({ pickId, subject: "child", cut: async () => blobOf(pickId), ...extra });
/** Lets every pending promise callback run. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function harness(start = Date.parse("2026-12-13T15:00:00.000Z")) {
  const updates: Array<[string, PickResult | { status: "checking" }]> = [];
  const plans: CheckPlan[] = [];
  const sends: Array<{ subject: CheckSubject; blob: Blob; reply: (r: CheckCropResult) => void; fail: (e: unknown) => void }> = [];
  const waits: Array<{ ms: number; go: () => void }> = [];
  const clock = { now: start };
  const q = createCheckQueue({
    send: (subject, blob) => new Promise((reply, fail) => sends.push({ subject, blob, reply, fail })),
    update: (id, r) => updates.push([id, r]),
    plan: (p) => plans.push(p),
    wait: (ms) => new Promise<void>((go) => waits.push({ ms, go })),
    now: () => clock.now,
  });
  /** The updates of one pick, in order. */
  const of = (id: string) => updates.filter(([u]) => u === id).map(([, r]) => r);
  const last = () => sends[sends.length - 1];
  return { q, updates, plans, sends, waits, clock, of, last };
}

/** True once the promise has settled. */
function settled(p: Promise<unknown>) {
  let done = false;
  void p.then(() => (done = true));
  return () => done;
}

describe("the check queue", () => {
  it("sends one check at a time, first in first out", async () => {
    const h = harness();
    h.q.add(job("a", { subject: "grownup" }));
    h.q.add(job("b"));
    h.q.add(job("c", { subject: "pet" }));
    // The same pick twice is ignored while it is queued or in flight.
    h.q.add(job("b"));
    await flush();
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0].subject).toBe("grownup");
    expect(await h.sends[0].blob.text()).toBe("a");
    expect(h.q.pending()).toBe(3);
    expect(h.q.has("c")).toBe(true);
    const idle = settled(h.q.idle());
    h.sends[0].reply(ok());
    await flush();
    expect(h.sends).toHaveLength(2);
    expect(await h.sends[1].blob.text()).toBe("b");
    h.sends[1].reply(ok());
    await flush();
    expect(h.sends[2].subject).toBe("pet");
    expect(idle()).toBe(false);
    h.sends[2].reply(ok());
    await flush();
    expect(idle()).toBe(true);
    expect(h.q.pending()).toBe(0);
    expect(h.updates.map(([id, r]) => `${id} ${r.status}`)).toEqual(["a checking", "a passed", "b checking", "b passed", "c checking", "c passed"]);
    expect(h.of("a")[1]).toEqual({ status: "passed", cropId: CROP });
  });

  it("tries a busy check again 3 times with the same photo, then gives a retryable error", async () => {
    const h = harness();
    h.q.add(job("a"));
    h.q.add(job("b"));
    await flush();
    for (let i = 0; i < BUSY_RETRIES; i++) {
      h.last().reply(no("busy"));
      await flush();
      expect(h.waits[i].ms).toBe(BUSY_RETRY_MS);
      h.waits[i].go();
      await flush();
    }
    expect(h.sends).toHaveLength(BUSY_RETRIES + 1);
    expect(new Set(h.sends.map((s) => s.blob)).size).toBe(1);
    h.last().reply(no("busy"));
    await flush();
    expect(h.of("a")).toEqual([{ status: "checking" }, { status: "error", note: CHECK_BUSY_NOTE, retry: true }]);
    // The next job goes on.
    expect(await h.last().blob.text()).toBe("b");
  });

  it("waits for the hourly limit until the server's time, then sends the paused job again and the rest", async () => {
    const h = harness();
    const until = "2026-12-13T15:20:00.000Z";
    h.q.add(job("a"));
    h.q.add(job("b"));
    h.q.add(job("c"));
    await flush();
    const firstBlob = h.sends[0].blob;
    h.sends[0].reply(no("hourly", "Wait a while.", { plan: { checksLeft: 0, nextCheckAt: until, drawingsCovered: null } }));
    await flush();
    for (const id of ["a", "b", "c"]) expect(h.of(id).at(-1)).toEqual({ status: "waiting", until });
    expect(h.plans).toEqual([{ checksLeft: 0, nextCheckAt: until, drawingsCovered: null }]);
    // Paused: idle, nothing sent, and the wait ends a second after the server's time.
    await h.q.idle();
    expect(h.sends).toHaveLength(1);
    expect(h.waits).toHaveLength(1);
    expect(h.waits[0].ms).toBe(20 * 60_000 + 1000);
    expect(h.q.pending()).toBe(3);

    // A job added while paused waits at once with the same time (never queued), behind the others.
    h.q.add(job("d"));
    expect(h.of("d")).toEqual([{ status: "waiting", until }]);
    await flush();
    expect(h.sends).toHaveLength(1);

    h.waits[0].go();
    await flush();
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1].blob).toBe(firstBlob);
    expect(h.of("a").at(-1)).toEqual({ status: "checking" });
    for (const id of ["a", "b", "c"]) {
      h.last().reply(ok());
      await flush();
      expect(h.of(id).at(-1)).toEqual({ status: "passed", cropId: CROP });
    }
    expect(await h.last().blob.text()).toBe("d");
    h.last().reply(ok());
    await flush();
    expect(h.of("d")).toEqual([{ status: "waiting", until }, { status: "checking" }, { status: "passed", cropId: CROP }]);
  });

  it("waits at least a second when the server's time has already passed", async () => {
    const h = harness();
    h.q.add(job("a"));
    await flush();
    h.sends[0].reply(no("hourly", "Wait.", { plan: { checksLeft: 0, nextCheckAt: "2026-12-13T14:00:00.000Z", drawingsCovered: null } }));
    await flush();
    expect(h.waits[0].ms).toBe(1000);
  });

  it("drops a paused job that is cancelled, and goes on with the rest after the pause", async () => {
    const h = harness();
    const until = "2026-12-13T15:05:00.000Z";
    h.q.add(job("a"));
    h.q.add(job("b"));
    await flush();
    h.sends[0].reply(no("hourly", "Wait.", { plan: { checksLeft: 0, nextCheckAt: until, drawingsCovered: null } }));
    await flush();
    h.q.cancel("a");
    expect(h.q.has("a")).toBe(false);
    expect(h.q.pending()).toBe(1);
    h.waits[0].go();
    await flush();
    expect(h.sends).toHaveLength(2);
    expect(await h.sends[1].blob.text()).toBe("b");
  });

  it("with no time for the hourly limit, shows no waiting and sends once more after a second; a second refusal is a retryable error", async () => {
    const h = harness();
    h.q.add(job("a"));
    await flush();
    h.sends[0].reply(no("hourly", "Too many checks this hour.", { plan: { checksLeft: 0, nextCheckAt: null, drawingsCovered: null } }));
    await flush();
    expect(h.waits.map((w) => w.ms)).toEqual([1000]);
    expect(h.sends).toHaveLength(1);
    h.waits[0].go();
    await flush();
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1].blob).toBe(h.sends[0].blob);
    h.sends[1].reply(no("hourly", "Too many checks this hour.", { plan: { checksLeft: 0, nextCheckAt: null, drawingsCovered: null } }));
    await flush();
    expect(h.sends).toHaveLength(2);
    expect(h.of("a")).toEqual([{ status: "checking" }, { status: "error", note: "Too many checks this hour.", retry: true }]);
    expect(h.updates.some(([, r]) => r.status === "waiting")).toBe(false);

    // Once more allowed: it passes.
    const g = harness();
    g.q.add(job("a"));
    await flush();
    g.sends[0].reply(no("hourly"));
    await flush();
    g.waits[0].go();
    await flush();
    g.sends[1].reply(ok());
    await flush();
    expect(g.of("a")).toEqual([{ status: "checking" }, { status: "passed", cropId: CROP }]);
  });

  for (const [reason, retry] of [
    ["daily", true],
    ["allowance", true],
    ["run", false],
    ["full", false],
  ] as const) {
    it(`stops for ${reason}: every queued job and every later one gets the error (retry ${retry}) without a request, until resume`, async () => {
      const h = harness();
      h.q.add(job("a"));
      h.q.add(job("b"));
      await flush();
      const message = `Stopped for ${reason}.`;
      h.sends[0].reply(no(reason, message));
      await flush();
      const error = { status: "error", note: message, retry };
      expect(h.of("a").at(-1)).toEqual(error);
      expect(h.of("b")).toEqual([error]);
      await h.q.idle();
      h.q.add(job("c"));
      expect(h.of("c")).toEqual([error]);
      await flush();
      expect(h.sends).toHaveLength(1);
      expect(h.q.pending()).toBe(0);
      h.q.resume();
      h.q.add(job("d"));
      await flush();
      expect(h.sends).toHaveLength(2);
      expect(await h.sends[1].blob.text()).toBe("d");
    });
  }

  it("an unreadable crop can't be checked again; a failed check can; either for that job only", async () => {
    const h = harness();
    h.q.add(job("a"));
    h.q.add(job("b"));
    h.q.add(job("c"));
    await flush();
    h.last().reply(no("unreadable", "We couldn't read this photo."));
    await flush();
    h.last().reply(no("failed", "The check didn't work."));
    await flush();
    h.last().reply(ok());
    await flush();
    expect(h.of("a").at(-1)).toEqual({ status: "error", note: "We couldn't read this photo.", retry: false });
    expect(h.of("b").at(-1)).toEqual({ status: "error", note: "The check didn't work.", retry: true });
    expect(h.of("c").at(-1)).toEqual({ status: "passed", cropId: CROP });
  });

  it("follows a crop suggestion once: the tighter crop is sent at once, and a second suggestion is not followed", async () => {
    const h = harness();
    const tighter = blobOf("tighter");
    const hints: CropHint[] = [];
    h.q.add(
      job("a", {
        recut: async (hint) => {
          hints.push(hint);
          return tighter;
        },
      }),
    );
    await flush();
    const hint = { left: 0.2, top: 0.1, width: 0.5, height: 0.5 };
    h.sends[0].reply(no("refused", "Two faces.", { crop: hint, problems: ["There are two faces."] }));
    await flush();
    expect(hints).toEqual([hint]);
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1].blob).toBe(tighter);
    expect(h.of("a")).toEqual([{ status: "checking" }]);
    // The re-cut's own busy retries apply.
    h.sends[1].reply(no("busy"));
    await flush();
    h.waits[0].go();
    await flush();
    expect(h.sends[2].blob).toBe(tighter);
    h.sends[2].reply(no("refused", "Still two faces.", { crop: hint, problems: ["Still two faces."] }));
    await flush();
    expect(hints).toHaveLength(1);
    expect(h.sends).toHaveLength(3);
    expect(h.of("a")).toEqual([{ status: "checking" }, { status: "refused", message: "Still two faces." }]);
  });

  it("gives refused when the re-cut finds no tighter crop, or there is no hint", async () => {
    const h = harness();
    h.q.add(job("a", { recut: async () => null }));
    h.q.add(job("b", { recut: async () => blobOf("never") }));
    await flush();
    h.sends[0].reply(no("refused", "No face.", { crop: { left: 0, top: 0, width: 1, height: 1 } }));
    await flush();
    expect(h.of("a").at(-1)).toEqual({ status: "refused", message: "No face." });
    h.last().reply(no("refused", "No face here.", { problems: ["The face is hidden."] }));
    await flush();
    expect(h.of("b").at(-1)).toEqual({ status: "refused", message: "The face is hidden." });
    expect(h.sends).toHaveLength(2);
  });

  it("drops a cancelled queued job silently, and still reports a cancelled one in flight", async () => {
    const h = harness();
    h.q.add(job("a"));
    h.q.add(job("b"));
    h.q.add(job("c"));
    await flush();
    h.q.cancel("b");
    h.q.cancel("a");
    expect(h.q.has("b")).toBe(false);
    expect(h.q.pending()).toBe(2);
    h.sends[0].reply(ok());
    await flush();
    expect(h.of("a").at(-1)).toEqual({ status: "passed", cropId: CROP });
    expect(await h.last().blob.text()).toBe("c");
    h.last().reply(ok());
    await flush();
    expect(h.of("b")).toEqual([]);
    expect(h.sends).toHaveLength(2);
  });

  it("a job cancelled in flight sends nothing more: not after a busy wait, the hourly wait or a cut, and no re-cut", async () => {
    // After a busy answer: the wait ends and nothing is sent again; the next job goes on.
    const h = harness();
    h.q.add(job("a"));
    h.q.add(job("b"));
    await flush();
    h.sends[0].reply(no("busy"));
    await flush();
    h.q.cancel("a");
    h.waits[0].go();
    await flush();
    expect(h.sends).toHaveLength(2);
    expect(await h.sends[1].blob.text()).toBe("b");
    expect(h.of("a")).toEqual([{ status: "checking" }]);

    // While its crop is still being cut (behind a photo being looked at): nothing is sent.
    const c = harness();
    let cut!: (b: Blob) => void;
    c.q.add(job("a", { cut: () => new Promise<Blob>((r) => (cut = r)) }));
    c.q.add(job("b"));
    await flush();
    c.q.cancel("a");
    cut(blobOf("a"));
    await flush();
    expect(c.sends.map((x) => x.blob)).toHaveLength(1);
    expect(await c.sends[0].blob.text()).toBe("b");

    // A refusal with a crop hint after the cancel: no re-cut and no second send; the refusal still reports.
    const r = harness();
    let recuts = 0;
    r.q.add(
      job("a", {
        recut: async () => {
          recuts++;
          return blobOf("tighter");
        },
      }),
    );
    await flush();
    r.q.cancel("a");
    r.sends[0].reply(no("refused", "Two faces.", { crop: { left: 0.2, top: 0.1, width: 0.5, height: 0.5 }, problems: ["There are two faces."] }));
    await flush();
    expect(recuts).toBe(0);
    expect(r.sends).toHaveLength(1);
    expect(r.of("a").at(-1)).toEqual({ status: "refused", message: "There are two faces." });

    // The hourly limit with no time: the second send after a second doesn't go.
    const t = harness();
    t.q.add(job("a"));
    await flush();
    t.q.cancel("a");
    t.sends[0].reply(no("hourly", "Too many.", { plan: { checksLeft: 0, nextCheckAt: null, drawingsCovered: null } }));
    await flush();
    t.waits[0].go();
    await flush();
    expect(t.sends).toHaveLength(1);
    await t.q.idle();

    // The hourly limit with a time: the others wait, and the cancelled job is not sent again after it.
    const p = harness();
    const until = "2026-12-13T15:05:00.000Z";
    p.q.add(job("a"));
    p.q.add(job("b"));
    await flush();
    p.q.cancel("a");
    p.sends[0].reply(no("hourly", "Wait.", { plan: { checksLeft: 0, nextCheckAt: until, drawingsCovered: null } }));
    await flush();
    expect(p.of("b")).toEqual([{ status: "waiting", until }]);
    expect(p.q.pending()).toBe(1);
    p.waits[0].go();
    await flush();
    expect(p.sends).toHaveLength(2);
    expect(await p.sends[1].blob.text()).toBe("b");
  });

  it("follows one crop suggestion per job, even when the re-cut crop waited for the hourly limit", async () => {
    const h = harness();
    const tighter = blobOf("tighter");
    let recuts = 0;
    h.q.add(
      job("a", {
        recut: async () => {
          recuts++;
          return tighter;
        },
      }),
    );
    await flush();
    const hint = { left: 0.2, top: 0.1, width: 0.5, height: 0.5 };
    h.sends[0].reply(no("refused", "Two faces.", { crop: hint }));
    await flush();
    expect(h.sends[1].blob).toBe(tighter);
    h.sends[1].reply(no("hourly", "Wait.", { plan: { checksLeft: 0, nextCheckAt: "2026-12-13T15:05:00.000Z", drawingsCovered: null } }));
    await flush();
    h.waits[0].go();
    await flush();
    // The paused crop (the re-cut one) is sent again; a second suggestion is not followed.
    expect(h.sends[2].blob).toBe(tighter);
    h.sends[2].reply(no("refused", "Still two faces.", { crop: hint, problems: ["Still two faces."] }));
    await flush();
    expect(recuts).toBe(1);
    expect(h.sends).toHaveLength(3);
    expect(h.of("a").at(-1)).toEqual({ status: "refused", message: "Still two faces." });
  });

  it("after dispose, sends nothing and reports nothing", async () => {
    const h = harness();
    h.q.add(job("a"));
    h.q.add(job("b"));
    await flush();
    h.q.dispose();
    await h.q.idle();
    h.sends[0].reply(ok());
    await flush();
    h.q.add(job("c"));
    await flush();
    expect(h.updates).toEqual([["a", { status: "checking" }]]);
    expect(h.sends).toHaveLength(1);
    expect(h.plans).toEqual([]);
  });

  it("gives CUT_FAILED_NOTE when the cut throws and CHECK_BUSY_NOTE when the send throws, both retryable", async () => {
    const h = harness();
    h.q.add(
      job("a", {
        cut: async () => {
          throw new Error("no canvas");
        },
      }),
    );
    h.q.add(job("b"));
    h.q.add(job("c"));
    await flush();
    expect(h.of("a")).toEqual([{ status: "checking" }, { status: "error", note: CUT_FAILED_NOTE, retry: true }]);
    h.sends[0].fail(new Error("offline"));
    await flush();
    expect(h.of("b").at(-1)).toEqual({ status: "error", note: CHECK_BUSY_NOTE, retry: true });
    expect(await h.last().blob.text()).toBe("c");
  });

  it("forwards every plan the server sends", async () => {
    const h = harness();
    const p1 = { checksLeft: 4, nextCheckAt: null, drawingsCovered: 2 };
    const p2 = { checksLeft: 3, nextCheckAt: null, drawingsCovered: 2 };
    h.q.add(job("a"));
    h.q.add(job("b"));
    h.q.add(job("c"));
    await flush();
    h.last().reply(ok(CROP, p1));
    await flush();
    h.last().reply(no("refused", "No.", { plan: p2 }));
    await flush();
    h.last().reply(no("failed", "No."));
    await flush();
    expect(h.plans).toEqual([p1, p2]);
  });
});
