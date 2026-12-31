import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { getConfig, resetConfigCache } from "@/lib/config";
import { getStorage, keys } from "@/lib/storage";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import type { ModerationProvider } from "@/lib/providers/moderation/types";
import type { PhotoCheck, PhotoSubject, VisionProvider } from "@/lib/providers/vision/types";
import { BUSY_MESSAGE, oneAtATime } from "@/lib/cost/inlineGuard";
import { HOUR } from "@/lib/rateLimit";
import { normalizePhoto } from "@/lib/images/process";
import { addPhoto, newPhotoId, PHOTO_REFUSED } from "@/lib/characters/service";
import { createChild } from "@/lib/children/service";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import {
  CROP_URL_SECONDS,
  FAMILY_CONSENT_SCOPE,
  FAMILY_CONSENT_VERSION,
  FAMILY_CONSENT_WORDS,
  FAMILY_CROPS_MAX,
  FAMILY_DRAFT_MAX_BYTES,
  FamilyDraftSchema,
  jsonBytes,
  type CheckSubject,
  type FamilyDraft,
  type MakePerson,
} from "@/lib/familyPhotos/contract";
import {
  BAD_INPUT,
  CONSENT_STALE,
  CROP_UNUSABLE,
  NOT_OPEN,
  PHOTOS_NOT_KEPT,
  RUNS_LIMIT,
  RUN_GONE,
  RUN_TOO_OLD,
  TOO_MANY_PEOPLE,
  TOO_MANY_PHOTOS,
  checkFamilyCrop,
  closeFamilyRun,
  consentHash,
  deleteFamilyRun,
  drawingsCoveredFor,
  dropFamilyCrop,
  familyCropUrls,
  familyPhotoPlan,
  makeFamilyFromPhotos,
  openRunForPage,
  pruneFamilyPhotoRuns,
  resumeFamilyRun,
  saveFamilyDraft,
  startFamilyPhotoRun,
} from "@/lib/familyPhotos/service";
import { makeUser, resetDb } from "./helpers";

// The actions read the signed-in parent and revalidate; outside Next.js those are stand-ins.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { checkCropAction, closeRunAction, cropUrlsAction, deleteRunAction, dropCropAction, makeAction, planAction, resumeRunAction, saveDraftAction, startRunAction } from "@/app/family/photos/actions";

const ADMIN = "owner@storystar.test";
const FIX_FIELDS = "Nothing was saved yet. Please fix the highlighted fields.";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}
const ENV = ["ADMIN_EMAILS", "PAY_FIRST", "FREE_ACCOUNT_USD", "DAILY_COST_CAP_USD", "PHOTO_CHECKS_PER_HOUR", "FAMILY_PHOTOS_RUNS_PER_DAY", "FAMILY_PHOTOS_MAX_PHOTOS", "IMAGE_PROVIDER", "FREE_DAILY_BUDGET_USD"];
/** As the test run set them (vitest.config.ts), to put back after each test. */
const ORIGINAL = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

/** A photo check named "fake" (so the hourly limit, daily cap and free allowance apply) that records whose photo it was told it is. */
function fakeVision() {
  const state = {
    calls: [] as Array<PhotoSubject | undefined>,
    answer: (() => ({ faces: 1, ok: true, problems: [] })) as (subject?: PhotoSubject) => PhotoCheck,
    error: null as Error | null,
    during: null as null | (() => Promise<void>),
  };
  const v: VisionProvider = {
    name: "fake",
    model: "fake-vision",
    async checkPhoto(_photo, subject) {
      state.calls.push(subject);
      await state.during?.();
      if (state.error) throw state.error;
      return { value: state.answer(subject), usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkPage() {
      throw new Error("not used");
    },
  };
  return { v, state };
}

/** A word check that records what it is asked about, and can run something while it checks. */
class RecordingModeration implements ModerationProvider {
  readonly texts: string[] = [];
  during: null | (() => Promise<void>) = null;
  constructor(readonly name = "mock") {}
  async check(text: string) {
    this.texts.push(text);
    await this.during?.();
    return { ok: true, categories: [] };
  }
}

const jpeg = (w = 600, h = 600, color = "#a08060") => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
const paidError = (message = "fetch failed", extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { usage: { provider: "fake", costUsd: 0.03 }, ...extra });
const mainFace = { left: 0.2, top: 0.1, width: 0.3, height: 0.3 };
const babyLook = { hairAmount: "fuzz", hairColor: "dark-brown", eyeColor: "brown", skinTone: "light-olive" };

let user: User;
let userId: string;
let vision: ReturnType<typeof fakeVision>;
let moderation: RecordingModeration;

beforeEach(async () => {
  setEnv({ ADMIN_EMAILS: ADMIN });
  await resetDb();
  user = await makeUser("parent@example.com");
  userId = user.id;
  session.user = user;
  vision = fakeVision();
  moderation = new RecordingModeration();
  resetProviders({ vision: vision.v, moderation, image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), email: new MockEmailProvider() });
});
afterEach(() => {
  setEnv(ORIGINAL);
  vi.restoreAllMocks();
  resetProviders();
});

async function startRun(uid = userId) {
  const r = await startFamilyPhotoRun(uid, FAMILY_CONSENT_VERSION);
  if (!r.ok) throw new Error(r.message);
  return r.runId;
}

/** A checked, staged crop through the real check (the fake passes it). */
async function crop(runId: string, subject: CheckSubject = "child", uid = userId) {
  const r = await checkFamilyCrop(uid, runId, subject, await jpeg());
  if (!r.ok) throw new Error(r.message);
  return r.cropId;
}

/** A run written straight to the database, for the states a test needs. */
async function makeRun(o: { uid?: string; status?: string; draft?: FamilyDraft; expiresAt?: Date; updatedAt?: Date; createdAt?: Date; version?: string } = {}) {
  const uid = o.uid ?? userId;
  const consent = await db.consentRecord.create({ data: { userId: uid, scope: FAMILY_CONSENT_SCOPE, version: o.version ?? FAMILY_CONSENT_VERSION, textHash: consentHash(), wording: FAMILY_CONSENT_WORDS } });
  return db.familyPhotoRun.create({
    data: {
      userId: uid,
      consentId: consent.id,
      status: o.status ?? "open",
      ...(o.draft ? { draft: o.draft } : {}),
      expiresAt: o.expiresAt ?? new Date(Date.now() + HOUR),
      ...(o.updatedAt ? { updatedAt: o.updatedAt } : {}),
      ...(o.createdAt ? { createdAt: o.createdAt } : {}),
    },
  });
}

const stats = { photosLooked: 3, facesFound: 4, facesTooSmall: 1, dogsFound: 1, faceMoves: 2 };
const box = { x: 10, y: 20, w: 50, h: 60 };
const draftCard = (key: string, name: string, cropIds: string[] = []): FamilyDraft["cards"][number] => ({
  key,
  kind: "person",
  name,
  who: "girl",
  age: 6,
  relationship: "",
  pronouns: null,
  babyLook: {},
  picks: cropIds.map((cropId) => ({ photoKey: "", box, cropId })),
  babyFaces: [],
});
const draftOf = (cards: FamilyDraft["cards"]): FamilyDraft => ({ v: 1, next: cards.length + 1, cards, saved: [], rounds: [], stats });

const girl = (slot: string, cropIds: string[], over: Partial<MakePerson> = {}): MakePerson => ({ slot, kind: "child", firstName: "Mia", age: 6, pronouns: "she", cropIds, ...over });
const mom = (slot: string, cropIds: string[], over: Partial<MakePerson> = {}): MakePerson => ({ slot, kind: "grownup", firstName: "Ada", relationship: "Mom", pronouns: "she", cropIds, ...over });
const dog = (slot: string, cropIds: string[]): MakePerson => ({ slot, kind: "pet", firstName: "Rex", species: "Dog", cropIds });
const baby = (slot: string, over: Partial<MakePerson> = {}): MakePerson => ({ slot, kind: "child", firstName: "Bea", newborn: true, pronouns: "she", babyLook, cropIds: [], ...over });
let rounds = 0;
const roundKey = () => `r${String(++rounds).padStart(16, "0")}`;
const make = (runId: string, people: MakePerson[], final = true, key = roundKey()) => makeFamilyFromPhotos(userId, runId, { roundKey: key, final, people });
const objectsUnder = (prefix: string) => getStorage().deletePrefix(prefix);

describe("config", () => {
  it("has the defaults 30, 23 and 20", () => {
    const c = getConfig();
    expect([c.FAMILY_PHOTOS_MAX_PHOTOS, c.FAMILY_PHOTOS_RUN_HOURS, c.FAMILY_PHOTOS_RUNS_PER_DAY]).toEqual([30, 23, 20]);
  });

  it("refuses 0 or 61 photos a visit", () => {
    for (const bad of ["0", "61"]) {
      setEnv({ FAMILY_PHOTOS_MAX_PHOTOS: bad });
      expect(() => getConfig()).toThrow();
    }
    setEnv({ FAMILY_PHOTOS_MAX_PHOTOS: ORIGINAL.FAMILY_PHOTOS_MAX_PHOTOS });
    expect(getConfig().FAMILY_PHOTOS_MAX_PHOTOS).toBe(30);
  });
});

describe("starting a run", () => {
  it("refuses a page with an old permission version and writes nothing", async () => {
    expect(await startFamilyPhotoRun(userId, "family-photos-0")).toEqual({ ok: false, message: CONSENT_STALE });
    expect(CONSENT_STALE).toBe("This page has changed. Please reload it and tick the box again.");
    expect(await db.consentRecord.count()).toBe(0);
    expect(await db.familyPhotoRun.count()).toBe(0);
  });

  it("records the words agreed to and opens a run for 23 hours", async () => {
    const before = Date.now();
    const runId = await startRun();
    const run = await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId }, include: { consent: true } });
    expect(run.consent).toMatchObject({ userId, scope: "family-photos", version: FAMILY_CONSENT_VERSION, wording: FAMILY_CONSENT_WORDS });
    expect(run.consent.textHash).toBe(createHash("sha256").update(FAMILY_CONSENT_WORDS, "utf8").digest("hex"));
    expect(run.status).toBe("open");
    expect(Math.abs(run.expiresAt.getTime() - (before + 23 * HOUR))).toBeLessThan(1000);
  });

  it("limits how many a non-admin starts a day", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, FAMILY_PHOTOS_RUNS_PER_DAY: "2" });
    await startRun();
    await startRun();
    expect(await startFamilyPhotoRun(userId, FAMILY_CONSENT_VERSION)).toEqual({ ok: false, message: RUNS_LIMIT });
    expect(await db.familyPhotoRun.count()).toBe(2);
  });

  it("never limits an admin", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, FAMILY_PHOTOS_RUNS_PER_DAY: "2" });
    const admin = await makeUser(ADMIN);
    for (let i = 0; i < 4; i++) await startRun(admin.id);
    expect(await db.familyPhotoRun.count({ where: { userId: admin.id } })).toBe(4);
  });
});

