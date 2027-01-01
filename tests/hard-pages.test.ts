/** A story's own yes or no questions for its hard pictures (starter.hardPages): planned for, painted to and checked. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import sharp from "sharp";
import { coverIssues, flaggedNote } from "@/lib/books/flagged";
import { startPreview } from "@/lib/books/preview";
import { createAndStartBook } from "@/lib/books/service";
import { createChild } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { drainQueue } from "@/lib/jobs/runner";
import { fulfillCheckout, startCheckout } from "@/lib/orders/service";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { artDirectionPrompt, hardPagesOf, openingPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import type { AskedQuestion, PageCheckInput } from "@/lib/providers/vision/types";
import type { ThemeConfig } from "@/lib/schemas/theme";
import { loadBuiltInThemeFiles, listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb, sampleChild } from "./helpers";

const SEAT = "Is the baby's head toward the front of the car?";
const HATS = "Are there exactly three hats?";
const COVER = "Is {child}'s whole face in the picture?";
const hardPages = [
  { page: 0, ask: [COVER] },
  { page: 1, ask: [SEAT, HATS] },
  { page: 5, ask: [HATS] },
];
const withHard = (config: ThemeConfig): ThemeConfig => ({ ...config, starters: [{ ...config.starters![0], length: 12, plan: { pages: Array.from({ length: 12 }, (_, i) => `Event ${i + 1} happens.`), samples: [], notes: [] }, words: undefined, hardPages }] });
const theme = withHard(loadBuiltInThemeFiles().find((t) => t.id === "red-rock-loop")!);
const ctx = (length: 12 | 16 = 12): StoryContext => ({
  child: sampleChild,
  theme,
  options: { length, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: theme.starters![0].id },
});

describe("the questions", () => {
  it("reach the planner and the writer of the first pages with the names filled in, in a book of the story's own length only", async () => {
    expect(hardPagesOf(ctx())[0]).toEqual({ page: 0, ask: ["Is Teddy's whole face in the picture?"] });
    expect(hardPagesOf(ctx(16))).toEqual([]);
    const outline = (await new MockStoryProvider().generateOutline(ctx())).value;
    const art = artDirectionPrompt(ctx(), outline, [{ pageNumber: 1, text: "A line." }]);
    expect(art).toContain(`The cover: Is Teddy's whole face in the picture?\nPage 1: ${SEAT} ${HATS}\nPage 5: ${HATS}`);
    expect(artDirectionPrompt(ctx(16), outline, [{ pageNumber: 1, text: "A line." }])).not.toContain("THE HARD PICTURES");
    const opening = openingPrompt(ctx());
    expect(opening).toContain(`Page 1: ${SEAT}`);
    expect(opening).not.toContain(`Page 5: ${HATS}`);
  });

  it("are told to the painter as what the picture must show", () => {
    const req = { childName: "Teddy", style: "crayon", scene: { action: "a", characters: ["Teddy"], setting: "s", mood: "m", framing: "f", mustShow: [], continuity: "" }, textZone: "top", palette: [] } as unknown as IllustrationRequest;
    expect(buildIllustrationPrompt({ ...req, ask: [SEAT, HATS] })).toContain(`every answer must be a clear yes, with nothing that decides it hidden or outside the picture: ${SEAT} ${HATS}`);
    expect(buildIllustrationPrompt(req)).not.toContain("hard part");
  });

  it("come with the maker's way to draw it, for the planner and the painter", () => {
    const show = "{child} stands left of the seat, with nothing in front of it.";
    const shown = { ...theme, starters: [{ ...theme.starters![0], hardPages: [{ page: 1, ask: [SEAT], show }] }] };
    expect(hardPagesOf({ ...ctx(), theme: shown })).toEqual([{ page: 1, ask: [SEAT], show: "Teddy stands left of the seat, with nothing in front of it." }]);
    expect(openingPrompt({ ...ctx(), theme: shown })).toContain(`${SEAT} Plan it this way: Teddy stands left of the seat`);
    const req = { childName: "Teddy", style: "crayon", scene: { action: "a", characters: ["Teddy"], setting: "s", mood: "m", framing: "f", mustShow: [], continuity: "" }, textZone: "top", palette: [] } as unknown as IllustrationRequest;
    expect(buildIllustrationPrompt({ ...req, ask: [SEAT], show: "Teddy stands left of the seat." })).toContain("even where a line above says something else: Teddy stands left of the seat.");
  });

  it("fail the picture on no, cannot tell or no answer, each with what was seen first", async () => {
    const sent: string[] = [];
    let asked: unknown;
    const caller: ModelCaller = async (args) => {
      sent.push(JSON.stringify(args));
      return { text: JSON.stringify({ likenessScore: 1, likenessIssues: [], storyScore: 1, missing: [], plan: [], asked: asked ?? [] }), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } };
    };
    const eye = new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller });
    const input: PageCheckInput = { page: { data: Buffer.from("x"), mimeType: "image/png", width: 1, height: 1 }, sheet: null, bible: null, childName: "Teddy", pageText: "Home.", mustShow: [], continuity: "" };
    const check = async (answers?: unknown) => ((asked = answers), (await eye.checkPage({ ...input, ask: [SEAT, HATS] })).value);
    const a = (question: number, answer: string) => ({ question, how: "the head is by the hood.", answer });
    expect(await check([a(1, "yes"), a(2, "yes")])).toMatchObject({ ok: true, asked: [{ question: SEAT, answer: "yes" }, { question: HATS, answer: "yes" }] });
    expect(await check([a(1, "no"), a(2, "yes")])).toMatchObject({ ok: false, asked: [{ answer: "no", how: "the head is by the hood." }, {}] });
    expect((await check([a(1, "yes"), a(2, "cannot tell")])).ok).toBe(false);
    expect(await check([a(1, "yes")])).toMatchObject({ ok: false, asked: [{}, { question: HATS, answer: "cannot tell", how: "" }] });
    // They are a look of their own: nothing of the page's words goes with them, and the page check hears nothing of them.
    const own = sent.filter((s) => s.includes(`Question 1: ${SEAT}`));
    expect(own).toHaveLength(4);
    expect(sent).toHaveLength(8);
    expect(own[0]).not.toContain("Home.");
    expect(own[0].indexOf('"how"')).toBeLessThan(own[0].indexOf('"answer"'));
    // Any other page is asked exactly as before.
    const plain = (await eye.checkPage(input)).value;
    expect(plain.ok).toBe(true);
    expect(plain).not.toHaveProperty("asked");
    expect(sent.at(-1)).not.toContain("asked");
    expect((await new MockVisionProvider().checkPage({ sheet: null, ask: [SEAT] })).value).toMatchObject({ ok: true, asked: [{ question: SEAT, answer: "yes" }] });
  });
});

describe("a picture that fails one", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  let painted: IllustrationRequest[];
  let checks: PageCheckInput[];
  /** The answers for the nth check of a picture's questions. */
  let answers: (ask: string[], nth: number) => Array<AskedQuestion["answer"]>;
  const ENV = { ...process.env };
  const setEnv = (vars: Record<string, string>) => {
    Object.assign(process.env, vars);
    resetConfigCache();
  };

  beforeEach(async () => {
    setEnv({ PICTURE_CHECK: "flag", BOOK_CHECK: "off" });
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const child = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    await db.theme.update({ where: { id: themeId }, data: { config: theme as unknown as Prisma.InputJsonValue } });
    painted = [];
    checks = [];
    class Png extends MockImageProvider {
      override async generateIllustration(req: IllustrationRequest) {
        painted.push(req);
        const data = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: (painted.length * 9) % 255, g: 90, b: 60 } } }).png().toBuffer();
        return { value: { data, mimeType: "image/png", width: 64, height: 64 }, usage: { provider: "mock", costUsd: 0.05 } };
      }
    }
    class Eye extends MockVisionProvider {
      override async checkPage(input: PageCheckInput) {
        checks.push(input);
        const nth = checks.filter((c) => c.ask?.join() === input.ask?.join() && c.pageText === input.pageText).length;
        const asked = input.ask && answers(input.ask, nth).map((answer, i) => ({ question: input.ask![i], answer, how: `seen ${nth}` }));
        return { value: { likeness: null, story: { score: 1, missing: [] }, ...(asked ? { asked } : {}), ok: !asked || asked.every((a) => a.answer === "yes") }, usage: { provider: "mock", costUsd: 0.01 } };
      }
    }
    resetProviders({ image: new Png(), vision: new Eye(), payment: new MockPaymentProvider() });
  });
  afterEach(() => {
    for (const k of ["PICTURE_CHECK", "BOOK_CHECK", "PAY_FIRST", "FREE_PREVIEW"]) {
      if (ENV[k] === undefined) delete process.env[k];
      else process.env[k] = ENV[k];
    }
    resetConfigCache();
    resetProviders();
  });
  const start = async () => {
    const res = await createAndStartBook(userId, { childId, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: theme.starters![0].id } });
    if (!res.ok) throw new Error(res.message);
    return res.bookId;
  };
  const page = (bookId: string, storyNumber: number) => db.page.findFirstOrThrow({ where: { bookId, kind: "story", storyNumber } });
  const of = (label: string) => painted.filter((r) => r.label === label);

  it("is painted once more by itself, told what failed, and the better one is kept; still failing, it is flagged with the question", async () => {
    // Page 1 gets better and then passes one more; page 5 gets worse; the cover passes.
    answers = (ask, nth) => (ask.length === 2 ? (nth === 1 ? ["no", "cannot tell"] : ["yes", "no"]) : ask[0] === HATS && nth > 1 ? ["cannot tell"] : ask[0] === HATS ? ["no"] : ["yes"]);
    const bookId = await start();
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    expect(of("Page 1")).toHaveLength(2);
    expect(of("Page 1")[0].ask).toEqual([SEAT, HATS]);
    expect(of("Page 1")[1].note).toBe(`Important corrections: Every one of these must be a clear yes, seen in the picture itself: ${SEAT} (the last picture: seen 1) ${HATS} (the last picture: seen 1)`);
    expect(await page(bookId, 1)).toMatchObject({ imageStatus: "flagged", qaIssues: [`Question: ${HATS} (the picture shows: seen 2)`] });
    expect(of("Page 5")).toHaveLength(2);
    expect(of("Cover")).toHaveLength(1);
    expect(checks.some((c) => c.ask?.[0] === "Is Teddy's whole face in the picture?")).toBe(true);
    // The other pages are checked and painted as before.
    expect(of("Page 2")).toHaveLength(1);
    expect(of("Page 2")[0].ask).toBeUndefined();
    const note = flaggedNote([`Question: ${HATS} (the picture shows: two hats)`]);
    expect(note).toMatchObject({ headline: "This picture may not get its most important detail right.", asked: [`${HATS} (the picture shows: two hats)`], likeness: [] });
  });

  it("a cover that fails its check has a note kept with the book, until one passes", async () => {
    answers = (ask) => ask.map((q) => (q === "Is Teddy's whole face in the picture?" ? "no" : "yes"));
    const bookId = await start();
    await drainQueue();
    const outline = async () => (await db.book.findUniqueOrThrow({ where: { id: bookId } })).outline;
    expect(coverIssues(await outline())).toEqual(["Question: Is Teddy's whole face in the picture? (the picture shows: seen 2)"]);
    answers = (ask) => ask.map(() => "yes");
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    await enqueue("book.cover", { redraw: true }, { userId, bookId: book.id });
    await drainQueue();
    expect(coverIssues(await outline())).toBeNull();
  });

  it("a picture no check came back for is flagged, and the book still finishes", async () => {
    answers = () => {
      throw new Error("the check is down");
    };
    const bookId = await start();
    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    expect(book.status).toBe("ready");
    expect(await page(bookId, 1)).toMatchObject({ imageStatus: "flagged", qaScore: null, qaIssues: ["Not checked: the picture check was unavailable"] });
    expect(await page(bookId, 2)).toMatchObject({ imageStatus: "ready" });
    expect(coverIssues(book.outline)).toEqual(["Not checked: the picture check was unavailable"]);
    expect(flaggedNote(["Not checked: the picture check was unavailable"])).toMatchObject({ headline: "We couldn't check this picture, so please look it over.", likeness: [] });
    expect(flaggedNote(["Not checked: the picture check was unavailable", "Continuity: Dad: rides a bike; should be: walks"]).headline).toBe("This picture may not fit the pages around it.");
    // Nothing is painted again for it.
    expect(painted.map((r) => r.label).sort()).toEqual([...new Set(painted.map((r) => r.label))].sort());
  });

  it("before the book is bought too: only pictures with questions are checked, and the page is flagged in the bought book", async () => {
    setEnv({ PAY_FIRST: "true", FREE_PREVIEW: "on" });
    let coverIs: AskedQuestion["answer"] = "no";
    answers = (ask) => (ask.length === 2 ? ["no", "yes"] : ask[0].startsWith("Is Teddy") ? [coverIs] : ["yes"]);
    const bookId = await start();
    expect(await startPreview(userId, bookId)).toEqual({ ok: true });
    await drainQueue();
    expect(painted.map((r) => r.label).sort()).toEqual(["Cover", "Cover", "Page 1", "Page 1", "Page 2"]);
    expect(checks).toHaveLength(4);
    coverIs = "yes";
    const order = await startCheckout(userId, { bookId, exportId: "", address: { name: "Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" }, shippingLevel: "MAIL" });
    if (!order.ok) throw new Error(order.message);
    const { checkoutSessionId } = await db.order.findUniqueOrThrow({ where: { id: order.orderId } });
    (getPaymentProvider() as MockPaymentProvider).pay(checkoutSessionId!);
    await fulfillCheckout(checkoutSessionId!);
    await drainQueue();
    expect(await page(bookId, 1)).toMatchObject({ imageStatus: "flagged", qaIssues: [`Question: ${SEAT} (the picture shows: seen 2)`] });
    expect(await page(bookId, 2)).toMatchObject({ imageStatus: "ready" });
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    expect(book.status).toBe("ready");
    // The cover they saw is the book's, and so is what its check found.
    expect(coverIssues(book.outline)).toEqual(["Question: Is Teddy's whole face in the picture? (the picture shows: seen 2)"]);
  });
});
