import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import Anthropic from "@anthropic-ai/sdk";
import type { User } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import { AnthropicModerationProvider } from "@/lib/providers/anthropic/moderation";
import { ClaudeJson, type ModelCaller, type ModelCallResult } from "@/lib/providers/anthropic/client";
import { anthropicAccountBlock } from "@/lib/providers/anthropic/accountBlocked";
import {
  AI_BLOCKED_STATE,
  AI_PAUSED,
  BLOCK_AFFECTS,
  PHOTO_CHECKS_PAUSED,
  WORD_CHECKS_PAUSED,
  accountBlockEmailsSettled,
  accountBlockOf,
  aiBlockedState,
  noteAccountBlocked,
  noteAiAnswered,
  resetAccountBlockMemory,
  type AccountBlock,
} from "@/lib/ai/accountBlocked";
import { AI_BLOCKED_EMAIL_EVERY_MS, alertAccountBlocked } from "@/lib/adminMail";
import { addPhoto, checkPhotoBytes, forgetPhotoReads } from "@/lib/characters/service";
import { createChild } from "@/lib/children/service";
import { moderate } from "@/lib/safety/moderate";
import { failedCallMessage } from "@/lib/credits/spend";
import { claimNext, enqueue } from "@/lib/jobs/queue";
import { runJob } from "@/lib/jobs/runner";
import { handlers } from "@/lib/jobs/handlers";
import { checkFamilyCrop, startFamilyPhotoRun } from "@/lib/familyPhotos/service";
import { FAMILY_CONSENT_VERSION, type CheckCropResult, type CheckJob, type PickResult } from "@/lib/familyPhotos/contract";
import { createCheckQueue } from "@/components/familyPhotos/checkQueue";
import { UPLOAD_PAUSED_REST, uploadOneByOne } from "@/components/CharacterForms";
import { uploadPhotosAction, type PhotoUploadState } from "@/app/actions";
import { CHECK_USD } from "@/lib/safety/moderate";
import { getCredits } from "@/lib/credits";
import { HOUR } from "@/lib/rateLimit";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
}));

import AdminHealth from "@/app/admin/health/page";

const ADMIN = "owner@storystar.test";
const MODEL = "claude-sonnet-5-5";
const REQUEST_ID = "req_011TESTTESTTEST";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

/**
 * The error the real Anthropic SDK throws for this answer from the API: the SDK picks the class
 * (AuthenticationError, EnforcedSpendLimitReachedError...) from the status and the error code, as it
 * does in production. Nothing leaves this process: the SDK's fetch is a stand-in.
 */
async function sdkError(status: number, error: { type: string; message: string; details?: Record<string, unknown> }): Promise<Error> {
  const client = new Anthropic({
    apiKey: "sk-ant-test-not-a-real-key",
    maxRetries: 0,
    fetch: (async () => new Response(JSON.stringify({ type: "error", error, request_id: REQUEST_ID }), { status, headers: { "content-type": "application/json", "request-id": REQUEST_ID } })) as typeof fetch,
  });
  try {
    await client.messages.create({ model: MODEL, max_tokens: 16, messages: [{ role: "user", content: "hello" }] });
  } catch (err) {
    return err as Error;
  }
  throw new Error("the stand-in answered");
}

/** The SDK's error when the request never gets an answer (the network fails). */
async function connectionError(): Promise<Error> {
  const client = new Anthropic({ apiKey: "sk-ant-test-not-a-real-key", maxRetries: 0, fetch: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch });
  return client.messages.create({ model: MODEL, max_tokens: 16, messages: [{ role: "user", content: "hello" }] }).then(
    () => {
      throw new Error("the stand-in answered");
    },
    (err) => err as Error,
  );
}