describe("checking a crop: which runs may check", () => {
  it("refuses a missing, someone else's, made, ended, cleaned up, expired or stale run without a check or a rate event", async () => {
    const other = await makeUser("other@example.com");
    const cases: Array<[string, string, string]> = [
      ["missing", "c".repeat(25), RUN_GONE],
      ["someone else's", (await makeRun({ uid: other.id })).id, RUN_GONE],
      ["made", (await makeRun({ status: "made" })).id, RUN_GONE],
      ["ended", (await makeRun({ status: "ended" })).id, RUN_GONE],
      ["being cleaned up", (await makeRun({ status: "pruning" })).id, RUN_GONE],
      ["expired", (await makeRun({ expiresAt: new Date(Date.now() - 1000) })).id, RUN_TOO_OLD],
      ["stale", (await makeRun({ version: "family-photos-0" })).id, CONSENT_STALE],
    ];
    for (const [name, runId, message] of cases) {
      expect(await checkFamilyCrop(userId, runId, "child", await jpeg()), name).toEqual({ ok: false, reason: "run", message, problems: [], plan: null });
    }
    expect(vision.state.calls).toEqual([]);
    expect(await db.rateEvent.count()).toBe(0);
  });

  it("copes with the run being deleted while its check was running", async () => {
    const runId = await startRun();
    vision.state.during = async () => {
      await db.familyPhotoRun.deleteMany({ where: { id: runId } });
    };
    vision.state.answer = () => ({ faces: 2, ok: false, problems: ["We found 2 faces."] });
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "refused" });

    const second = await startRun();
    vision.state.during = async () => {
      await db.familyPhotoRun.deleteMany({ where: { id: second } });
    };
    vision.state.answer = () => ({ faces: 1, ok: true, problems: [] });
    expect(await checkFamilyCrop(userId, second, "child", await jpeg())).toMatchObject({ ok: false, reason: "run", message: RUN_GONE });
    expect(await objectsUnder(keys.familyRun(userId, second))).toBe(0);
    expect(await db.familyPhotoCrop.count()).toBe(0);
  });
});

describe("checking a crop: results", () => {
  it("a pass is stored privately under the run, with its spend recorded against the run", async () => {
    const runId = await startRun();
    const bytes = await jpeg(640, 700);
    const r = await checkFamilyCrop(userId, runId, "child", bytes);
    if (!r.ok) throw new Error(r.message);
    const normalized = await normalizePhoto(bytes);
    const row = await db.familyPhotoCrop.findUniqueOrThrow({ where: { id: r.cropId } });
    expect(row).toMatchObject({ runId, subject: "person", ok: true, faces: 1, width: normalized.width, height: normalized.height, storageKey: keys.familyCrop(userId, runId, r.cropId) });
    expect(row.storageKey).toBe(`users/${userId}/family/${runId}/${r.cropId}.jpg`);
    expect(await getStorage().exists(row.storageKey)).toBe(true);
    const spend = await db.generationJob.findFirstOrThrow({ where: { userId, type: "photo.check" } });
    expect(spend.payload).toEqual({ runId });
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).cropsChecked).toBe(1);
    expect(r.plan).toEqual({ checksLeft: 19, nextCheckAt: null, drawingsCovered: null });
  });

  it("a refusal stores nothing and says what to fix, with where the main face is", async () => {
    const runId = await startRun();
    vision.state.answer = () => ({ faces: 2, ok: false, problems: ["We found 2 faces."], mainFace, cropWouldHelp: true });
    const r = await checkFamilyCrop(userId, runId, "grownup", await jpeg());
    expect(r).toMatchObject({ ok: false, reason: "refused", message: "Let's crop this photo to the main face.", problems: ["We found 2 faces."], crop: mainFace });
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await objectsUnder(keys.familyRun(userId, runId))).toBe(0);
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ cropsChecked: 1, cropsRefused: 1 });
  });

  it("a check that fails after the checker answered is charged to the run and keeps nothing", async () => {
    const runId = await startRun();
    vision.state.error = paidError();
    const r = await checkFamilyCrop(userId, runId, "child", await jpeg());
    expect(r).toMatchObject({ ok: false, reason: "failed", message: "We couldn't check this photo just now. Please try again in a few minutes." });
    const spend = await db.generationJob.findFirstOrThrow({ where: { userId, type: "photo.check" } });
    expect(spend.payload).toEqual({ runId, failed: "fetch failed" });
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await objectsUnder(keys.familyRun(userId, runId))).toBe(0);
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).cropsChecked).toBe(1);
  });

  it("a check the AI service won't do is a final answer", async () => {
    const runId = await startRun();
    vision.state.error = paidError("refused", { permanent: true });
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "refused", message: PHOTO_REFUSED });
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ cropsChecked: 1, cropsRefused: 1 });
  });

  it("checks each photo as whose it was sent as", async () => {
    const runId = await startRun();
    for (const s of ["child", "grownup", "pet"] as const) await crop(runId, s);
    expect(vision.state.calls).toEqual(["child", "grownup", "pet"]);
    expect((await db.familyPhotoCrop.findMany({ orderBy: { createdAt: "asc" } })).map((c) => c.subject).sort()).toEqual(["person", "person", "pet"]);
  });

  it("a dog photo that passes only the gentler check is refused here", async () => {
    const runId = await startRun();
    vision.state.answer = () => ({ faces: 2, ok: false, problems: ["We found 2 animals."], relaxedOk: true });
    expect(await checkFamilyCrop(userId, runId, "pet", await jpeg())).toMatchObject({ ok: false, reason: "refused" });
    expect(await db.familyPhotoCrop.count()).toBe(0);
  });

  it("a photo too small to use is refused before any check or spend", async () => {
    const runId = await startRun();
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg(300, 300))).toMatchObject({ ok: false, reason: "unreadable" });
    expect(vision.state.calls).toEqual([]);
    expect(await db.generationJob.count({ where: { type: "photo.check" } })).toBe(0);
    expect(await db.rateEvent.count({ where: { kind: "photo.check" } })).toBe(0);
  });
});

describe("checking a crop: limits", () => {
  const ago = (ms: number) => new Date(Date.now() - ms);
  const event = (createdAt: Date) => db.rateEvent.create({ data: { kind: "photo.check", key: userId, createdAt } });
  beforeEach(() => setEnv({ ADMIN_EMAILS: ADMIN, PHOTO_CHECKS_PER_HOUR: "2" }));

  it("with the hour's checks used, the plan says when the oldest leaves the hour", async () => {
    const e0 = await event(ago(50 * 60_000));
    await event(ago(40 * 60_000));
    expect(await familyPhotoPlan(userId)).toEqual({ checksLeft: 0, nextCheckAt: new Date(e0.createdAt.getTime() + HOUR).toISOString(), drawingsCovered: null });
  });

  it("a refused check counts itself, so the next check is allowed when the second oldest leaves the hour", async () => {
    await event(ago(50 * 60_000));
    const e1 = await event(ago(40 * 60_000));
    const runId = await startRun();
    const r = await checkFamilyCrop(userId, runId, "child", await jpeg());
    expect(r).toMatchObject({ ok: false, reason: "hourly", message: "You've checked a lot of photos in the last hour. Please wait a little, then try again." });
    expect(r.ok ? null : r.plan?.nextCheckAt).toBe(new Date(e1.createdAt.getTime() + HOUR).toISOString());
    expect(vision.state.calls).toEqual([]);
  });

  it("the time given is right, not early", async () => {
    const runId = await startRun();
    // "Now" is the oldest event's time plus an hour and a second: the window still holds two.
    await event(ago(HOUR + 1000));
    await event(ago(30 * 60_000));
    await event(ago(10 * 60_000));
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "hourly" });
    // "Now" is the second oldest's time plus an hour and a second: one left in the window, so it passes.
    await db.rateEvent.deleteMany();
    await event(ago(HOUR + 10 * 60_000));
    await event(ago(HOUR + 1000));
    await event(ago(10 * 60_000));
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: true });
  });

  it("a photo upload's check counts toward the same hour", async () => {
    const child = await createChild(userId, { firstName: "Isla", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    expect(await addPhoto(userId, child.id, await jpeg(), true)).toMatchObject({ ok: true });
    expect(await addPhoto(userId, child.id, await jpeg(), true)).toMatchObject({ ok: true });
    const runId = await startRun();
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "hourly" });
  });

  it("another check running answers busy before any rate event is written", async () => {
    const runId = await startRun();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    vision.state.during = async () => {
      entered();
      await gate;
    };
    const first = checkFamilyCrop(userId, runId, "child", await jpeg());
    await inside;
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toEqual({ ok: false, reason: "busy", message: BUSY_MESSAGE, problems: [], plan: null });
    expect(await db.rateEvent.count({ where: { kind: "photo.check" } })).toBe(1);
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(vision.state.calls).toHaveLength(1);
  });

  it("a parent who isn't an admin is held to today's cap: nothing is checked or kept", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, DAILY_COST_CAP_USD: "0.02" });
    const runId = await startRun();
    const r = await checkFamilyCrop(userId, runId, "child", await jpeg());
    expect(r).toMatchObject({ ok: false, reason: "daily", message: "That's more than we can make for one family in a day. Please try again tomorrow." });
    expect(vision.state.calls).toEqual([]);
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await db.generationJob.count({ where: { type: "photo.check" } })).toBe(0);
  });

  it("a parent who isn't an admin needs free allowance for each check, and the site's free budget to have room", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, PAY_FIRST: "true", FREE_ACCOUNT_USD: "0" });
    const runId = await startRun();
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "allowance", message: expect.stringContaining("You've used all the free drawings") });
    setEnv({ ADMIN_EMAILS: ADMIN, PAY_FIRST: "false", FREE_DAILY_BUDGET_USD: "0" });
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "allowance", message: expect.stringContaining("StoryStar is very busy today") });
    expect(vision.state.calls).toEqual([]);
    expect(await db.familyPhotoCrop.count()).toBe(0);
  });

  it("an admin is never held to the hour, the day's cap, the free budget or the free allowance", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, PHOTO_CHECKS_PER_HOUR: "1", DAILY_COST_CAP_USD: "0", FREE_DAILY_BUDGET_USD: "0", PAY_FIRST: "true", FREE_ACCOUNT_USD: "0" });
    const admin = await makeUser(ADMIN);
    const runId = await startRun(admin.id);
    for (let i = 0; i < 3; i++) expect(await checkFamilyCrop(admin.id, runId, "child", await jpeg())).toMatchObject({ ok: true, plan: { checksLeft: null, drawingsCovered: null } });
    expect(vision.state.calls).toHaveLength(3);
    expect(await db.rateEvent.count({ where: { key: admin.id } })).toBe(0);
  });

  it("a run holding as many crops as one sort may check is full", async () => {
    const runId = await startRun();
    await db.familyPhotoCrop.createMany({
      data: Array.from({ length: FAMILY_CROPS_MAX }, () => {
        const id = newPhotoId();
        return { id, runId, storageKey: keys.familyCrop(userId, runId, id), subject: "person", width: 512, height: 512 };
      }),
    });
    expect(FAMILY_CROPS_MAX).toBe(72);
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "full", plan: null });
    expect(vision.state.calls).toEqual([]);
  });
});

