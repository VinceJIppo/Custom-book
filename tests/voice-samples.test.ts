import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));

import AdminVoices from "@/app/admin/voices/page";
import { POST } from "@/app/api/voice-samples/route";
import type { PageView } from "@/lib/books/viewTypes";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { GEMINI_ENDPOINT } from "@/lib/providers/gemini/image";
import { GeminiSpeechProvider, geminiSpeechUsd } from "@/lib/providers/gemini/speech";
import { getSpeechProvider, resetProviders } from "@/lib/providers/registry";
import { MockSpeechProvider } from "@/lib/providers/speech/mock";
import { mp3Seconds, SpeechBusyError, wavSeconds, type SpeechProvider } from "@/lib/providers/speech/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { voiceEstimateUsd } from "@/lib/samples/reading";
import { makeVoice, MORE_VOICES, passageOf, READING_VOICES, scriptOf, voiceSamples } from "@/lib/samples/voices";
import { getStorage } from "@/lib/storage";
import { fakeSpeech, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(" ");
const page = (number: number, over: Partial<PageView>) => ({ number, kind: "story", text: "", storyNumber: null, ...over }) as PageView;
/** A spread's two halves carry the same words, and the pages before the story none of its own. */
const pages = [page(1, { kind: "title", text: "Title page" }), page(2, { half: "left", storyNumber: 1, text: words(40, "one") }), page(3, { half: "right", storyNumber: 1, text: words(40, "one") }), page(4, { storyNumber: 2, text: words(40, "two") }), page(5, { storyNumber: 3, text: words(40, "three") })];
const publish = (storyId: string, title: string, list = pages) =>
  db.sampleBook.create({ data: { storyId, bookId: "b", title, cover: "cover.webp", view: { title, pages: list } as unknown as object, version: "mabc123def456", contentKey: "k" } });
const wav = async () => (await new MockSpeechProvider().speak({ text: "", voice: "x", style: "" })).value.data;
/** One second at 64 kbps as Google and phones know it: MPEG 2, layer 3, 24 kHz. */
const mp3 = Buffer.concat([Buffer.from([0xff, 0xf3, 0x84, 0xc4]), Buffer.alloc(7996)]);
const ask = (body: unknown, headers: Record<string, string> = {}) => POST(new Request("http://localhost/api/voice-samples", { method: "POST", body: JSON.stringify(body), headers }) as never);

/** Stands in for Google, at 2 cents a voice. */
const speaker = (speak = vi.fn<SpeechProvider["speak"]>(async () => ({ value: { data: await wav(), mimeType: "audio/wav", seconds: 1 }, usage: { provider: "fake", costUsd: 0.02 } }))) => {
  resetProviders({ speech: fakeSpeech(speak) });
  return speak;
};

let admin: User;
let parent: User;
beforeEach(async () => {
  await resetDb();
  vi.stubEnv("ADMIN_EMAILS", ADMIN);
  resetConfigCache();
  resetProviders();
  await getStorage().deletePrefix("voice-samples/");
  admin = await db.user.create({ data: { email: ADMIN, ageConfirmedAt: new Date() } });
  parent = await db.user.create({ data: { email: "parent@storystar.test", ageConfirmedAt: new Date() } });
  session.user = admin;
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
  resetProviders();
});

describe("Google's voices", () => {
  const google = (respond: () => Response) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const speech = new GeminiSpeechProvider({ apiKey: "k", fetchImpl: (async (url: string, init: RequestInit) => (calls.push({ url, init }), respond())) as typeof fetch });
    return { speech, calls, speak: () => speech.speak({ text: "Once.", voice: "Sulafat", style: "warm" }) };
  };

  it("sends the words, the voice and the style apart, asks Google not to keep them, and reads the sound and its cost from the answer", async () => {
    // As Google answers: more data after the sound, which isn't part of how long it plays.
    const sound = Buffer.concat([await wav(), Buffer.from("C2PA"), Buffer.from([4, 0, 0, 0, 1, 2, 3, 4])]);
    const { calls, speak } = google(() => Response.json({ steps: [{ type: "model_output", content: [{ type: "audio", mime_type: "audio/wav", data: sound.toString("base64") }] }], usage: { total_input_tokens: 4, total_output_tokens: 25 } }));
    const r = await speak();
    expect(calls[0].url).toBe(GEMINI_ENDPOINT);
    expect(calls[0].init.headers).toMatchObject({ "x-goog-api-key": "k" });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      model: "gemini-3.8-flash-tts",
      input: [{ type: "user_input", content: [{ type: "text", text: "Once.", annotations: [{ type: "speech_metadata", style: "warm" }] }] }],
      response_format: { type: "audio", mime_type: "audio/mp3", bit_rate: 64_000 },
      generation_config: { speech_config: [{ voice: "Sulafat" }] },
      store: false,
    });
    expect(r.value).toMatchObject({ mimeType: "audio/wav", seconds: 1 });
    expect(r.value.data.equals(sound)).toBe(true);
    expect(wavSeconds(sound)).toBe(1);
    expect(r.usage).toMatchObject({ inputTokens: 4, outputTokens: 25, costUsd: geminiSpeechUsd(1, 5) });
  });

  it("are asked for as a small MP3, and as the larger file only when Google refuses that", async () => {
    const answer = (data: Buffer) => Response.json({ steps: [{ type: "model_output", content: [{ type: "audio", data: data.toString("base64") }] }] });
    const small = google(() => answer(mp3));
    expect((await small.speak()).value).toMatchObject({ mimeType: "audio/mpeg", seconds: 1 });
    expect(small.calls).toHaveLength(1);

    const sound = await wav();
    const formats: unknown[] = [];
    const speech = new GeminiSpeechProvider({
      apiKey: "k",
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const { response_format: f } = JSON.parse(String(init.body));
        formats.push(f.mime_type ?? "default");
        return f.mime_type ? new Response("no such format", { status: 400 }) : answer(sound);
      }) as typeof fetch,
    });
    for (const text of ["Once.", "Twice."]) expect((await speech.speak({ text, voice: "Achird", style: "warm" })).value.mimeType).toBe("audio/wav");
    // Refused once, it isn't asked for again.
    expect(formats).toEqual(["audio/mp3", "default", "default"]);
  });

  it("know how long an MP3 plays from its first frame, also after a title block", () => {
    expect(mp3Seconds(mp3)).toBe(1);
    expect(mp3Seconds(Buffer.concat([Buffer.from("ID3"), Buffer.from([4, 0, 0, 0, 0, 1, 2]), Buffer.alloc(130), mp3]))).toBe(1);
    // MPEG 1 at 128 kbps.
    expect(mp3Seconds(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(15_996)]))).toBe(1);
    for (const no of [Buffer.alloc(0), Buffer.from("not a sound at all"), Buffer.from([0xff, 0xf3, 0xf4, 0xc4])]) expect(mp3Seconds(no)).toBeNull();
  });

  it("costs what Google's price list says from January 2027: $0.0045 for ten seconds", () => {
    expect(geminiSpeechUsd(10, 0)).toBeCloseTo(0.0045, 6);
  });

  it("says why it was refused, and which refusals are worth another try", async () => {
    const refused = await google(() => new Response("bad voice", { status: 400 })).speak().catch((e) => e);
    expect(refused).toBeInstanceOf(PermanentProviderError);
    expect(refused.message).toContain("HTTP 400): bad voice");
    const busy = await google(() => new Response("busy", { status: 429 })).speak().catch((e) => e);
    expect(busy).toBeInstanceOf(SpeechBusyError);
    const down = await google(() => new Response("down", { status: 503 })).speak().catch((e) => e);
    for (const no of [PermanentProviderError, SpeechBusyError]) expect(down).not.toBeInstanceOf(no);
    for (const steps of [[], [{ type: "model_output", content: [{ type: "text", text: "no" }] }], [{ type: "model_output", content: [{ type: "audio", data: "AAAA" }] }]])
      await expect(google(() => Response.json({ steps })).speak()).rejects.toThrow("without any sound");
  });

  it("are used only with a Google key, and never when pictures are set to the Mock", () => {
    const named = (env: Record<string, string>) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      resetConfigCache();
      resetProviders();
      return getSpeechProvider().name;
    };
    expect(named({ GEMINI_API_KEY: "" })).toBe("mock");
    expect(named({ GEMINI_API_KEY: "k", IMAGE_PROVIDER: "auto" })).toBe("gemini");
    expect(named({ GEMINI_API_KEY: "k", IMAGE_PROVIDER: "mock" })).toBe("mock");
  });
});

