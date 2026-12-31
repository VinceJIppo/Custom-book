import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ push: () => {}, refresh: () => {} }) }));

import AdminVoices from "@/app/admin/voices/page";
import { DELETE, POST } from "@/app/api/own-voice/route";
import { POST as makeRoute } from "@/app/api/voice-samples/route";
import { deleteAccount, sweepDeletedAccount } from "@/lib/accounts/deleteAccount";
import { wavFile } from "@/lib/audio/wav";
import type { PageView } from "@/lib/books/viewTypes";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { bytesAsText } from "@/lib/images/photoText";
import { GEMINI_ENDPOINT } from "@/lib/providers/gemini/image";
import { GeminiSpeechProvider } from "@/lib/providers/gemini/speech";
import { resetProviders } from "@/lib/providers/registry";
import { wavSeconds, type SpeechProvider } from "@/lib/providers/speech/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { copyOwnVoice, deleteOwnVoice, ownVoice, ownVoiceFiles } from "@/lib/samples/ownVoice";
import { CONSENT_SENTENCE, OWN_VOICE, talkText } from "@/lib/samples/ownVoiceRules";
import { makeVoice, voiceSamples } from "@/lib/samples/voices";
import { getStorage } from "@/lib/storage";
import { fakeSpeech, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const OTHER = "helper@storystar.test";
const STORY = "lumas-glow";
const sound = (seconds: number) => Buffer.from(wavFile(new Float32Array(seconds * 24_000).fill(0.2), 24_000));
const TALK = sound(15);
const CONSENT = sound(7);
const publish = (storyId: string) => {
  const pages = [1, 2, 3].map((n) => ({ number: n, kind: "story", storyNumber: n, text: `Page ${n} of ${storyId}. ${"One two three four. ".repeat(8)}` })) as unknown as PageView[];
  return db.sampleBook.create({ data: { storyId, bookId: "b", title: "Luma", cover: "cover.webp", view: { title: "Luma", pages } as unknown as object, version: "mabc123def456", contentKey: "k" } });
};
/** Stands in for Google: numbers its copies, and reads at 2 cents a time. */
const google = (over: Partial<SpeechProvider> = {}) => {
  let n = 0;
  const speak = vi.fn<SpeechProvider["speak"]>(async ({ voice }) => ({ value: { data: Buffer.from(`read by ${voice}`), mimeType: "audio/mpeg", seconds: 30 }, usage: { provider: "fake", costUsd: 0.02 } }));
  const copyVoice = vi.fn<SpeechProvider["copyVoice"]>(async () => `voice_${++n}`);
  const deleteVoice = vi.fn<SpeechProvider["deleteVoice"]>(async () => {});
  const speech = fakeSpeech(speak, { copyVoice, deleteVoice, ...over });
  resetProviders({ speech });
  return { speak, copyVoice, deleteVoice };
};
const heard = async (user: User) => (await voiceSamples(STORY, user.id))!.own;
const kept = () => db.siteState.findMany({ where: { key: { startsWith: "own-voice:" } } });

let admin: User;
let other: User;
beforeEach(async () => {
  await resetDb();
  await db.siteState.deleteMany();
  vi.stubEnv("ADMIN_EMAILS", `${ADMIN},${OTHER}`);
  resetConfigCache();
  resetProviders();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  [admin, other] = await Promise.all([ADMIN, OTHER].map((email) => db.user.create({ data: { email, ageConfirmedAt: new Date() } })));
  await getStorage().deletePrefix("users/");
  await publish(STORY);
  session.user = admin;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfigCache();
  resetProviders();
});

describe("an admin's own voice", () => {
  it("is copied once, reads the story for that admin alone, and leaves no recording here", async () => {
    const { copyVoice, speak } = google();
    expect(await heard(admin)).toBeNull();
    expect(await copyOwnVoice(admin.id, TALK, CONSENT)).toEqual({ ok: true });
    expect(copyVoice).toHaveBeenCalledWith({ talk: TALK, consent: CONSENT });
    expect(await heard(admin)).toEqual({ url: null });

    const made = await makeVoice(STORY, OWN_VOICE, admin.id);
    expect(made.ok).toBe(true);
    expect(speak.mock.calls.map(([r]) => r.voice)).toEqual(["voice_1"]);
    expect((await heard(admin))!.url).toBe((made as { url: string }).url);
    // Heard again for nothing, and in the admin's own files.
    await makeVoice(STORY, OWN_VOICE, admin.id);
    expect(speak).toHaveBeenCalledTimes(1);
    expect((await db.spendLog.findMany()).map((s) => [s.userId, s.costUsd])).toEqual([[admin.id, 0.02]]);
    expect((made as { url: string }).url).toContain(`users/${admin.id}/reading-voice/${STORY}/`);

    // Another admin has none, and can't have it read either.
    expect(await heard(other)).toBeNull();
    expect(await makeVoice(STORY, OWN_VOICE, other.id)).toMatchObject({ ok: false, message: expect.stringContaining("isn't here any more") });
    // Only Google's name for it is kept.
    expect((await kept()).map((s) => [s.key, JSON.parse(s.value)])).toEqual([[`own-voice:${admin.id}`, { id: "voice_1", provider: "fake" }]]);
  });

  it("is never copied from recordings that are too short, too long or no sound at all", async () => {
    const { copyVoice } = google();
    for (const [talk, consent, says] of [[sound(8), CONSENT, "10 to 30 seconds"], [sound(32), CONSENT, "10 to 30 seconds"], [Buffer.from("no"), CONSENT, "first recording"], [TALK, sound(1), "whole sentence"], [TALK, sound(25), "whole sentence"]] as const)
      expect(await copyOwnVoice(admin.id, talk, consent)).toEqual({ ok: false, message: expect.stringContaining(says) });
    expect(copyVoice).not.toHaveBeenCalled();
  });

  it("says why Google refused, and can be tried again", async () => {
    const { copyVoice } = google();
    copyVoice.mockRejectedValueOnce(new PermanentProviderError("Google answered (HTTP 400): the speakers don't match"));
    expect(await copyOwnVoice(admin.id, TALK, CONSENT)).toEqual({ ok: false, message: "Your voice couldn't be made. Google answered (HTTP 400): the speakers don't match" });
    expect(await kept()).toEqual([]);
    expect(await copyOwnVoice(admin.id, TALK, CONSENT)).toEqual({ ok: true });
  });

  it("never leaves a second copy at Google: made on two devices at once, or when it can't be saved", async () => {
    const { copyVoice, deleteVoice } = google();
    const both = await Promise.all([copyOwnVoice(admin.id, TALK, CONSENT), copyOwnVoice(admin.id, TALK, CONSENT)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const own = await ownVoice(admin.id);
    expect(deleteVoice.mock.calls.flat()).toEqual(["voice_1", "voice_2"].filter((id) => id !== own));
    const asked = copyVoice.mock.calls.length;
    expect(await copyOwnVoice(admin.id, TALK, CONSENT)).toMatchObject({ ok: false, message: expect.stringContaining("already") });
    expect(copyVoice).toHaveBeenCalledTimes(asked);
  });

  it("is deleted at Google, with everything it read", async () => {
    const { deleteVoice } = google();
    await copyOwnVoice(admin.id, TALK, CONSENT);
    const { url } = (await makeVoice(STORY, OWN_VOICE, admin.id)) as { url: string };
    const key = decodeURIComponent(new URL(url, "http://localhost").pathname.replace("/api/files/", ""));
    expect(await getStorage().exists(key)).toBe(true);
    await deleteOwnVoice(admin.id);
    expect(deleteVoice.mock.calls).toEqual([["voice_1"]]);
    expect([await heard(admin), await kept(), await getStorage().exists(key)]).toEqual([null, [], false]);
    // Nothing to delete is fine too.
    await deleteOwnVoice(admin.id);
    expect(deleteVoice).toHaveBeenCalledTimes(1);
  });

  it("isn't forgotten here while Google still has it", async () => {
    const { deleteVoice } = google();
    await copyOwnVoice(admin.id, TALK, CONSENT);
    deleteVoice.mockRejectedValueOnce(new Error("Google answered (HTTP 503): busy"));
    await expect(deleteOwnVoice(admin.id)).rejects.toThrow("503");
    expect(await ownVoice(admin.id)).toBe("voice_1");
  });

  it("keeps nothing it was reading while it was deleted", async () => {
    const { speak } = google();
    await copyOwnVoice(admin.id, TALK, CONSENT);
    const real = speak.getMockImplementation()!;
    speak.mockImplementationOnce(async (r) => {
      await deleteOwnVoice(admin.id);
      return real(r);
    });
    const put = vi.spyOn(getStorage(), "put");
    expect(await makeVoice(STORY, OWN_VOICE, admin.id)).toMatchObject({ ok: false });
    expect(await getStorage().exists(put.mock.calls[0][0])).toBe(false);
  });

  it("keeps nothing that was saved while the files were being deleted either", async () => {
    google();
    await copyOwnVoice(admin.id, TALK, CONSENT);
    const late = `${ownVoiceFiles(admin.id)}${STORY}/late`;
    const real = getStorage().deletePrefix.bind(getStorage());
    vi.spyOn(getStorage(), "deletePrefix").mockImplementationOnce(async (prefix) => {
      const n = await real(prefix);
      await getStorage().put(late, Buffer.from("x"), "audio/mpeg");
      return n;
    });
    await deleteOwnVoice(admin.id);
    expect(await getStorage().exists(late)).toBe(false);
  });

  it("goes with the account, also one that was finished only after", async () => {
    const { deleteVoice } = google();
    await copyOwnVoice(admin.id, TALK, CONSENT);
    await makeVoice(STORY, OWN_VOICE, admin.id);
    expect(await deleteAccount(admin.id)).toMatchObject({ ok: true });
    expect([deleteVoice.mock.calls, await kept()]).toEqual([[["voice_1"]], []]);
    await copyOwnVoice(admin.id, TALK, CONSENT);
    await sweepDeletedAccount(admin.id, "none");
    expect([deleteVoice.mock.calls.at(-1), await kept()]).toEqual([["voice_2"], []]);
  });

  it("never keeps an account from being deleted, and is tried again by the sweep", async () => {
    const { deleteVoice } = google();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await copyOwnVoice(admin.id, TALK, CONSENT);
    deleteVoice.mockRejectedValue(new Error("Google answered (HTTP 403): this key was revoked"));
    expect(await deleteAccount(admin.id)).toMatchObject({ ok: true });
    expect(await kept()).toHaveLength(1);
    await expect(sweepDeletedAccount(admin.id, "none")).rejects.toThrow("403");
    deleteVoice.mockResolvedValue();
    await sweepDeletedAccount(admin.id, "none");
    expect([deleteVoice.mock.calls.at(-1), await kept()]).toEqual([["voice_1"], []]);
  });

  it("made with the Mock's tones isn't used once Google's voices are, and doesn't stand in the way", async () => {
    await copyOwnVoice(admin.id, TALK, CONSENT);
    expect(await ownVoice(admin.id)).toBe("mock-copy");
    const { deleteVoice } = google();
    expect(await ownVoice(admin.id)).toBeNull();
    expect(await copyOwnVoice(admin.id, TALK, CONSENT)).toEqual({ ok: true });
    expect(await ownVoice(admin.id)).toBe("voice_1");
    expect(deleteVoice).not.toHaveBeenCalled();
  });
});

describe("the page's own requests", () => {
  const request = (body: unknown, headers: Record<string, string> = {}, method = "POST") => new Request("http://localhost/api/own-voice", { method, headers, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) }) as never;
  const both = { talk: bytesAsText(TALK), consent: bytesAsText(CONSENT) };

  it("are for admins on the site itself, with two whole recordings", async () => {
    const { copyVoice, deleteVoice } = google();
    session.user = await db.user.create({ data: { email: "parent@storystar.test", ageConfirmedAt: new Date() } });
    expect([(await POST(request(both))).status, (await DELETE(request(null, {}, "DELETE"))).status]).toEqual([404, 404]);
    session.user = null;
    expect((await POST(request(both))).status).toBe(404);
    session.user = admin;
    expect([(await POST(request(both, { "sec-fetch-site": "cross-site" }))).status, (await DELETE(request(null, { "sec-fetch-site": "same-site" }, "DELETE"))).status]).toEqual([403, 403]);
    for (const bad of [null, {}, { talk: both.talk }, { ...both, consent: "<script>" }, { ...both, talk: "A".repeat(3_000_000) }]) expect((await POST(request(bad))).status).toBe(400);
    expect([copyVoice.mock.calls, deleteVoice.mock.calls]).toEqual([[], []]);

    const res = await POST(request(both, { "sec-fetch-site": "same-origin" }));
    expect([res.status, res.headers.get("cache-control"), await res.json()]).toEqual([200, "no-store", { ok: true }]);
    expect(copyVoice.mock.calls[0][0].talk.equals(TALK)).toBe(true);
    const read = await makeRoute(new Request("http://localhost/", { method: "POST", body: JSON.stringify({ story: STORY, voice: OWN_VOICE }) }) as never);
    expect(await read.json()).toMatchObject({ ok: true });
    deleteVoice.mockRejectedValueOnce(new Error("Google answered (HTTP 503): busy"));
    expect(await (await DELETE(request(null, {}, "DELETE"))).json()).toMatchObject({ ok: false, message: expect.stringContaining("Try again in a minute") });
    expect(await (await DELETE(request(null, {}, "DELETE"))).json()).toEqual({ ok: true });
    expect(await kept()).toEqual([]);
  });

  it("take the longest recordings the page can make", async () => {
    google();
    expect(await (await POST(request({ talk: bytesAsText(sound(30)), consent: bytesAsText(sound(20)) }))).json()).toEqual({ ok: true });
  });
});

describe("Google's copying", () => {
  const speech = (respond: () => Response) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    return { calls, google: new GeminiSpeechProvider({ apiKey: "k", fetchImpl: (async (url: string, init: RequestInit) => (calls.push({ url, init }), respond())) as typeof fetch }) };
  };

  it("is asked for with both recordings, to be kept until it is deleted", async () => {
    const { calls, google: g } = speech(() => Response.json({ id: "voice_abc", type: "replicated", expire_time: "2027-12-31T00:00:00Z" }));
    expect(await g.copyVoice({ talk: TALK, consent: CONSENT })).toBe("voice_abc");
    expect(calls[0].url).toBe(GEMINI_ENDPOINT.replace("interactions", "voices"));
    expect(calls[0].init.headers).toMatchObject({ "x-goog-api-key": "k" });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      store: true,
      voice: {
        model: "gemini-3.8-flash-tts",
        type: "replicated",
        display_name: "Reading voice",
        replicated: { source_audio: { mime_type: "audio/wav", data: TALK.toString("base64") }, consent_audio: { mime_type: "audio/wav", data: CONSENT.toString("base64") } },
      },
    });
  });

  it("says in Google's own words what was wrong", async () => {
    const refused = speech(() => Response.json({ error: { code: 400, message: "Consent phrase not found.", status: "INVALID_ARGUMENT" } }, { status: 400 }));
    await expect(refused.google.copyVoice({ talk: TALK, consent: CONSENT })).rejects.toThrow("Google answered (HTTP 400): Consent phrase not found.");
    await expect(speech(() => new Response("<html>", { status: 502 })).google.copyVoice({ talk: TALK, consent: CONSENT })).rejects.toThrow("(HTTP 502): <html>");
    await expect(speech(() => Response.json({})).google.copyVoice({ talk: TALK, consent: CONSENT })).rejects.toThrow("without a voice");
  });

  it("is undone by name, and one that is gone already is fine", async () => {
    for (const status of [200, 404]) {
      const { calls, google: g } = speech(() => new Response("{}", { status }));
      await g.deleteVoice("voice_abc");
      expect([calls[0].url, calls[0].init.method]).toEqual([`${GEMINI_ENDPOINT.replace("interactions", "voices")}/voice_abc`, "DELETE"]);
    }
    await expect(speech(() => new Response("no", { status: 500 })).google.deleteVoice("voice_abc")).rejects.toThrow("HTTP 500");
  });
});