describe("the plan", () => {
  it("has no check limit for admins or the mock checker", async () => {
    const admin = await makeUser(ADMIN);
    expect(await familyPhotoPlan(admin.id)).toEqual({ checksLeft: null, nextCheckAt: null, drawingsCovered: null });
    resetProviders({ vision: new MockVisionProvider() });
    expect((await familyPhotoPlan(userId)).checksLeft).toBeNull();
  });

  it("a non-admin has the hour's checks less those used", async () => {
    for (let i = 0; i < 3; i++) await db.rateEvent.create({ data: { kind: "photo.check", key: userId } });
    expect(await familyPhotoPlan(userId)).toMatchObject({ checksLeft: 17, nextCheckAt: null });
  });

  it("counts the free drawings left, for a parent who has not bought anything", async () => {
    expect(drawingsCoveredFor(0.5, 0, 0.12, 0.12)).toBe(4);
    expect(drawingsCoveredFor(0.1, 0, 0.12, 0.12)).toBe(0);
    expect(drawingsCoveredFor(5, 4.9, 0.12, 0.12)).toBe(0);
    expect(drawingsCoveredFor(1, 0, 0.12, 0)).toBe(24);
    // At real prices the $2 of a new account is 16 drawings, and $0.10 is none: a drawing starts with $0.12 left.
    setEnv({ ADMIN_EMAILS: ADMIN, PAY_FIRST: "true", IMAGE_PROVIDER: "gemini" });
    expect((await familyPhotoPlan(userId)).drawingsCovered).toBe(16);
    setEnv({ FREE_ACCOUNT_USD: "0.1" });
    expect((await familyPhotoPlan(userId)).drawingsCovered).toBe(0);
    expect((await familyPhotoPlan((await makeUser(ADMIN)).id)).drawingsCovered).toBeNull();
  });
});

describe("the draft", () => {
  /** Every field at its longest, in `ch`, with picks, baby faces, saved entries and rounds. */
  function bigDraft(ch: string, withPicks: boolean, notes: boolean): FamilyDraft {
    const hex = "ab".repeat(32);
    const long = (n: number) => ch.repeat(n);
    const cards = Array.from({ length: 24 }, (_, i): FamilyDraft["cards"][number] => ({
      key: `c${i + 1}`,
      kind: "person",
      name: long(40),
      who: "baby",
      age: null,
      relationship: long(40),
      pronouns: "she",
      babyLook: { hairAmount: long(40), hairColor: long(40), hairTexture: long(40), eyeColor: long(40), skinTone: long(40), details: long(160) },
      picks: withPicks ? Array.from({ length: 3 }, () => ({ photoKey: hex, box: { x: 1234.5, y: 2345.25, w: 300.75, h: 400.125 }, cropId: newPhotoId() })) : [],
      babyFaces: withPicks ? Array.from({ length: 3 }, () => ({ photoKey: hex, box: { x: 1234.5, y: 2345.25, w: 300.75, h: 400.125 } })) : [],
      savedId: `p${String(i).padStart(24, "0")}`,
    }));
    const saved = notes ? cards.map((c, i) => ({ key: c.key, id: `p${String(i).padStart(24, "0")}`, name: "x", kind: "child" as const, photo: "added" as const, note: "n".repeat(300) })) : [];
    const rounds = Array.from({ length: 8 }, (_, i) => ({ roundKey: `r${String(i).padStart(16, "0")}`, slots: ["c1", "c2"] }));
    return { v: 1, next: 25, cards, saved, rounds, stats };
  }

  it("refuses a draft of the wrong shape", async () => {
    const runId = await startRun();
    expect(await saveFamilyDraft(userId, runId, { v: 2 })).toEqual({ ok: false, message: BAD_INPUT, gone: false });
    expect(await saveFamilyDraft(userId, runId, { ...draftOf([draftCard("c1", "Mia"), draftCard("c1", "Leo")]) })).toEqual({ ok: false, message: BAD_INPUT, gone: false });
  });

  it("refuses a draft over 32 KB", async () => {
    const runId = await startRun();
    const d = bigDraft("x", true, true);
    expect(FamilyDraftSchema.safeParse(d).success).toBe(true);
    expect(jsonBytes(d)).toBeGreaterThan(FAMILY_DRAFT_MAX_BYTES);
    expect(await saveFamilyDraft(userId, runId, d)).toEqual({ ok: false, message: BAD_INPUT, gone: false });
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).draft).toBeNull();
  });

  it("measures the limit in UTF-8 bytes, not characters", async () => {
    const runId = await startRun();
    const d = bigDraft("字", false, false);
    expect(FamilyDraftSchema.safeParse(d).success).toBe(true);
    expect(JSON.stringify(d).length).toBeLessThan(FAMILY_DRAFT_MAX_BYTES);
    expect(jsonBytes(d)).toBeGreaterThan(FAMILY_DRAFT_MAX_BYTES);
    expect(await saveFamilyDraft(userId, runId, d)).toEqual({ ok: false, message: BAD_INPUT, gone: false });
  });

  it("is gone for someone else's, a made, an ended or an expired run", async () => {
    const other = await makeUser("other@example.com");
    const d = draftOf([draftCard("c1", "Mia")]);
    for (const run of [await makeRun({ uid: other.id }), await makeRun({ status: "made" }), await makeRun({ status: "ended" }), await makeRun({ expiresAt: new Date(Date.now() - 1000) })]) {
      expect(await saveFamilyDraft(userId, run.id, d)).toEqual({ ok: false, message: RUN_GONE, gone: true });
      expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: run.id } })).draft).toBeNull();
    }
  });

  it("is kept with its counts copied to the run", async () => {
    const runId = await startRun();
    const d = draftOf([draftCard("c1", "Mia")]);
    expect(await saveFamilyDraft(userId, runId, d)).toEqual({ ok: true });
    const run = await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.draft).toEqual(d);
    expect(run).toMatchObject(stats);
  });
});