/** The SDK's error for an error event inside a streamed answer (no HTTP status). */
async function midStreamError(): Promise<Error> {
  const sse = [
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`,
    `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })}\n\n`,
  ].join("");
  const client = new Anthropic({ apiKey: "sk-ant-test-not-a-real-key", maxRetries: 0, fetch: (async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream", "request-id": REQUEST_ID } })) as typeof fetch });
  return client.messages
    .stream({ model: MODEL, max_tokens: 16, messages: [{ role: "user", content: "hello" }] })
    .finalMessage()
    .then(
      () => {
        throw new Error("the stand-in answered");
      },
      (err) => err as Error,
    );
}

const KEY_REVOKED = () => sdkError(401, { type: "authentication_error", message: "invalid x-api-key" });
const LOW_CREDIT = "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";

/** An answer as the API gives it (the photo check's JSON). */
const answer = (value: unknown): ModelCallResult => ({ text: JSON.stringify(value), stopReason: "end_turn", model: MODEL, usage: { input_tokens: 100, output_tokens: 20 } });
const GOOD_PHOTO = { faces: 1, faceClearlyVisible: true, problems: [], mainFace: { left: 0.3, top: 0.2, width: 0.4, height: 0.4 } };

/** A model caller that throws `fail` while it is set, and answers `ok` otherwise. Counts its calls. */
function scriptedCaller(ok: unknown) {
  const s = { fail: null as Error | null, calls: 0 };
  const caller: ModelCaller = async () => {
    s.calls++;
    if (s.fail) throw s.fail;
    return answer(ok);
  };
  return { s, caller };
}

const jpeg = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();
/** Moves the "AI service is blocked" email records (and their send claims) back in time. */
const ageAlerts = (ms: number) => db.rateEvent.updateMany({ where: { kind: "admin.alert", key: { contains: "ai-blocked:" } }, data: { createdAt: new Date(Date.now() - ms) } });

let email: RecordingEmail;
beforeEach(async () => {
  await resetDb();
  forgetPhotoReads();
  resetAccountBlockMemory();
  email = new RecordingEmail();
  resetProviders({ email });
  setEnv({ ADMIN_EMAILS: ADMIN });
  session.user = null;
});
afterEach(async () => {
  // The admins' email goes out after the answer: none still running into the next test.
  await accountBlockEmailsSettled();
  setEnv({ ADMIN_EMAILS: undefined });
  resetProviders();
  vi.restoreAllMocks();
});

describe("which Anthropic errors mean StoryStar's account is blocked", () => {
  it("a refused key, no permission, billing, too little credit, the spend limit, a missing model and an account on hold", async () => {
    const cases: Array<[Promise<Error>, string, AccountBlock["reason"], number]> = [
      [KEY_REVOKED(), "AuthenticationError", "key", 401],
      [sdkError(403, { type: "permission_error", message: "Your API key does not have permission to use the specified resource." }), "PermissionDeniedError", "permission", 403],
      [sdkError(402, { type: "billing_error", message: LOW_CREDIT }), "PaymentRequiredError", "credits", 402],
      [sdkError(400, { type: "invalid_request_error", message: LOW_CREDIT }), "BadRequestError", "credits", 400],
      [sdkError(429, { type: "rate_limit_error", message: "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.", details: { error_code: "enforced_spend_limit_reached" } }), "EnforcedSpendLimitReachedError", "spend", 429],
      [sdkError(429, { type: "rate_limit_error", message: "The organization has reached the spend limit of its contract.", details: { error_code: "contract_spend_limit_reached" } }), "ContractSpendLimitReachedError", "spend", 429],
      // The same limit said only in words (no error code).
      [sdkError(429, { type: "rate_limit_error", message: "You have reached your specified API usage limits." }), "RateLimitError", "spend", 429],
      [sdkError(404, { type: "not_found_error", message: `model: ${MODEL}` }), "NotFoundError", "model", 404],
      [sdkError(400, { type: "invalid_request_error", message: "This organization has been disabled.", details: { error_code: "organization_on_hold" } }), "OrganizationOnHoldError", "on-hold", 400],
    ];
    for (const [made, cls, reason, status] of cases) {
      const err = await made;
      // The real SDK classes, as production sees them.
      expect(err).toBeInstanceOf(Anthropic.APIError);
      expect(err.constructor.name).toBe(cls);
      const block = anthropicAccountBlock(err, MODEL);
      expect(block, cls).toMatchObject({ reason, status, provider: "anthropic", requestId: REQUEST_ID, model: MODEL });
      expect(block!.message.length).toBeGreaterThan(0);
      expect(block!.message.length).toBeLessThanOrEqual(300);
    }
    expect(await sdkError(429, { type: "rate_limit_error", message: "x", details: { error_code: "enforced_spend_limit_reached" } })).toBeInstanceOf(Anthropic.EnforcedSpendLimitReachedError);
  });

  it("ordinary rate limits, a ramp limit, overloads, server errors, other bad requests, timeouts and connection errors are not", async () => {
    const moments: Error[] = [
      await sdkError(429, { type: "rate_limit_error", message: "This request would exceed the rate limit for your organization of 50 requests per minute." }),
      await sdkError(429, { type: "rate_limit_error", message: "Usage is growing too fast.", details: { error_code: "ramp_limit_exceeded" } }),
      await sdkError(529, { type: "overloaded_error", message: "Overloaded" }),
      await sdkError(500, { type: "api_error", message: "Internal server error" }),
      await sdkError(503, { type: "api_error", message: "Service unavailable" }),
      await sdkError(400, { type: "invalid_request_error", message: "Unexpected value(s) `server-side-fallback-2026-07-01` for the `anthropic-beta` header." }),
      await connectionError(),
      new Anthropic.APIConnectionTimeoutError(),
      await midStreamError(),
      new Error("fetch failed"),
    ];
    expect(moments.map((e) => e.constructor.name)).toEqual([
      "RateLimitError",
      "RampLimitExceededError",
      "OverloadedError",
      "InternalServerError",
      "ServiceUnavailableError",
      "BadRequestError",
      "APIConnectionError",
      "APIConnectionTimeoutError",
      "APIError",
      "Error",
    ]);
    for (const e of moments) expect(anthropicAccountBlock(e), e.constructor.name).toBeNull();
    expect(anthropicAccountBlock("a string")).toBeNull();
    expect(anthropicAccountBlock(null)).toBeNull();
  });

  it("every Anthropic call marks it, so callers know it without the SDK, and other errors stay unmarked", async () => {
    const { s, caller } = scriptedCaller({ allowed: true, categories: [], friendlyMessage: "" });
    const claude = new ClaudeJson({ model: MODEL, effort: "low", fallbacks: false, caller });
    const ask = () => claude.generate({ label: "t", system: "s", build: () => "x", wire: z.object({ allowed: z.boolean() }), schema: z.object({ allowed: z.boolean() }), maxTokens: 100 });
    s.fail = await KEY_REVOKED();
    const err = await ask().catch((e) => e);
    // The SDK's own error, with its message, marked.
    expect(err).toBeInstanceOf(Anthropic.AuthenticationError);
    expect(accountBlockOf(err)).toMatchObject({ reason: "key", requestId: REQUEST_ID });
    // One request: never tried again.
    expect(s.calls).toBe(1);
    s.fail = await sdkError(529, { type: "overloaded_error", message: "Overloaded" });
    expect(accountBlockOf(await ask().catch((e) => e))).toBeNull();
    expect(accountBlockOf(new Error("x"))).toBeNull();
  });
});

describe("a photo check while the account is blocked", () => {
  it("says calmly that photo checks are paused, isn't charged or counted, and tells the admins once, then every 6 hours", async () => {
    const parent = await makeUser("parent@example.com");
    const { s, caller } = scriptedCaller(GOOD_PHOTO);
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    s.fail = await KEY_REVOKED();

    const r = await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" });
    expect(r).toEqual({ ok: false, reason: "unavailable", message: PHOTO_CHECKS_PAUSED, detail: expect.stringContaining("AI service account blocked (key)") });
    expect(PHOTO_CHECKS_PAUSED).not.toMatch(/few minutes|again in|Check again|[\u2013\u2014]/);
    // One request to the service, nothing charged, and the hour's photo checks have it back.
    expect(s.calls).toBe(1);
    expect(await db.generationJob.count({ where: { type: "photo.check" } })).toBe(0);
    expect(await db.rateEvent.count({ where: { kind: "photo.check", key: parent.id } })).toBe(0);

    // Remembered in the database, for Site health and both processes.
    const state = await aiBlockedState();
    expect(state).toMatchObject({ reason: "key", status: 401, requestId: REQUEST_ID, provider: "anthropic", model: MODEL, message: "invalid x-api-key" });
    const since = state!.since;

    // One email to the admins, saying what happened, what stops and how to fix it, with the request id
    // (sent after the answer, so the parent never waits on it).
    await accountBlockEmailsSettled();
    const mail = email.to(ADMIN);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("[StoryStar] Anthropic refused StoryStar's API key");
    for (const words of ["Photo checks, word checks, new stories", "Anthropic Console", "ANTHROPIC_API_KEY in Render", `Request id: ${REQUEST_ID}`, "401 invalid x-api-key", "/admin/health", "every 6 hours"]) expect(mail[0].text).toContain(words);
    expect(mail[0].text).not.toMatch(/[\u2013\u2014]/);
    expect(mail[0].html).toContain("The AI service is blocked");
    expect(mail[0].html).not.toMatch(/[\u2013\u2014]/);

    // Again, and from a process that just started (nothing in memory): no second email.
    resetAccountBlockMemory();
    expect(await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" })).toMatchObject({ reason: "unavailable" });
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(1);
    expect((await aiBlockedState())!.since).toBe(since);
    // 5 hours later, still blocked: still none.
    await ageAlerts(5 * HOUR);
    await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" });
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(1);
    // Past 6 hours: one more.
    await ageAlerts(AI_BLOCKED_EMAIL_EVERY_MS + 60_000);
    await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" });
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(2);
    expect(email.to(ADMIN)[1].subject).toBe("[StoryStar] Anthropic refused StoryStar's API key");

    // The key is fixed: the next check gets an answer, and the block clears by itself.
    s.fail = null;
    expect(await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" })).toMatchObject({ ok: true });
    expect(await aiBlockedState()).toBeNull();
    expect(email.to(ADMIN)).toHaveLength(2);
  });

  it("never waits on the admins' email: an email service that hangs doesn't hold up the parent's check", async () => {
    const parent = await makeUser("parent@example.com");
    const { s, caller } = scriptedCaller(GOOD_PHOTO);
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    s.fail = await KEY_REVOKED();
    let release!: () => void;
    const hung = new Promise<void>((resolve) => (release = resolve));
    email.during = () => hung;
    const t = Date.now();
    const r = await Promise.race([checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" }), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 3000))]);
    expect(r).toMatchObject({ ok: false, reason: "unavailable", message: PHOTO_CHECKS_PAUSED });
    expect(Date.now() - t).toBeLessThan(3000);
    // The block is recorded at once; the email is still on its way.
    expect(await aiBlockedState()).toMatchObject({ reason: "key" });
    expect(email.sent).toHaveLength(0);
    release();
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(1);
  });

  it("charges an earlier try of the same check that got an answer, when the next try is refused", async () => {
    const parent = await makeUser("parent@example.com");
    let calls = 0;
    const revoked = await KEY_REVOKED();
    // Try 1 answers (billed) with something that isn't JSON, try 2 is refused.
    const caller: ModelCaller = async () => {
      calls++;
      if (calls === 1) return { text: "not json", stopReason: "end_turn", model: MODEL, usage: { input_tokens: 1000, output_tokens: 200 } };
      throw revoked;
    };
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    expect(await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" })).toMatchObject({ reason: "unavailable" });
    expect(calls).toBe(2);
    // The answered try is in the spend log (marked failed); the hour's limit still gets the check back.
    const spent = await db.generationJob.findMany({ where: { type: "photo.check" } });
    expect(spent).toHaveLength(1);
    expect(spent[0].costUsd).toBeGreaterThan(0);
    expect(await db.rateEvent.count({ where: { kind: "photo.check", key: parent.id } })).toBe(0);
  });

  it("the upload action marks the photo, and only an admin sees the technical detail", async () => {
    const { s, caller } = scriptedCaller(GOOD_PHOTO);
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    s.fail = await KEY_REVOKED();
    const upload = async (user: User) => {
      session.user = user;
      const child = await createChild(user.id, { firstName: "Ana", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      if (!child.ok) throw new Error("the child wasn't saved");
      const fd = new FormData();
      fd.set("childId", child.id);
      fd.set("consent", "on");
      fd.append("photos", new File([await jpeg()], "a.jpg", { type: "image/jpeg" }), "a.jpg");
      return uploadPhotosAction(null, fd);
    };
    const parent = await upload(await makeUser("parent@example.com"));
    expect(parent.results).toHaveLength(1);
    expect(parent.results[0]).toMatchObject({ name: "a.jpg", ok: false, message: PHOTO_CHECKS_PAUSED, unavailable: true });
    expect(parent.results[0].problems).toEqual([]);
    expect(parent.drawing).toBe(false);
    const admin = await upload(await makeUser(ADMIN));
    expect(admin.results[0]).toMatchObject({ ok: false, message: PHOTO_CHECKS_PAUSED, unavailable: true });
    expect(admin.results[0].problems).toEqual([expect.stringMatching(/^\(Admin only\) AI service account blocked \(key\)\. Photo check \(vision provider\): /)]);
    expect(await db.childPhoto.count()).toBe(0);
  });

  it("an ordinary failure still says to try again in a few minutes, and isn't a block", async () => {
    const parent = await makeUser("parent@example.com");
    const { s, caller } = scriptedCaller(GOOD_PHOTO);
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    s.fail = await sdkError(529, { type: "overloaded_error", message: "Overloaded" });
    expect(await checkPhotoBytes(parent.id, await jpeg(), "child", { childId: "c1" })).toMatchObject({ ok: false, reason: "failed", message: "We couldn't check this photo just now. Please try again in a few minutes." });
    expect(await aiBlockedState()).toBeNull();
    expect(email.sent).toHaveLength(0);
  });

  it("the character page's upload says so, and the photos after it aren't sent", async () => {
    const parent = await makeUser("parent@example.com");
    const child = await createChild(parent.id, { firstName: "Ana", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("the child wasn't saved");
    const { s, caller } = scriptedCaller(GOOD_PHOTO);
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    s.fail = await sdkError(400, { type: "invalid_request_error", message: LOW_CREDIT });
    const r = await addPhoto(parent.id, child.id, await jpeg(), true);
    expect(r).toMatchObject({ ok: false, message: PHOTO_CHECKS_PAUSED, problems: [], unavailable: true });
    expect(await db.childPhoto.count()).toBe(0);
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)[0].subject).toBe("[StoryStar] Anthropic says the credit balance is too low");
    expect(email.to(ADMIN)[0].text).toContain("Add credits in the Anthropic Console");

    // The form sends photos one request each: once one says checks are paused, the rest aren't sent,
    // and the form puts them back with one note (not the same answer repeated for each).
    const sent: string[] = [];
    const send = async (fd: FormData): Promise<PhotoUploadState> => {
      const name = (fd.get("photos") as File).name;
      sent.push(name);
      return { results: [{ name, ok: false, message: PHOTO_CHECKS_PAUSED, unavailable: true }] };
    };
    const file = async (name: string) => new File([await jpeg()], name, { type: "image/jpeg" });
    const out = await uploadOneByOne(send, { childId: child.id, consent: true, files: [await file("a.jpg"), await file("b.jpg"), await file("c.jpg")] });
    expect(sent).toEqual(["a.jpg"]);
    expect(out.failedAt).toBeNull();
    expect(out.unsentFrom).toBe(1);
    expect(out.state.results).toEqual([{ name: "a.jpg", ok: false, message: PHOTO_CHECKS_PAUSED, unavailable: true }]);
    expect(UPLOAD_PAUSED_REST).not.toMatch(/[\u2013\u2014]/);
    // Paused on the last photo: nothing left unsent.
    expect((await uploadOneByOne(send, { childId: child.id, consent: true, files: [await file("d.jpg")] })).unsentFrom).toBeNull();
  });
});

describe("the family photo sorter while the account is blocked", () => {
  it("a tapped face's check says photo checks are paused, and isn't counted on the run, charged or kept", async () => {
    const parent = await makeUser("parent@example.com");
    const { s, caller } = scriptedCaller(GOOD_PHOTO);
    resetProviders({ email, vision: new AnthropicVisionProvider({ model: MODEL, effort: "medium", fallbacks: false, caller }) });
    const run = await startFamilyPhotoRun(parent.id, FAMILY_CONSENT_VERSION);
    if (!run.ok) throw new Error(run.message);
    s.fail = await sdkError(429, { type: "rate_limit_error", message: "You have reached your specified API usage limits.", details: { error_code: "enforced_spend_limit_reached" } });
    const r = await checkFamilyCrop(parent.id, run.runId, "child", await jpeg());
    expect(r).toMatchObject({ ok: false, reason: "unavailable", message: PHOTO_CHECKS_PAUSED, problems: [] });
    expect(await db.familyPhotoRun.findUniqueOrThrow({ where: { id: run.runId } })).toMatchObject({ cropsChecked: 0, cropsRefused: 0 });
    expect(await db.familyPhotoCrop.count()).toBe(0);
    expect(await db.generationJob.count({ where: { type: "photo.check" } })).toBe(0);
    // The plan still has every check of the hour.
    expect(r.ok ? null : r.plan?.checksLeft).toBe(20);
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)[0].subject).toBe("[StoryStar] Anthropic's spend limit is reached");
    expect(email.to(ADMIN)[0].text).toContain("Raise the spend limit in the Anthropic Console");
  });

  it("the check queue stops: no Check again, nothing sent again on its own, and later faces get the same note without a request", async () => {
    const sends: Array<(r: CheckCropResult) => void> = [];
    const waits: number[] = [];
    const updates: Array<[string, PickResult | { status: "checking" }]> = [];
    const q = createCheckQueue({
      send: () => new Promise((reply) => sends.push(reply)),
      update: (id, r) => updates.push([id, r]),
      plan: () => {},
      wait: (ms) => {
        waits.push(ms);
        return new Promise(() => {});
      },
    });
    const job = (pickId: string): CheckJob => ({ pickId, subject: "child", cut: async () => new Blob([pickId], { type: "image/jpeg" }) });
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const of = (id: string) => updates.filter(([u]) => u === id).map(([, r]) => r);
    q.add(job("a"));
    q.add(job("b"));
    await flush();
    expect(sends).toHaveLength(1);
    sends[0]({ ok: false, reason: "unavailable", message: PHOTO_CHECKS_PAUSED, problems: [], plan: null });
    await flush();
    // Marked paused, so the card doesn't ask for another photo (lib/familyPhotos/checks.ts cardCheck).
    const paused = { status: "error", note: PHOTO_CHECKS_PAUSED, retry: false, paused: true };
    expect(of("a").at(-1)).toEqual(paused);
    expect(of("b")).toEqual([paused]);
    await q.idle();
    q.add(job("c"));
    expect(of("c")).toEqual([paused]);
    await flush();
    // One request in all, and no timer to send it again.
    expect(sends).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(q.pending()).toBe(0);
  });
});

describe("word checks while the account is blocked", () => {
  it("refuse the words for now with a calm note, aren't remembered or charged, and check again on the next save", async () => {
    const parent = await makeUser("parent@example.com");
    const { s, caller } = scriptedCaller({ allowed: true, categories: [], friendlyMessage: "" });
    resetProviders({ email, moderation: new AnthropicModerationProvider({ model: MODEL, effort: "low", fallbacks: false, caller }) });
    s.fail = await KEY_REVOKED();
    const words = "Loves dinosaurs, the color blue and building forts";
    // Never let through unchecked: refused for now, as any failed check is.
    expect(await moderate(words, { userId: parent.id })).toEqual({ ok: false, categories: [], message: WORD_CHECKS_PAUSED, limited: true });
    expect(WORD_CHECKS_PAUSED).not.toMatch(/a minute|rephrase|differently|[\u2013\u2014]/);
    expect(await db.generationJob.count({ where: { type: "moderation.check" } })).toBe(0);
    expect(await db.rateEvent.count({ where: { kind: "moderation.check", key: parent.id } })).toBe(0);
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(1);
    // Fixed: the same words are checked again (not answered from memory), and the block clears.
    s.fail = null;
    expect(await moderate(words, { userId: parent.id })).toMatchObject({ ok: true });
    expect(s.calls).toBe(2);
    expect(await aiBlockedState()).toBeNull();
  });

  it("a parent at zero credits gets back the day's unfunded check it used too", async () => {
    setEnv({ CREDITS_ENABLED: "true", CREDIT_SIGNUP_USD: "0" });
    try {
      const parent = await makeUser("parent@example.com");
      expect((await getCredits(parent.id)).balanceUsd).toBeLessThan(CHECK_USD);
      const { s, caller } = scriptedCaller({ allowed: true, categories: [], friendlyMessage: "" });
      resetProviders({ email, moderation: new AnthropicModerationProvider({ model: MODEL, effort: "low", fallbacks: false, caller }) });
      const count = (kind: string) => db.rateEvent.count({ where: { kind, key: parent.id } });
      // A failure for a moment uses one of the day's unfunded checks, as it always did.
      s.fail = await sdkError(529, { type: "overloaded_error", message: "Overloaded" });
      expect(await moderate("Loves trains", { userId: parent.id })).toMatchObject({ ok: false, limited: true });
      expect(await count("moderation.unfunded")).toBe(1);
      expect(await count("moderation.check")).toBe(1);
      // A refused account: that check and its unfunded check come back; the earlier ones stay.
      s.fail = await KEY_REVOKED();
      expect(await moderate("Loves boats", { userId: parent.id })).toMatchObject({ ok: false, message: WORD_CHECKS_PAUSED });
      expect(await count("moderation.unfunded")).toBe(1);
      expect(await count("moderation.check")).toBe(1);
    } finally {
      setEnv({ CREDITS_ENABLED: undefined, CREDIT_SIGNUP_USD: undefined });
    }
  });

  it("a page rewrite or a theme draft a parent waits on says it's paused on our side, never to word it differently", async () => {
    const err = await KEY_REVOKED();
    expect(failedCallMessage(err, "We couldn't rewrite this page just now. Try saying it differently.")).toBe("We couldn't rewrite this page just now. Try saying it differently.");
    const { s, caller } = scriptedCaller({ allowed: true });
    s.fail = err;
    const marked = await new ClaudeJson({ model: MODEL, effort: "low", fallbacks: false, caller })
      .generate({ label: "t", system: "s", build: () => "x", wire: z.object({ allowed: z.boolean() }), schema: z.object({ allowed: z.boolean() }), maxTokens: 100 })
      .catch((e) => e);
    expect(failedCallMessage(marked, "We couldn't rewrite this page just now. Try saying it differently.")).toBe(AI_PAUSED);
  });
});

describe("background jobs while the account is blocked", () => {
  const saved: Partial<typeof handlers> = {};
  afterEach(() => {
    for (const [type, fn] of Object.entries(saved)) handlers[type as keyof typeof handlers] = fn!;
  });

  it("a job whose AI call is refused fails at once instead of trying again seconds later, and the admins are told", async () => {
    const parent = await makeUser("parent@example.com");
    const { s, caller } = scriptedCaller({ allowed: true });
    s.fail = await sdkError(402, { type: "billing_error", message: LOW_CREDIT });
    saved["book.finalize"] ??= handlers["book.finalize"];
    handlers["book.finalize"] = async () => {
      await new ClaudeJson({ model: MODEL, effort: "low", fallbacks: false, caller }).generate({ label: "t", system: "s", build: () => "x", wire: z.object({ allowed: z.boolean() }), schema: z.object({ allowed: z.boolean() }), maxTokens: 100 });
      return { result: {} };
    };
    await enqueue("book.finalize", {}, { userId: parent.id, maxAttempts: 3 });
    const job = (await claimNext("w", 60))!;
    await runJob(job);
    const row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
    expect(row.error).toContain("credit balance is too low");
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(1);
    expect(email.to(ADMIN)[0].subject).toBe("[StoryStar] Anthropic says the credit balance is too low");
    expect(await aiBlockedState()).toMatchObject({ reason: "credits", status: 402 });
  });
});

describe("the admins' email", () => {
  const block: AccountBlock = { reason: "key", provider: "anthropic", status: 401, requestId: REQUEST_ID, message: "invalid x-api-key", model: MODEL };

  it("goes out once for two refusals, again after 6 hours, and at once for a new reason", async () => {
    const since = new Date();
    expect(await alertAccountBlocked(block, since)).toBe(true);
    expect(await alertAccountBlocked(block, since)).toBe(false);
    expect(email.to(ADMIN)).toHaveLength(1);
    await ageAlerts(AI_BLOCKED_EMAIL_EVERY_MS - 60_000);
    expect(await alertAccountBlocked(block, since)).toBe(false);
    await ageAlerts(AI_BLOCKED_EMAIL_EVERY_MS + 60_000);
    // (The clock as it would be by then, for the email's idempotency key.)
    expect(await alertAccountBlocked(block, since, new Date(Date.now() + AI_BLOCKED_EMAIL_EVERY_MS + 60_000))).toBe(true);
    expect(email.to(ADMIN)).toHaveLength(2);
    // Each 6-hour email has its own idempotency key, so the email service never takes it for a repeat.
    const [first, second] = email.to(ADMIN);
    expect(first.idempotencyKey).toMatch(/^ai-blocked-key-\d+-owner@storystar\.test$/);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    // Another reason is news: its own email right away.
    expect(await alertAccountBlocked({ ...block, reason: "spend", status: 429, message: "You have reached your specified API usage limits." }, since)).toBe(true);
    expect(email.to(ADMIN)).toHaveLength(3);
    expect(email.to(ADMIN)[2].text).toContain("Raise the spend limit");
  });

  it("is tried again on the next refusal when the send failed", async () => {
    email.failAll = true;
    await noteAccountBlocked(block);
    await accountBlockEmailsSettled();
    expect(email.sent).toHaveLength(0);
    email.failAll = false;
    // The send claim (a few minutes) is what holds the next try back: let it run out.
    await db.rateEvent.updateMany({ where: { kind: "admin.alert" }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
    await noteAccountBlocked(block);
    await accountBlockEmailsSettled();
    expect(email.to(ADMIN)).toHaveLength(1);
  });
});

describe("the block clearing itself", () => {
  const block: AccountBlock = { reason: "key", provider: "anthropic", status: 401, requestId: REQUEST_ID, message: "invalid x-api-key", model: MODEL };

  it("an answer clears it at once in the process that saw it, and within a minute in another one", async () => {
    await noteAccountBlocked(block);
    await noteAiAnswered(MODEL);
    expect(await aiBlockedState()).toBeNull();
    // Recorded by the other process (the worker): this one looks at most once a minute.
    await noteAccountBlocked(block);
    resetAccountBlockMemory();
    const t = Date.now();
    await noteAiAnswered(MODEL, undefined, t);
    expect(await aiBlockedState()).toBeNull();
    await db.siteState.create({ data: { key: AI_BLOCKED_STATE, value: JSON.stringify({ ...block, since: new Date().toISOString(), lastAt: new Date().toISOString() }) } });
    await noteAiAnswered(MODEL, undefined, t + 30_000);
    expect(await aiBlockedState()).not.toBeNull();
    await noteAiAnswered(MODEL, undefined, t + 61_000);
    expect(await aiBlockedState()).toBeNull();
  });

  it("an answer to a call sent before the refusal (a long story still being written) leaves it in place", async () => {
    const revoked = await KEY_REVOKED();
    let finishStory: (() => void) | undefined;
    let calls = 0;
    const caller: ModelCaller = async () => {
      calls++;
      if (calls === 1) {
        await new Promise<void>((resolve) => (finishStory = resolve));
        return answer({ allowed: true });
      }
      if (calls === 2) throw revoked;
      return answer({ allowed: true });
    };
    const claude = new ClaudeJson({ model: MODEL, effort: "low", fallbacks: false, caller });
    const ask = () => claude.generate({ label: "t", system: "s", build: () => "x", wire: z.object({ allowed: z.boolean() }), schema: z.object({ allowed: z.boolean() }), maxTokens: 100 });
    const story = ask();
    await vi.waitFor(() => expect(finishStory).toBeDefined());
    // The key is revoked while the story is still being written.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(accountBlockOf(await ask().catch((e) => e))).toMatchObject({ reason: "key" });
    const since = (await aiBlockedState())!.since;
    finishStory!();
    await story;
    expect(await aiBlockedState()).toMatchObject({ reason: "key", since });
    // A call sent after the refusal that gets an answer: the key works again.
    await ask();
    expect(await aiBlockedState()).toBeNull();
    // Directly: an answer to a call sent before the last refusal never clears it, one sent after does.
    await noteAccountBlocked(block);
    await noteAiAnswered(MODEL, new Date(Date.now() - 60_000));
    expect(await aiBlockedState()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await noteAiAnswered(MODEL, new Date());
    expect(await aiBlockedState()).toBeNull();
  });

  it("a missing model is only cleared by an answer from that model", async () => {
    await noteAccountBlocked({ ...block, reason: "model", status: 404, message: "model: claude-gone-1", model: "claude-gone-1" });
    await noteAiAnswered(MODEL);
    expect(await aiBlockedState()).toMatchObject({ reason: "model" });
    resetAccountBlockMemory();
    await noteAiAnswered("claude-gone-1");
    expect(await aiBlockedState()).toBeNull();
  });
});

describe("Site health", () => {
  /** House rules: no dashes, and headings start with a capital and have no comma. */
  function expectHouseRules(html: string) {
    expect(html).not.toMatch(/[\u2014\u2013]/);
    for (const m of html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)) {
      expect(m[1]).toMatch(/^[A-Z]/);
      expect(m[1]).not.toContain(",");
    }
  }
  /** The AI service row of the checks list, as text. */
  const aiRow = (html: string) =>
    (/<li class="flex gap-3 px-4 py-3">(?:(?!<\/li>).)*?>AI service<(?:(?!<\/li>).)*<\/li>/s.exec(html)?.[0] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ")
      .trim();

  it("shows the AI service blocked since when and why while it lasts, and fine once an answer came", async () => {
    session.user = await makeUser(ADMIN);
    let html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(aiRow(html)).toMatch(/^✓ AI service Not blocked/);

    await noteAccountBlocked({ reason: "key", provider: "anthropic", status: 401, requestId: REQUEST_ID, message: "invalid x-api-key", model: MODEL });
    html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expectHouseRules(html);
    const row = aiRow(html);
    expect(row).toMatch(/^✗ AI service Blocked since .+ UTC \(the API key was refused\)\. Last refused less than a minute ago\./);
    expect(row).toContain("Anthropic said: 401 invalid x-api-key");
    expect(row).toContain(`request id ${REQUEST_ID}`);
    expect(row).toContain("ANTHROPIC_API_KEY in Render");
    // What stops, word for word as the admins' email says it.
    expect(row).toContain(BLOCK_AFFECTS);
    expect(row).toContain("This clears by itself after the next AI call that works.");
    expect(html).toContain('data-testid="health-ai-blocked"');
    // No new persimmon button for it.
    expect(html.match(/ss-btn--primary/g) ?? []).toHaveLength(0);

    await noteAiAnswered(MODEL);
    html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(aiRow(html)).toMatch(/^✓ AI service Not blocked/);
  });
});
