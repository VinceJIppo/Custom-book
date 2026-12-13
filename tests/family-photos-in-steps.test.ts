import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { PhotoCheck, VisionProvider } from "@/lib/providers/vision/types";
import { familyFromForm, saveFamily } from "@/lib/children/family";
import type { FamilySaved, FamilyState } from "@/lib/family";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/features", () => ({ FAMILY_EXTRAS_LIVE: true }));

import { familyDrawingsAction, familyPhotoAction, saveFamilyAction } from "@/app/people/actions";
import { DRAW_UNSURE, PHOTO_UNSURE, saveFamilyInSteps } from "@/components/FamilyForm";

const file = async (name: string) => new File([new Uint8Array(await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer())], name, { type: "image/jpeg" });

/** The family form as the browser sends it: rows, consent and a photo per row that has one. */
async function familyForm(rows: Array<{ key: string; kind: string; firstName: string; relationship?: string; pronouns: string; age?: string; species?: string; photo?: boolean }>, consent = true) {
  const fd = new FormData();
  for (const r of rows) {
    fd.append("row", r.key);
    fd.set(`kind_${r.key}`, r.kind);
    fd.set(`firstName_${r.key}`, r.firstName);
    fd.set(`pronouns_${r.key}`, r.pronouns);
    if (r.relationship) fd.set(`relationship_${r.key}`, r.relationship);
    if (r.age) fd.set(`age_${r.key}`, r.age);
    if (r.species) fd.set(`species_${r.key}`, r.species);
    if (r.photo) fd.set(`photo_${r.key}`, await file(`${r.key}.jpg`));
  }
  if (consent) fd.set("consent", "on");
  return fd;
}

describe("the family form saves in steps, one request each", () => {
  it("everyone first with each photo marked as coming, then each photo, then the drawings", async () => {
    const calls: string[] = [];
    const fd = await familyForm([
      { key: "1", kind: "grownup", firstName: "Papa", relationship: "Grandpa", pronouns: "he", photo: true },
      { key: "2", kind: "child", firstName: "Ava", age: "4", pronouns: "she" },
      { key: "3", kind: "grownup", firstName: "Nana", relationship: "Grandma", pronouns: "she", photo: true },
    ]);
    const saved = (key: string, id: string, name: string, photo: FamilySaved["photo"]): FamilySaved => ({ key, id, name, kind: "grownup", photo });
    const out = await saveFamilyInSteps(fd, {
      async save(first) {
        calls.push(`save photos:${first.getAll("photo_1").length + first.getAll("photo_3").length} coming:${["1", "2", "3"].filter((k) => first.get(`photoComing_${k}`) === "on").join(",")}`);
        return { ok: true, saved: [saved("1", "p1", "Papa", "pending"), saved("2", "p2", "Ava", "none"), saved("3", "p3", "Nana", "pending")] };
      },
      async photo(one) {
        calls.push(`photo ${one.get("childId")} ${(one.get("photo") as File).name} consent:${one.get("consent")}`);
        return one.get("childId") === "p3" ? { photo: "fix", note: "Crop to just one face." } : { photo: "added" };
      },
      async drawings(people) {
        calls.push(`drawings ${JSON.stringify(people)}`);
        return people.map((p) => ({ id: p.id, photo: p.kept === "added" ? ("drawing" as const) : p.kept, ...(p.note ? { note: p.note } : {}) }));
      },
    });
    expect(calls).toEqual([
      "save photos:0 coming:1,3",
      "photo p1 1.jpg consent:on",
      "photo p3 3.jpg consent:on",
      `drawings ${JSON.stringify([{ id: "p1", kept: "added" }, { id: "p3", kept: "fix", note: "Crop to just one face." }])}`,
    ]);
    expect(out).toEqual({
      ok: true,
      saved: [saved("1", "p1", "Papa", "drawing"), saved("2", "p2", "Ava", "none"), { ...saved("3", "p3", "Nana", "fix"), note: "Crop to just one face." }],
    });
  });

  it("a photo or the drawings that get no answer are said on that person's line", async () => {
    const fd = await familyForm([{ key: "1", kind: "grownup", firstName: "Papa", relationship: "Grandpa", pronouns: "he", photo: true }, { key: "2", kind: "grownup", firstName: "Nana", relationship: "Grandma", pronouns: "she", photo: true }]);
    const dropped = new TypeError("Load failed");
    const out = await saveFamilyInSteps(fd, {
      save: async () => ({ ok: true, saved: [{ key: "1", id: "p1", name: "Papa", kind: "grownup", photo: "pending" }, { key: "2", id: "p2", name: "Nana", kind: "grownup", photo: "pending" }] }),
      photo: async (one) => {
        if (one.get("childId") === "p2") throw dropped;
        return { photo: "added" };
      },
      drawings: async () => {
        throw dropped;
      },
    });
    expect(out.ok && out.saved.map((s) => [s.name, s.photo, s.note])).toEqual([
      ["Papa", "added", DRAW_UNSURE],
      ["Nana", "fix", PHOTO_UNSURE],
    ]);
  });

  it("a save that gets no answer throws (the form says it can't tell), and a refused save comes back as it is", async () => {
    const fd = await familyForm([{ key: "1", kind: "grownup", firstName: "Papa", relationship: "Grandpa", pronouns: "he", photo: true }]);
    const never = async () => {
      throw new Error("not called");
    };
    await expect(saveFamilyInSteps(fd, { save: async () => Promise.reject(new TypeError("Load failed")), photo: never, drawings: never })).rejects.toThrow("Load failed");
    const refused: FamilyState = { ok: false, message: "Nothing was saved yet.", rows: {} };
    expect(await saveFamilyInSteps(fd, { save: async () => refused, photo: never, drawings: never })).toBe(refused);
  });
});

