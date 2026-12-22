import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createGrownUp } from "@/lib/children/service";
import { resetProviders } from "@/lib/providers/registry";
import type { PhotoCheck, VisionProvider } from "@/lib/providers/vision/types";
import type { PhotoUploadState } from "@/app/actions";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { uploadPhotosAction } from "@/app/actions";
import { uploadOneByOne } from "@/components/CharacterForms";

const file = async (name: string) => new File([await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer()], name, { type: "image/jpeg" });

describe("photos go up one request each", () => {
  it("each request carries one photo; all but the last say more are coming, and later ones say an earlier one was saved", async () => {
    const sent: Array<{ names: string[]; more: boolean; savedBefore: boolean }> = [];
    const send = async (fd: FormData): Promise<PhotoUploadState> => {
      const names = fd.getAll("photos").map((f) => (f as File).name);
      sent.push({ names, more: fd.get("more") === "on", savedBefore: fd.get("savedBefore") === "on" });
      // The first photo is refused by its check, the others are kept; the last request starts the drawing.
      const ok = names[0] !== "a.jpg";
      return { results: [{ name: names[0], ok }], drawing: fd.get("more") !== "on" };
    };
    const out = await uploadOneByOne(send, { childId: "c1", consent: true, files: [await file("a.jpg"), await file("b.jpg"), await file("c.jpg")] });
    expect(sent).toEqual([
      { names: ["a.jpg"], more: true, savedBefore: false },
      { names: ["b.jpg"], more: true, savedBefore: false },
      { names: ["c.jpg"], more: false, savedBefore: true },
    ]);
    expect(out).toEqual({ state: { results: [{ name: "a.jpg", ok: false }, { name: "b.jpg", ok: true }, { name: "c.jpg", ok: true }], drawing: true }, failedAt: null, unsentFrom: null });
  });

  it("a photo that gets no answer stops there and says which one, keeping the answers before it", async () => {
    let calls = 0;
    const dropped = new TypeError("Load failed");
    const send = async (fd: FormData): Promise<PhotoUploadState> => {
      calls++;
      if (calls === 2) throw dropped;
      return { results: [{ name: (fd.getAll("photos")[0] as File).name, ok: true }] };
    };
    const out = await uploadOneByOne(send, { childId: "c1", consent: false, files: [await file("a.jpg"), await file("b.jpg"), await file("c.jpg")] });
    expect(calls).toBe(2);
    expect(out).toEqual({ state: { results: [{ name: "a.jpg", ok: true }] }, failedAt: 1, unsentFrom: null, error: dropped });
  });
});

describe("on the family page, a refused photo holds the drawing", () => {
  it("after a refusal the last request says more are coming too, and every request asks to hold on a refusal", async () => {
    const sent: Array<{ more: boolean; hold: boolean }> = [];
    const send = async (fd: FormData): Promise<PhotoUploadState> => {
      sent.push({ more: fd.get("more") === "on", hold: fd.get("holdIfRefused") === "on" });
      const name = (fd.getAll("photos")[0] as File).name;
      return { results: [{ name, ok: name !== "a.jpg" }] };
    };
    await uploadOneByOne(send, { childId: "c1", consent: true, files: [await file("a.jpg"), await file("b.jpg")], holdIfRefused: true });
    expect(sent).toEqual([
      { more: true, hold: true },
      { more: true, hold: true },
    ]);
  });
});

describe("the upload action draws the character once, after the last photo", () => {
  let verdicts: PhotoCheck[] = [];
  const vision: VisionProvider = {
    name: "fake",
    model: "fake-vision",
    async checkPhoto() {
      return { value: verdicts.shift() ?? { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
    },
  } as unknown as VisionProvider;
  let papa: string;
  beforeEach(async () => {
    await resetDb();
    session.user = await makeUser();
    resetProviders({ vision });
    const p = await createGrownUp(session.user.id, { firstName: "Papa", relationship: "Grandpa", pronouns: "he" });
    if (!p.ok) throw new Error("setup");
    papa = p.id;
  });
  afterEach(() => resetProviders());
  const form = async (name: string, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("childId", papa);
    fd.set("consent", "on");
    fd.append("photos", await file(name), name);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  };
  const sheets = () => db.characterSheet.count({ where: { childId: papa } });

  it("a photo with more to come is kept but not drawn yet; the last one starts the drawing", async () => {
    const first = await uploadPhotosAction(null, await form("a.jpg", { more: "on" }));
    expect(first).toMatchObject({ results: [{ name: "a.jpg", ok: true }], drawing: false });
    expect(await sheets()).toBe(0);
    const last = await uploadPhotosAction(null, await form("b.jpg", { savedBefore: "on" }));
    expect(last).toMatchObject({ results: [{ name: "b.jpg", ok: true }], drawing: true });
    expect(await sheets()).toBe(1);
    expect(await db.childPhoto.count({ where: { childId: papa } })).toBe(2);
  });

  it("the last photo refused still starts the drawing when an earlier one was kept", async () => {
    await uploadPhotosAction(null, await form("a.jpg", { more: "on" }));
    verdicts = [{ faces: 0, ok: false, problems: ["We couldn't find a face in this photo."] }];
    const last = await uploadPhotosAction(null, await form("b.jpg", { savedBefore: "on" }));
    expect(last.results[0].ok).toBe(false);
    expect(last.drawing).toBe(true);
    expect(await sheets()).toBe(1);
  });

  it("asked to hold on a refusal, a refused last photo never starts the drawing", async () => {
    await uploadPhotosAction(null, await form("a.jpg", { more: "on", holdIfRefused: "on" }));
    verdicts = [{ faces: 2, ok: false, problems: ["We found 2 people in this photo. Crop to just one."] }];
    const last = await uploadPhotosAction(null, await form("b.jpg", { savedBefore: "on", holdIfRefused: "on" }));
    expect(last.drawing).toBe(false);
    expect(await sheets()).toBe(0);
  });

  it("one photo on its own (no flags, as before) is drawn straight away", async () => {
    expect(await uploadPhotosAction(null, await form("a.jpg"))).toMatchObject({ drawing: true });
  });
});
