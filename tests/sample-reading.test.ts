import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: () => {} }));

import AdminSamples from "@/app/admin/samples/page";
import { readSamplesAction } from "@/app/admin/samples/actions";
import { GET } from "@/app/samples/[story]/voice/[file]/route";
import { wordsAt, type BookView, type PageView } from "@/lib/books/viewTypes";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { claimNext } from "@/lib/jobs/queue";
import { drainQueue, runJob } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { SpeechBusyError, type SpeechProvider } from "@/lib/providers/speech/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { forgetSamples, sampleBook } from "@/lib/samples";
import { SAMPLES_EMAIL } from "@/lib/samples/account";
import { clipsOf, readSample, readSamples, SAMPLE_VOICE, sampleReadings } from "@/lib/samples/reading";
import { getStorage } from "@/lib/storage";
import { fakeSpeech, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const page = (number: number, over: Partial<PageView>) => ({ number, kind: "story", text: "", storyNumber: null, ...over }) as PageView;
const PAGES = [
  page(1, { kind: "belongsTo", text: "Luma" }),
  page(2, { kind: "dedication", text: "For <everyone> up late" }),
  page(3, { kind: "title" }),
  page(4, { half: "left", storyNumber: 1, text: "Luma saw a light." }),
  page(5, { half: "right", storyNumber: 1, text: "Luma saw a light." }),
  page(6, { storyNumber: 2, text: "" }),
  page(7, { storyNumber: 3, text: "Luma saw a light." }),
  page(8, { kind: "theEnd" }),
  page(9, { kind: "about", text: "Small print" }),
];
const view = (over: Partial<BookView> = {}) => ({ title: "Luma's Glow", coverLine: "Starring Luma", backBlurb: "A light by the shed.", pages: PAGES, ...over }) as BookView;
/** Belongs to, dedication, title, two pages with the same words, The End and the covers. */
const SOUNDS = 7;
const publish = async (storyId: string, over: Partial<BookView> = {}, version = "mabc123def456") => {
  const data = { bookId: "b", title: "Luma's Glow", cover: "cover.webp", view: view(over) as unknown as object, version, contentKey: "k" };
  await db.sampleBook.upsert({ where: { storyId }, create: { storyId, ...data }, update: data });
  forgetSamples();
};
/** Stands in for Google, at a cent a page. */
const speaker = (speak = vi.fn<SpeechProvider["speak"]>(async ({ text }) => ({ value: { data: Buffer.from(`sound of ${text}`), mimeType: "audio/mpeg", seconds: 2 }, usage: { provider: "fake", costUsd: 0.01 } }))) => {
  resetProviders({ speech: fakeSpeech(speak) });
  return speak;
};
/** Runs what is queued, whenever a try is due. */
const run = async () => {
  for (let i = 0; i < 12; i++) {
    await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(0) } });
    if (!(await drainQueue())) return;
  }
};
const spent = async () => {
  const owner = await db.user.findUnique({ where: { email: SAMPLES_EMAIL } });
  return (await db.spendLog.findMany()).map((s) => ({ ours: s.userId === owner?.id, kind: s.kind, usd: s.costUsd }));
};
const at = async (id?: string) => (await sampleReadings(id)).map((r) => r.at);

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("ADMIN_EMAILS", ADMIN);
  resetConfigCache();
  resetProviders();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await getStorage().deletePrefix("samples/");
  session.user = await db.user.create({ data: { email: ADMIN, ageConfirmedAt: new Date() } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfigCache();
  resetProviders();
});

describe("what is read where", () => {
  it("is the words on the covers and on every kind of page, a spread's once", () => {
    const said = (["front", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "back"] as const).map((s) => wordsAt(view(), s));
    expect(said).toEqual(["Luma's Glow. Starring Luma.", "This book belongs to Luma", "For <everyone> up late", "Luma's Glow", "Luma saw a light.", "", "", "Luma saw a light.", "The End", "", "", "A light by the shed."]);
  });

  it("has one recording for each, named after its words, with marks that mean something to the voice taken out", () => {
    const clips = clipsOf(view());
    expect(clips.map((c) => c.spot)).toEqual(["front", 1, 2, 3, 4, 7, 8, "back"]);
    expect(clips.find((c) => c.spot === 2)!.words).toBe("For  everyone  up late");
    const file = (spot: number) => clips.find((c) => c.spot === spot)!.file;
    expect(file(4)).toBe(file(7));
    expect(new Set(clips.map((c) => c.file)).size).toBe(SOUNDS);
  });
});

