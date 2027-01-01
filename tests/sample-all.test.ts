import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { resetConfigCache } from "@/lib/config";

/** "Make all samples" on /admin/samples: every story's sample in one go, by the site's own jobs with the stand-in providers. */
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
  unstable_rethrow: () => undefined,
}));

import { makeAllSamplesAction } from "@/app/admin/samples/actions";
import AdminSamples from "@/app/admin/samples/page";
import { db } from "@/lib/db";
import { drainQueue } from "@/lib/jobs/runner";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { getImageProvider, getStoryProvider, resetProviders } from "@/lib/providers/registry";
import { allStories } from "@/lib/samples";
import { SAMPLES_EMAIL } from "@/lib/samples/account";
import { makeSample, sampleEstimateUsd, samplesToMake, startSampleOver, trySampleAgain } from "@/lib/samples/make";
import { peopleIn, SAMPLE_PEOPLE } from "@/lib/samples/people";
import { sampleProgress, sampleState } from "@/lib/samples/state";
import { syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const IDS = allStories().map((s) => s.starter.id);
const SOLO = "lumas-glow";
const form = (fields: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const work = async () => {
  do await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(Date.now() - 1000) } });
  while (await drainQueue());
};
const list = async () => renderToStaticMarkup(await AdminSamples()).replaceAll("<!-- -->", "");
const only = (...ids: string[]) => {
  const kept = { ...SAMPLE_PEOPLE };
  for (const id of IDS) if (!ids.includes(id)) delete SAMPLE_PEOPLE[id];
  return () => void Object.assign(SAMPLE_PEOPLE, kept);
};

let restore: () => void = () => {};
beforeEach(async () => {
  Object.assign(process.env, { PAY_FIRST: "true", STORY_REVIEW: "true", ADMIN_EMAILS: ADMIN });
  resetConfigCache();
  await resetDb();
  await syncBuiltInThemes(true);
  (globalThis as { __mockOutbox?: unknown[] }).__mockOutbox ??= [];
  (globalThis as { __mockOutbox?: unknown[] }).__mockOutbox!.length = 0;
  resetProviders({ email: new MockEmailProvider() });
  session.user = await makeUser(ADMIN);
});
afterEach(() => {
  restore();
  restore = () => {};
  vi.restoreAllMocks();
  resetProviders();
  Object.assign(process.env, { PAY_FIRST: "false", STORY_REVIEW: "false" });
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
});

