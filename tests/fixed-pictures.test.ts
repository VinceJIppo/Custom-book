/** Pictures that ship with a story: copied into each book, and its picture plan held to them (lib/books/fixedPictures.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import sharp from "sharp";
import { completeGuide } from "@/lib/books/appearance";
import { bindFixed, fixedPlaceOn, fixedPlaces, shipped } from "@/lib/books/fixedPictures";
import { startPreview } from "@/lib/books/preview";
import { referencesOf } from "@/lib/books/references";
import { createAndStartBook } from "@/lib/books/service";
import { setOf } from "@/lib/books/set";
import { createChild } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { asCustomTheme, saveCustomTheme } from "@/lib/customThemes";
import { db } from "@/lib/db";
import { drainQueue } from "@/lib/jobs/runner";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { artDirectionPrompt, openingPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import type { CharacterSheetRequest, IllustrationRequest } from "@/lib/providers/image/types";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import type { Scene } from "@/lib/schemas/story";
import type { FixedPicture, ThemeConfig } from "@/lib/schemas/theme";
import { getStorage } from "@/lib/storage";
import { storyTexts } from "@/lib/themeBoxes";
import { loadBuiltInThemeFiles, listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb, sampleChild } from "./helpers";

const BOARD: FixedPicture = { id: "board", kind: "place", name: "the big board", file: "test-board.jpg", look: "a square board of nine squares, seen from straight above, with a red border", indoor: true, pages: [0, 2, 7] };
const ONCE: FixedPicture = { id: "tower-top", kind: "place", name: "the top of the tower", file: "test-tower.jpg", look: "a round stone floor with a low wall all round and one flag on the left", pages: [5] };
const GIANT: FixedPicture = { id: "giant", kind: "character", name: "Old Bram", file: "test-giant.png", look: "a giant as tall as two houses, with a grey beard, a brown patched coat and bare feet" };
const plan = { pages: Array.from({ length: 12 }, (_, i) => `Event ${i + 1} happens.`), samples: [], notes: [] };
const withFixed = (config: ThemeConfig, fixed = [BOARD, ONCE, GIANT]): ThemeConfig => ({ ...config, fixedPictures: fixed, starters: [{ ...config.starters![0], length: 12, plan, words: undefined }] });
const theme = withFixed(loadBuiltInThemeFiles().find((t) => t.id === "red-rock-loop")!);
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: theme.starters![0].id } as const;
const ctx = (over: Partial<StoryContext["options"]> = {}, t = theme): StoryContext => ({ child: sampleChild, theme: t, options: { ...options, ...over } });
const scene = (over: Partial<Scene> = {}): Scene => ({ action: "Teddy looks", characters: ["Teddy"], setting: "here", mood: "calm", framing: "wide", mustShow: ["Teddy"], continuity: "", ...over });

describe("the picture plan", () => {
  it("is held to the fixed places: in the set with their own look, on their pages and on no other", () => {
    const art = {
      pages: [1, 2, 5].map((pageNumber) => ({ pageNumber, scene: scene({ place: pageNumber === 1 ? "Board" : "hall" }) })),
      coverScene: scene(),
      set: { world: "green hills", places: [{ id: "hall", name: "the hall", indoor: true, layout: "a long hall with doors", spots: [] }, { id: "Board", name: "a board", indoor: false, layout: "something else entirely", spots: [] }], props: [], platePlace: "", states: [] },
    };
    const out = bindFixed(art, ctx());
    expect(out.set!.places.map((p) => [p.id, p.layout, p.indoor])).toEqual([["board", BOARD.look, true], ["tower-top", ONCE.look, false], ["hall", "a long hall with doors", true]]);
    expect([out.coverScene.place, ...out.pages.map((p) => p.scene.place)]).toEqual(["board", "", "board", "tower-top"]);
    expect(bindFixed({ ...art, set: undefined }, ctx()).set).toMatchObject({ places: [{ id: "board" }, { id: "tower-top" }] });
    expect(fixedPlaceOn(ctx(), null)?.id).toBe("board");
    // Another length, no ready-made story, or one written freely: its page 2 is another moment.
    const free = { ...theme, starters: [{ ...theme.starters![0], plan: undefined }] };
    for (const c of [ctx({ length: 16 }), ctx({ starterId: undefined }), ctx({}, free)]) {
      expect(fixedPlaces(c)).toEqual([]);
      expect(bindFixed(art, c)).toBe(art);
    }
  });

  it("is told of them, and a story without any reads as before", async () => {
    const outline = (await new MockStoryProvider().generateOutline(ctx())).value;
    const art = artDirectionPrompt(ctx(), outline, [{ pageNumber: 1, text: "A line." }]);
    expect(art).toContain(`- id "board", the big board (indoors), on the cover, page 2, page 7: ${BOARD.look}`);
    expect(art).toContain(`- id "tower-top", the top of the tower (outdoors), on page 5: ${ONCE.look}`);
    const opening = openingPrompt(ctx());
    expect(opening).toContain(`on the cover, page 2: ${BOARD.look}`);
    expect(opening).not.toContain("tower-top");
    const plain = ctx({}, { ...theme, fixedPictures: undefined });
    for (const p of [artDirectionPrompt(plain, outline, [{ pageNumber: 1, text: "A line." }]), openingPrompt(plain)]) expect(p).not.toContain("PAINTED ALREADY");
    expect(completeGuide([{ name: "Old Bram the giant", species: "a giant", look: "a thin man in blue" }], ctx())[0]).toMatchObject({ species: "a giant", look: GIANT.look });
  });

  it("comes back from the art director bound, with nothing asked again about the fixed places", async () => {
    const mock = new MockStoryProvider();
    const outline = (await mock.generateOutline(ctx())).value;
    const made = (await mock.generatePages(outline, ctx())).value;
    const reply = { set: { world: "wide red hills", places: [], props: [], platePlace: "", states: [] }, storySummary: "A day out on the red hills.", coverScene: made.coverScene, props: [], pages: made.pages.map((p) => ({ pageNumber: p.pageNumber, scene: { ...p.scene, place: p.pageNumber === 2 ? "board" : "" }, layout: "fullBleed", textZone: "top" })) };
    let calls = 0;
    const caller: ModelCaller = async () => (calls++, { text: JSON.stringify(reply), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } });
    const res = await new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller }).directArt(outline, made.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })), ctx());
    expect(calls).toBe(1);
    expect(res.value.set!.places.map((p) => p.id)).toEqual(["board", "tower-top"]);
    expect(res.value.pages.filter((p) => p.scene.place).map((p) => [p.pageNumber, p.scene.place])).toEqual([[2, "board"], [5, "tower-top"], [7, "board"]]);
  });
});

describe("a book of a story with shipped pictures", () => {
  let userId: string;
  let themeId: string;
  let childId: string;
  let painted: IllustrationRequest[];
  let sheets: CharacterSheetRequest[];
  const was = { ...process.env };
  const home = shipped.folder;
  const setEnv = (vars: Record<string, string>) => {
    Object.assign(process.env, vars);
    resetConfigCache();
  };
  class Bram extends MockStoryProvider {
    override async generateOutline(c: StoryContext) {
      const r = await super.generateOutline(c);
      r.value.characters = [{ name: "Old Bram", species: "a giant", look: "a small man in blue" }];
      return r;
    }
    override async generatePages(...args: Parameters<MockStoryProvider["generatePages"]>) {
      const r = await super.generatePages(...args);
      for (const p of r.value.pages) if (p.pageNumber === 3) p.scene = { ...p.scene, characters: ["Teddy", "Old Bram"] };
      return r;
    }
  }

  beforeEach(async () => {
    shipped.folder = fs.mkdtempSync(path.join(os.tmpdir(), "story-pictures-"));
    const flat = (background: string) => sharp({ create: { width: 60, height: 40, channels: 3, background } });
    await flat("#cc2222").jpeg().toFile(path.join(shipped.folder, BOARD.file));
    await flat("#2222cc").jpeg().toFile(path.join(shipped.folder, ONCE.file));
    await flat("#22cc22").png().toFile(path.join(shipped.folder, GIANT.file));
    setEnv({ SET_PICTURE: "true", CONSISTENCY_QA: "false", BOOK_CHECK: "off" });
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const child = await createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    await db.theme.update({ where: { id: themeId }, data: { config: theme as unknown as Prisma.InputJsonValue } });
    painted = [];
    sheets = [];
    class Png extends MockImageProvider {
      private async made() {
        return { value: { data: await sharp({ create: { width: 64, height: 64, channels: 3, background: "#aa6633" } }).png().toBuffer(), mimeType: "image/png", width: 64, height: 64 }, usage: { provider: "mock", costUsd: 0.05 } };
      }
      override async generateIllustration(req: IllustrationRequest) {
        painted.push(req);
        return this.made();
      }
      override async generateCharacterSheet(req: CharacterSheetRequest) {
        sheets.push(req);
        const r = await this.made();
        return { ...r, value: [r.value] };
      }
    }
    resetProviders({ image: new Png(), story: new Bram() });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    shipped.folder = home;
    for (const k of ["SET_PICTURE", "CONSISTENCY_QA", "BOOK_CHECK", "PAY_FIRST", "FREE_PREVIEW"]) {
      if (was[k] === undefined) delete process.env[k];
      else process.env[k] = was[k];
    }
    resetConfigCache();
    resetProviders();
  });
  const start = async () => {
    const res = await createAndStartBook(userId, { childId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    return db.book.findUniqueOrThrow({ where: { id: res.bookId } });
  };
  const on = (label: string) => painted.find((r) => r.label === label)!;
  const color = async (image: { data: Buffer } | null | undefined) => {
    const { dominant: d } = await sharp(image!.data).stats();
    return d.r > 150 && d.g < 90 ? "red" : d.b > 150 && d.r < 90 ? "blue" : d.g > 150 && d.r < 90 ? "green" : "other";
  };

  it("gets one copy of each in its own folder for nothing, and its pages and cover are painted from them", async () => {
    const book = await start();
    expect(book.status).toBe("ready");
    const refs = referencesOf(book);
    expect(refs.places.map((p) => [p.id, p.usd]).sort()).toEqual(expect.arrayContaining([["board", 0], ["tower-top", 0]]));
    expect(refs.people.map((p) => [p.name, p.usd])).toEqual([["Old Bram", 0]]);
    for (const d of [...refs.places, ...refs.people].filter((x) => x.usd === 0)) {
      expect(d.key).toContain(`/${book.id}/set/fixed-`);
      expect(await getStorage().exists(d.key)).toBe(true);
    }
    expect(sheets).toEqual([]);
    expect(painted.filter((r) => r.kind === "set").map((r) => r.set?.place?.name)).not.toContain(BOARD.name);
    expect(setOf(book)!.places.slice(0, 2).map((p) => p.layout)).toEqual([BOARD.look, ONCE.look]);
    // A place on one page only has its picture too, and so does the cover.
    for (const [label, want] of [["Page 2", "red"], ["Page 7", "red"], ["Cover", "red"], ["Page 5", "blue"]] as const) {
      expect(on(label).set?.plate?.same, label).toBe(true);
      expect(await color(on(label).set?.plate?.image), label).toBe(want);
    }
    expect(on("Cover").set).toMatchObject({ place: { layout: BOARD.look }, indoor: true, world: "" });
    expect(on("Page 1").set?.place?.name).not.toBe(BOARD.name);
    const bram = on("Page 3").cast?.find((c) => c.name === "Old Bram");
    expect(await color(bram?.image)).toBe("green");
    expect(buildIllustrationPrompt(on("Page 3"))).toContain(GIANT.look);
  });

  it("is painted from words when a file is missing, which is logged and never stops it", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fs.writeFileSync(path.join(shipped.folder, BOARD.file), "not a picture");
    fs.renameSync(path.join(shipped.folder, ONCE.file), path.join(shipped.folder, "elsewhere.jpg"));
    const book = await start();
    expect(book.status).toBe("ready");
    expect(errors.mock.calls.join(" ")).toContain(BOARD.file);
    expect(painted.filter((r) => r.kind === "set").map((r) => r.set?.place?.name)).toContain(BOARD.name);
    expect(referencesOf(book).places.find((p) => p.id === "board")).toMatchObject({ usd: 0.05 });
    expect(on("Page 5").set?.place?.layout).toBe(ONCE.look);
  });

  it("serves the pictures painted before it is bought", async () => {
    setEnv({ PAY_FIRST: "true", FREE_PREVIEW: "on" });
    const { id } = await start();
    expect(await startPreview(userId, id)).toEqual({ ok: true });
    await drainQueue();
    expect(painted.map((r) => r.label).sort()).toEqual(["Cover", "Page 1", "Page 2"]);
    for (const label of ["Cover", "Page 2"]) expect(await color(on(label).set?.plate?.image), label).toBe("red");
    expect(on("Page 1").set?.plate).toBeUndefined();
    expect((await db.book.findUniqueOrThrow({ where: { id } })).outline).toBeNull();
  });

  it("stays with a custom theme when it is copied and saved", async () => {
    expect(storyTexts(theme).map((t) => t.text)).toEqual(expect.arrayContaining([GIANT.name, GIANT.look]));
    const config = asCustomTheme(theme, { id: "my-copy", name: "My copy" });
    expect(config.fixedPictures).toEqual(theme.fixedPictures);
    setEnv({ ADMIN_EMAILS: (await db.user.findUniqueOrThrow({ where: { id: userId } })).email });
    const row = await db.theme.create({ data: { slug: "my-copy", name: "My copy", config: config as unknown as Prisma.InputJsonValue, ownerId: userId, isBuiltIn: false } });
    const { fixedPictures: _hidden, starters: _too, ...form } = config;
    const saved = await saveCustomTheme(userId, row.id, { ...form, pitch: "A ride along red rocks with one tricky bend in it." });
    expect(saved).toMatchObject({ ok: true });
    expect((await db.theme.findUniqueOrThrow({ where: { id: row.id } })).config).toMatchObject({ pitch: "A ride along red rocks with one tricky bend in it.", fixedPictures: theme.fixedPictures, starters: [{ plan }] });
    delete process.env.ADMIN_EMAILS;
  });
});
