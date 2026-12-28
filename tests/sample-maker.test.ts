import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import type { User } from "@prisma/client";
import { resetConfigCache } from "@/lib/config";

/** The signed-in person for the actions and pages. */
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import * as actions from "@/app/admin/samples/actions";
import AdminSample from "@/app/admin/samples/[story]/page";
import AdminSamples from "@/app/admin/samples/page";
import AdminSpend from "@/app/admin/spend/page";
import AdminUsers from "@/app/admin/users/page";
import SamplePage, { generateMetadata } from "@/app/examples/[story]/page";
import { GET as picture } from "@/app/samples/[story]/[version]/[file]/route";
import { isAdminEmail } from "@/lib/admin";
import { blockAccount, pendingAccounts } from "@/lib/accounts/approval";
import { backfillSignupEvents } from "@/lib/accounts/signupLog";
import { normalizeEmail, redeemSignInCode, redeemSignInLink, requestSignInLink, userForSession, hashToken } from "@/lib/auth/magicLink";
import { canEmail } from "@/lib/books/notify";
import { changesLeft, mustPayFirst } from "@/lib/books/paid";
import { createAndStartBook } from "@/lib/books/service";
import { createChild } from "@/lib/children/service";
import { siteSpendToday } from "@/lib/cost/siteBudget";
import { heldToDailyLimit } from "@/lib/cost/usage";
import { db } from "@/lib/db";
import { drainQueue } from "@/lib/jobs/runner";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { faceKeyFor, screenKeyFor } from "@/lib/images/screen";
import { getImageProvider, getStoryProvider, resetProviders } from "@/lib/providers/registry";
import { allStories, sampleBook, sampleHref } from "@/lib/samples";
import { isHouseAccount, SAMPLES_EMAIL, samplesUser } from "@/lib/samples/account";
import { makeSample, sampleEstimateUsd, startSampleOver, trySampleAgain } from "@/lib/samples/make";
import { SAMPLE_PEOPLE } from "@/lib/samples/people";
import { publishSample, takeSampleDown } from "@/lib/samples/publish";
import { sampleState } from "@/lib/samples/state";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { freeAllowanceLeft, spendProblem } from "@/lib/spending";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { watchStamp } from "@/lib/watch/stamps";
import { makeUser, resetDb } from "./helpers";

// Most of these make whole books, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const ADMIN = "boss@storystar.test";
/** As the live site runs: books are bought first, the words are read first, and print files are made by themselves. */
const LIVE = { PAY_FIRST: "true", STORY_REVIEW: "true", AUTO_PRINT_FILES: "true", ADMIN_EMAILS: ADMIN };

const STORY = "monster-of-pinecone-pond";
const SOLO = "lumas-glow";

let emails: MockEmailProvider;
const subjects = () => emails.sent.map((m) => `${m.to}: ${m.subject}`);
const quiet = () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
};
const draftOf = (storyId: string) => db.sampleDraft.findUniqueOrThrow({ where: { storyId } });
const bookOf = async (storyId: string) => db.book.findUniqueOrThrow({ where: { id: (await draftOf(storyId)).bookId! }, include: { pages: { orderBy: { index: "asc" } } } });
/** Runs everything, without the waits between steps. */
const finish = async () => {
  do await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(Date.now() - 1000) } });
  while (await drainQueue());
};
const made = async (storyId = SOLO) => {
  expect(await makeSample(storyId)).toEqual({ ok: true });
  await finish();
  expect((await sampleState(storyId)).at).toBe("finished");
  return bookOf(storyId);
};
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const htmlOf = async (el: ReactElement) => {
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
};
const adminPage = async (story: string) => htmlOf(await AdminSample({ params: Promise.resolve({ story }) }));
/** The house rules every page keeps: one primary button, capital first, and no commas or long dashes. */
const houseRules = (html: string) => {
  expect((html.match(/ss-btn--primary/g) ?? []).length).toBeLessThanOrEqual(1);
  for (const [, h] of html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)) expect(h).toMatch(/^[A-Z][^,]*$/);
  expect(html).not.toMatch(/[\u2013\u2014]/);
};

beforeEach(async () => {
  Object.assign(process.env, LIVE);
  resetConfigCache();
  await resetDb();
  await syncBuiltInThemes(true);
  emails = new MockEmailProvider();
  // The mock's outbox is shared, so each test starts it empty.
  (globalThis as { __mockOutbox?: unknown[] }).__mockOutbox!.length = 0;
  resetProviders({ email: emails });
  session.user = await makeUser(ADMIN);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetProviders();
  Object.assign(process.env, { PAY_FIRST: "false", STORY_REVIEW: "false", AUTO_PRINT_FILES: "false" });
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
});