describe("/admin/voices", () => {
  const html = async () => renderToStaticMarkup(createElement("div", null, await AdminVoices({ searchParams: Promise.resolve({ story: STORY }) })));

  it("offers to record both, then shows the voice in the list and how to delete it", async () => {
    google();
    const before = await html();
    expect(before).toContain(CONSENT_SENTENCE);
    expect(before.match(/>Record</g)).toHaveLength(2);
    expect(before).toContain('href="#your-voice"');
    expect(before).toContain("Google lists no price for the copy itself.");
    expect(before.match(/ss-btn--primary/g)).toHaveLength(1);
    await copyOwnVoice(admin.id, TALK, CONSENT);
    const after = await html();
    expect(after).toContain('data-testid="voice-yours"');
    expect(after).toContain("Copied from your recordings");
    expect(after).toContain("Delete my voice");
    expect(after).not.toContain(CONSENT_SENTENCE);
    for (const page of [before, after]) expect(page).not.toMatch(/[\u2013\u2014]/);
    session.user = other;
    expect(await html()).toContain(CONSENT_SENTENCE);
  });

  it("gives about 20 seconds to read, ending with a sentence", () => {
    const pages = ["Luma saw a light.", "It was small and green.\n\u201cAre you lost?\u201d asked Luma.", Array.from({ length: 12 }, (_, i) => `The light blinked ${i} times.`).join(" ")];
    const text = talkText(pages);
    expect(text).toMatch(/times\.$/);
    expect(text.split(" ").length).toBeGreaterThan(45);
    expect(text.split(" ").length).toBeLessThanOrEqual(60);
    expect(talkText(["word ".repeat(90)]).split(" ")).toHaveLength(60);
    expect(talkText(["Short."])).toBe("Short.");
  });
});

it("a WAV file made from samples holds them, and never runs over", () => {
  const wav = Buffer.from(wavFile(Float32Array.from([0, 0.5, -1, 3]), 24_000));
  expect([wav.toString("latin1", 0, 4), wav.length, wav.readUInt32LE(24)]).toEqual(["RIFF", 52, 24_000]);
  expect([0, 1, 2, 3].map((i) => wav.readInt16LE(44 + i * 2))).toEqual([0, 16384, -32767, 32767]);
  expect(wavSeconds(TALK)).toBe(15);
});
