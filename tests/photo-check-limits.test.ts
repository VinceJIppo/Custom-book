import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createGrownUp } from "@/lib/children/service";
import { resetProviders } from "@/lib/providers/registry";
import type { PhotoCheck, VisionProvider } from "@/lib/providers/vision/types";
import { resetConfigCache } from "@/lib/config";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// A paid action's time limit, shortened so a test can wait it out.
vi.mock("@/lib/visitorWait", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/visitorWait")>();
  return { ...real, ACTION_LIMIT_MS: 500, answerWithin: <T,>(label: string, work: () => Promise<T>, late: T, ms = 500) => real.answerWithin(label, work, late, ms) };
});

import { uploadPhotosAction } from "@/app/actions";
import { checkPhotoBytes, forgetPhotoReads, photoReadsPerHour, takePhotoRead, TOO_MANY_PHOTOS } from "@/lib/characters/service";
import { BUSY_MESSAGE } from "@/lib/cost/inlineGuard";
import { TAKING_LONGER } from "@/lib/visitorWait";
import { FAMILY_PHOTO_LATE, keepFamilyPhoto } from "@/lib/children/family";

const jpeg = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();

beforeEach(async () => {
  await resetDb();
  forgetPhotoReads();
});
afterEach(() => resetProviders());

describe("the photos one account may send to be read", () => {
  it("are three times its hourly photo checks, per account, and come back as the hour moves on", () => {
    expect(photoReadsPerHour()).toBe(60);
    const now = Date.now();
    for (let i = 0; i < 60; i++) expect(takePhotoRead("a", now + i)).toBe(true);
    expect(takePhotoRead("a", now + 100)).toBe(false);
    expect(takePhotoRead("b", now + 100)).toBe(true);
    expect(takePhotoRead("a", now + 3600_000 + 1)).toBe(true);
  });

  it("are counted before the photo is read, and an unreadable photo still uses no photo check", async () => {
    const user = await makeUser();
    // Not the mock checker, so the hourly photo-check limit applies (it is counted in RateEvent).
    resetProviders({ vision: { name: "fake", model: "fake", checkPhoto: async () => ({ value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } }) } as unknown as VisionProvider });
    expect(await checkPhotoBytes(user.id, Buffer.from("not a photo at all, just words"), "child", {})).toMatchObject({ ok: false, reason: "unreadable" });
    expect(await db.rateEvent.count({ where: { kind: "photo.check", key: user.id } })).toBe(0);
    expect(await checkPhotoBytes(user.id, await jpeg(), "child", {})).toMatchObject({ ok: true });
    expect(await db.rateEvent.count({ where: { kind: "photo.check", key: user.id } })).toBe(1);
    for (let i = 0; i < 58; i++) takePhotoRead(user.id);
    // The 61st photo this hour is turned away before it is read (or checked).
    expect(await checkPhotoBytes(user.id, await jpeg(), "child", {})).toEqual({ ok: false, reason: "hourly", message: TOO_MANY_PHOTOS });
    expect(await db.rateEvent.count({ where: { kind: "photo.check", key: user.id } })).toBe(1);
  });

  it("never turn an admin away, as no other photo limit does", async () => {
    process.env.ADMIN_EMAILS = "owner@example.com";
    resetConfigCache();
    try {
      const admin = await makeUser("owner@example.com");
      const parent = await makeUser("parent@example.com");
      for (let i = 0; i < photoReadsPerHour(); i++) {
        takePhotoRead(admin.id);
        takePhotoRead(parent.id);
      }
      expect(await checkPhotoBytes(admin.id, await jpeg(), "child", {})).toMatchObject({ ok: true });
      expect(await checkPhotoBytes(parent.id, await jpeg(), "child", {})).toEqual({ ok: false, reason: "hourly", message: TOO_MANY_PHOTOS });
    } finally {
      delete process.env.ADMIN_EMAILS;
      resetConfigCache();
    }
  });
});

describe("a photo check that outlasts the wait", () => {
  let open: () => void = () => {};
  let calls = 0;
  const vision: VisionProvider = {
    name: "fake",
    model: "fake-vision",
    async checkPhoto(): Promise<{ value: PhotoCheck; usage: { provider: string; costUsd: number } }> {
      calls++;
      await new Promise<void>((r) => (open = r));
      return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
    },
  } as unknown as VisionProvider;
  let papa: string;
  beforeEach(async () => {
    session.user = await makeUser();
    calls = 0;
    resetProviders({ vision });
    const p = await createGrownUp(session.user.id, { firstName: "Papa", relationship: "Grandpa", pronouns: "he" });
    if (!p.ok) throw new Error("setup");
    papa = p.id;
  });
  const form = async () => {
    const fd = new FormData();
    fd.set("childId", papa);
    fd.set("consent", "on");
    fd.append("photos", new File([await jpeg()], "papa.jpg", { type: "image/jpeg" }), "papa.jpg");
    return fd;
  };

  it("answers 'taking longer', then finishes on its own: the photo is kept and charged once, and a second try meanwhile is turned away", async () => {
    const started = Date.now();
    const first = await uploadPhotosAction(null, await form());
    expect(Date.now() - started).toBeLessThan(5000);
    expect(first).toMatchObject({ results: [{ name: "papa.jpg", ok: false, message: TAKING_LONGER }], drawing: false });
    await vi.waitFor(() => expect(calls).toBe(1));
    // Sent again while the first check still runs: turned away, not checked (or charged) a second time.
    const again = await uploadPhotosAction(null, await form());
    expect(again.results[0]).toMatchObject({ ok: false, message: BUSY_MESSAGE });
    expect(calls).toBe(1);
    expect(await db.childPhoto.count({ where: { childId: papa } })).toBe(0);
    open();
    await vi.waitFor(async () => expect(await db.childPhoto.count({ where: { childId: papa } })).toBe(1));
    expect(await db.generationJob.count({ where: { userId: session.user!.id, type: "photo.check" } })).toBe(1);
    // Nothing was drawn for a photo the parent was told might not be in yet.
    expect(await db.characterSheet.count({ where: { childId: papa } })).toBe(0);
  });

  it("on Add family members too: the person's line says it may still be added, and it is, once", async () => {
    const started = Date.now();
    const r = await keepFamilyPhoto(session.user!.id, papa, new File([await jpeg()], "papa.jpg", { type: "image/jpeg" }), true);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r).toEqual({ photo: "fix", note: FAMILY_PHOTO_LATE });
    await vi.waitFor(() => expect(calls).toBe(1));
    open();
    await vi.waitFor(async () => expect(await db.childPhoto.count({ where: { childId: papa } })).toBe(1));
    expect(await db.generationJob.count({ where: { userId: session.user!.id, type: "photo.check" } })).toBe(1);
  });
});