describe("recording the published samples", () => {
  it("is started once, reads every page in the Friendly voice, and gives the book all of them together", async () => {
    await publish("lumas-glow");
    await publish("before-the-tide", { title: "The Tide" });
    const speak = speaker();
    expect(await at()).toEqual(["none", "none"]);
    await Promise.all([readSamples(), readSamples()]);
    expect(await at()).toEqual(["making", "making"]);
    expect(await db.generationJob.count()).toBe(2);
    expect((await sampleBook("lumas-glow"))!.voice).toBeUndefined();
    await run();
    expect(await at()).toEqual(["read", "read"]);
    expect(speak).toHaveBeenCalledTimes(SOUNDS * 2);
    expect(new Set(speak.mock.calls.map(([r]) => r.voice))).toEqual(new Set([SAMPLE_VOICE]));
    const book = (await sampleBook("lumas-glow"))!;
    expect(book.voice).toEqual(Object.fromEntries(clipsOf(view()).map((c) => [c.spot, `/samples/lumas-glow/voice/${c.file}`])));
    expect({ ...book, voice: undefined }).toEqual({ ...JSON.parse(JSON.stringify(view())), voice: undefined, voiceSpeed: 1 });
    // Its cost is the site's own.
    expect(await spent()).toEqual(Array(2).fill({ ours: true, kind: "sample.voice", usd: 0.07 }));
    await readSamples();
    await run();
    expect(speak).toHaveBeenCalledTimes(SOUNDS * 2);
  });

  it("records only the pages that changed when the sample is published again", async () => {
    await publish("lumas-glow");
    const speak = speaker();
    await readSample("lumas-glow");
    await run();
    speak.mockClear();
    await publish("lumas-glow", { pages: PAGES.map((p) => (p.number === 7 ? { ...p, text: "Luma laughed." } : p)) }, "mnew123def456");
    expect(await at("lumas-glow")).toEqual(["none"]);
    await readSample("lumas-glow");
    await run();
    expect(speak.mock.calls.map(([r]) => r.text)).toEqual(["Luma laughed."]);
    expect(await at("lumas-glow")).toEqual(["read"]);
  });

  it("a book published again while it is being recorded gets its own recordings, never the earlier book's", async () => {
    await publish("lumas-glow");
    speaker();
    await readSample("lumas-glow");
    await publish("lumas-glow", { title: "Another Glow" }, "mnew123def456");
    await run();
    expect((await sampleBook("lumas-glow"))!.voice).toBeUndefined();
    await readSample("lumas-glow");
    await run();
    expect(await at("lumas-glow")).toEqual(["read"]);
  });

  it("waits as long as Google is busy, without using its tries or paying twice", async () => {
    await publish("lumas-glow");
    const speak = speaker();
    const real = speak.getMockImplementation()!;
    let asked = 0;
    // Only every fourth request is let through, and at first none.
    speak.mockImplementation(async (r) => {
      if (++asked < 24 || asked % 4) throw new SpeechBusyError("Gemini speech request failed (HTTP 429)");
      return real(r);
    });
    await readSample("lumas-glow");
    const waits: number[] = [];
    for (let i = 0; i < 40 && (await at())[0] === "making"; i++) {
      await db.generationJob.updateMany({ data: { runAfter: new Date(0) } });
      await drainQueue({ maxJobs: 1 });
      const [job] = await db.generationJob.findMany();
      if (job.status !== "queued") break;
      expect(job.attempts).toBe(0);
      waits.push(Math.round((job.runAfter.getTime() - Date.now()) / 60_000));
      expect((await sampleReadings())[0]).toMatchObject({ at: "making", waiting: true, problem: null });
    }
    expect(waits.slice(0, 8)).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);
    // A page that got through starts the waits over.
    expect(waits.slice(12)).toContain(1);
    expect(await at()).toEqual(["read"]);
    expect((await spent()).reduce((sum, s) => sum + s.usd, 0)).toBeCloseTo(SOUNDS / 100, 6);
  });

  it("gives up on a Google that stays busy for a day, and Try again starts the waits over", async () => {
    await publish("lumas-glow");
    const speak = speaker(vi.fn<SpeechProvider["speak"]>(async () => { throw new SpeechBusyError("Gemini speech request failed (HTTP 429)"); }));
    await readSample("lumas-glow");
    for (let i = 0; i < 60 && (await at())[0] === "making"; i++) await run();
    expect((await sampleReadings())[0]).toMatchObject({ at: "stopped", waiting: false, problem: "Gemini speech request failed (HTTP 429)" });
    expect(speak.mock.calls.length).toBeGreaterThan(30);
    await readSample("lumas-glow");
    await db.generationJob.updateMany({ data: { runAfter: new Date(0) } });
    await drainQueue({ maxJobs: 1 });
    expect(await db.generationJob.findFirst()).toMatchObject({ status: "queued", payload: { busy: 1 } });
  });

  it("is one book at a time, also when two start together", async () => {
    for (const id of ["lumas-glow", "before-the-tide", "every-beat"]) await publish(id);
    let now = 0;
    let most = 0;
    const speak = speaker();
    const real = speak.getMockImplementation()!;
    speak.mockImplementation(async (r) => {
      most = Math.max(most, ++now);
      await new Promise((done) => setTimeout(done, 20));
      now--;
      return real(r);
    });
    await readSamples();
    const jobs = [await claimNext("w", 60), await claimNext("w", 60), await claimNext("w", 60)];
    await db.generationJob.updateMany({ data: { startedAt: new Date() } });
    const same = await db.generationJob.findMany();
    await Promise.all(same.map((j) => runJob(j)));
    expect(jobs.every(Boolean)).toBe(true);
    expect((await at()).sort()).toEqual(["making", "making", "read"]);
    const waiting = await db.generationJob.findMany({ where: { status: "queued" } });
    for (const w of waiting) expect(w).toMatchObject({ attempts: 0, error: null });
    expect((await sampleReadings()).some((r) => r.waiting)).toBe(false);
    expect(waiting).toHaveLength(2);
    await run();
    expect(await at()).toEqual(["read", "read", "read"]);
    expect(most).toBe(2);
    expect(speak).toHaveBeenCalledTimes(SOUNDS * 3);
  });

  it("buys nothing more for a sample published again or taken down while it is recorded", async () => {
    for (const change of [() => publish("lumas-glow", { title: "Another Glow" }, "mnew123def456"), () => db.sampleBook.deleteMany()]) {
      await publish("lumas-glow");
      const speak = speaker();
      const real = speak.getMockImplementation()!;
      speak.mockImplementation(async (r) => {
        if (speak.mock.calls.length === 1) await change();
        return real(r);
      });
      await readSample("lumas-glow");
      await run();
      expect(speak.mock.calls.length).toBeLessThanOrEqual(2);
      expect((await sampleBook("lumas-glow"))?.voice).toBeUndefined();
      // What it had bought by then is still charged.
      expect((await spent()).at(-1)!.usd).toBeCloseTo(speak.mock.calls.length / 100, 6);
      await getStorage().deletePrefix("samples/");
      await db.generationJob.deleteMany();
    }
  });

  it("can be asked for again when a finished job's recordings aren't the book's any more, at no cost", async () => {
    await publish("lumas-glow");
    const speak = speaker();
    await readSample("lumas-glow");
    await run();
    await db.sampleBook.update({ where: { storyId: "lumas-glow" }, data: { view: view({ voice: { front: "/samples/lumas-glow/voice/another" } }) as unknown as object } });
    // Housekeeping empties what an old job was given.
    await db.generationJob.updateMany({ data: { payload: {} } });
    expect(await at()).toEqual(["none"]);
    await readSamples("lumas-glow");
    await run();
    expect(await at()).toEqual(["read"]);
    expect(speak).toHaveBeenCalledTimes(SOUNDS);
  });

  it("tries again after a passing failure without paying twice, and keeps the phone's voice until every page is there", async () => {
    await publish("lumas-glow");
    let busy = 3;
    const speak = speaker();
    const real = speak.getMockImplementation()!;
    speak.mockImplementation(async (r) => {
      if (r.text === "The End" && busy-- > 0) throw new Error("Gemini speech request failed (HTTP 503)");
      return real(r);
    });
    await readSample("lumas-glow");
    await drainQueue({ maxJobs: 1 });
    expect((await sampleBook("lumas-glow"))!.voice).toBeUndefined();
    // Not Google being busy: the admin isn't told so.
    expect(await sampleReadings()).toMatchObject([{ at: "making", waiting: false }]);
    await run();
    expect(await at()).toEqual(["read"]);
    expect(speak).toHaveBeenCalledTimes(SOUNDS + 3);
    expect((await spent()).reduce((sum, s) => sum + s.usd, 0)).toBeCloseTo(SOUNDS / 100, 6);
  });

  it("says why it stopped, and Try again carries on from where it was", async () => {
    await publish("lumas-glow");
    const speak = speaker();
    const real = speak.getMockImplementation()!;
    speak.mockImplementation(async (r) => {
      if (r.text === "A light by the shed.") throw new PermanentProviderError("Gemini speech request failed (HTTP 403): no");
      return real(r);
    });
    await readSamples("lumas-glow");
    await run();
    expect(await sampleReadings()).toMatchObject([{ storyId: "lumas-glow", at: "stopped", problem: "Gemini speech request failed (HTTP 403): no" }]);
    expect((await sampleBook("lumas-glow"))!.voice).toBeUndefined();
    const before = speak.mock.calls.length;
    speak.mockImplementation(real);
    expect(await readSamplesAction(null, new FormData())).toMatchObject({ ok: true });
    await run();
    expect(await at()).toEqual(["read"]);
    expect(speak.mock.calls.length - before).toBe(1);
  });

  it("asks again for a page that was cut off or ran on, three times at most", async () => {
    for (const seconds of [0.1, 200]) {
      await publish("lumas-glow", { title: `Glow ${seconds}` }, `m${seconds}abcdefgh`.replace(".", ""));
      const speak = speaker(vi.fn<SpeechProvider["speak"]>(async ({ text }) => ({ value: { data: Buffer.from("x"), mimeType: "audio/mpeg", seconds: text === "A light by the shed." ? seconds : 2 }, usage: { provider: "fake", costUsd: 0.01 } })));
      await readSample("lumas-glow");
      await run();
      expect((await sampleReadings())[0]).toMatchObject({ at: "stopped", problem: expect.stringMatching(/The voice took \d+ seconds for 5 words/) });
      expect(speak.mock.calls.filter(([r]) => r.text === "A light by the shed.")).toHaveLength(3);
      await getStorage().deletePrefix("samples/");
    }
  });

  it("never makes tones: a copy of the site without Google's voices leaves Read to the phone", async () => {
    await publish("lumas-glow");
    expect(await sampleReadings()).toEqual([]);
    await readSamples();
    await readSample("lumas-glow");
    expect(await db.generationJob.count()).toBe(0);
  });
});

