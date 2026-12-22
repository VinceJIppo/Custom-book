import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import type { ModerationProvider } from "@/lib/providers/moderation/types";
import type { VisionProvider } from "@/lib/providers/vision/types";
import { FAMILY_CONSENT_VERSION, type MakePerson } from "@/lib/familyPhotos/contract";
import { startFamilyPhotoRun } from "@/lib/familyPhotos/service";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The actions' time limit (90 s), shortened so a test can wait it out.
vi.mock("@/lib/visitorWait", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/visitorWait")>();
  return { ...real, answerWithin: <T,>(label: string, work: () => Promise<T>, late: T) => real.answerWithin(label, work, late, 300) };
});

import { checkCropAction, makeAction } from "@/app/family/photos/actions";
import { TAKING_LONGER } from "@/lib/visitorWait";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out waiting");
    await sleep(20);
  }
}

// "Add your family from photos": its paid actions answer in time, like every other paid action,
// and the work that ran late finishes once.
describe("the family photo sorter's paid actions, when the AI service is slow", () => {
  let user: User;
  let slow = 0;
  let checks = 0;
  beforeEach(async () => {
    process.env.ADMIN_EMAILS = "owner@storystar.test";
    resetConfigCache();
    await resetDb();
    user = await makeUser("parent@example.com");
    session.user = user;
    slow = 0;
    checks = 0;
    const vision: VisionProvider = {
      name: "fake",
      model: "fake-vision",
      async checkPhoto() {
        checks++;
        await sleep(slow);
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
      },
      async checkPage() {
        throw new Error("not used");
      },
    };
    const moderation: ModerationProvider = {
      name: "mock",
      async check() {
        await sleep(slow);
        return { ok: true, categories: [] };
      },
    };
    resetProviders({ vision, moderation, image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), email: new MockEmailProvider() });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    resetProviders();
    vi.restoreAllMocks();
  });

  async function startRun() {
    const r = await startFamilyPhotoRun(user.id, FAMILY_CONSENT_VERSION);
    if (!r.ok) throw new Error(r.message);
    return r.runId;
  }
  async function cropForm(runId: string) {
    const fd = new FormData();
    fd.set("runId", runId);
    fd.set("subject", "child");
    fd.set("photo", new File([new Uint8Array(await sharp({ create: { width: 600, height: 600, channels: 3, background: "#a08060" } }).jpeg().toBuffer())], "a.jpg", { type: "image/jpeg" }));
    return fd;
  }

  it("a crop's photo check says it is taking longer, as a failure the page offers to check again (never one it sends again itself)", async () => {
    const runId = await startRun();
    slow = 1000;
    expect(await checkCropAction(await cropForm(runId))).toEqual({ ok: false, reason: "failed", message: TAKING_LONGER, problems: [], plan: null });
    // The check carries on, and keeps its crop once, as it would have.
    await until(async () => (await db.familyPhotoCrop.count({ where: { runId } })) === 1);
    expect(checks).toBe(1);
  });

  it("Make says it is taking longer, the late round makes each person once, and pressing again makes nobody twice", async () => {
    const runId = await startRun();
    const sam: MakePerson = { slot: "c1", kind: "grownup", firstName: "Sam", relationship: "Big brother", pronouns: "he", cropIds: [] };
    const round = { roundKey: "r0000000000000001", final: true, people: [sam] };
    slow = 1000;
    expect(await makeAction(runId, round)).toEqual({ ok: false, message: TAKING_LONGER, rows: {} });
    await until(async () => (await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).status === "made");
    expect(await db.childProfile.count({ where: { familyRunId: runId } })).toBe(1);
    slow = 0;
    const again = await makeAction(runId, round);
    if (!again.ok) throw new Error(again.message);
    expect(again.saved.map((s) => s.name)).toEqual(["Sam"]);
    expect(await db.childProfile.count({ where: { familyRunId: runId } })).toBe(1);
  });
});