describe("what the voices read", () => {
  it("is the title and whole pages from the first, each spread once, until there is enough to judge by", () => {
    expect(passageOf({ title: "Theo and the Twisty Tree", pages })).toEqual(["Theo and the Twisty Tree.", words(40, "one"), words(40, "two")]);
  });

  it("pauses where a page turns, and keeps marks that mean something to the voice out of the words", () => {
    expect(scriptOf(["A <b> title.", "He |shouted| hello."])).toBe("A  b  title.\n<long pause>\nHe  shouted  hello.");
  });

  it("is estimated on the high side, and is free with no Google voices", () => {
    expect(voiceEstimateUsd([words(100, "word")])).toBe(0);
    speaker();
    // 120 words are taken to last a minute.
    expect(voiceEstimateUsd([words(120, "word")])).toBeCloseTo(0.0271, 3);
  });
});

it("lists all 30 of Google's ready-made voices once", () => {
  const all = [...READING_VOICES, ...MORE_VOICES];
  expect([all.length, new Set(all.map((v) => v.id)).size]).toEqual([30, 30]);
});

describe("making the voices", () => {
  it("makes each voice once, keeps it, and counts what it cost as the admin's own use", async () => {
    await publish("lumas-glow", "Luma");
    const speak = speaker();
    expect((await voiceSamples("lumas-glow", admin.id))!.voices.map((v) => v.url)).toEqual([null, null, null, null]);
    // Pressed twice at once, then again later: paid once.
    const [a, b] = await Promise.all([makeVoice("lumas-glow", "sulafat", admin.id), makeVoice("lumas-glow", "sulafat", admin.id)]);
    const again = await makeVoice("lumas-glow", "sulafat", admin.id);
    expect([a.ok, b.ok, again.ok]).toEqual([true, true, true]);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0][0]).toMatchObject({ voice: "Sulafat", text: scriptOf(passageOf({ title: "Luma", pages })) });
    expect(await db.spendLog.findMany({ select: { userId: true, admin: true, costUsd: true, kind: true } })).toEqual([{ userId: admin.id, admin: true, costUsd: 0.02, kind: "voice.sample" }]);
    const { voices } = (await voiceSamples("lumas-glow", admin.id))!;
    expect(voices.map((v) => !!v.url)).toEqual([true, false, false, false]);
  });

  it("makes a new one when the published words change, and never plays the old words", async () => {
    await publish("lumas-glow", "Luma");
    const speak = speaker();
    await makeVoice("lumas-glow", "sulafat", admin.id);
    await db.sampleBook.update({ where: { storyId: "lumas-glow" }, data: { view: { title: "Luma", pages: [page(1, { storyNumber: 1, text: "New words." })] } as unknown as object } });
    expect((await voiceSamples("lumas-glow", admin.id))!.voices[0].url).toBeNull();
    await makeVoice("lumas-glow", "sulafat", admin.id);
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it("tells the admin why one failed, charges nothing for it, and can be tried again", async () => {
    await publish("lumas-glow", "Luma");
    const speak = speaker();
    speak.mockRejectedValueOnce(new Error("Gemini speech request failed (HTTP 429): busy"));
    expect(await makeVoice("lumas-glow", "sulafat", admin.id)).toEqual({ ok: false, message: "This voice couldn't be made. Gemini speech request failed (HTTP 429): busy" });
    expect(await db.spendLog.count()).toBe(0);
    expect((await makeVoice("lumas-glow", "sulafat", admin.id)).ok).toBe(true);
  });

  it("keeps a voice that was paid for when its cost can't be written down, so it is never paid for again", async () => {
    await publish("lumas-glow", "Luma");
    const speak = speaker();
    const lost = vi.spyOn(db.spendLog, "create").mockRejectedValueOnce(new Error("the database is restarting"));
    expect((await makeVoice("lumas-glow", "sulafat", admin.id)).ok).toBe(true);
    expect(lost).toHaveBeenCalledTimes(1);
    lost.mockRestore();
    expect((await makeVoice("lumas-glow", "sulafat", admin.id)).ok).toBe(true);
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it("still opens the page when storage can't say what is there, and pays for nothing until it can", async () => {
    await publish("lumas-glow", "Luma");
    const speak = speaker();
    const down = vi.spyOn(getStorage(), "exists").mockRejectedValue(new Error("storage is down"));
    expect((await voiceSamples("lumas-glow", admin.id))!.voices.map((v) => v.url)).toEqual([null, null, null, null]);
    expect((await makeVoice("lumas-glow", "sulafat", admin.id)).ok).toBe(false);
    expect(speak).not.toHaveBeenCalled();
    down.mockRestore();
  });

  it("is for admins on the site itself, and only for a published sample and a voice on the list", async () => {
    await publish("lumas-glow", "Luma");
    const speak = speaker();
    const good = { story: "lumas-glow", voice: "sulafat" };
    session.user = parent;
    expect((await ask(good)).status).toBe(404);
    session.user = null;
    expect((await ask(good)).status).toBe(404);
    session.user = admin;
    expect((await ask(good, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await ask({ ...good, voice: "" })).status).toBe(400);
    for (const voice of ["Puck", "yours", "constructor"]) expect(await (await ask({ ...good, voice })).json()).toEqual({ ok: false, message: "This voice isn't here any more. Reload the page." });
    expect((await ask({ ...good, story: "../users" })).status).toBe(400);
    expect(await (await ask({ ...good, story: "snow-house" })).json()).toMatchObject({ ok: false });
    expect(speak).not.toHaveBeenCalled();
    const res = await ask(good, { "sec-fetch-site": "same-origin" });
    expect([res.status, res.headers.get("cache-control"), (await res.json()).ok]).toEqual([200, "no-store", true]);
  });
});

describe("/admin/voices", () => {
  const html = async (story?: string) => renderToStaticMarkup(createElement("div", null, await AdminVoices({ searchParams: Promise.resolve({ story }) })));

  it("is not found for anyone but an admin", async () => {
    session.user = parent;
    await expect(html()).rejects.toThrow("not found");
  });

  it("points to the sample books when none is published", async () => {
    expect(await html()).toContain('href="/admin/samples"');
  });

  it("lists every voice, the words they read and the cost, and offers to make only what isn't there", async () => {
    await publish("lumas-glow", "Luma");
    await publish("before-the-tide", "The Tide");
    speaker();
    const page = await html("lumas-glow");
    for (const v of READING_VOICES) expect(page).toContain(`Google&#x27;s ${v.voice}`);
    expect(page).toContain(words(40, "one"));
    expect(page.match(/Chosen for the sample books/g)).toHaveLength(1);
    expect(page).toMatch(/About \$0\.\d\d for each voice, or \$0\.\d\d for all 4\./);
    expect(page).toContain("Make all 4");
    for (const v of READING_VOICES) expect(page).toContain(`aria-label="Make: ${v.about}, ${v.voice}"`);
    // The rest are a fold away, closed until one of them was made.
    const fold = (html: string) => /<details[^>]*data-testid="more-voices"[^>]*>/.exec(html)![0];
    expect(fold(page)).not.toContain("open");
    for (const v of MORE_VOICES) expect(page).toContain(`Google&#x27;s ${v.voice}`);
    expect(page.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(page).not.toMatch(/[\u2013\u2014]/);
    for (const v of READING_VOICES.slice(1)) await makeVoice("lumas-glow", v.id, admin.id);
    // One left has its own button, and no second one for all.
    const one = await html("lumas-glow");
    expect(one).not.toContain("Make all");
    expect(one).toContain('data-testid="make-sulafat"');
    await makeVoice("lumas-glow", "sulafat", admin.id);
    const done = await html("lumas-glow");
    expect(done).not.toContain("Make all");
    expect(done.match(/data-testid="play-/g)).toHaveLength(4);
    expect(fold(done)).not.toContain("open");
    expect((await makeVoice("lumas-glow", "puck", admin.id)).ok).toBe(true);
    expect(fold(await html("lumas-glow"))).toContain("open");
    // A story that isn't there opens the first one instead.
    expect(await html("nope")).toContain("What they read");
    // With tones instead of Google's voices, the page says so and names no price.
    resetProviders();
    const tones = await html("lumas-glow");
    expect(tones).toContain("costs nothing");
    expect(tones).not.toContain("$");
  });
});