describe("the server's side of the steps", () => {
  let verdicts: PhotoCheck[] = [];
  const vision = {
    name: "fake",
    model: "fake-vision",
    async checkPhoto() {
      return { value: verdicts.shift() ?? { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkPage() {
      throw new Error("not used");
    },
  } as unknown as VisionProvider;
  beforeEach(async () => {
    await resetDb();
    session.user = await makeUser();
    verdicts = [];
    resetProviders({ vision, image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider() });
  });
  afterEach(() => resetProviders());
  const sheets = () => db.characterSheet.count({ where: { child: { userId: session.user!.id } } });

  it("the whole save through the real actions: photos kept one by one, drawings only after every photo", async () => {
    const fd = await familyForm([
      { key: "1", kind: "grownup", firstName: "Papa", relationship: "Grandpa", pronouns: "he", photo: true },
      { key: "2", kind: "grownup", firstName: "Nana", relationship: "Grandma", pronouns: "she", photo: true },
      { key: "3", kind: "child", firstName: "Ava", age: "4", pronouns: "she" },
    ]);
    verdicts = [{ faces: 1, ok: true, problems: [] }, { faces: 2, ok: false, problems: ["We found 2 people in this photo. Crop to just one."] }];
    let drawingsWhenPhotosDone = -1;
    const out = await saveFamilyInSteps(fd, {
      save: (f) => saveFamilyAction(null, f),
      photo: familyPhotoAction,
      drawings: async (people) => {
        drawingsWhenPhotosDone = await sheets();
        return familyDrawingsAction(people);
      },
    });
    // No drawing started before every photo was checked.
    expect(drawingsWhenPhotosDone).toBe(0);
    expect(out.ok && out.saved.map((s) => [s.name, s.photo])).toEqual([
      ["Papa", "drawing"],
      ["Nana", "fix"],
      ["Ava", "none"],
    ]);
    expect(await sheets()).toBe(1);
    expect(await db.childPhoto.count({ where: { child: { userId: session.user!.id } } })).toBe(1);
  });

  it("a photo marked as coming still needs the permission box", async () => {
    const fd = new FormData();
    fd.append("row", "1");
    fd.set("kind_1", "grownup");
    fd.set("firstName_1", "Papa");
    fd.set("relationship_1", "Grandpa");
    fd.set("pronouns_1", "he");
    fd.set("photoComing_1", "on");
    const res = await saveFamily(session.user!.id, familyFromForm(fd));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.consent).toBeTruthy();
  });

  it("someone else's person is never drawn or given a photo", async () => {
    const other = await makeUser("other@example.com");
    const theirs = await db.childProfile.create({ data: { userId: other.id, kind: "grownup", firstName: "Zed", relationship: "Dad", pronouns: "he", age: 0, favorites: {}, friends: [] } });
    const one = new FormData();
    one.set("childId", theirs.id);
    one.set("consent", "on");
    one.set("photo", await file("z.jpg"));
    expect((await familyPhotoAction(one)).photo).not.toBe("added");
    expect(await familyDrawingsAction([{ id: theirs.id, kept: "added" }])).toEqual([]);
    expect(await db.childPhoto.count({ where: { childId: theirs.id } })).toBe(0);
  });
});