describe("what the page offers when it opens", () => {
  const withNames = draftOf([draftCard("c1", "Mia"), draftCard("c2", "Leo"), draftCard("c3", " Mia ")]);

  it("offers nothing to pick up when there is nothing to pick up", async () => {
    expect(await openRunForPage(userId)).toEqual({ resume: null, madeIds: [] });
    expect(await openRunForPage("nobody-like-this-0000000")).toEqual({ resume: null, madeIds: [] });
    const cases: Array<[string, () => Promise<unknown>]> = [
      ["no draft", () => makeRun()],
      ["expired", () => makeRun({ draft: withNames, expiresAt: new Date(Date.now() - 1000) })],
      ["ended", () => makeRun({ draft: withNames, status: "ended" })],
      ["stale", () => makeRun({ draft: withNames, version: "family-photos-0" })],
      ["no cards", () => makeRun({ draft: draftOf([]) })],
    ];
    for (const [name, setup] of cases) {
      await db.familyPhotoRun.deleteMany();
      await setup();
      expect(await openRunForPage(userId), name).toEqual({ resume: null, madeIds: [] });
    }
    // The newest open run has no draft yet, even though an older one has.
    await db.familyPhotoRun.deleteMany();
    await makeRun({ draft: withNames, updatedAt: new Date(Date.now() - 60_000) });
    await makeRun({ updatedAt: new Date() });
    expect((await openRunForPage(userId)).resume).toBeNull();
  });

  it("offers the newest open run with a draft, with its names in card order", async () => {
    const run = await makeRun({ draft: withNames });
    expect(await openRunForPage(userId)).toEqual({ resume: { runId: run.id, names: ["Mia", "Leo"] }, madeIds: [] });
  });

  it("points to the characters just made, for half an hour", async () => {
    const recent = await makeRun({ status: "made", updatedAt: new Date(Date.now() - 10 * 60_000) });
    const at = Date.now() - 5 * 60_000;
    const second = await db.childProfile.create({ data: { userId, firstName: "Leo", age: 4, pronouns: "he", favorites: {}, friends: [], familyRunId: recent.id, familySlot: "c2", createdAt: new Date(at + 1000) } });
    const first = await db.childProfile.create({ data: { userId, firstName: "Mia", age: 6, pronouns: "she", favorites: {}, friends: [], familyRunId: recent.id, familySlot: "c1", createdAt: new Date(at) } });
    expect(await openRunForPage(userId)).toEqual({ resume: null, madeIds: [first.id, second.id] });
    await db.familyPhotoRun.update({ where: { id: recent.id }, data: { updatedAt: new Date(Date.now() - 31 * 60_000) } });
    expect(await openRunForPage(userId)).toEqual({ resume: null, madeIds: [] });
  });

  it("a sort to pick up comes first, even right after a Make", async () => {
    const made = await makeRun({ status: "made", updatedAt: new Date(Date.now() - 60_000) });
    await db.childProfile.create({ data: { userId, firstName: "Mia", age: 6, pronouns: "she", favorites: {}, friends: [], familyRunId: made.id, familySlot: "c1" } });
    const open = await makeRun({ draft: withNames });
    expect(await openRunForPage(userId)).toEqual({ resume: { runId: open.id, names: ["Mia", "Leo"] }, madeIds: [] });
  });
});

describe("picking up", () => {
  it("gives a short-lived link to each checked photo", async () => {
    const runId = await startRun();
    const [a, b] = [await crop(runId), await crop(runId)];
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia", [a, b])]));
    const r = await resumeFamilyRun(userId, runId);
    if (!r.ok) throw new Error(r.message);
    expect(r.draft.cards[0].picks.map((p) => p.cropId)).toEqual([a, b]);
    expect(Object.keys(r.urls).sort()).toEqual([a, b].sort());
    expect(r.urls[a]).toContain(`/api/files/${keys.familyCrop(userId, runId, a)}?`);
    expect(r.urls[a]).toBe(await getStorage().signedUrl(keys.familyCrop(userId, runId, a), CROP_URL_SECONDS));
    expect(r.plan).toMatchObject({ checksLeft: expect.any(Number) });
  });

  it("drops a pick whose photo is gone", async () => {
    const runId = await startRun();
    const [a, b] = [await crop(runId), await crop(runId)];
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia", [a, b])]));
    await db.familyPhotoCrop.delete({ where: { id: a } });
    const r = await resumeFamilyRun(userId, runId);
    if (!r.ok) throw new Error(r.message);
    expect(r.draft.cards[0].picks.map((p) => p.cropId)).toEqual([b]);
    expect(Object.keys(r.urls)).toEqual([b]);
  });

  it("after a round of Make, links to the photo on the profile instead", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    const res = await make(runId, [girl("c1", [a])], false);
    if (!res.ok) throw new Error(res.message);
    const photo = await db.childPhoto.findUniqueOrThrow({ where: { id: a } });
    expect(await getStorage().exists(keys.familyCrop(userId, runId, a))).toBe(false);
    await saveFamilyDraft(userId, runId, draftOf([{ ...draftCard("c1", "Mia", [a]), savedId: res.saved[0].id }]));
    const r = await resumeFamilyRun(userId, runId);
    if (!r.ok) throw new Error(r.message);
    expect(r.urls[a]).toContain(`/api/files/${photo.storageKey}?`);
    expect(await familyCropUrls(userId, runId, [a])).toEqual({ [a]: r.urls[a] });
    // With both the crop and the photo gone, the pick is dropped.
    await db.childPhoto.delete({ where: { id: a } });
    await db.familyPhotoCrop.delete({ where: { id: a } });
    const again = await resumeFamilyRun(userId, runId);
    if (!again.ok) throw new Error(again.message);
    expect(again.draft.cards[0].picks).toEqual([]);
    expect(again.urls).toEqual({});
  });

  it("an ended run can't be picked up", async () => {
    const run = await makeRun({ draft: draftOf([draftCard("c1", "Mia")]), status: "ended" });
    expect(await resumeFamilyRun(userId, run.id)).toEqual({ ok: false, message: RUN_GONE });
  });

  it("gives fresh links only for well formed ids of this account's open or made run", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    expect(Object.keys(await familyCropUrls(userId, runId, [a, "not-a-crop", "f".repeat(32)]))).toEqual([a]);
    const other = await makeUser("other@example.com");
    expect(await familyCropUrls(other.id, runId, [a])).toEqual({});
    await db.familyPhotoRun.update({ where: { id: runId }, data: { status: "ended" } });
    expect(await familyCropUrls(userId, runId, [a])).toEqual({});
  });
});

describe("dropping a crop", () => {
  it("deletes the photo and its row, and a second drop is harmless", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    await dropFamilyCrop(userId, runId, a);
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await getStorage().exists(keys.familyCrop(userId, runId, a))).toBe(false);
    await dropFamilyCrop(userId, runId, a);
    await dropFamilyCrop(userId, runId, "not-a-crop");
  });

  it("leaves a crop already made into a photo alone", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    await make(runId, [girl("c1", [a])], false);
    await dropFamilyCrop(userId, runId, a);
    expect(await db.familyPhotoCrop.count({ where: { id: a } })).toBe(1);
    const photo = await db.childPhoto.findUniqueOrThrow({ where: { id: a } });
    expect(await getStorage().exists(photo.storageKey)).toBe(true);
  });

  it("does nothing for someone else's run", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    const other = await makeUser("other@example.com");
    await dropFamilyCrop(other.id, runId, a);
    expect(await db.familyPhotoCrop.count()).toBe(1);
    expect(await getStorage().exists(keys.familyCrop(userId, runId, a))).toBe(true);
  });
});

describe("Start over", () => {
  it("deletes the checked photos and the draft and ends the run, which then can't be used", async () => {
    const runId = await startRun();
    const [a, b] = [await crop(runId), await crop(runId, "grownup")];
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia", [a, b])]));
    await deleteFamilyRun(userId, runId);
    const run = await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "ended", draft: null });
    expect(run.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await objectsUnder(keys.familyRun(userId, runId))).toBe(0);

    expect(await make(runId, [girl("c1", [a])])).toEqual({ ok: false, message: RUN_GONE, rows: {} });
    expect(await db.childProfile.count()).toBe(0);
    expect(await checkFamilyCrop(userId, runId, "child", await jpeg())).toMatchObject({ ok: false, reason: "run", message: RUN_GONE });
    expect(await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia")]))).toEqual({ ok: false, message: RUN_GONE, gone: true });
    expect(await resumeFamilyRun(userId, runId)).toEqual({ ok: false, message: RUN_GONE });
  });
});

