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
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import type { SpeechProvider } from "@/lib/providers/speech/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { forgetSamples, sampleBook } from "@/lib/samples";
import { SAMPLES_EMAIL } from "@/lib/samples/account";
import { clipsOf, readSample, readSamples, SAMPLE_VOICE, sampleReadings } from "@/lib/samples/reading";
import { getStorage } from "@/lib/storage";
import { resetDb } from "./helpers";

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
  resetProviders({ speech: { name: "fake", model: "m1", speak } });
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
    expect({ ...book, voice: undefined }).toEqual({ ...JSON.parse(JSON.stringify(view())), voice: undefined });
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

  it("waits out a busy minute without paying twice, and keeps the phone's voice until every page is there", async () => {
    await publish("lumas-glow");
    let busy = 3;
    const speak = speaker();
    const real = speak.getMockImplementation()!;
    speak.mockImplementation(async (r) => {
      if (r.text === "The End" && busy-- > 0) throw new Error("Gemini speech request failed (HTTP 429)");
      return real(r);
    });
    await readSample("lumas-glow");
    await drainQueue({ maxJobs: 1 });
    expect((await sampleBook("lumas-glow"))!.voice).toBeUndefined();
    expect(await at()).toEqual(["making"]);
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
    expect(before).toContain("reads 1 of 2 published sample books");
    expect(before).toMatch(/Recording the last one costs about \$0\.\d\d, once/);
    expect(before.match(/Published\. Recorded/g)).toHaveLength(1);
    expect(before.match(/Published\. Not recorded/g)).toHaveLength(1);
    await readSamplesAction(null, new FormData());
    const during = await html();
    expect(during).toContain("and 1 more is being recorded");
    expect(during).not.toContain("read-samples");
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
  const ask = (story: string, file: string, range?: string) => GET(new Request("http://localhost/", { headers: range ? { range } : {} }), { params: Promise.resolve({ story, file }) });
  const FILE = clipsOf(view())[0].file;
  beforeEach(async () => {
    await publish("lumas-glow");
    await getStorage().put(`samples/lumas-glow/voice/${FILE}`, Buffer.from("0123456789"), "audio/mpeg");
  });

  it("sends it whole, to keep for good", async () => {
    const res = await ask("lumas-glow", FILE);
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({ "content-type": "audio/mpeg", "content-length": "10", "accept-ranges": "bytes", "cache-control": "public, max-age=31536000, immutable" });
    expect(await res.text()).toBe("0123456789");
  });

  it("sends the part an iPhone asks for", async () => {
    for (const [range, part, says] of [["bytes=0-1", "01", "bytes 0-1/10"], ["bytes=4-", "456789", "bytes 4-9/10"], ["bytes=8-99", "89", "bytes 8-9/10"], ["bytes=-3", "789", "bytes 7-9/10"]]) {
      const res = await ask("lumas-glow", FILE, range);
      expect([res.status, await res.text(), res.headers.get("content-range"), res.headers.get("content-length")], range).toEqual([206, part, says, String(part.length)]);
    }
    expect((await ask("lumas-glow", FILE, "bytes=10-")).status).toBe(416);
    expect((await ask("lumas-glow", FILE, "bytes=-")).status).toBe(200);
  });

  it("only for a story that is public now, and never another file", async () => {
    await getStorage().put(`samples/before-the-tide/voice/${FILE}`, Buffer.from("x"), "audio/mpeg");
    for (const [story, file] of [["before-the-tide", FILE], ["lumas-glow", "0".repeat(32)], ["lumas-glow", "../../secret"], ["lumas-glow", `${FILE}.mp3`], ["..", FILE]]) expect((await ask(story, file)).status, `${story}/${file}`).toBe(404);
  });
});