describe("making a sample book", () => {
  it("one press draws the made-up people from words and makes the whole book, with nothing else to do", async () => {
    const drawn = vi.spyOn(getImageProvider(), "generateIllustration");
    const sheets = vi.spyOn(getImageProvider(), "generateCharacterSheet");
    expect(await actions.makeSampleAction(null, form({ story: STORY }))).toEqual({ ok: true, message: "" });
    expect((await sampleState(STORY)).at).toBe("making");
    // The web request itself starts nothing but the job.
    expect(drawn).not.toHaveBeenCalled();
    expect(await db.generationJob.findMany({ select: { type: true } })).toEqual([{ type: "sample.make" }]);

    await finish();
    const { at, draft, book } = await sampleState(STORY);
    expect(at).toBe("finished");
    expect(book).toMatchObject({ status: "ready", style: HOUSE_STYLE, dedication: SAMPLE_PEOPLE[STORY].dedication, coverImageKey: expect.any(String) });
    expect(book!.pages.filter((p) => p.kind === "story")).toHaveLength(20);
    expect(book!.pages.filter((p) => p.kind === "story").every((p) => p.imageKey && p.scene && p.text)).toBe(true);
    // Its people: Felix and his grandpa, each drawn once from words and kept the same on every page.
    const people = await db.childProfile.findMany({ where: { userId: book!.userId }, orderBy: { createdAt: "asc" }, include: { characterSheets: true, photos: true } });
    expect(people.map((p) => p.id)).toEqual(draft!.people);
    expect(people.map((p) => [p.firstName, p.kind, p.relationship, p.photos.length])).toEqual([["Felix", "child", null, 0], ["Walt", "grownup", "Grandpa", 0]]);
    expect(people.map((p) => p.characterSheets.map((s) => [s.status, s.bibleStatus]))).toEqual([[["approved", "ready"]], [["approved", "ready"]]]);
    const [felix, walt] = [SAMPLE_PEOPLE[STORY].star, SAMPLE_PEOPLE[STORY].family![0]];
    expect(sheets.mock.calls.map(([r]) => [r.subject, r.photos, r.drawing, r.description, r.count])).toEqual([["child", [], undefined, felix.look, 1], ["grownup", [], undefined, walt.look, 1]]);
    // The co-star is in the book the way a parent's family is.
    expect(book!.castSnapshot).toMatchObject([{ id: people[1].id, kind: "grownup", name: "Walt", nickname: "Grandpa Walt", relationship: "Grandpa", characterSheetId: people[1].characterSheets[0].id }]);
    expect(drawn.mock.calls.some(([r]) => JSON.stringify(r.cast ?? r).includes("Grandpa Walt"))).toBe(true);
    // The admins hear once. Nobody writes to the samples account, and nothing is printed.
    expect(subjects()).toEqual([`${ADMIN}: [StoryStar admin] A sample book is finished: The Monster of Pinecone Pond`]);
    expect(emails.sent[0].text).toContain(`/admin/samples/${STORY}`);
    expect(await db.bookExport.count()).toBe(0);
    expect(await db.generationJob.count({ where: { OR: [{ type: "book.export" }, { status: { not: "succeeded" } }] } })).toBe(0);
    expect(await sampleHref(STORY)).toBeNull();
  });

  it("writes it the way a parent's book is written, then plans its pictures without waiting for the words to be read", async () => {
    const words = vi.spyOn(getStoryProvider(), "writeManuscript");
    const plans = vi.spyOn(getStoryProvider(), "directArt");
    await made();
    expect(words).toHaveBeenCalledTimes(1);
    expect(plans).toHaveBeenCalledTimes(1);
  });

  it("two presses make one book", async () => {
    const both = await Promise.all([makeSample(SOLO), makeSample(SOLO)]);
    expect(both).toEqual([{ ok: true }, { ok: true }]);
    await makeSample(SOLO);
    await finish();
    await makeSample(SOLO);
    await finish();
    expect(await db.book.count()).toBe(1);
    expect(await db.childProfile.count()).toBe(1);
    expect(await db.characterSheet.count()).toBe(1);
  });

  it("a story whose people aren't chosen can't be made", async () => {
    const other = allStories().map((s) => s.starter.id).find((id) => !SAMPLE_PEOPLE[id])!;
    expect((await makeSample(other)).ok).toBe(false);
    expect((await makeSample("no-such-story")).ok).toBe(false);
    expect(await db.sampleDraft.count()).toBe(0);
    expect(await db.generationJob.count()).toBe(0);
  });

  it("carries on after a stop at any moment, and never draws anyone or starts a book twice", async () => {
    const sheets = vi.spyOn(getImageProvider(), "generateCharacterSheet");
    await makeSample(STORY);
    // Every sample job runs twice, as when a worker stops just before it marks one done.
    for (let i = 0; i < 40 && !(await db.sampleDraft.findUnique({ where: { storyId: STORY } }))?.bookId; i++) {
      const job = await db.generationJob.findFirst({ where: { type: "sample.make", status: "queued" }, orderBy: { createdAt: "asc" } });
      await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(Date.now() - 1000) } });
      await drainQueue({ maxJobs: 1 });
      const ran = job && (await db.generationJob.findUnique({ where: { id: job.id } }));
      if (ran?.status === "succeeded" && ran.attempts === 1) await db.generationJob.update({ where: { id: ran.id }, data: { status: "queued" } });
    }
    await finish();
    expect(sheets).toHaveBeenCalledTimes(2);
    expect(await db.childProfile.count()).toBe(2);
    expect(await db.characterSheet.count()).toBe(2);
    expect(await db.book.count()).toBe(1);
    expect((await sampleState(STORY)).at).toBe("finished");
  });

  it("uses a drawing that was stored just before the worker stopped, and a book started just before", async () => {
    const drawn = vi.spyOn(getImageProvider(), "generateCharacterSheet");
    await makeSample(SOLO);
    await drainQueue({ maxJobs: 1 });
    expect(drawn).toHaveBeenCalledTimes(1);
    // As if the picture was stored, and nothing after it was.
    const [sheet] = await db.characterSheet.findMany();
    await db.generationJob.deleteMany({ where: { type: "character.bible" } });
    await db.characterSheet.update({ where: { id: sheet.id }, data: { status: "generating", imageKeys: [], bibleStatus: "none" } });
    await db.generationJob.updateMany({ where: { type: "sample.make", status: "queued" }, data: { runAfter: new Date(0) } });
    await drainQueue({ maxJobs: 1 });
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: sheet.id } })).toMatchObject({ status: "approved", imageKeys: [expect.any(String)] });
    await finish();
    const book = await bookOf(SOLO);
    // As if the book was started, and the draft never heard: the same step finds it.
    await db.sampleDraft.update({ where: { storyId: SOLO }, data: { bookId: null } });
    const last = await db.generationJob.findFirstOrThrow({ where: { type: "sample.make" }, orderBy: { createdAt: "desc" } });
    await db.generationJob.update({ where: { id: last.id }, data: { status: "queued", runAfter: new Date(0) } });
    await finish();
    expect((await draftOf(SOLO)).bookId).toBe(book.id);
    expect(await db.book.count()).toBe(1);
  });

  it("keeps the light copies of a real drawing beside it", async () => {
    const png = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#f3ead9" } }).png().toBuffer();
    vi.spyOn(getImageProvider(), "generateCharacterSheet").mockResolvedValue({ value: [{ data: png, mimeType: "image/png", width: 1536, height: 1024 }], usage: { provider: "mock", model: "mock-image", imageCalls: 1, costUsd: 0.05 } });
    await makeSample(SOLO);
    await drainQueue({ maxJobs: 1 });
    const [sheet] = await db.characterSheet.findMany();
    const [key] = sheet.imageKeys as string[];
    expect(sheet).toMatchObject({ status: "approved", costUsd: 0.05 });
    expect(key).toMatch(/\.png$/);
    for (const k of [key, screenKeyFor(key), faceKeyFor(key)]) expect(await getStorage().exists(k), k).toBe(true);
  });

  it("waits for a drawing's details by queueing itself again later, without holding the worker", async () => {
    await makeSample(SOLO);
    await drainQueue({ maxJobs: 1 });
    await db.generationJob.updateMany({ where: { type: "character.bible" }, data: { runAfter: new Date(Date.now() + 3600_000) } });
    await drainQueue();
    const waiting = await db.generationJob.findFirstOrThrow({ where: { type: "sample.make", status: "queued" } });
    expect(waiting.runAfter.getTime()).toBeGreaterThan(Date.now() + 5000);
    expect(await db.book.count()).toBe(0);
    expect((await sampleState(SOLO)).at).toBe("making");
    await finish();
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("a drawing that fails on every try stops it, says why and tells the admins, and Try again carries on", async () => {
    quiet();
    const drawn = vi.spyOn(getImageProvider(), "generateCharacterSheet").mockRejectedValue(new Error("Gemini HTTP 503: overloaded"));
    await makeSample(STORY);
    await finish();
    expect(await sampleState(STORY)).toMatchObject({ at: "stopped", book: null, draft: { problem: expect.stringContaining("overloaded") } });
    expect(drawn).toHaveBeenCalledTimes(3);
    expect(subjects()).toEqual([`${ADMIN}: [StoryStar admin] A sample book stopped: The Monster of Pinecone Pond`]);
    expect(await adminPage(STORY)).toContain("The service was busy or unreachable");
    drawn.mockRestore();
    const people = (await draftOf(STORY)).people;
    expect(await Promise.all([trySampleAgain(STORY), trySampleAgain(STORY)])).toContainEqual({ ok: true });
    await finish();
    expect((await sampleState(STORY)).at).toBe("finished");
    expect((await draftOf(STORY)).people).toEqual(people);
    expect(await db.book.count()).toBe(1);
    expect(subjects().slice(1)).toEqual([`${ADMIN}: [StoryStar admin] A sample book is finished: The Monster of Pinecone Pond`]);
  });

  it.each(["writeManuscript", "directArt"] as const)("a book that stops at %s is told once, and Try again finishes it without anyone reading the words", async (step) => {
    quiet();
    const broken = vi.spyOn(getStoryProvider(), step).mockRejectedValue(new Error("Anthropic HTTP 529: overloaded"));
    await makeSample(SOLO);
    await finish();
    expect((await sampleState(SOLO)).at).toBe("stopped");
    expect(subjects()).toEqual([`${ADMIN}: [StoryStar admin] A sample book stopped: Luma's Lost Glow`]);
    broken.mockRestore();
    expect(await actions.trySampleAgainAction(null, form({ story: SOLO }))).toMatchObject({ ok: true });
    await finish();
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(await db.book.count()).toBe(1);
  });

  it("a lost step never leaves the words waiting to be read", async () => {
    await makeSample(SOLO);
    for (let i = 0; i < 20 && !(await db.page.count()); i++) {
      await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(0) } });
      await drainQueue({ maxJobs: 1 });
    }
    await db.generationJob.deleteMany({ where: { status: "queued" } });
    await db.book.updateMany({ data: { status: "failed" } });
    expect(await trySampleAgain(SOLO)).toEqual({ ok: true });
    await finish();
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("a page whose picture failed on every try isn't a finished sample", async () => {
    quiet();
    const real = getImageProvider().generateIllustration.bind(getImageProvider());
    const drawn = vi.spyOn(getImageProvider(), "generateIllustration").mockImplementation((r) => (/page 3\b/i.test(r.label) ? Promise.reject(new Error("The service declined this picture")) : real(r)));
    await makeSample(SOLO);
    await finish();
    expect((await sampleState(SOLO)).at).toBe("stopped");
    expect((await publishSample(SOLO)).ok).toBe(false);
    drawn.mockRestore();
    expect(await trySampleAgain(SOLO)).toEqual({ ok: true });
    await finish();
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("Start over makes a new one from nothing, deletes the old one and leaves what is published up", async () => {
    const old = await made();
    await publishSample(SOLO);
    const before = await sampleBook(SOLO);
    expect(await startSampleOver("before-the-tide")).toMatchObject({ ok: false });
    expect(await Promise.all([startSampleOver(SOLO), startSampleOver(SOLO)])).toContainEqual({ ok: true });
    expect(await startSampleOver(SOLO)).toMatchObject({ ok: false });
    await finish();
    const now = await bookOf(SOLO);
    expect(now.id).not.toBe(old.id);
    expect(await db.book.count()).toBe(1);
    expect(await db.childProfile.count()).toBe(1);
    expect(await getStorage().exists(old.coverImageKey!)).toBe(false);
    expect(await sampleBook(SOLO)).toEqual(before);
    expect((await cover(before!.cover.imageUrl!)).status).toBe(200);
    expect(subjects().filter((s) => s.includes("is finished"))).toHaveLength(2);
    expect(await adminPage(SOLO)).toContain("This book has changed since");
  });

  it("starting one sample over never touches another", async () => {
    const other = await made("before-the-tide");
    await made(SOLO);
    await startSampleOver(SOLO);
    await finish();
    expect((await bookOf("before-the-tide")).id).toBe(other.id);
    expect(await db.book.count()).toBe(2);
    expect(await db.childProfile.count()).toBe(3);
  });
});

/** A public picture's answer, asked for by its address. */
async function cover(url: string) {
  const [, , story, version, file] = url.split("/");
  return picture(new Request(`http://localhost${url}`), { params: Promise.resolve({ story, version, file }) });
}

describe("publishing a sample", () => {
  it("copies the book as it is, with light pictures and nothing private in it", async () => {
    const book = await made(STORY);
    expect(await sampleBook(STORY)).toBeNull();
    expect(await actions.publishSampleAction(null, form({ story: STORY }))).toMatchObject({ ok: true });
    expect(await sampleHref(STORY)).toBe(`/examples/${STORY}`);
    const view = (await sampleBook(STORY))!;
    expect(view).toMatchObject({ id: `sample-${STORY}`, title: book.title, childName: "Felix", coverLine: "starring Felix and Grandpa Walt", warnings: [], status: "ready" });
    const pages = view.pages.filter((p) => p.kind === "story");
    expect(new Set(pages.map((p) => p.storyNumber)).size).toBe(20);
    const urls = [view.cover.imageUrl!, ...pages.map((p) => p.imageUrl!)];
    const { version } = await db.sampleBook.findUniqueOrThrow({ where: { storyId: STORY } });
    for (const u of urls) expect(u).toMatch(new RegExp(`^/samples/${STORY}/${version}/(cover|page-\\d\\d)\\.webp$`));
    const res = await cover(urls[1]);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(Buffer.from(await res.arrayBuffer()).subarray(8, 12).toString()).toBe("WEBP");
    // No database id, storage key, account, file address or note from the checks goes out.
    const raw = JSON.stringify(view);
    const people = await db.childProfile.findMany();
    const secrets = [book.id, book.userId, book.themeId, SAMPLES_EMAIL, "users/", "/api/files", "://", ...book.pages.map((p) => p.id), ...people.map((p) => p.id)];
    for (const s of secrets) expect(raw, s).not.toContain(s);
    session.user = null;
    const html = await htmlOf(await SamplePage({ params: Promise.resolve({ story: STORY }) }));
    for (const s of secrets.filter((x) => x !== "://")) expect(html, s).not.toContain(s);
    houseRules(html);
    expect((await generateMetadata({ params: Promise.resolve({ story: STORY }) })).title).toContain(book.title);
    await expect(SamplePage({ params: Promise.resolve({ story: SOLO }) })).rejects.toThrow("not found");
  });

  it("changes reach the public only when it is published again, and the earlier pictures go", async () => {
    const book = await made();
    await publishSample(SOLO);
    const first = (await sampleBook(SOLO))!;
    const page = book.pages.find((p) => p.storyNumber === 2)!;
    expect(await actions.saveSampleWordsAction(null, form({ story: SOLO, page: page.id, words: "Nia tiptoed through the painted door." }))).toEqual({ ok: true, message: "Saved." });
    expect(await actions.redrawSamplePageAction(null, form({ story: SOLO, page: page.id, note: "more lanterns" }))).toMatchObject({ ok: true });
    expect((await watchStamp("anyone", { kind: "sample", id: SOLO }, { admin: true }))?.busy).toBe(true);
    // Not while a picture is on its way.
    expect(await publishSample(SOLO)).toMatchObject({ ok: false, message: expect.stringContaining("still being drawn") });
    await finish();
    expect(await actions.redrawSampleCoverAction(null, form({ story: SOLO, note: "" }))).toMatchObject({ ok: true });
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(await adminPage(SOLO)).toContain("A picture is being drawn again");
    await finish();
    expect((await watchStamp("anyone", { kind: "sample", id: SOLO }, { admin: true }))?.busy).toBe(false);
    expect((await bookOf(SOLO)).coverImageKey).not.toBe(book.coverImageKey);
    // Redrawing isn't finishing: no second email.
    expect(subjects()).toHaveLength(1);
    expect(await sampleBook(SOLO)).toEqual(first);
    expect(await adminPage(SOLO)).toContain("This book has changed since");

    expect(await publishSample(SOLO)).toEqual({ ok: true });
    const second = (await sampleBook(SOLO))!;
    expect(second.pages.find((p) => p.storyNumber === 2)!.text).toBe("Nia tiptoed through the painted door.");
    expect(second.contentKey).not.toBe(first.contentKey);
    expect((await cover(second.cover.imageUrl!)).status).toBe(200);
    // A page that was open meanwhile still gets its pictures; the earlier files are gone.
    const moved = await cover(first.cover.imageUrl!);
    expect([moved.status, moved.headers.get("location"), moved.headers.get("cache-control")]).toEqual([307, second.cover.imageUrl, "no-store"]);
    expect(await getStorage().exists(first.cover.imageUrl!.slice(1))).toBe(false);
    expect(await adminPage(SOLO)).not.toContain("publish-sample");
  });

  it("two presses at once publish one whole version", async () => {
    await made();
    const both = await Promise.all([publishSample(SOLO), publishSample(SOLO)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const view = (await sampleBook(SOLO))!;
    for (const u of [view.cover.imageUrl!, ...view.pages.flatMap((p) => (p.imageUrl ? [p.imageUrl] : []))]) expect((await cover(u)).status).toBe(200);
  });

  it("a picture that can't be read publishes nothing and keeps the earlier version", async () => {
    quiet();
    const book = await made();
    await publishSample(SOLO);
    const first = (await sampleBook(SOLO))!;
    await getStorage().delete(book.coverImageKey!);
    expect((await publishSample(SOLO)).ok).toBe(false);
    expect(await sampleBook(SOLO)).toEqual(first);
    expect((await cover(first.cover.imageUrl!)).status).toBe(200);
  });

  it("Take it down removes the page, the links and the pictures, and it can be published again", async () => {
    await made();
    await publishSample(SOLO);
    const { imageUrl } = (await sampleBook(SOLO))!.cover;
    expect(await actions.takeSampleDownAction(null, form({ story: SOLO }))).toMatchObject({ ok: true });
    expect(await sampleHref(SOLO)).toBeNull();
    expect(await sampleBook(SOLO)).toBeNull();
    expect((await cover(imageUrl!)).status).toBe(404);
    expect(await getStorage().exists(imageUrl!.slice(1))).toBe(false);
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(await takeSampleDown(SOLO)).toEqual({ ok: true });
    expect(await publishSample(SOLO)).toEqual({ ok: true });
    expect(await sampleHref(SOLO)).toBe(`/examples/${SOLO}`);
  });
});

describe("who can do it", () => {
  const all = Object.entries(actions) as Array<[string, typeof actions.makeSampleAction]>;

  it("nobody but an admin can use any of the actions or see the page", async () => {
    const book = await made();
    await publishSample(SOLO);
    const page = book.pages.find((p) => p.storyNumber === 1)!;
    const before = JSON.stringify([await bookOf(SOLO), await draftOf(SOLO), await db.sampleBook.findMany(), await db.generationJob.count()]);
    expect(all.length).toBe(8);
    for (const who of [await makeUser("parent@example.com"), await samplesUser()]) {
      session.user = who;
      for (const [name, run] of all) await expect(run(null, form({ story: SOLO, page: page.id, words: "Mine now", note: "x" })), name).rejects.toThrow("redirect /");
      await expect(AdminSample({ params: Promise.resolve({ story: SOLO }) })).rejects.toThrow("not found");
      await expect(AdminSamples()).rejects.toThrow("not found");
      expect(await watchStamp(who.id, { kind: "sample", id: SOLO }, { admin: isAdminEmail(who.email) })).toBeNull();
    }
    expect(JSON.stringify([await bookOf(SOLO), await draftOf(SOLO), await db.sampleBook.findMany(), await db.generationJob.count()])).toBe(before);
  });

  it("an admin can never reach a customer's book, page or cover through them", async () => {
    process.env.PAY_FIRST = "false";
    resetConfigCache();
    const parent = await makeUser("parent@example.com");
    const child = await createChild(parent.id, { firstName: "Hazel", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("no child");
    const theme = (await listThemesForUser(parent.id))[0];
    const r = await createAndStartBook(parent.id, { childId: child.id, themeId: theme.id, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!r.ok) throw new Error(r.message);
    await drainQueue();
    await db.book.update({ where: { id: r.bookId }, data: { status: "ready" } });
    const theirs = () => db.book.findUniqueOrThrow({ where: { id: r.bookId }, include: { pages: { orderBy: { index: "asc" } } } });
    const before = await theirs();
    const jobs = await db.generationJob.count({ where: { userId: parent.id } });
    await made();
    const page = before.pages.find((p) => p.kind === "story")!;
    for (const [name, run] of all.filter(([n]) => /Words|Redraw|redraw/.test(n))) {
      const res = await run(null, form({ story: SOLO, page: page.id, book: before.id, bookId: before.id, userId: parent.id, words: "Not yours", note: "x" }));
      if (!/Cover/.test(name)) expect(res, name).toMatchObject({ ok: false });
      expect((await run(null, form({ story: before.id, page: page.id, words: "Not yours" }))) as object, name).toMatchObject({ ok: false });
    }
    // Even a draft that somehow names a customer's book shows and changes nothing of it.
    await db.sampleDraft.update({ where: { storyId: SOLO }, data: { bookId: before.id } });
    expect((await sampleState(SOLO)).book).toBeNull();
    for (const [, run] of all) await run(null, form({ story: SOLO, page: page.id, words: "Not yours", note: "x" }));
    expect(await sampleBook(SOLO)).toBeNull();
    await finish();
    expect(await theirs()).toEqual(before);
    expect(await db.generationJob.count({ where: { userId: parent.id } })).toBe(jobs);
  });

  it("only words that fit the page are saved", async () => {
    const book = await made();
    const page = book.pages.find((p) => p.storyNumber === 1)!;
    const save = (words: string, id = page.id) => actions.saveSampleWordsAction(null, form({ story: SOLO, page: id, words }));
    expect(await save("  ")).toMatchObject({ ok: false });
    expect(await save("x".repeat(901))).toMatchObject({ ok: false });
    // The dedication and the other fixed pages aren't story pages.
    expect(await save("Hello", book.pages.find((p) => p.kind === "dedication")!.id)).toMatchObject({ ok: false });
    expect((await bookOf(SOLO)).pages).toEqual(book.pages);
  });
});

describe("the samples account", () => {
  it("is approved, is no admin, and nobody can sign in to it", async () => {
    const user = await samplesUser();
    expect(user).toMatchObject({ email: "samples@storystar.invalid", approval: "approved", ageConfirmedAt: expect.any(Date) });
    expect((await samplesUser()).id).toBe(user.id);
    expect(isAdminEmail(user.email)).toBe(false);
    expect(isHouseAccount(user.email)).toBe(true);
    for (const typed of [SAMPLES_EMAIL, " Samples@StoryStar.INVALID "]) {
      expect(normalizeEmail(typed)).toBeNull();
      expect((await requestSignInLink(typed)).ok).toBe(false);
    }
    expect(emails.sent).toHaveLength(0);
    expect(await db.loginToken.count()).toBe(0);
    // Even with a token, a code or a session of its own.
    await db.loginToken.create({ data: { email: SAMPLES_EMAIL, tokenHash: hashToken("a-token"), codeHash: "none", expiresAt: new Date(Date.now() + 60_000) } });
    expect((await redeemSignInLink(SAMPLES_EMAIL, "a-token")).ok).toBe(false);
    expect((await redeemSignInCode(SAMPLES_EMAIL, "123456")).ok).toBe(false);
    await db.session.create({ data: { userId: user.id, tokenHash: hashToken("a-session"), expiresAt: new Date(Date.now() + 60_000) } });
    expect(await userForSession("a-session")).toBeNull();
  });

  it("never pays first, is never held to a customer's limits, and its cost counts with the admins' own", async () => {
    process.env.FREE_ACCOUNT_USD = "0";
    process.env.FREE_DAILY_BUDGET_USD = "0";
    process.env.DAILY_COST_CAP_USD = "0";
    process.env.PICTURE_CHANGES_PER_BOOK = "0";
    process.env.DAILY_BOOK_CAP = "0";
    resetConfigCache();
    try {
      const user = await samplesUser();
      expect(mustPayFirst(user.email)).toBe(false);
      expect(await freeAllowanceLeft(user)).toBeNull();
      expect(await spendProblem(user.id, 100)).toBeNull();
      expect(await heldToDailyLimit(user.id)).toBe(false);
      const real = getImageProvider().generateIllustration.bind(getImageProvider());
      vi.spyOn(getImageProvider(), "generateIllustration").mockImplementation(async (r) => {
        const { value, usage } = await real(r);
        return { value, usage: { ...usage, costUsd: 0.1 } };
      });
      const sheet = getImageProvider().generateCharacterSheet.bind(getImageProvider());
      vi.spyOn(getImageProvider(), "generateCharacterSheet").mockImplementation(async (r) => {
        const { value, usage } = await sheet(r);
        return { value, usage: { ...usage, costUsd: 0.1 } };
      });
      const book = await made();
      expect(await changesLeft(user.email, book.id, "picture")).toBeNull();
      // Nia, 20 pages and the cover at least, all of it with the admins' own use.
      const spent = await siteSpendToday();
      expect(spent.admin).toBeGreaterThanOrEqual(2.2);
      expect(spent).toMatchObject({ free: 0, paid: 0, total: spent.admin });
      expect(await db.spendLog.count({ where: { kind: "sample.make", userId: user.id } })).toBe(1);
      const page = book.pages.find((p) => p.storyNumber === 1)!;
      expect(await actions.redrawSamplePageAction(null, form({ story: SOLO, page: page.id, note: "" }))).toMatchObject({ ok: true });
    } finally {
      for (const k of ["FREE_ACCOUNT_USD", "FREE_DAILY_BUDGET_USD", "DAILY_COST_CAP_USD", "PICTURE_CHANGES_PER_BOOK", "DAILY_BOOK_CAP"]) delete process.env[k];
    }
  });

  it("isn't a customer: not in the lists, the sign-up log or the emails, and can't be blocked", async () => {
    const user = await samplesUser();
    await makeUser("parent@example.com");
    await db.spendLog.create({ data: { userId: user.id, costUsd: 5, kind: "book.pages", admin: true } });
    for (const sort of [undefined, "spend"]) {
      const html = await htmlOf(await AdminUsers({ searchParams: Promise.resolve({ sort }) }));
      expect(html).not.toContain("samples");
    }
    expect(await htmlOf(await AdminSpend())).toMatch(/>Sample books<\/span><span[^>]*>\$5\.00</);
    expect(await pendingAccounts()).toEqual([]);
    await backfillSignupEvents();
    expect(await db.signupEvent.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.signupEvent.count()).toBeGreaterThan(0);
    expect(canEmail(user.email)).toBe(false);
    expect((await blockAccount({ email: ADMIN }, user.id)).ok).toBe(false);
    expect((await samplesUser()).approval).toBe("approved");
  });
});

describe("the admin's pages", () => {
  it("say what each story's sample costs and who is in it, then show its steps, the book and what to do next", async () => {
    let html = await adminPage(STORY);
    houseRules(html);
    expect(html).toContain("make-sample");
    expect(html).toContain("Grandpa Walt");
    expect(html).toContain(`costs about $${sampleEstimateUsd(STORY).toFixed(2)}`);

    await makeSample(STORY);
    html = await adminPage(STORY);
    houseRules(html);
    expect(html).toContain("Drawing Grandpa Walt");
    expect(html).not.toMatch(/make-sample|start-sample-over|try-sample-again/);
    for (let i = 0; i < 12; i++) {
      await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(0) } });
      await drainQueue({ maxJobs: 1 });
      html = await adminPage(STORY);
      houseRules(html);
      expect(html).not.toContain("Ready for you to read");
    }
    await finish();

    html = await adminPage(STORY);
    houseRules(html);
    expect(html).toContain("publish-sample");
    expect(html).toContain("start-sample-over");
    expect(html.match(/data-testid="sample-page"/g)).toHaveLength(20);
    expect(html).not.toContain("take-sample-down");
    await publishSample(STORY);
    html = await adminPage(STORY);
    houseRules(html);
    expect(html).toContain("take-sample-down");
    expect(html).not.toContain("publish-sample");

    const list = await htmlOf(await AdminSamples());
    houseRules(list);
    expect(list).toContain("published. Open a story");
    expect(list).toContain("Ready to make");
    expect(list).toContain("Placeholder");
  });

  it("a story with no people yet keeps its placeholder and says so", async () => {
    const other = allStories().map((s) => s.starter.id).find((id) => !SAMPLE_PEOPLE[id])!;
    const html = await adminPage(other);
    houseRules(html);
    expect(html).toContain("aren&#x27;t chosen yet");
    expect(html).not.toContain("make-sample");
    await expect(adminPage("no-such-story")).rejects.toThrow("not found");
  });
});