describe("Make and Start over of one sort", () => {
  /** What the run's status is each time its files are deleted, with what runs after each pass. */
  function watchDeletes(after?: (n: number) => Promise<void>) {
    const storage = getStorage();
    const real = storage.deletePrefix.bind(storage);
    const seen: Array<{ prefix: string; status: string | null }> = [];
    const spy = vi.spyOn(storage, "deletePrefix").mockImplementation(async (prefix: string) => {
      const runId = prefix.split("/").at(-2)!;
      seen.push({ prefix, status: (await db.familyPhotoRun.findUnique({ where: { id: runId } }))?.status ?? null });
      const n = await real(prefix);
      await after?.(seen.length);
      return n;
    });
    return { seen, spy };
  }

  it("the final round closes the sort before it deletes what wasn't used: a check landing meanwhile keeps nothing", async () => {
    const runId = await startRun();
    const used = await crop(runId);
    await crop(runId);
    const late: { r?: Awaited<ReturnType<typeof checkFamilyCrop>> } = {};
    // A check from another tab lands right after the last pass over the run's files.
    const w = watchDeletes(async (n) => {
      if (n === 2) late.r = await checkFamilyCrop(userId, runId, "child", await jpeg());
    });
    const res = await make(runId, [girl("c1", [used])]);
    w.spy.mockRestore();
    if (!res.ok) throw new Error(res.message);
    expect(w.seen.map((x) => x.status)).toEqual(["made", "made"]);
    expect(late.r).toMatchObject({ ok: false, reason: "run", message: RUN_GONE });
    expect(await db.familyPhotoCrop.count({ where: { runId } })).toBe(0);
    expect(await objectsUnder(keys.familyRun(userId, runId))).toBe(0);
  });

  it("a final round whose clean-up fails keeps the crop rows, and the clean-up deletes the files 2 hours later", async () => {
    const runId = await startRun();
    const used = await crop(runId);
    const unused = await crop(runId);
    const spy = vi.spyOn(getStorage(), "deletePrefix").mockRejectedValue(new Error("storage is down"));
    const res = await make(runId, [girl("c1", [used])]);
    spy.mockRestore();
    if (!res.ok) throw new Error(res.message);
    expect(res.saved[0].photo).toBe("drawing");
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("made");
    // The crop rows stay (the used one's too): they say the files still have to go.
    expect(await db.familyPhotoCrop.count({ where: { runId } })).toBe(2);
    expect(await getStorage().exists(keys.familyCrop(userId, runId, unused))).toBe(true);

    // Not idle for 2 hours yet: left alone.
    await pruneFamilyPhotoRuns(new Date());
    expect(await getStorage().exists(keys.familyCrop(userId, runId, unused))).toBe(true);
    await pruneFamilyPhotoRuns(new Date(Date.now() + 3 * HOUR));
    expect(await getStorage().exists(keys.familyCrop(userId, runId, unused))).toBe(false);
    expect(await db.familyPhotoCrop.count({ where: { runId } })).toBe(0);
    // The run (its counts) and the photo made from the used crop stay.
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("made");
    expect(await db.childPhoto.count({ where: { id: used } })).toBe(1);
  });

  it("Start over during a round's word checks: nobody is saved under the ended sort, and it stays ended", async () => {
    const runId = await startRun();
    moderation.during = async () => {
      moderation.during = null;
      await deleteFamilyRun(userId, runId);
    };
    const res = await make(runId, [mom("c1", [], { firstName: "Sam", relationship: "Big brother", pronouns: "he" }), baby("c2")]);
    expect(moderation.texts[0]).toBe("Big brother");
    expect(res).toEqual({ ok: false, message: RUN_GONE, rows: {} });
    expect(await db.childProfile.count()).toBe(0);
    expect(await db.characterSheet.count()).toBe(0);
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "ended", peopleMade: 0 });
  });

  it("Start over while the final round moves its photos waits for it, deletes nothing and gives the characters it made", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    const storage = getStorage();
    const realGet = storage.get.bind(storage);
    let startOver: Promise<{ madeIds: string[] }> | null = null;
    vi.spyOn(storage, "get").mockImplementation(async (key: string) => {
      startOver ??= deleteFamilyRun(userId, runId);
      return realGet(key);
    });
    const res = await make(runId, [girl("c1", [a])]);
    if (!res.ok) throw new Error(res.message);
    expect(startOver).not.toBeNull();
    expect(await startOver).toEqual({ madeIds: [res.saved[0].id] });
    expect(res.saved[0].photo).toBe("drawing");
    expect(await db.childPhoto.count({ where: { childId: res.saved[0].id } })).toBe(1);
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("made");
    // Start over of a made sort, later: the same answer.
    expect(await deleteFamilyRun(userId, runId)).toEqual({ madeIds: [res.saved[0].id] });
  });

  it("Start over while an earlier round moves its photos ends the sort once that round is done; the next round is told", async () => {
    const runId = await startRun();
    const [a, b] = [await crop(runId), await crop(runId)];
    const storage = getStorage();
    const realGet = storage.get.bind(storage);
    let startOver: Promise<{ madeIds: string[] }> | null = null;
    const spy = vi.spyOn(storage, "get").mockImplementation(async (key: string) => {
      startOver ??= deleteFamilyRun(userId, runId);
      return realGet(key);
    });
    const first = await make(runId, [girl("c1", [a])], false);
    spy.mockRestore();
    if (!first.ok) throw new Error(first.message);
    expect(await startOver).toEqual({ madeIds: [] });
    // The round finished first: Mia has her photo.
    expect(first.saved[0].photo).toBe("drawing");
    expect(await db.childPhoto.count({ where: { id: a } })).toBe(1);
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("ended");
    expect(await getStorage().exists(keys.familyCrop(userId, runId, b))).toBe(false);
    expect(await make(runId, [mom("c2", [b])])).toEqual({ ok: false, message: RUN_GONE, rows: {} });
    expect(await db.childProfile.count()).toBe(1);
  });

  it("Pick up after the final round closed the sort gives the characters it made", async () => {
    const runId = await startRun();
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Ada")]));
    const res = await make(runId, [mom("c1", [])]);
    if (!res.ok) throw new Error(res.message);
    expect(await resumeFamilyRun(userId, runId)).toEqual({ ok: false, message: RUN_GONE, madeIds: [res.saved[0].id] });
    // An ended sort made nobody: no list.
    const ended = await startRun();
    await deleteFamilyRun(userId, ended);
    expect(await resumeFamilyRun(userId, ended)).toEqual({ ok: false, message: RUN_GONE });
  });

  it("Pick up marks the cards an earlier round made as saved, even when the draft doesn't say so yet", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia", [a]), draftCard("c2", "Ada")]));
    const first = await make(runId, [girl("c1", [a])], false);
    if (!first.ok) throw new Error(first.message);
    const res = await resumeFamilyRun(userId, runId);
    if (!res.ok) throw new Error(res.message);
    expect(res.draft.cards.map((c) => [c.key, c.savedId ?? null])).toEqual([
      ["c1", first.saved[0].id],
      ["c2", null],
    ]);
    expect(res.draft.saved).toEqual([{ key: "c1", id: first.saved[0].id, name: "Mia", kind: "child", photo: "drawing" }]);
    expect(FamilyDraftSchema.safeParse(res.draft).success).toBe(true);
  });

  it("reports a card an earlier round made as it was made, whatever a later round sends for it", async () => {
    const runId = await startRun();
    const first = await make(runId, [girl("c1", [await crop(runId)])], false);
    if (!first.ok) throw new Error(first.message);
    const again = await make(runId, [girl("c1", [], { firstName: "Mira" }), mom("c2", [])]);
    if (!again.ok) throw new Error(again.message);
    expect(again.saved.map((s) => [s.key, s.id, s.name, s.kind])).toEqual([
      ["c1", first.saved[0].id, "Mia", "child"],
      ["c2", again.saved[1].id, "Ada", "grownup"],
    ]);
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: first.saved[0].id } })).firstName).toBe("Mia");
  });

  it("a Make that holds someone back for the hourly limit: its round leaves the sort open, and a later final round makes them and closes it", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, PHOTO_CHECKS_PER_HOUR: "2" });
    const runId = await startRun();
    const a = await crop(runId);
    // Another check this hour: Leo's photo is held back, with the time the server gives.
    await db.rateEvent.create({ data: { kind: "photo.check", key: userId, createdAt: new Date(Date.now() - 50 * 60_000) } });
    const held = await checkFamilyCrop(userId, runId, "child", await jpeg());
    expect(held).toMatchObject({ ok: false, reason: "hourly", plan: { checksLeft: 0 } });
    expect(Date.parse((!held.ok && held.plan?.nextCheckAt) || "")).toBeGreaterThan(Date.now());

    // Mia is made in a round that isn't final: the sort, its draft and Leo's card stay.
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia", [a]), draftCard("c2", "Leo")]));
    const first = await make(runId, [girl("c1", [a])], false);
    if (!first.ok) throw new Error(first.message);
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "open", peopleMade: 1 });
    const draft = { ...draftOf([{ ...draftCard("c1", "Mia", [a]), savedId: first.saved[0].id }, draftCard("c2", "Leo")]), saved: first.saved };
    expect(await saveFamilyDraft(userId, runId, draft)).toEqual({ ok: true });
    const picked = await resumeFamilyRun(userId, runId);
    if (!picked.ok) throw new Error(picked.message);
    expect(picked.draft.cards.map((c) => [c.key, c.savedId ?? null])).toEqual([
      ["c1", first.saved[0].id],
      ["c2", null],
    ]);
    expect(await openRunForPage(userId)).toEqual({ resume: { runId, names: ["Mia", "Leo"] }, madeIds: [] });

    // Once the hour has passed, Leo's photo is checked in the same sort, and the final round makes Leo and closes it.
    await db.rateEvent.updateMany({ where: { kind: "photo.check", key: userId }, data: { createdAt: new Date(Date.now() - HOUR - 1000) } });
    const b = await crop(runId);
    const last = await make(runId, [girl("c2", [b], { firstName: "Leo", pronouns: "he" })], true);
    if (!last.ok) throw new Error(last.message);
    expect(last.saved.map((s) => [s.key, s.name, s.photo])).toEqual([["c2", "Leo", "drawing"]]);
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "made", draft: null, peopleMade: 2 });
    expect(await db.familyPhotoCrop.count({ where: { runId } })).toBe(0);
    expect(await openRunForPage(userId)).toEqual({ resume: null, madeIds: [first.saved[0].id, last.saved[0].id] });
  });

  it("the one held back left out after a Make that kept the sort open: the sort closes with who it made, and isn't offered to pick up", async () => {
    const runId = await startRun();
    const a = await crop(runId);
    const first = await make(runId, [girl("c1", [a])], false);
    if (!first.ok) throw new Error(first.message);
    // Leo was left out: the draft holds only Mia, already made.
    await saveFamilyDraft(userId, runId, { ...draftOf([{ ...draftCard("c1", "Mia", [a]), savedId: first.saved[0].id }]), saved: first.saved });
    const extra = await crop(runId);

    expect(await closeFamilyRun(userId, runId)).toEqual({ madeIds: [first.saved[0].id] });
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "made", draft: null, peopleMade: 1 });
    // Its unused photo went, as after a final round; Mia's photo stays hers.
    expect(await db.familyPhotoCrop.count({ where: { id: extra } })).toBe(0);
    expect(await db.childPhoto.count({ where: { childId: first.saved[0].id } })).toBe(1);
    // The next visit says who was made, and Start over or Pick up of it give them too.
    expect(await openRunForPage(userId)).toEqual({ resume: null, madeIds: [first.saved[0].id] });
    expect(await deleteFamilyRun(userId, runId)).toEqual({ madeIds: [first.saved[0].id] });
    expect(await resumeFamilyRun(userId, runId)).toEqual({ ok: false, message: RUN_GONE, madeIds: [first.saved[0].id] });
    // Again: the same answer, and nothing changes.
    expect(await closeFamilyRun(userId, runId)).toEqual({ madeIds: [first.saved[0].id] });
  });

  it("closing never touches a sort that made nobody, one Start over ended, or another account's", async () => {
    const empty = await startRun();
    expect(await closeFamilyRun(userId, empty)).toEqual({ madeIds: [] });
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: empty } })).status).toBe("open");

    const ended = await startRun();
    const a = await crop(ended);
    const res = await make(ended, [girl("c1", [a])], false);
    if (!res.ok) throw new Error(res.message);
    await deleteFamilyRun(userId, ended);
    expect(await closeFamilyRun(userId, ended)).toEqual({ madeIds: [] });
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: ended } })).status).toBe("ended");

    const other = await makeUser("other@example.com");
    const theirs = await startRun(other.id);
    const b = await crop(theirs, "child", other.id);
    const made = await makeFamilyFromPhotos(other.id, theirs, { roundKey: roundKey(), final: false, people: [girl("c1", [b])] });
    if (!made.ok) throw new Error(made.message);
    expect(await closeFamilyRun(userId, theirs)).toEqual({ madeIds: [] });
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: theirs } })).status).toBe("open");
  });
});