describe("the admin's list of samples", () => {
  const html = async () => renderToStaticMarkup(createElement("div", null, await AdminSamples()));

  it("says how many are recorded, what the rest cost, and starts them", async () => {
    await publish("lumas-glow");
    await publish("before-the-tide");
    expect(await html()).not.toContain("sample-readings");
    speaker();
    await readSamples("lumas-glow");
    await run();
    const before = await html();
    expect(before).toContain("reads 1 of 2 published sample books. Until a book is recorded, Read uses");
    expect(before).toMatch(/Recording the last one costs about \$0\.\d\d, once/);
    expect(before.match(/Published\. Recorded/g)).toHaveLength(1);
    expect(before.match(/Published\. Not recorded/g)).toHaveLength(1);
    await readSamplesAction(null, new FormData());
    const during = await html();
    expect(during).toContain("and 1 more is being recorded");
    expect(during).not.toContain("read-samples");
    await run();
    expect(await html()).toContain("reads 2 of 2 published sample books.</p>");
  });

  it("is for admins only", async () => {
    await publish("lumas-glow");
    speaker();
    session.user = await db.user.create({ data: { email: "parent@storystar.test", ageConfirmedAt: new Date() } });
    await expect(readSamplesAction(null, new FormData())).rejects.toThrow("redirect /");
    expect(await db.generationJob.count()).toBe(0);
  });
});

describe("playing a recording", () => {
  const ask = (story: string, file: string) => GET(new Request("http://localhost/"), { params: Promise.resolve({ story, file }) });
  const FILE = clipsOf(view())[0].file;

  it("sends the player on to the file in storage, with a link that runs out", async () => {
    await publish("lumas-glow");
    const res = await ask("lumas-glow", FILE);
    expect([res.status, res.headers.get("cache-control")]).toEqual([307, "no-store"]);
    expect(res.headers.get("location")).toBe(await getStorage().signedUrl(`samples/lumas-glow/voice/${FILE}`, 3600));
  });

  it("only for a story that is public now, and never another file", async () => {
    await publish("lumas-glow");
    const link = vi.spyOn(getStorage(), "signedUrl");
    for (const [story, file] of [["before-the-tide", FILE], ["lumas-glow", "../../secret"], ["lumas-glow", `${FILE}.mp3`], ["..", FILE], ["lumas-glow", ""]]) expect((await ask(story, file)).status, `${story}/${file}`).toBe(404);
    await db.sampleBook.deleteMany();
    forgetSamples();
    expect((await ask("lumas-glow", FILE)).status).toBe(404);
    expect(link).not.toHaveBeenCalled();
  });
});