describe("making every sample at once", () => {
  it("one press finishes a book for every story, each with its own kind of star, and nobody reads the words first", { timeout: 180_000 }, async () => {
    const sheets = vi.spyOn(getImageProvider(), "generateCharacterSheet");
    expect(await samplesToMake()).toEqual(IDS);
    const html = await list();
    expect(html).toContain(`${IDS.length} stories have their made-up people chosen`);
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(await makeAllSamplesAction(null, form())).toEqual({ ok: true, message: "" });
    expect(await samplesToMake()).toEqual([]);
    expect(await list()).not.toContain("make-all-samples");
    // A second press starts nothing more.
    await makeAllSamplesAction(null, form());
    expect(await db.generationJob.count()).toBe(IDS.length);
    await work();

    const books = await db.book.findMany({ where: { user: { email: SAMPLES_EMAIL } }, include: { child: true, pages: { where: { kind: "story" } } } });
    expect(books).toHaveLength(IDS.length);
    for (const id of IDS) {
      const { at, book } = await sampleState(id);
      expect(at, `${id}: ${JSON.stringify((await db.generationJob.findFirst({ where: { bookId: book?.id, status: "failed" } }))?.error)}`).toBe("finished");
      const { child, castSnapshot, options, dedication } = books.find((b) => b.id === book!.id)!;
      const plan = SAMPLE_PEOPLE[id];
      expect([child.firstName, child.kind, child.newborn, dedication], id).toEqual([plan.star.name, plan.star.kind, !!plan.star.baby, plan.dedication]);
      expect(((castSnapshot ?? []) as Array<{ name: string }>).map((c) => c.name), id).toEqual((plan.family ?? []).map((p) => p.name));
      expect(options).toMatchObject({ pictureSpeed: "now", readFirst: false, starterId: id });
    }
    // Everyone was drawn once, from words alone, and a newborn as one.
    const everyone = IDS.flatMap((id) => peopleIn(SAMPLE_PEOPLE[id]));
    const asked = sheets.mock.calls.map(([r]) => [r.subject, r.description, r.photos.length, r.count]);
    expect(asked).toHaveLength(everyone.length);
    expect(asked).toEqual(expect.arrayContaining(everyone.map((p) => [p.baby ? "newborn" : p.kind, p.look, 0, 1])));
    expect(await db.generationJob.count({ where: { status: { not: "succeeded" } } })).toBe(0);
  });

  it("overnight sends each book's pictures to the slower queue, and shows it costs less", async () => {
    restore = only(SOLO, "last-hen-home");
    expect(await list()).toContain("draw overnight for about");
    await makeAllSamplesAction(null, form({ pictureSpeed: "overnight" }));
    const { steps } = await sampleProgress(SOLO, await sampleState(SOLO));
    expect(steps.map((s) => s.label)).not.toContain("Ready for you to read");
    await work();
    const books = await db.book.findMany();
    expect(books.map((b) => (b.options as { pictureSpeed?: string }).pictureSpeed)).toEqual(["overnight", "overnight"]);
    expect(await db.generationJob.count({ where: { type: "book.batch" } })).toBeGreaterThanOrEqual(2);
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("leaves alone every sample that was already started, and one made on its own still waits to be read", async () => {
    restore = only(SOLO, "last-hen-home", "snow-house");
    await makeSample(SOLO);
    await work();
    const { draft, book } = await sampleState(SOLO);
    expect(await samplesToMake()).toEqual(IDS.filter((id) => ["last-hen-home", "snow-house"].includes(id)));
    await makeAllSamplesAction(null, form());
    await work();
    expect(await sampleState(SOLO)).toMatchObject({ at: "reading", draft: { round: draft!.round }, book: { id: book!.id } });
    for (const id of ["last-hen-home", "snow-house"]) expect((await sampleState(id)).at).toBe("finished");
    // Started over on its own, it is read first like any other.
    await startSampleOver("snow-house");
    await work();
    expect((await sampleState("snow-house")).at).toBe("reading");
  });

  it.each(["generateCharacterSheet", "writeManuscript"] as const)("one that stops at %s goes straight on again after Try again", async (step) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    restore = only(SOLO, "last-hen-home");
    const fail = new Error("HTTP 503: overloaded");
    const broken = step === "writeManuscript" ? vi.spyOn(getStoryProvider(), step).mockRejectedValue(fail) : vi.spyOn(getImageProvider(), step).mockRejectedValue(fail);
    await makeAllSamplesAction(null, form());
    await work();
    for (const id of [SOLO, "last-hen-home"]) {
      const state = await sampleState(id);
      expect(state.at).toBe("stopped");
      // Trying again goes straight to its pictures too, so no step promises a stop to read.
      expect((await sampleProgress(id, state)).steps.map((s) => s.label)).not.toContain("Ready for you to read");
    }
    broken.mockRestore();
    expect(await trySampleAgain(SOLO)).toEqual({ ok: true });
    await work();
    expect((await sampleState(SOLO)).at).toBe("finished");
  });

  it("only an admin can press it, and one story alone has no such button", async () => {
    const admin = session.user;
    session.user = await makeUser("parent@example.com");
    await expect(makeAllSamplesAction(null, form())).rejects.toThrow("redirect /");
    expect(await db.sampleDraft.count()).toBe(0);
    session.user = admin;
    restore = only(SOLO);
    expect(await list()).not.toContain("make-all-samples");
  });

  it("costs less overnight, with a real picture service", () => {
    const real = process.env.IMAGE_PROVIDER;
    process.env.IMAGE_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "test";
    resetConfigCache();
    resetProviders();
    try {
      for (const id of IDS) expect(sampleEstimateUsd(id, "overnight"), id).toBeLessThan(sampleEstimateUsd(id));
    } finally {
      if (real === undefined) delete process.env.IMAGE_PROVIDER;
      else process.env.IMAGE_PROVIDER = real;
      delete process.env.GEMINI_API_KEY;
    }
  });
});
