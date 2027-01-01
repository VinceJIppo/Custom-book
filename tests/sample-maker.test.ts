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
import * as bookActions from "@/app/actions";
import EditBook from "@/app/books/[id]/edit/page";
import BookPageRoute from "@/app/books/[id]/page";
import EditPage from "@/app/books/[id]/pages/[pageId]/page";
import SamplePage, { generateMetadata } from "@/app/examples/[story]/page";
import { GET as picture } from "@/app/samples/[story]/[version]/[file]/route";
import { isAdminEmail } from "@/lib/admin";
import { blockAccount, pendingAccounts } from "@/lib/accounts/approval";
import { backfillSignupEvents } from "@/lib/accounts/signupLog";
import { normalizeEmail, redeemSignInCode, redeemSignInLink, requestSignInLink, userForSession, hashToken } from "@/lib/auth/magicLink";
import { canEmail } from "@/lib/books/notify";
import { changesLeft, mustPayFirst } from "@/lib/books/paid";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { createChild } from "@/lib/children/service";
import { siteSpendToday } from "@/lib/cost/siteBudget";
import { heldToDailyLimit } from "@/lib/cost/usage";
import { db } from "@/lib/db";
import { claimNext } from "@/lib/jobs/queue";
import { drainQueue } from "@/lib/jobs/runner";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { faceKeyFor, screenKeyFor } from "@/lib/images/screen";
import { getImageProvider, getStoryProvider, resetProviders } from "@/lib/providers/registry";
import type { SpeechProvider } from "@/lib/providers/speech/types";
import { Flipbook } from "@/components/flipbook/Flipbook";
import type { BookView } from "@/lib/books/viewTypes";
import { sampleBook, sampleHref } from "@/lib/samples";
import { isHouseAccount, SAMPLES_EMAIL, samplesUser } from "@/lib/samples/account";
import { bookEditor } from "@/lib/samples/editor";
import { makeSample, sampleEstimateUsd, samplesToMake, startSampleOver, trySampleAgain } from "@/lib/samples/make";
import { SAMPLE_PEOPLE } from "@/lib/samples/people";
import { publishSample, takeSampleDown } from "@/lib/samples/publish";
import { sampleProgress, sampleStages, sampleState } from "@/lib/samples/state";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { freeAllowanceLeft, spendProblem } from "@/lib/spending";
import { recordOfSample, type BookRecord } from "@/lib/feedback/record";
import { sendFeedback } from "@/lib/feedback/service";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { watchStamp } from "@/lib/watch/stamps";
import { fakeSpeech, makeUser, resetDb } from "./helpers";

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
/** Runs everything, without the waits between steps, until nothing is left to do but an admin's part. */
const work = async () => {
  do await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(Date.now() - 1000) } });
  while (await drainQueue());
};
/** The words are right: "Draw the pictures" on the story's page. */
const approve = (bookId: string) => goesTo(bookActions.approveStoryAction(form({ bookId, pictureSpeed: "now" })));
/** Runs everything to the end: an admin reads each story and starts its pictures. */
const finish = async () => {
  await work();
  for (const { id } of await db.book.findMany({ where: { status: "story_review", user: { email: SAMPLES_EMAIL } }, select: { id: true } })) await approve(id);
  await work();
};
/** Made up to where its words wait to be read. */
const written = async (storyId = SOLO) => {
  expect(await makeSample(storyId)).toEqual({ ok: true });
  await work();
  expect((await sampleState(storyId)).at).toBe("reading");
  return bookOf(storyId);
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
/** Where an action sends the browser. */
const goesTo = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  } catch (err) {
    const to = /^redirect (.*)$/.exec((err as Error).message)?.[1];
    if (to) return to;
    throw err;
  }
  throw new Error("It went nowhere");
};
const htmlOf = async (el: ReactElement) => {
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
};
const adminPage = async (story: string) => htmlOf(await AdminSample({ params: Promise.resolve({ story }) }));
const bookPage = async (id: string) => htmlOf(await BookPageRoute({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
const editPage = async (id: string) => htmlOf(await EditBook({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
const pageEditor = async (id: string, pageId: string) => htmlOf(await EditPage({ params: Promise.resolve({ id, pageId }) }));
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
  it("one press draws the made-up people from words and writes the story, and once it is read the book is finished", async () => {
    const drawn = vi.spyOn(getImageProvider(), "generateIllustration");
    const sheets = vi.spyOn(getImageProvider(), "generateCharacterSheet");
    expect(await actions.makeSampleAction(null, form({ story: STORY }))).toEqual({ ok: true, message: "" });
    expect((await sampleState(STORY)).at).toBe("making");
    // The web request itself starts nothing but the job.
    expect(drawn).not.toHaveBeenCalled();
    expect(await db.generationJob.findMany({ select: { type: true } })).toEqual([{ type: "sample.make" }]);

    await work();
    const { at: reading, book: words } = await sampleState(STORY);
    expect(reading).toBe("reading");
    expect(words!.pages.filter((p) => p.kind === "story" && p.text)).toHaveLength(20);
    // Nothing is painted before an admin has read it, and they hear that it is there to read.
    expect(drawn).not.toHaveBeenCalled();
    expect(subjects()).toEqual([`${ADMIN}: [StoryStar admin] A sample story is ready to read: The Monster of Pinecone Pond`]);
    expect(emails.sent[0].text).toContain(`/admin/samples/${STORY}`);
    expect(await approve(words!.id)).toBe(`/admin/samples/${STORY}`);
    expect((await sampleState(STORY)).at).toBe("making");
    await work();
    const { at, draft, book } = await sampleState(STORY);
    expect(at).toBe("finished");
    expect(book).toMatchObject({ status: "ready", style: HOUSE_STYLE, dedication: SAMPLE_PEOPLE[STORY].dedication, coverImageKey: expect.any(String) });
    expect(book!.pages.filter((p) => p.kind === "story")).toHaveLength(20);
    expect(book!.pages.filter((p) => p.kind === "story").every((p) => p.imageKey && p.scene && p.text)).toBe(true);
    // Its people: Felix, his grandpa and his sister, each drawn once from words and kept the same on every page.
    const people = await db.childProfile.findMany({ where: { userId: book!.userId }, orderBy: { createdAt: "asc" }, include: { characterSheets: true, photos: true } });
    expect(people.map((p) => p.id)).toEqual(draft!.people);
    expect(people.map((p) => [p.firstName, p.kind, p.relationship, p.photos.length])).toEqual([["Felix", "child", null, 0], ["Walt", "grownup", "Grandpa", 0], ["Tilly", "child", null, 0]]);
    expect(people.map((p) => p.characterSheets.map((s) => [s.status, s.bibleStatus]))).toEqual([[["approved", "ready"]], [["approved", "ready"]], [["approved", "ready"]]]);
    const [felix, walt, tilly] = [SAMPLE_PEOPLE[STORY].star, ...SAMPLE_PEOPLE[STORY].family!];
    expect(sheets.mock.calls.map(([r]) => [r.subject, r.photos, r.drawing, r.description, r.count])).toEqual([["child", [], undefined, felix.look, 1], ["grownup", [], undefined, walt.look, 1], ["child", [], undefined, tilly.look, 1]]);
    // The co-stars are in the book the way a parent's family is.
    expect(book!.castSnapshot).toMatchObject([{ id: people[1].id, kind: "grownup", name: "Walt", nickname: "Grandpa Walt", relationship: "Grandpa", characterSheetId: people[1].characterSheets[0].id }, { kind: "child", name: "Tilly" }]);
    expect(drawn.mock.calls.some(([r]) => JSON.stringify(r.cast ?? r).includes("Grandpa Walt"))).toBe(true);
    // The admins hear once. Nobody writes to the samples account, and nothing is printed.
    expect(subjects().slice(1)).toEqual([`${ADMIN}: [StoryStar admin] A sample book is finished: The Monster of Pinecone Pond`]);
    expect(emails.sent[1].text).toContain(`/admin/samples/${STORY}`);
    expect(await db.bookExport.count()).toBe(0);
    expect(await db.generationJob.count({ where: { OR: [{ type: "book.export" }, { status: { not: "succeeded" } }] } })).toBe(0);
    expect(await sampleHref(STORY)).toBeNull();
  });

  it("writes it the way a parent's book is written, and plans its pictures only once the words are read", async () => {
    const words = vi.spyOn(getStoryProvider(), "writeManuscript");
    const plans = vi.spyOn(getStoryProvider(), "directArt");
    const { id } = await written();
    expect(words).toHaveBeenCalledTimes(1);
    expect(plans).not.toHaveBeenCalled();
    await approve(id);
    await work();
    expect(plans).toHaveBeenCalledTimes(1);
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("says what the last reading left open, before the pictures are started and until it is published", async () => {
    const story = getStoryProvider();
    const write = story.writeManuscript.bind(story);
    quiet();
    vi.spyOn(story, "writeManuscript").mockImplementationOnce(async (...a) => {
      const r = await write(...a);
      return { ...r, value: { ...r.value, wordsNote: ["Page 7: Nobody says where the rope came from."] } };
    });
    const { id } = await written();
    expect((await db.book.findUniqueOrThrow({ where: { id } })).outline).toMatchObject({ wordsNote: ["Page 7: Nobody says where the rope came from."], draft: null });
    expect((await db.generationJob.findFirstOrThrow({ where: { bookId: id, type: "book.pages" } })).result).toMatchObject({ left: 1 });
    expect(await adminPage(SOLO)).toContain("Page 7: Nobody says where the rope came from.");
    await approve(id);
    await work();
    expect(await adminPage(SOLO)).toContain("Page 7: Nobody says where the rope came from.");
  });

  it("goes straight on to the pictures where parents don't read the words first either", async () => {
    process.env.STORY_REVIEW = "false";
    resetConfigCache();
    expect(await adminPage(SOLO)).not.toContain("You read the story");
    await makeSample(SOLO);
    expect(await adminPage(SOLO)).not.toContain("Ready for you to read");
    await work();
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(subjects()).toEqual([`${ADMIN}: [StoryStar admin] A sample book is finished: Luma's Lost Glow`]);
  });

  it("a story nobody likes can be started over while it is being read", async () => {
    const old = await written();
    expect(await startSampleOver(SOLO)).toEqual({ ok: true });
    await work();
    expect((await sampleState(SOLO)).at).toBe("reading");
    expect((await bookOf(SOLO)).id).not.toBe(old.id);
    expect(await db.book.count()).toBe(1);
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
    const { [STORY]: people } = SAMPLE_PEOPLE;
    delete SAMPLE_PEOPLE[STORY];
    try {
      expect((await makeSample(STORY)).ok).toBe(false);
      expect(await samplesToMake()).not.toContain(STORY);
      expect(await adminPage(STORY)).not.toContain("make-sample");
    } finally {
      SAMPLE_PEOPLE[STORY] = people;
    }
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
    expect(sheets).toHaveBeenCalledTimes(3);
    expect(await db.childProfile.count()).toBe(3);
    expect(await db.characterSheet.count()).toBe(3);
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
    expect(subjects().slice(1)).toEqual(["A sample story is ready to read", "A sample book is finished"].map((what) => `${ADMIN}: [StoryStar admin] ${what}: The Monster of Pinecone Pond`));
  });

  it.each(["writeManuscript", "directArt"] as const)("a book that stops at %s is told once, and Try again carries on from there", async (step) => {
    quiet();
    const broken = vi.spyOn(getStoryProvider(), step).mockRejectedValue(new Error("Anthropic HTTP 529: overloaded"));
    await makeSample(SOLO);
    await finish();
    expect((await sampleState(SOLO)).at).toBe("stopped");
    expect(subjects().filter((x) => !x.includes("ready to read"))).toEqual([`${ADMIN}: [StoryStar admin] A sample book stopped: Luma's Lost Glow`]);
    broken.mockRestore();
    expect(await actions.trySampleAgainAction(null, form({ story: SOLO }))).toMatchObject({ ok: true });
    await finish();
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(await db.book.count()).toBe(1);
  });

  it("a step lost after the words were written brings them back to be read, and nothing is painted without that", async () => {
    const drawn = vi.spyOn(getImageProvider(), "generateIllustration");
    await written();
    await db.book.updateMany({ data: { status: "failed" } });
    expect((await sampleState(SOLO)).at).toBe("stopped");
    expect(await trySampleAgain(SOLO)).toEqual({ ok: true });
    await work();
    expect((await sampleState(SOLO)).at).toBe("reading");
    expect(drawn).not.toHaveBeenCalled();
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
    expect(view).toMatchObject({ id: `sample-${STORY}`, title: book.title, childName: "Felix", coverLine: "starring Felix, Grandpa Walt and Tilly", warnings: [], status: "ready" });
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

  it("publishing has it read aloud by itself, and what goes wrong there never holds it back", async () => {
    await made();
    const speak = vi.fn<SpeechProvider["speak"]>(async ({ text }) => ({ value: { data: Buffer.from("sound"), mimeType: "audio/mpeg", seconds: text.split(" ").length / 2 }, usage: { provider: "fake", costUsd: 0.01 } }));
    resetProviders({ speech: fakeSpeech(speak) });
    try {
      expect(await publishSample(SOLO)).toEqual({ ok: true });
      expect((await sampleBook(SOLO))!.voice).toBeUndefined();
      expect(await adminPage(SOLO)).toContain("It is being recorded");
      await finish();
      expect(Object.keys((await sampleBook(SOLO))!.voice!).length).toBeGreaterThan(10);
      expect(await adminPage(SOLO)).toContain("Friendly voice reads it aloud");
      // The admin's own copy on that page is read by it too, until it is changed.
      const shown = async () => {
        const page = (await AdminSample({ params: Promise.resolve({ story: SOLO }) })) as ReactElement<{ children: unknown[] }>;
        return (page.props.children.flat() as Array<ReactElement<{ book: BookView }> | null>).find((c) => c?.type === Flipbook)!.props.book;
      };
      expect((await shown()).voice).toEqual((await sampleBook(SOLO))!.voice);
      // Nor is a draft that isn't finished, and has other words.
      const drawn = await db.page.findFirstOrThrow({ where: { bookId: (await bookOf(SOLO))!.id, storyNumber: 2 } });
      await db.page.update({ where: { id: drawn.id }, data: { text: "Another story.", imageStatus: "failed" } });
      expect((await shown()).voice).toBeUndefined();
      await db.page.update({ where: { id: drawn.id }, data: { text: drawn.text, imageStatus: drawn.imageStatus } });
      expect((await shown()).voice).toBeDefined();
      const book = await bookOf(SOLO);
      await db.page.updateMany({ where: { bookId: book!.id, storyNumber: 1 }, data: { text: "Something else happens." } });
      expect((await shown()).voice).toBeUndefined();

      quiet();
      vi.spyOn(db.generationJob, "create").mockRejectedValueOnce(new Error("the database is restarting"));
      expect(await publishSample(SOLO)).toEqual({ ok: true });
      expect(await adminPage(SOLO)).toContain("Record it");
    } finally {
      resetProviders();
    }
  });

  it("changes reach the public only when it is published again, and the earlier pictures go", async () => {
    const book = await made();
    await publishSample(SOLO);
    const first = (await sampleBook(SOLO))!;
    const page = book.pages.find((p) => p.storyNumber === 2)!;
    expect(await bookActions.updateTextAction(null, form({ bookId: book.id, pageId: page.id, text: "Nia tiptoed through the painted door." }))).toMatchObject({ ok: true });
    expect(await bookActions.artAction(null, form({ bookId: book.id, pageId: page.id, mode: "redraw", note: "more lanterns" }))).toMatchObject({ ok: true });
    expect((await watchStamp("anyone", { kind: "sample", id: SOLO }, { admin: true }))?.busy).toBe(true);
    // Not while a picture is on its way.
    expect(await publishSample(SOLO)).toMatchObject({ ok: false, message: expect.stringContaining("still being drawn") });
    await finish();
    expect(await goesTo(bookActions.redrawCoverAction(null, form({ bookId: book.id, note: "" })))).toBe(`/admin/samples/${SOLO}`);
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(await adminPage(SOLO)).toContain("A picture is being drawn again");
    await finish();
    expect((await watchStamp("anyone", { kind: "sample", id: SOLO }, { admin: true }))?.busy).toBe(false);
    expect((await bookOf(SOLO)).coverImageKey).not.toBe(book.coverImageKey);
    // Redrawing isn't finishing: no second email.
    expect(subjects().filter((x) => x.includes("is finished"))).toHaveLength(1);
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

  it("a version a tester wrote about keeps its pictures for their feedback, but not for the public", async () => {
    await made();
    await publishSample(SOLO);
    const first = (await sampleBook(SOLO))!;
    const tester = { ...(await makeUser("tester@example.com")), testerAt: new Date() };
    expect((await sendFeedback({ user: tester, kind: "problem", about: "pictures", message: "Her lamp is gone", path: `/examples/${SOLO}`, storyPage: "3" } as never)).ok).toBe(true);
    const { cover: kept, pages } = (await db.feedbackRecord.findFirstOrThrow()).data as unknown as BookRecord;
    const pictures = [kept, ...pages.map((p) => p.picture)].filter((k): k is string => !!k);
    expect(pictures.length).toBeGreaterThan(5);
    const allThere = async () => (await Promise.all(pictures.map((k) => getStorage().exists(k)))).every(Boolean);
    // Made again from the start, then published over it, then taken down.
    expect(await startSampleOver(SOLO)).toEqual({ ok: true });
    await finish();
    expect(await allThere()).toBe(true);
    expect((await recordOfSample(SOLO))!.published).toBe("gone");
    expect(await publishSample(SOLO)).toEqual({ ok: true });
    const second = (await sampleBook(SOLO))!;
    expect(await allThere()).toBe(true);
    expect((await cover(first.cover.imageUrl!)).status).toBe(307);
    expect(await takeSampleDown(SOLO)).toEqual({ ok: true });
    expect(await allThere()).toBe(true);
    expect((await cover(first.cover.imageUrl!)).status).toBe(404);
    // Nobody wrote about the second one.
    expect(await getStorage().exists(second.cover.imageUrl!.slice(1))).toBe(false);
  });

  it("asks first when pages are flagged: it says which, and only the next press publishes them as they are", async () => {
    const book = await made();
    const flag = (n: number) => db.page.updateMany({ where: { bookId: book.id, storyNumber: n }, data: { imageStatus: "flagged" } });
    const press = (seen = "") => actions.publishSampleAction(null, form({ story: SOLO, seen }));
    await flag(3);
    const first = (await press())!;
    expect(first).toMatchObject({ ok: false, ask: expect.any(String), message: "The picture on page 3 may be wrong, and nothing is published yet. Look at it first. To publish it as it is, press Publish anyway." });
    expect(await sampleBook(SOLO)).toBeNull();
    // Another page flagged meanwhile was never shown to the admin, so the next press asks again.
    await flag(5);
    const second = (await press(first.ask))!;
    expect(second.message).toContain("The pictures on pages 3 and 5 may be wrong");
    expect(await sampleBook(SOLO)).toBeNull();
    expect(await press(second.ask)).toEqual({ ok: true, message: "Published." });
    expect(await sampleBook(SOLO)).not.toBeNull();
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
  /** Everything a book's own forms can do. */
  const bookForms: Array<[string, (fd: FormData) => Promise<unknown>]> = [
    ...(["reviewTextAction", "redrawCoverAction", "changeStoryAction", "undoStoryChangeAction", "reviewReviseAction", "updateTextAction", "reviseTextAction", "artAction", "layoutAction", "saveTitleAndCoverAction", "currentDrawingAction"] as const).map((n): [string, (fd: FormData) => Promise<unknown>] => [n, (fd) => bookActions[n](null, fd)]),
    ...(["approveStoryAction", "redrawWholeBookAction", "movePageAction", "restoreVersionAction", "acceptFlaggedAction"] as const).map((n): [string, (fd: FormData) => Promise<unknown>] => [n, (fd) => bookActions[n](fd)]),
  ];
  const CHANGE = { text: "Mine now", instruction: "make it mine", note: "x", mode: "redraw", layout: "imageTop", textZone: "top", title: "Mine", coverLine: "mine", backBlurb: "mine", direction: "down", scope: "pages", from: "1", to: "3", seen: "0", undoTag: "x", pictureSpeed: "now", personId: "x" };

  it("nobody but an admin can use any of the actions or see the page", async () => {
    const book = await made();
    await publishSample(SOLO);
    const page = book.pages.find((p) => p.storyNumber === 1)!;
    const before = JSON.stringify([await bookOf(SOLO), await draftOf(SOLO), await db.sampleBook.findMany(), await db.generationJob.count()]);
    expect(all.length).toBe(7);
    // (The samples account can't sign in at all: below.)
    for (const who of [await makeUser("parent@example.com")]) {
      session.user = who;
      for (const [name, run] of all) await expect(run(null, form({ story: SOLO })), name).rejects.toThrow("redirect /");
      const fields = { bookId: book.id, pageId: page.id, versionId: "x", ...CHANGE };
      for (const [name, run] of bookForms) await run(form(fields)).catch((err: Error) => expect(err.message, name).toMatch(/^redirect \/books\//));
      for (const see of [() => bookPage(book.id), () => editPage(book.id), () => pageEditor(book.id, page.id)]) await expect(see()).rejects.toThrow("not found");
      expect(await bookEditor(who, book.id)).toMatchObject({ id: who.id, sample: null });
      for (const kind of ["book", "page"] as const) expect(await watchStamp(who.id, { kind, id: kind === "book" ? book.id : page.id }, { admin: isAdminEmail(who.email) })).toBeNull();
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
    const sample = await bookOf(SOLO);
    const admin = session.user!;
    // Their book named outright, and their page slipped into a form for the sample.
    for (const bookId of [before.id, sample.id]) {
      expect(await bookEditor(admin, bookId)).toMatchObject(bookId === before.id ? { id: admin.id, sample: null } : { id: sample.userId, sample: SOLO });
      for (const [, run] of bookForms.filter(([n]) => bookId === before.id || !/Cover|Whole|approve|change|undo/.test(n))) await run(form({ bookId, pageId: page.id, versionId: "x", userId: parent.id, ...CHANGE })).catch((err: Error) => expect(err.message).toMatch(/^redirect /));
      await expect(pageEditor(bookId, page.id)).rejects.toThrow("not found");
    }
    await expect(bookPage(before.id)).rejects.toThrow("not found");
    await expect(editPage(before.id)).rejects.toThrow("not found");
    expect(await watchStamp(admin.id, { kind: "book", id: before.id }, { admin: true })).toBeNull();
    expect(await watchStamp(admin.id, { kind: "page", id: page.id }, { admin: true })).toBeNull();
    expect((await bookOf(SOLO)).pages).toEqual(sample.pages);
    // Even a draft that somehow names a customer's book shows and changes nothing of it.
    await db.sampleDraft.update({ where: { storyId: SOLO }, data: { bookId: before.id } });
    expect((await sampleState(SOLO)).book).toBeNull();
    expect(await bookEditor(admin, before.id)).toMatchObject({ id: admin.id, sample: null });
    for (const [, run] of all) await run(null, form({ story: SOLO }));
    expect(await sampleBook(SOLO)).toBeNull();
    await finish();
    expect(await theirs()).toEqual(before);
    expect(await db.generationJob.count({ where: { userId: parent.id } })).toBe(jobs);
  });
});

describe("editing a sample like a parent's book", () => {
  it("its story is read and changed first: words by hand, some pages or all of it written again, with Undo", async () => {
    const book = await written();
    const html = await bookPage(book.id);
    houseRules(html);
    for (const has of ["Draw the pictures", "Change something", "review-page-20", "overnight", "Back to the sample", `/admin/samples/${SOLO}`]) expect(html, has).toContain(has);
    // Nothing of buying, deleting, or a limit on changes.
    for (const not of ["/order", "delete-book", "left for this book", "refund"]) expect(html, not).not.toContain(not);
    const page = book.pages.find((p) => p.storyNumber === 1)!;
    const save = (text: string, pageId = page.id) => bookActions.reviewTextAction(null, form({ bookId: book.id, pageId, text }));
    expect(await save("  ")).not.toMatchObject({ ok: true });
    expect(await save("Nia heard a tiny knock.")).toEqual({ ok: true, message: "Saved." });
    expect(await bookPage(book.id)).toContain("Nia heard a tiny knock.");

    const wordsOf = async () => (await bookOf(SOLO)).pages.filter((p) => p.kind === "story").map((p) => p.text);
    const before = await wordsOf();
    const range = await bookActions.changeStoryAction(null, form({ bookId: book.id, scope: "pages", from: "2", to: "4", instruction: "Make it funnier" }));
    expect(range).toMatchObject({ ok: true, undoTag: expect.any(String) });
    expect(await wordsOf()).not.toEqual(before);
    expect(await bookActions.undoStoryChangeAction(null, form({ bookId: book.id, undoTag: range.undoTag! }))).toMatchObject({ ok: true });
    expect(await wordsOf()).toEqual(before);

    expect(await goesTo(bookActions.changeStoryAction(null, form({ bookId: book.id, scope: "all", instruction: "Set it at the beach" })))).toBe(`/admin/samples/${SOLO}`);
    expect((await sampleState(SOLO)).at).toBe("making");
    // The story's page has nothing to read meanwhile: it sends an admin to the sample's own page.
    await expect(bookPage(book.id)).rejects.toThrow(`redirect /admin/samples/${SOLO}`);
    await work();
    expect((await sampleState(SOLO)).at).toBe("reading");
    expect(subjects().filter((x) => x.includes("ready to read"))).toHaveLength(2);
    expect(await approve(book.id)).toBe(`/admin/samples/${SOLO}`);
    await work();
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("a finished one has every form of a parent's book, each saved to the sample", async () => {
    const book = await made();
    const story = () => bookOf(SOLO).then((b) => b.pages.filter((p) => p.kind === "story"));
    const [one, two] = await story();
    const main = await adminPage(SOLO);
    houseRules(main);
    for (const has of [`/books/${book.id}/edit`, "redraw-cover", "publish-sample"]) expect(main, has).toContain(has);
    let html = await editPage(book.id);
    houseRules(html);
    for (const has of ["title-and-cover", "redraw-book-submit", "sample-note", "Back to the sample", `/admin/samples/${SOLO}`]) expect(html, has).toContain(has);
    expect(html.match(/data-testid="edit-page-card"/g)).toHaveLength(20);
    expect(html).not.toContain("left for this book");
    html = await pageEditor(book.id, one.id);
    houseRules(html);
    expect(html).toContain(`/books/${book.id}/edit`);

    const on = (p: { id: string }, fields: Record<string, string>) => form({ bookId: book.id, pageId: p.id, ...fields });
    expect(await bookActions.saveTitleAndCoverAction(null, form({ bookId: book.id, title: "Nia And The Lantern", coverLine: "starring Nia", backBlurb: "A small light. A big night." }))).toMatchObject({ ok: true });
    expect(await bookOf(SOLO)).toMatchObject({ title: "Nia And The Lantern", backBlurb: "A small light. A big night." });
    expect(await bookActions.updateTextAction(null, on(one, { text: "x".repeat(901) }))).not.toMatchObject({ ok: true });
    expect(await bookActions.updateTextAction(null, on(one, { text: "Nia lit the lantern." }))).toMatchObject({ ok: true });
    expect(await bookActions.reviseTextAction(null, on(two, { instruction: "make it shorter" }))).toMatchObject({ ok: true });
    expect((await story())[0].text).toBe("Nia lit the lantern.");
    const [version] = await db.pageVersion.findMany({ where: { pageId: one.id }, orderBy: { version: "desc" } });
    await bookActions.restoreVersionAction(on(one, { versionId: version.id }));
    expect((await story())[0].text).toBe(one.text);
    await bookActions.movePageAction(on(one, { direction: "down" }));
    expect((await story()).slice(0, 2).map((p) => p.id)).toEqual([two.id, one.id]);
    const other = one.layout === "imageTop" ? "fullBleed" : "imageTop";
    expect(await bookActions.layoutAction(null, on(one, { layout: other, textZone: "bottom" }))).toMatchObject({ ok: true });
    expect((await db.page.findUniqueOrThrow({ where: { id: one.id } })).layout).toBe(other);
    await db.page.update({ where: { id: two.id }, data: { imageStatus: "flagged", qaIssues: ["Story: the lantern is missing"] } });
    expect(await adminPage(SOLO)).toContain("This picture may not match the words on the page.");
    await bookActions.acceptFlaggedAction(on(two, {}));
    expect(await adminPage(SOLO)).not.toContain("sample-attention");

    // A picture changed by note: the edit pages follow it, as they follow a parent's.
    expect(await bookActions.artAction(null, on(two, { mode: "edit", note: "add a moon" }))).toMatchObject({ ok: true });
    const me = session.user!;
    for (const [kind, id] of [["book", book.id], ["page", two.id]] as const) expect(await watchStamp(me.id, { kind, id }, { admin: true })).toMatchObject({ busy: true });
    await work();
    for (const [kind, id] of [["book", book.id], ["page", two.id]] as const) expect(await watchStamp(me.id, { kind, id }, { admin: true })).toMatchObject({ busy: false });
    expect(await db.page.findUniqueOrThrow({ where: { id: two.id } })).toMatchObject({ imageStatus: "ready", imageKey: expect.not.stringMatching(two.imageKey!) });
    // Only the finished book itself was changed: the public has nothing until it is published.
    expect(await sampleBook(SOLO)).toBeNull();
    expect(await publishSample(SOLO)).toEqual({ ok: true });
    expect((await sampleBook(SOLO))!.title).toBe("Nia And The Lantern");
  });

  it("a redraw that didn't work says so on the sample's page, with a link to the picture", async () => {
    quiet();
    const book = await made();
    const page = book.pages.find((p) => p.storyNumber === 3)!;
    const broken = vi.spyOn(getImageProvider(), "generateIllustration").mockRejectedValue(new Error("Gemini HTTP 503: overloaded"));
    await bookActions.artAction(null, form({ bookId: book.id, pageId: page.id, mode: "redraw", note: "" }));
    await work();
    broken.mockRestore();
    const html = await adminPage(SOLO);
    houseRules(html);
    expect(html).toContain("the last redraw didn&#x27;t work, so the earlier picture is still there");
    expect(html).toContain(`/books/${book.id}/pages/${page.id}`);
    expect(await pageEditor(book.id, page.id)).toContain("art-failed");
  });

  it("redraws that didn't work can be tried again together, and until then Try again has nothing to do", async () => {
    quiet();
    const book = await made();
    expect(await trySampleAgain(SOLO)).toMatchObject({ ok: false });
    const [two, three] = [2, 3].map((n) => book.pages.find((p) => p.storyNumber === n)!);
    const broken = vi.spyOn(getImageProvider(), "generateIllustration").mockRejectedValue(new Error("Gemini HTTP 503: overloaded"));
    for (const p of [two, three]) await bookActions.artAction(null, form({ bookId: book.id, pageId: p.id, mode: "redraw", note: "" }));
    await work();
    broken.mockRestore();
    const stuck = await adminPage(SOLO);
    houseRules(stuck);
    expect(stuck).toContain("try-redraws-again");
    expect(await actions.trySampleAgainAction(null, form({ story: SOLO }))).toMatchObject({ ok: true });
    expect(await adminPage(SOLO)).not.toContain("try-redraws-again");
    await work();
    const now = await bookOf(SOLO);
    for (const p of [two, three]) expect(now.pages.find((x) => x.id === p.id)!.imageKey).not.toBe(p.imageKey);
    const html = await adminPage(SOLO);
    expect(html).not.toContain("sample-attention");
    expect(html).toContain("publish-sample");
  });

  it("with one picture missing, the book can be opened and that page drawn on its own, but not published", async () => {
    quiet();
    // Page 3's picture failed on every try while the rest were drawn: the runner leaves it like this.
    const reading = await made();
    const three = reading.pages.find((p) => p.storyNumber === 3)!;
    await db.page.update({ where: { id: three.id }, data: { imageKey: null, imageStatus: "failed" } });
    await db.generationJob.create({ data: { type: "page.illustrate", payload: { pageId: three.id }, status: "failed", error: "Gemini HTTP 503: overloaded", userId: reading.userId, bookId: reading.id, pageId: three.id, finishedAt: new Date() } });
    await db.sampleDraft.updateMany({ data: { toldAt: null } });
    expect(await sampleState(SOLO)).toMatchObject({ at: "stopped", book: { status: "ready" } });
    const html = await adminPage(SOLO);
    houseRules(html);
    expect(html).toContain("A picture is missing.");
    expect(html).toContain("has no picture yet");
    expect(html).toContain(`/books/${reading.id}/pages/${three.id}`);
    expect(html).toContain("edit-sample");
    expect(html).not.toContain("publish-sample");
    expect(await publishSample(SOLO)).toMatchObject({ ok: false });
    const editor = await pageEditor(reading.id, three.id);
    expect(editor).toContain("This page has no picture yet.");
    expect(editor).not.toContain("previous picture is kept");
    // Try again draws only that picture, ahead of the other samples, and never an overnight batch that failed on the way.
    const batch = await db.generationJob.create({ data: { type: "book.batch", payload: {}, status: "failed", error: "HTTP 429", userId: reading.userId, bookId: reading.id, finishedAt: new Date() } });
    const other = await db.generationJob.create({ data: { type: "sample.make", payload: {}, userId: reading.userId, runAfter: new Date(Date.now() - 3600_000) } });
    expect(await trySampleAgain(SOLO)).toEqual({ ok: true });
    expect((await db.generationJob.findUniqueOrThrow({ where: { id: batch.id } })).status).toBe("cancelled");
    expect(await claimNext("w1", 60)).toMatchObject({ pageId: three.id });
    // Back to how it was, to draw it on its own from the page's editor instead.
    await db.generationJob.delete({ where: { id: other.id } });
    await db.generationJob.updateMany({ where: { pageId: three.id, status: "running" }, data: { status: "failed", lockedBy: null, lockedUntil: null } });
    await db.page.update({ where: { id: three.id }, data: { imageStatus: "failed" } });
    await db.book.update({ where: { id: reading.id }, data: { status: "ready" } });
    await bookActions.artAction(null, form({ bookId: reading.id, pageId: three.id, mode: "redraw", note: "simpler" }));
    expect((await sampleState(SOLO)).at).toBe("making");
    expect((await sampleStages()).get(SOLO)).toBe("making");
    const drawing = await adminPage(SOLO);
    expect(drawing).toContain("being drawn again");
    expect(drawing).toContain("edit-sample");
    expect(drawing).not.toMatch(/publish-sample|try-sample-again|start-sample-over/);
    await work();
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect((await sampleStages()).get(SOLO)).toBe("finished");
    expect(await adminPage(SOLO)).toContain("publish-sample");
    // Published by the admin who drew it: a cover redrawn later doesn't say it still has to be published.
    expect(await publishSample(SOLO)).toEqual({ ok: true });
    const told = subjects().length;
    await goesTo(bookActions.redrawCoverAction(null, form({ bookId: reading.id, note: "" })));
    await work();
    expect(subjects()).toHaveLength(told);
  });

  it("without its cover, the book says so instead of that it is being painted", async () => {
    const book = await made();
    await db.book.update({ where: { id: book.id }, data: { coverImageKey: null } });
    await db.generationJob.create({ data: { type: "book.cover", payload: {}, status: "failed", error: "Gemini HTTP 503: overloaded", userId: book.userId, bookId: book.id, finishedAt: new Date() } });
    const html = await adminPage(SOLO);
    houseRules(html);
    expect(html).toContain("The cover has no picture yet");
    // The flipbook's empty cover says it didn't work, and "Painting this page..." only while it is being made.
    const cover = async () => (await buildBookView((await sampleState(SOLO)).book!, { screen: true })).cover.imageStatus;
    expect(await cover()).toBe("failed");
    await goesTo(bookActions.redrawCoverAction(null, form({ bookId: book.id, note: "brighter" })));
    expect((await sampleState(SOLO)).at).toBe("making");
    expect(await cover()).toBe("pending");
    await work();
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("a whole redraw after a cover redraw, and after a redraw that failed, shows as being drawn and leaves no old warning", async () => {
    quiet();
    const book = await made();
    await goesTo(bookActions.redrawCoverAction(null, form({ bookId: book.id, note: "" })));
    await work();
    const page = book.pages.find((p) => p.storyNumber === 3)!;
    const broken = vi.spyOn(getImageProvider(), "generateIllustration").mockRejectedValue(new Error("Gemini HTTP 503: overloaded"));
    await bookActions.artAction(null, form({ bookId: book.id, pageId: page.id, mode: "redraw", note: "" }));
    await work();
    broken.mockRestore();
    expect(await adminPage(SOLO)).toContain("sample-attention");
    await goesTo(bookActions.redrawWholeBookAction(form({ bookId: book.id, seen: "0" })));
    expect((await sampleState(SOLO)).at).toBe("making");
    expect((await sampleStages()).get(SOLO)).toBe("making");
    await work();
    expect((await sampleState(SOLO)).at).toBe("finished");
    expect(await adminPage(SOLO)).not.toContain("sample-attention");
  });

  it("a picture asked for on one sample is drawn before the other samples' waiting ones, and never pushes in front of a customer", async () => {
    const book = await made();
    const page = book.pages.find((p) => p.storyNumber === 2)!;
    const parent = await makeUser("waiting@example.com");
    const late = await makeUser("later@example.com");
    const ago = (s: number) => new Date(Date.now() - s * 1000);
    // Hours of samples are waiting, then one parent's whole book, then one drawing of another parent's.
    for (const s of [9000, 8000]) await db.generationJob.create({ data: { type: "sample.make", payload: {}, userId: book.userId, runAfter: ago(s) } });
    for (const s of [30, 20]) await db.generationJob.create({ data: { type: "page.illustrate", payload: {}, userId: parent.id, runAfter: ago(s) } });
    await db.generationJob.create({ data: { type: "character.sheet", payload: {}, userId: late.id, runAfter: ago(10) } });
    await bookActions.artAction(null, form({ bookId: book.id, pageId: page.id, mode: "redraw", note: "" }));
    const claimed = [];
    for (let i = 0; i < 6; i++) claimed.push((await claimNext("w1", 60))!);
    // Every parent's work first, in turns; then the picture just asked for, then the waiting samples.
    expect(claimed.map((j) => j.userId)).toEqual([parent.id, late.id, parent.id, book.userId, book.userId, book.userId]);
    expect(claimed[3].pageId).toBe(page.id);
  });

  it("the steps name the people in this book, not the ones chosen for the story since", async () => {
    const book = await made();
    const kept = SAMPLE_PEOPLE[SOLO];
    SAMPLE_PEOPLE[SOLO] = { ...kept, family: [{ ...kept.star, name: "Newcomer" }] };
    try {
      await goesTo(bookActions.redrawWholeBookAction(form({ bookId: book.id, seen: "0" })));
      const { steps } = await sampleProgress(SOLO, await sampleState(SOLO));
      expect(steps.filter((s) => s.label.startsWith("Drawing")).map((s) => s.label)).toEqual(["Drawing Nia"]);
    } finally {
      SAMPLE_PEOPLE[SOLO] = kept;
    }
  });

  it("an admin can redraw the whole book, whatever the samples cost that day, and is told only once that it is finished", async () => {
    const book = await made();
    process.env.DAILY_COST_CAP_USD = "0";
    resetConfigCache();
    try {
      expect(await goesTo(bookActions.redrawWholeBookAction(form({ bookId: book.id, seen: "0" })))).toBe(`/admin/samples/${SOLO}`);
      expect((await sampleState(SOLO)).at).toBe("making");
      const html = await adminPage(SOLO);
      houseRules(html);
      expect(html).toContain("Its pictures are being drawn again");
      await work();
    } finally {
      delete process.env.DAILY_COST_CAP_USD;
      resetConfigCache();
    }
    expect((await sampleState(SOLO)).at).toBe("finished");
    const now = await bookOf(SOLO);
    expect(now.coverImageKey).not.toBe(book.coverImageKey);
    expect(now.pages.filter((p) => p.kind === "story").every((p, i) => p.imageKey && p.imageKey !== book.pages.filter((x) => x.kind === "story")[i].imageKey)).toBe(true);
    expect(subjects().filter((x) => x.includes("is finished"))).toHaveLength(1);
  });

  it("an earlier version's book, from before Start over, can no longer be opened", async () => {
    const old = await made();
    expect((await bookEditor(session.user!, old.id)).sample).toBe(SOLO);
    await startSampleOver(SOLO);
    expect((await bookEditor(session.user!, old.id)).sample).toBeNull();
    await expect(editPage(old.id)).rejects.toThrow("not found");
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
      expect(await bookActions.artAction(null, form({ bookId: book.id, pageId: page.id, mode: "redraw", note: "" }))).toMatchObject({ ok: true });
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
      if (html.includes("sample-progress")) expect(html).toContain("Ready for you to read");
    }
    await work();
    html = await adminPage(STORY);
    houseRules(html);
    expect(html).toContain(`href="/books/${(await draftOf(STORY)).bookId}"`);
    expect(html).toContain("read-sample-story");
    expect(html).toContain("start-sample-over");
    expect(html).not.toContain("publish-sample");
    expect(await htmlOf(await AdminSamples())).toContain("Ready to read");
    await finish();

    html = await adminPage(STORY);
    houseRules(html);
    expect(html).toContain("publish-sample");
    expect(html).toContain("start-sample-over");
    expect(html).toContain("edit-sample");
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
    expect(list).not.toContain("Placeholder");
  });

  it("a story with no people yet keeps its placeholder and says so", async () => {
    const { [SOLO]: people } = SAMPLE_PEOPLE;
    delete SAMPLE_PEOPLE[SOLO];
    try {
      const html = await adminPage(SOLO);
      houseRules(html);
      expect(html).toContain("aren&#x27;t chosen yet");
      expect(html).not.toContain("make-sample");
      expect(await htmlOf(await AdminSamples())).toContain("Placeholder");
    } finally {
      SAMPLE_PEOPLE[SOLO] = people;
    }
    await expect(adminPage("no-such-story")).rejects.toThrow("not found");
  });
});