describe("Make: checks before anything is saved", () => {
  it("one wrong row saves nothing and says what to fix in that row", async () => {
    const runId = await startRun();
    const res = await make(runId, [girl("c1", [await crop(runId)], { firstName: "" }), mom("c2", [])]);
    expect(res).toMatchObject({ ok: false, message: FIX_FIELDS });
    if (res.ok) return;
    expect(res.rows.c1.errors.firstName).toBe("Add their name.");
    expect(Object.keys(res.rows)).toEqual(["c1"]);
    expect(await db.childProfile.count()).toBe(0);
  });

  it("refuses crops that can't be used, and saves nothing", async () => {
    const runId = await startRun();
    const otherRun = await startRun();
    const person = await crop(runId, "child");
    const pet = await crop(runId, "pet");
    const elsewhere = await crop(otherRun, "child");
    const cases: Array<[string, MakePerson[], string]> = [
      ["from another run", [girl("c1", [elsewhere])], "c1"],
      ["for a newborn", [baby("c1", { cropIds: [person] })], "c1"],
      ["a dog's on a person", [girl("c1", [pet])], "c1"],
      ["a person's on a dog", [dog("c1", [person])], "c1"],
      ["unknown", [girl("c1", ["e".repeat(32)])], "c1"],
    ];
    for (const [name, people, slot] of cases) {
      expect(await make(runId, people), name).toEqual({ ok: false, message: FIX_FIELDS, rows: { [slot]: { errors: {}, message: CROP_UNUSABLE } } });
    }
    const twice = await make(runId, [girl("c1", [person]), mom("c2", [person])]);
    expect(twice).toMatchObject({ ok: false, message: FIX_FIELDS, rows: { c2: { errors: {}, message: CROP_UNUSABLE } } });
    expect(await db.childProfile.count()).toBe(0);
    expect(await db.childPhoto.count()).toBe(0);
  });

  it("refuses more than 6 people or more than 3 photos for one", async () => {
    const runId = await startRun();
    const seven = Array.from({ length: 7 }, (_, i) => mom(`c${i + 1}`, []));
    expect(await make(runId, seven)).toEqual({ ok: false, message: TOO_MANY_PEOPLE, rows: {} });
    expect(TOO_MANY_PEOPLE).toBe("Add up to 6 family members at a time.");
    const four = Array.from({ length: 4 }, () => newPhotoId());
    expect(await make(runId, [girl("c1", four)])).toEqual({ ok: false, message: FIX_FIELDS, rows: { c1: { errors: {}, message: TOO_MANY_PHOTOS } } });
    expect(TOO_MANY_PHOTOS).toBe("Up to 3 photos for each person.");
    expect(await make(runId, { nope: true } as unknown as MakePerson[])).toEqual({ ok: false, message: BAD_INPUT, rows: {} });
    expect(await db.childProfile.count()).toBe(0);
  });

  it("refuses a run with an old permission version, or an ended one", async () => {
    const stale = await makeRun({ version: "family-photos-0" });
    expect(await make(stale.id, [mom("c1", [])])).toEqual({ ok: false, message: CONSENT_STALE, rows: {} });
    const ended = await makeRun({ status: "ended" });
    expect(await make(ended.id, [mom("c1", [])])).toEqual({ ok: false, message: RUN_GONE, rows: {} });
    expect(await db.childProfile.count()).toBe(0);
  });
});

describe("Make: what it saves", () => {
  async function family() {
    const runId = await startRun();
    const crops = { mia: [await crop(runId, "child"), await crop(runId, "child")], ada: [await crop(runId, "grownup")], rex: [await crop(runId, "pet")] };
    const people = [girl("c1", crops.mia), mom("c2", crops.ada), dog("c3", crops.rex), baby("c4"), mom("c5", [], { firstName: "Ben", relationship: "Dad", pronouns: "he" })];
    return { runId, crops, people };
  }

  it("ties each profile to the permission, the run and its card, with the permission time where photos were given", async () => {
    const { runId, people } = await family();
    const run = await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } });
    const res = await make(runId, people);
    if (!res.ok) throw new Error(res.message);
    expect(res.saved.map((s) => [s.key, s.name, s.kind, s.photo, !!s.newborn])).toEqual([
      ["c1", "Mia", "child", "drawing", false],
      ["c2", "Ada", "grownup", "drawing", false],
      ["c3", "Rex", "pet", "drawing", false],
      ["c4", "Bea", "child", "drawing", true],
      ["c5", "Ben", "grownup", "none", false],
    ]);
    for (const s of res.saved) {
      const p = await db.childProfile.findUniqueOrThrow({ where: { id: s.id } });
      expect(p).toMatchObject({ consentRecordId: run.consentId, familyRunId: runId, familySlot: s.key });
      expect(!!p.guardianConsentAt, s.key).toBe(s.key === "c1" || s.key === "c2");
    }
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ peopleMade: 5 });
  });

  it("makes each crop the profile's photo under the crop's own id, and removes the staged copy", async () => {
    const { runId, crops, people } = await family();
    const res = await make(runId, people, false);
    if (!res.ok) throw new Error(res.message);
    const byKey = new Map(res.saved.map((s) => [s.key, s.id]));
    for (const [slot, ids] of [["c1", crops.mia], ["c2", crops.ada], ["c3", crops.rex]] as const) {
      const childId = byKey.get(slot)!;
      const photos = await db.childPhoto.findMany({ where: { childId }, orderBy: { createdAt: "asc" } });
      expect(photos.map((p) => p.id).sort()).toEqual([...ids].sort());
      for (const id of ids) {
        const p = photos.find((x) => x.id === id)!;
        expect(p.storageKey).toBe(keys.photo(userId, childId, id));
        expect(await getStorage().exists(p.storageKey)).toBe(true);
        expect(await getStorage().exists(keys.familyCrop(userId, runId, id))).toBe(false);
      }
    }
    expect(await db.childPhoto.count({ where: { storageKey: "pending" } })).toBe(0);
    const bea = await db.childProfile.findUniqueOrThrow({ where: { id: byKey.get("c4")! } });
    expect(bea).toMatchObject({ newborn: true, age: 0, babyLook: expect.objectContaining({ hairAmount: "fuzz" }) });
    expect(await db.childPhoto.count({ where: { childId: bea.id } })).toBe(0);
  });

  it("keeps every photo before any drawing starts, and checks no photo itself", async () => {
    const { runId, people } = await family();
    const cropTimes = (await db.familyPhotoCrop.findMany({ select: { createdAt: true } })).map((c) => c.createdAt.getTime());
    const checks = vision.state.calls.length;
    const res = await make(runId, people);
    if (!res.ok) throw new Error(res.message);
    expect(vision.state.calls).toHaveLength(checks);
    const photos = (await db.childPhoto.findMany({ select: { createdAt: true } })).map((p) => p.createdAt.getTime());
    const sheets = (await db.characterSheet.findMany({ select: { createdAt: true } })).map((s) => s.createdAt.getTime());
    expect(sheets).toHaveLength(4);
    expect(Math.max(...photos)).toBeLessThanOrEqual(Math.min(...sheets));
    expect(Math.max(...cropTimes)).toBeLessThan(Math.min(...sheets));
  });

  it("the same round again makes nobody twice, even sent twice at the same moment", async () => {
    const { runId, people } = await family();
    const key = roundKey();
    const first = await make(runId, people, false, key);
    const again = await make(runId, people, false, key);
    if (!first.ok || !again.ok) throw new Error("make");
    expect(again.saved.map((s) => s.id)).toEqual(first.saved.map((s) => s.id));
    expect(again.saved.map((s) => s.photo)).toEqual(first.saved.map((s) => s.photo));
    expect(await db.childProfile.count()).toBe(5);
    expect(await db.childPhoto.count()).toBe(4);
    expect(await db.characterSheet.count()).toBe(4);

    const next = await startRun();
    const two = [girl("c1", [await crop(next)]), mom("c2", [await crop(next, "grownup")])];
    const [a, b] = await Promise.all([make(next, two, true, "rparallel0000000a"), make(next, two, true, "rparallel0000000a")]);
    if (!a.ok || !b.ok) throw new Error(JSON.stringify([a, b]));
    expect(b.saved.map((s) => s.id)).toEqual(a.saved.map((s) => s.id));
    for (const s of [...a.saved, ...b.saved]) expect(s.photo).toBe("drawing");
    expect(await db.childProfile.count({ where: { familyRunId: next } })).toBe(2);
    expect(await db.childPhoto.count({ where: { child: { familyRunId: next } } })).toBe(2);
    expect(await db.characterSheet.count({ where: { child: { familyRunId: next } } })).toBe(2);
  });

  it("two rounds at once naming one photo for different people: one keeps it, the other is told", async () => {
    const runId = await startRun();
    const shared = await crop(runId);
    const [a, b] = await Promise.all([make(runId, [girl("c1", [shared])], false), make(runId, [girl("c2", [shared], { firstName: "Leo", pronouns: "he" })], false)]);
    if (!a.ok || !b.ok) throw new Error(JSON.stringify([a, b]));
    const outcomes = [a.saved[0], b.saved[0]];
    expect(outcomes.map((s) => s.photo).sort()).toEqual(["drawing", "fix"]);
    const loser = outcomes.find((s) => s.photo === "fix")!;
    expect(loser.note).toBe(PHOTOS_NOT_KEPT);
    expect(await db.childPhoto.count()).toBe(1);
    expect(await objectsUnder(keys.childPrefix(userId, loser.id))).toBe(0);
  });

  it("when today's free budget runs out partway, the later people keep their photo and say why", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, IMAGE_PROVIDER: "gemini", FREE_DAILY_BUDGET_USD: "0.2" });
    const runId = await startRun();
    const people = [dog("c1", [await crop(runId, "pet")]), mom("c2", [await crop(runId, "grownup")]), girl("c3", [await crop(runId)])];
    const res = await make(runId, people);
    if (!res.ok) throw new Error(res.message);
    expect(res.saved.map((s) => s.photo)).toEqual(["drawing", "added", "added"]);
    expect(res.saved[1].note).toMatch(/busy today/);
    for (const s of res.saved) expect(await db.childPhoto.count({ where: { childId: s.id } })).toBe(1);
  });

  it("the final round deletes what wasn't used and closes the run; an earlier round leaves them", async () => {
    const runId = await startRun();
    const used = await crop(runId);
    const unused = await crop(runId);
    await saveFamilyDraft(userId, runId, draftOf([draftCard("c1", "Mia", [used])]));
    const first = await make(runId, [girl("c1", [used])], false);
    if (!first.ok) throw new Error(first.message);
    expect(await db.familyPhotoCrop.count({ where: { runId } })).toBe(2);
    expect(await getStorage().exists(keys.familyCrop(userId, runId, unused))).toBe(true);
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("open");

    const last = await make(runId, [mom("c2", [])], true);
    if (!last.ok) throw new Error(last.message);
    expect(await db.familyPhotoCrop.count({ where: { runId } })).toBe(0);
    expect(await objectsUnder(keys.familyRun(userId, runId))).toBe(0);
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "made", draft: null });
    // The photo made from the used crop stays.
    expect(await db.childPhoto.count({ where: { id: used } })).toBe(1);
    // The final round again (a retry after the run was closed): the same outcomes, nothing new.
    const again = await make(runId, [mom("c2", [])], true);
    expect(again).toEqual(last);
    expect(await db.childProfile.count()).toBe(2);
  });

  it("waits a second for a money decision already running, then starts the drawing", async () => {
    const runId = await startRun();
    const people = [girl("c1", [await crop(runId)])];
    await db.user.update({ where: { id: userId }, data: { moneyLockUntil: new Date(Date.now() + 500) } });
    const res = await make(runId, people);
    if (!res.ok) throw new Error(res.message);
    expect(res.saved[0].photo).toBe("drawing");
    expect(await db.characterSheet.count()).toBe(1);
  });

  it("never starts a second drawing for someone already being drawn", async () => {
    const runId = await startRun();
    const people = [girl("c1", [await crop(runId)])];
    await make(runId, people, false);
    await make(runId, people, false);
    expect(await db.characterSheet.count()).toBe(1);
  });

  it("checks only typed words: the chips' own words are never sent", async () => {
    const runId = await startRun();
    await make(runId, [mom("c1", []), dog("c2", [await crop(runId, "pet")])], false);
    expect(moderation.texts).toEqual([]);
    await make(runId, [mom("c3", [], { firstName: "Sam", relationship: "Big brother", pronouns: "he" })]);
    expect(moderation.texts).toEqual(["Big brother"]);
  });

  it("a word check that can't run while another check of this account runs saves nothing and says so on that row", async () => {
    const paid = new RecordingModeration("fake");
    resetProviders({ vision: vision.v, moderation: paid, image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider() });
    const runId = await startRun();
    let release!: () => void;
    const held = oneAtATime(userId, () => new Promise<void>((r) => (release = r)));
    const res = await make(runId, [mom("c1", [], { firstName: "Sam", relationship: "Big brother", pronouns: "he" })]);
    release();
    await held;
    expect(res).toEqual({ ok: false, message: FIX_FIELDS, rows: { c1: { errors: {}, message: BUSY_MESSAGE } } });
    expect(await db.childProfile.count()).toBe(0);
    expect(paid.texts).toEqual([]);
  });
});

describe("clean-up", () => {
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  async function withCrop(o: Parameters<typeof makeRun>[0]) {
    const run = await makeRun(o);
    const id = newPhotoId();
    const key = keys.familyCrop(userId, run.id, id);
    await getStorage().put(key, Buffer.from("jpg"), "image/jpeg");
    await db.familyPhotoCrop.create({ data: { id, runId: run.id, storageKey: key, subject: "person", width: 512, height: 512 } });
    if (o?.updatedAt) await db.familyPhotoRun.update({ where: { id: run.id }, data: { updatedAt: o.updatedAt } });
    return { run, key };
  }
  const exists = async (id: string) => (await db.familyPhotoRun.count({ where: { id } })) === 1;

  it("removes open runs past their time and idle for 2 hours, and ended runs idle for 2 hours", async () => {
    const stale = await withCrop({ expiresAt: ago(HOUR), updatedAt: ago(3 * HOUR) });
    const busy = await withCrop({ expiresAt: ago(HOUR), updatedAt: ago(HOUR) });
    const fresh = await withCrop({ expiresAt: new Date(now.getTime() + HOUR), updatedAt: ago(3 * HOUR) });
    const ended = await withCrop({ status: "ended", expiresAt: ago(3 * HOUR), updatedAt: ago(3 * HOUR) });
    const justEnded = await withCrop({ status: "ended", expiresAt: ago(HOUR), updatedAt: ago(HOUR) });
    const profile = await db.childProfile.create({ data: { userId, firstName: "Mia", age: 6, pronouns: "she", favorites: {}, friends: [], familyRunId: stale.run.id, familySlot: "c1" } });
    expect(await pruneFamilyPhotoRuns(now)).toEqual({ open: 2, made: 0 });
    expect(await exists(stale.run.id)).toBe(false);
    expect(await getStorage().exists(stale.key)).toBe(false);
    expect(await exists(ended.run.id)).toBe(false);
    expect(await getStorage().exists(ended.key)).toBe(false);
    for (const kept of [busy, fresh, justEnded]) {
      expect(await exists(kept.run.id)).toBe(true);
      expect(await getStorage().exists(kept.key)).toBe(true);
    }
    expect(await db.familyPhotoCrop.count()).toBe(3);
    // A profile made from a removed run stays.
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: profile.id } })).toMatchObject({ familyRunId: null, familySlot: "c1" });
    // Permission records are never removed here.
    expect(await db.consentRecord.count()).toBe(5);
  });

  it("claims a run before it deletes its files, and finishes a claimed run on the next pass", async () => {
    const stale = await withCrop({ expiresAt: ago(HOUR), updatedAt: ago(3 * HOUR) });
    const seen: Array<string | null> = [];
    const spy = vi.spyOn(getStorage(), "deletePrefix").mockImplementation(async () => {
      seen.push((await db.familyPhotoRun.findUnique({ where: { id: stale.run.id } }))?.status ?? null);
      throw new Error("storage is down");
    });
    expect(await pruneFamilyPhotoRuns(now)).toEqual({ open: 0, made: 0 });
    expect(seen).toEqual(["pruning"]);
    spy.mockRestore();
    // Claimed: nothing can use it now (a Make that touched it before the claim would have kept it).
    expect(await make(stale.run.id, [mom("c1", [])])).toEqual({ ok: false, message: RUN_GONE, rows: {} });
    expect(await checkFamilyCrop(userId, stale.run.id, "child", await jpeg())).toMatchObject({ ok: false, reason: "run", message: RUN_GONE });
    expect(await resumeFamilyRun(userId, stale.run.id)).toEqual({ ok: false, message: RUN_GONE });
    // The next pass finishes it, whatever its last update.
    expect(await pruneFamilyPhotoRuns(now)).toEqual({ open: 1, made: 0 });
    expect(await exists(stale.run.id)).toBe(false);
    expect(await getStorage().exists(stale.key)).toBe(false);
  });

  it("removes made runs after 90 days", async () => {
    const old = await makeRun({ status: "made", createdAt: ago(91 * 24 * HOUR) });
    const young = await makeRun({ status: "made", createdAt: ago(89 * 24 * HOUR) });
    expect(await pruneFamilyPhotoRuns(now)).toEqual({ open: 0, made: 1 });
    expect(await exists(old.id)).toBe(false);
    expect(await exists(young.id)).toBe(true);
  });

  it("removes at most 200 runs a pass", async () => {
    const consent = await db.consentRecord.create({ data: { userId, scope: FAMILY_CONSENT_SCOPE, version: FAMILY_CONSENT_VERSION, textHash: consentHash(), wording: FAMILY_CONSENT_WORDS } });
    await db.familyPhotoRun.createMany({ data: Array.from({ length: 201 }, () => ({ userId, consentId: consent.id, status: "ended", expiresAt: ago(3 * HOUR), updatedAt: ago(3 * HOUR) })) });
    expect(await pruneFamilyPhotoRuns(now)).toEqual({ open: 200, made: 0 });
    expect(await db.familyPhotoRun.count()).toBe(1);
  });
});

describe("deleting the account", () => {
  it("leaves no run, crop or permission record behind", async () => {
    const runId = await startRun();
    await crop(runId);
    expect((await deleteAccount(userId)).ok).toBe(true);
    expect(await db.familyPhotoRun.count()).toBe(0);
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await db.consentRecord.count()).toBe(0);
  });
});

describe("the actions", () => {
  it("with nobody signed in, refuse and write nothing", async () => {
    const runId = await startRun();
    session.user = null;
    const a = await crop(runId);
    const fd = new FormData();
    fd.set("runId", runId);
    fd.set("subject", "child");
    fd.set("photo", new File([new Uint8Array(await jpeg())], "a.jpg", { type: "image/jpeg" }));
    const counts = async () => [await db.consentRecord.count(), await db.familyPhotoRun.count(), await db.familyPhotoCrop.count(), await db.childProfile.count(), await db.rateEvent.count()];
    const before = await counts();
    const calls = vision.state.calls.length;
    expect(await startRunAction(FAMILY_CONSENT_VERSION)).toEqual({ ok: false, message: NOT_OPEN });
    expect(await planAction()).toEqual({ checksLeft: 0, nextCheckAt: null, drawingsCovered: null });
    expect(await checkCropAction(fd)).toMatchObject({ ok: false, message: NOT_OPEN });
    expect(await dropCropAction(runId, a)).toEqual({ ok: true });
    expect(await saveDraftAction(runId, draftOf([draftCard("c1", "Mia")]))).toEqual({ ok: false, message: NOT_OPEN, gone: true });
    expect(await resumeRunAction(runId)).toEqual({ ok: false, message: NOT_OPEN });
    expect(await cropUrlsAction(runId, [a])).toEqual({});
    expect(await makeAction(runId, { roundKey: roundKey(), final: true, people: [girl("c1", [a])] })).toEqual({ ok: false, message: NOT_OPEN, rows: {} });
    expect(await deleteRunAction(runId)).toEqual({ ok: true });
    expect(await closeRunAction(runId)).toEqual({ ok: true });
    expect(await counts()).toEqual(before);
    expect(vision.state.calls).toHaveLength(calls);
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "open", draft: null });
  });

  it("a parent who isn't an admin opens a sort, has a photo checked through the limits, picks up the draft and makes the characters", async () => {
    expect(session.user?.email).toBe("parent@example.com");
    const started = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!started.ok) throw new Error(started.message);
    // The day's sorts are counted for a parent (never for an admin).
    expect(await db.rateEvent.count({ where: { kind: "family.run", key: userId } })).toBe(1);
    expect(await planAction()).toEqual({ checksLeft: 20, nextCheckAt: null, drawingsCovered: null });

    const fd = new FormData();
    fd.set("runId", started.runId);
    fd.set("subject", "child");
    fd.set("photo", new File([new Uint8Array(await jpeg())], "a.jpg", { type: "image/jpeg" }));
    const checked = await checkCropAction(fd);
    if (!checked.ok) throw new Error(checked.message);
    // Through the hourly limit, and charged like any photo check.
    expect(checked.plan).toEqual({ checksLeft: 19, nextCheckAt: null, drawingsCovered: null });
    expect(await db.rateEvent.count({ where: { kind: "photo.check", key: userId } })).toBe(1);
    expect((await db.generationJob.findFirstOrThrow({ where: { userId, type: "photo.check" } })).payload).toEqual({ runId: started.runId });
    expect(vision.state.calls).toEqual(["child"]);

    expect(await saveDraftAction(started.runId, draftOf([draftCard("c1", "Mia", [checked.cropId])]))).toEqual({ ok: true });
    const picked = await resumeRunAction(started.runId);
    if (!picked.ok) throw new Error(picked.message);
    expect(picked.draft.cards.map((c) => c.picks.map((p) => p.cropId))).toEqual([[checked.cropId]]);
    expect(Object.keys(await cropUrlsAction(started.runId, [checked.cropId]))).toEqual([checked.cropId]);

    const res = await makeAction(started.runId, { roundKey: roundKey(), final: true, people: [girl("c1", [checked.cropId])] });
    if (!res.ok) throw new Error(res.message);
    expect(res.saved).toMatchObject([{ key: "c1", name: "Mia", kind: "child", photo: "drawing" }]);
    expect(await db.childPhoto.count({ where: { childId: res.saved[0].id } })).toBe(1);
    expect(await db.characterSheet.count({ where: { childId: res.saved[0].id } })).toBe(1);
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: started.runId } })).status).toBe("made");
  });

  it("hold a parent who isn't an admin to the day's sorts and the hour's checks", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN, FAMILY_PHOTOS_RUNS_PER_DAY: "1", PHOTO_CHECKS_PER_HOUR: "1" });
    const started = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!started.ok) throw new Error(started.message);
    expect(await startRunAction(FAMILY_CONSENT_VERSION)).toEqual({ ok: false, message: RUNS_LIMIT });
    const form = async () => {
      const fd = new FormData();
      fd.set("runId", started.runId);
      fd.set("subject", "grownup");
      fd.set("photo", new File([new Uint8Array(await jpeg())], "a.jpg", { type: "image/jpeg" }));
      return fd;
    };
    expect(await checkCropAction(await form())).toMatchObject({ ok: true, plan: { checksLeft: 0, nextCheckAt: expect.any(String) } });
    expect(await checkCropAction(await form())).toMatchObject({ ok: false, reason: "hourly" });
    expect(vision.state.calls).toEqual(["grownup"]);
    expect(await db.familyPhotoRun.count()).toBe(1);
  });

  it("a parent whose free allowance doesn't cover a drawing gets everyone saved with their photos, and is told why the drawing didn't start", async () => {
    // Enough for the photo check (about $0.03), not for a drawing (about $0.12).
    setEnv({ ADMIN_EMAILS: ADMIN, PAY_FIRST: "true", FREE_ACCOUNT_USD: "0.05", IMAGE_PROVIDER: "gemini" });
    const started = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!started.ok) throw new Error(started.message);
    const fd = new FormData();
    fd.set("runId", started.runId);
    fd.set("subject", "grownup");
    fd.set("photo", new File([new Uint8Array(await jpeg())], "a.jpg", { type: "image/jpeg" }));
    const checked = await checkCropAction(fd);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.plan.drawingsCovered).toBe(0);
    const res = await makeAction(started.runId, { roundKey: roundKey(), final: true, people: [mom("c1", [checked.cropId])] });
    if (!res.ok) throw new Error(res.message);
    expect(res.saved).toMatchObject([{ key: "c1", name: "Ada", photo: "added", note: expect.stringContaining("used all the free drawings") }]);
    expect(await db.childPhoto.count({ where: { childId: res.saved[0].id } })).toBe(1);
    expect(await db.characterSheet.count()).toBe(0);
  });

  it("an open sort under the old permission words can't be picked up, checked or made: the page asks to tick the box again", async () => {
    const OLD = "family-photos-1";
    expect(FAMILY_CONSENT_VERSION).toBe("family-photos-2");
    expect(FAMILY_CONSENT_WORDS).toContain("as our privacy policy explains.");
    const old = await makeRun({ version: OLD, draft: draftOf([draftCard("c1", "Mia")]) });
    expect(await openRunForPage(userId)).toEqual({ resume: null, madeIds: [] });
    expect(await resumeRunAction(old.id)).toEqual({ ok: false, message: RUN_GONE });
    const fd = new FormData();
    fd.set("runId", old.id);
    fd.set("subject", "child");
    fd.set("photo", new File([new Uint8Array(await jpeg())], "a.jpg", { type: "image/jpeg" }));
    expect(await checkCropAction(fd)).toEqual({ ok: false, reason: "run", message: CONSENT_STALE, problems: [], plan: null });
    expect(await makeAction(old.id, { roundKey: roundKey(), final: true, people: [mom("c1", [])] })).toEqual({ ok: false, message: CONSENT_STALE, rows: {} });
    // A page still holding the old version is asked to reload; the new box opens a sort under the new words.
    expect(await startRunAction(OLD)).toEqual({ ok: false, message: CONSENT_STALE });
    const fresh = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!fresh.ok) throw new Error(fresh.message);
    const run = await db.familyPhotoRun.findUniqueOrThrow({ where: { id: fresh.runId }, include: { consent: true } });
    expect(run.consent).toMatchObject({ version: "family-photos-2", wording: FAMILY_CONSENT_WORDS, textHash: consentHash(FAMILY_CONSENT_WORDS) });
    expect(vision.state.calls).toEqual([]);
    expect(await db.childProfile.count()).toBe(0);
  });

  it("an admin's Pick up and Start over of a sort the final round closed give the characters it made", async () => {
    const admin = await makeUser(ADMIN);
    session.user = admin;
    const started = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!started.ok) throw new Error(started.message);
    const res = await makeAction(started.runId, { roundKey: roundKey(), final: true, people: [mom("c1", [])] });
    if (!res.ok) throw new Error(res.message);
    expect(await resumeRunAction(started.runId)).toEqual({ ok: false, message: RUN_GONE, madeIds: [res.saved[0].id] });
    expect(await deleteRunAction(started.runId)).toEqual({ ok: true, madeIds: [res.saved[0].id] });
    // An open sort: Start over ends it, with nothing made to show.
    const open = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!open.ok) throw new Error(open.message);
    expect(await deleteRunAction(open.runId)).toEqual({ ok: true });
    expect((await db.familyPhotoRun.findUniqueOrThrow({ where: { id: open.runId } })).status).toBe("ended");
  });

  it("an admin's photo check needs a photo file and a known subject", async () => {
    const admin = await makeUser(ADMIN);
    session.user = admin;
    const started = await startRunAction(FAMILY_CONSENT_VERSION);
    if (!started.ok) throw new Error(started.message);
    const form = (subject: string, photo: FormDataEntryValue) => {
      const fd = new FormData();
      fd.set("runId", started.runId);
      fd.set("subject", subject);
      fd.set("photo", photo);
      return fd;
    };
    expect(await checkCropAction(form("child", "not a file"))).toEqual({ ok: false, reason: "unreadable", message: "We couldn't read that file as a photo. Please try a JPG, PNG or HEIC.", problems: [], plan: null });
    const file = new File([new Uint8Array(await jpeg())], "a.jpg", { type: "image/jpeg" });
    expect(await checkCropAction(form("cat", file))).toEqual({ ok: false, reason: "failed", message: BAD_INPUT, problems: [], plan: null });
    expect(await checkCropAction(form("child", file))).toMatchObject({ ok: true });
    expect(vision.state.calls).toEqual(["child"]);
  });
});
