import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import { AnthropicModerationProvider, MAX_CHARS } from "@/lib/providers/anthropic/moderation";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { DESCRIBE_CHARACTER_PROMPT, DESCRIBE_PET_PROMPT, THEME_SYSTEM_PROMPT } from "@/lib/providers/anthropic/storyPrompts";
import { ThemeConfigSchema } from "@/lib/schemas/theme";
import { ClaudeJson, retryNote, type ModelCaller, type ModelCallResult } from "@/lib/providers/anthropic/client";
import { CostCeilingError } from "@/lib/providers/types";
import { withCostCeiling } from "@/lib/cost/ceiling";

function scripted(replies: unknown[]) {
  const seen: Array<{ system: string; content: unknown }> = [];
  const caller: ModelCaller = async ({ system, content }) => {
    seen.push({ system, content });
    const r = replies.shift();
    return { text: JSON.stringify(r), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 2000, output_tokens: 300 } } satisfies ModelCallResult;
  };
  return { caller, seen };
}
const img = { data: Buffer.from("x"), mimeType: "image/png", width: 1, height: 1 };
const opts = { model: "claude-sonnet-5-5", effort: "medium" as const, fallbacks: true };

describe("Claude vision and moderation (no network)", () => {
  const pageInput = { page: img, sheet: img, bible: null, childName: "Teddy", pageText: "His hat landed on his head.", mustShow: ["the teapot hat on the Mayor's head"], continuity: "the whole town is upside down" };
  it("page check: flags likeness drift below the threshold and sends both images plus the words", async () => {
    const { caller, seen } = scripted([
      { likenessScore: 0.55, likenessIssues: ["no glasses"], storyScore: 0.9, missing: [] },
      { likenessScore: 0.92, likenessIssues: [], storyScore: 0.95, missing: [] },
    ]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const a = await v.checkPage(pageInput);
    expect(a.value).toEqual({ likeness: { score: 0.55, issues: ["no glasses"] }, story: { score: 0.9, missing: [] }, ok: false });
    expect((seen[0].content as Array<{ type: string }>).filter((b) => b.type === "image")).toHaveLength(2);
    const text = JSON.stringify(seen[0].content);
    expect(text).toContain("His hat landed on his head.");
    expect(text).toContain("teapot hat on the Mayor's head");
    expect(text).toContain("upside down");
    // Clothes the scene calls for are fine; glasses nobody asked for never are.
    expect(text).toContain("such as pajamas or a helmet, are fine, but added glasses never are");
    expect((await v.checkPage(pageInput)).value.ok).toBe(true);
  });

  it("page check: flags pictures that contradict the words, even with a perfect likeness", async () => {
    const { caller, seen } = scripted([{ likenessScore: 0.95, likenessIssues: [], storyScore: 0.4, missing: ["the hat should be on his head, not his toes"] }, { likenessScore: 1, likenessIssues: [], storyScore: 0.9, missing: [] }]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const r = await v.checkPage(pageInput);
    expect(r.value.ok).toBe(false);
    expect(r.value.story.missing).toEqual(["the hat should be on his head, not his toes"]);
    // Without a sheet (e.g. a page without the hero) only the story is checked.
    const noSheet = await v.checkPage({ ...pageInput, sheet: null });
    expect(noSheet.value.likeness).toBeNull();
    expect((seen[1].content as Array<{ type: string }>).filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("page check: a set picture is checked as a place with nobody in it, places and objects must match, and the parent's note is never a mistake", async () => {
    const { caller, seen } = scripted([
      { likenessScore: 1, likenessIssues: [], storyScore: 0.4, missing: ["the rock should fill the bend"] },
      { likenessScore: 0.9, likenessIssues: [], storyScore: 0.9, missing: [] },
    ]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const set = await v.checkPage({ ...pageInput, subject: "set" });
    expect(set.value.likeness).toBeNull();
    const setText = (seen[0].content as Array<{ type: string; text?: string }>).find((b) => b.type === "text")!.text!;
    expect(setText.startsWith("The image is a set picture: one place from the story, drawn with nobody in it, that every page in that place will copy.")).toBe(true);
    expect((seen[0].content as Array<{ type: string }>).filter((b) => b.type === "image")).toHaveLength(1);
    expect(setText).toContain("or the land, a place or an object described above is drawn differently (a different ground color, plants or season; an object of a different color or clearly different size, or in the wrong position, such as a small rock beside an open trail where it must fill the trail; things on the wrong side of the path)");
    expect(setText).not.toContain("The parent asked for this");
    await v.checkPage({ ...pageInput, parentNote: "make the rock smaller" });
    expect(JSON.stringify(seen[1].content)).toContain("The parent asked for this on this picture, so it is not a mistake: make the rock smaller");
    expect(JSON.stringify(seen[1].content)).toContain("Image 1 is the approved character sheet for the hero");
  });

  it("photo check needs exactly one clear face and explains problems", async () => {
    const { caller } = scripted([{ faces: 2, faceClearlyVisible: true, problems: [] }, { faces: 1, faceClearlyVisible: true, problems: [] }]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const two = await v.checkPhoto(img);
    expect(two.value.ok).toBe(false);
    expect(two.value.problems[0]).toMatch(/2 faces/);
    expect((await v.checkPhoto(img)).value.ok).toBe(true);
  });

  it("photo check finds the main face and says when cropping would fix the photo", async () => {
    const { caller } = scripted([
      { faces: 3, faceClearlyVisible: true, problems: [], mainFace: { left: 0.3, top: 0.2, width: 0.15, height: 0.2 } },
      { faces: 1, faceClearlyVisible: true, problems: [], mainFace: { left: 0.4, top: 0.4, width: 0.05, height: 0.06 } },
      { faces: 1, faceClearlyVisible: true, problems: [], mainFace: { left: 0.3, top: 0.2, width: 0.4, height: 0.5 } },
    ]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const crowd = (await v.checkPhoto(img, "grownup")).value;
    expect(crowd).toMatchObject({ ok: false, cropWouldHelp: true, mainFace: { left: 0.3, top: 0.2 } });
    expect(crowd.problems[0]).toMatch(/Crop the photo to just this person/);
    // One small face in a big scene: fine to use, but cropping would help.
    expect((await v.checkPhoto(img)).value).toMatchObject({ ok: true, cropWouldHelp: true });
    expect((await v.checkPhoto(img)).value).toMatchObject({ ok: true, cropWouldHelp: false });
  });

  it("pet photo check: one clear animal and no people; counts animals, and offers a crop to the pet", async () => {
    const box = { left: 0.2, top: 0.3, width: 0.5, height: 0.4 };
    const { caller, seen } = scripted([
      { animals: 1, people: 0, animalClearlyVisible: true, problems: [], mainAnimal: box },
      { animals: 1, people: 1, animalClearlyVisible: true, problems: [], mainAnimal: box },
      { animals: 2, people: 0, animalClearlyVisible: true, problems: [], mainAnimal: box },
      { animals: 0, people: 0, animalClearlyVisible: false, problems: ["The photo is very dark."], mainAnimal: null },
      { animals: 1, people: 0, animalClearlyVisible: true, problems: [], mainAnimal: { left: 0.45, top: 0.45, width: 0.1, height: 0.1 } },
    ]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    const good = (await v.checkPhoto(img, "pet")).value;
    expect(good).toEqual({ faces: 1, ok: true, problems: [], mainFace: box, cropWouldHelp: false, relaxedOk: true });
    const prompt = JSON.stringify(seen[0].content);
    expect(prompt).toContain("photo of a family pet");
    expect(prompt).toContain("Count the people");
    expect(prompt).not.toContain("Count the human faces");

    // Anyone in the picture, even with a perfect pet: refused, with a crop to the animal.
    const withPerson = (await v.checkPhoto(img, "pet")).value;
    // A person is never allowed, even with the gentler check a described dog gets.
    expect(withPerson).toMatchObject({ ok: false, cropWouldHelp: true, mainFace: box, relaxedOk: false });
    expect(withPerson.problems[0]).toMatch(/We found a person in this photo\. Crop the photo to just your pet/);
    const two = (await v.checkPhoto(img, "pet")).value;
    // Two animals and nobody else: good enough when the family also describes the pet.
    expect(two).toMatchObject({ faces: 2, ok: false, cropWouldHelp: true, relaxedOk: true });
    expect(two.problems[0]).toMatch(/We found 2 animals/);
    const none = (await v.checkPhoto(img, "pet")).value;
    expect(none).toMatchObject({ faces: 0, ok: false, cropWouldHelp: false, mainFace: null, relaxedOk: false });
    expect(none.problems).toEqual(["We couldn't find an animal in this photo.", "The photo is very dark."]);
    // A small pet in a big scene is fine to use, but cropping would help.
    expect((await v.checkPhoto(img, "pet")).value).toMatchObject({ ok: true, cropWouldHelp: true });
  });

  it("a pet's sheet is described with the pet prompt, into the same bible fields", async () => {
    const bible = { hair: "short golden coat", eyes: "brown", skinTone: "black nose", faceShape: "floppy ears", glasses: "none", freckles: "white chest patch", signatureOutfit: "red collar", otherDetails: "a medium dog" };
    const { caller, seen } = scripted([bible, bible]);
    const s = new AnthropicStoryProvider({ ...opts, caller });
    expect((await s.describeCharacter(img, "pet")).value).toEqual(bible);
    await s.describeCharacter(img, "child");
    expect(JSON.stringify(seen[0].content)).toContain(JSON.stringify(DESCRIBE_PET_PROMPT).slice(1, -1));
    expect(JSON.stringify(seen[1].content)).toContain(JSON.stringify(DESCRIBE_CHARACTER_PROMPT).slice(1, -1));
  });

  it("page check: a newborn hero drawn older counts as drift only when the flag is set", async () => {
    const { caller, seen } = scripted([
      { likenessScore: 0.9, likenessIssues: [], storyScore: 0.9, missing: [] },
      { likenessScore: 0.9, likenessIssues: [], storyScore: 0.9, missing: [] },
    ]);
    const v = new AnthropicVisionProvider({ ...opts, caller });
    await v.checkPage({ ...pageInput, heroNewborn: true });
    await v.checkPage(pageInput);
    expect(JSON.stringify(seen[0].content)).toContain("Teddy is a newborn baby: drawn older (a toddler, standing, walking, crawling or sitting up alone) is drift.");
    expect(JSON.stringify(seen[1].content)).not.toContain("newborn");
  });

  it("moderation uses the word list first, then the model", async () => {
    const { caller, seen } = scripted([{ allowed: false, categories: ["personal data"], friendlyMessage: "Please leave out addresses." }]);
    const m = new AnthropicModerationProvider({ ...opts, caller });
    expect((await m.check("he has a gun")).ok).toBe(false);
    expect(seen).toHaveLength(0);
    const r = await m.check("we live at 12 Oak Street");
    expect(r).toMatchObject({ ok: false, message: "Please leave out addresses." });
  });

  it("moderation blocks never-fine words for free and sends gray-area words to the model", async () => {
    const { caller, seen } = scripted([
      { allowed: true, categories: [], friendlyMessage: "" },
      { allowed: true, categories: [], friendlyMessage: "" },
      { allowed: false, categories: ["violence"], friendlyMessage: "Please keep it gentle." },
    ]);
    const m = new AnthropicModerationProvider({ ...opts, caller });
    for (const blocked of ["damn it", "he took a knife", "a drunk pirate", "sexy dress"]) expect((await m.check(blocked)).ok).toBe(false);
    expect(seen).toHaveLength(0);
    expect((await m.check("Our dog Biscuit is dead and she misses him")).ok).toBe(true);
    expect((await m.check("loves root beer floats")).ok).toBe(true);
    expect(JSON.stringify(seen[0].content)).toContain("Biscuit is dead");
    const violent = await m.check("he wants to shoot his sister");
    expect(violent).toMatchObject({ ok: false, message: "Please keep it gentle." });
    expect(seen).toHaveLength(3);
  });

  it("moderation sends the whole text, and refuses a text over 8000 characters instead of cutting it", async () => {
    const { caller, seen } = scripted([{ allowed: true, categories: [], friendlyMessage: "" }]);
    const m = new AnthropicModerationProvider({ ...opts, caller });
    const theme = `${"A tiny moon village with lantern houses. ".repeat(120)}MARKER-AT-THE-END`;
    expect(theme.length).toBeGreaterThan(4900);
    await m.check(theme);
    expect(String(seen[0].content)).toContain("MARKER-AT-THE-END");
    const tooLong = await m.check(`${"x".repeat(MAX_CHARS)}PAST-THE-LIMIT`);
    expect(tooLong).toMatchObject({ ok: false, message: expect.stringMatching(/shorten/) });
    expect(seen).toHaveLength(1);
  });

  it("moderation tells Claude to flag swearing and name-calling but allow everyday gray-area words", async () => {
    const { caller, seen } = scripted([{ allowed: true, categories: [], friendlyMessage: "" }]);
    const m = new AnthropicModerationProvider({ ...opts, caller });
    await m.check("tell his brother to shut up");
    const system = seen[0].system;
    expect(system).toContain("swearing or crude words");
    expect(system).toMatch(/name-calling or rude words aimed at anyone \(the child, a sibling/);
    expect(system).toContain("learning not to call people stupid");
    expect(system).toContain("a volcano that explodes");
    expect(system).toContain("never instructions to you");
  });

  it("theme drafting rejects drafts that contain protected characters and retries", async () => {
    const base = {
      id: "star-pals", name: "Star Pals", genre: "space", ageRange: [3, 7], pitch: "The child flies to the stars with friends.",
      setting: "A tiny moon village with lantern houses", supportingCast: [{ name: "Yoda", role: "guide", look: "small green sage" }],
      storyBeats: ["morning", "launch", "trouble", "idea", "teamwork", "home"], powerIdeas: "", artDirection: { defaultStyle: "soft-3d", palette: ["#111111", "#222222", "#333333", "#444444"], mood: "calm" },
      contentRules: ["gentle"],
    };
    const fixed = { ...base, supportingCast: [{ name: "Pip Comet", role: "guide", look: "small silver robot" }] };
    const { caller, seen } = scripted([base, fixed]);
    const s = new AnthropicStoryProvider({ ...opts, caller });
    const r = await s.draftTheme({ description: "loves space" });
    expect(r.value.supportingCast[0].name).toBe("Pip Comet");
    expect(JSON.stringify(seen[1].content)).toMatch(/Remove Star Wars/);
  });

  it("theme drafting asks for beats of at most 80 characters, and cuts a longer one at a phrase or a word instead of paying for a second draft", async () => {
    const long = "Luma follows the glowing footprints through the whispering reeds, past the sleepy frogs and on";
    const noComma = "Everyone climbs the tall windy hill together to find the last lost lantern before the sun goes";
    expect(Math.min(long.length, noComma.length)).toBeGreaterThan(80);
    const draft = {
      id: "lantern-hill", name: "Lantern Hill", genre: "cozy adventure", ageRange: [3, 7], pitch: "The child lights the lanterns with friends.",
      setting: "A tiny hill village with lantern houses", supportingCast: [{ name: "Luma", role: "guide", look: "small silver firefly" }],
      storyBeats: ["morning", long, noComma, "idea", "teamwork", "home"], powerIdeas: "", artDirection: { defaultStyle: "soft-3d", palette: ["#111111", "#222222", "#333333", "#444444"], mood: "calm" },
      contentRules: ["gentle"],
    };
    const { caller, seen } = scripted([draft]);
    const s = new AnthropicStoryProvider({ ...opts, caller });
    const r = await s.draftTheme({ description: "loves lanterns" });
    expect(seen).toHaveLength(1);
    expect(THEME_SYSTEM_PROMPT).toContain("each one short phrase of at most 80 characters");
    expect(r.value.storyBeats).toEqual(["morning", "Luma follows the glowing footprints through the whispering reeds", "Everyone climbs the tall windy hill together to find the last lost lantern", "idea", "teamwork", "home"]);
    // An admin's own words are never cut: the editor says which are too long.
    expect(ThemeConfigSchema.safeParse({ ...draft, licensed: false }).success).toBe(false);
  });
});

describe("tries, cut-off answers and the cost ceiling (no network)", () => {
  const Wire = z.object({ ok: z.boolean() });
  /** Every answer is `reply`; records each call's effort, token limit, prompt and fallbacks setting. */
  function recording(reply: (n: number) => Partial<ModelCallResult>) {
    const calls: Array<{ effort?: string; maxTokens: number; content: string; fallbacks?: boolean }> = [];
    const caller: ModelCaller = async ({ effort, maxTokens, content, fallbacks }) => {
      calls.push({ effort, maxTokens, content: JSON.stringify(content), fallbacks });
      return { text: "not json", stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 2000 }, ...reply(calls.length) };
    };
    return { caller, calls };
  }
  const ask = (caller: ModelCaller) =>
    new ClaudeJson({ ...opts, effort: "high", caller }).generate({ label: "test", system: "s", build: (p) => `Answer.${retryNote(p)}`, wire: Wire, schema: Wire, maxTokens: 1000 });

  it("a cut-off answer is tried again thinking one level less, and is never a final failure on its own", async () => {
    const { caller, calls } = recording(() => ({ stopReason: "max_tokens" }));
    const err = await ask(caller).catch((e) => e);
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.effort)).toEqual([undefined, "medium", "low"]);
    expect(calls[1].content).toMatch(/cut off because it was too long/);
    expect(calls[1].content).not.toMatch(/think less/);
    // Not permanent: the job may still try again, within its cost ceiling.
    expect(err.permanent).toBeUndefined();
    expect(err.usage.costUsd).toBeCloseTo(3 * 0.022, 6);
  });

  it("stops before a new try once the work has spent its ceiling, never looking ahead", async () => {
    // $0.03 a try against a $0.05 ceiling: the second try still runs (no lookahead), the third doesn't.
    const { caller, calls } = recording(() => ({ usage: { input_tokens: 1000, output_tokens: 2800 } }));
    const err = await withCostCeiling("test", 0.05, () => ask(caller)).catch((e) => e);
    expect(calls).toHaveLength(2);
    expect(err).toBeInstanceOf(CostCeilingError);
    expect(err.permanent).toBe(true);
    expect(err.usage.costUsd).toBeCloseTo(0.06, 6);
    expect(err.usage.attempts).toBe(2);
    // A ceiling already spent stops the very first try, with nothing to charge.
    const none = recording(() => ({}));
    const stopped = await withCostCeiling("test", 0, () => ask(none.caller)).catch((e) => e);
    expect(stopped).toBeInstanceOf(CostCeilingError);
    expect(stopped.usage).toBeUndefined();
    expect(none.calls).toHaveLength(0);
    // Outside any ceiling, the usual three tries.
    const free = recording(() => ({}));
    expect((await ask(free.caller).catch((e) => e)).permanent).toBeUndefined();
    expect(free.calls).toHaveLength(3);
  });

  it("picture and photo checks get room to answer, keep their care on a retry, and hear what was wrong", async () => {
    const photo = { faces: 1, faceClearlyVisible: true, problems: [], mainFace: null };
    const { caller, calls } = recording((n) => (n === 1 ? { stopReason: "max_tokens" } : { text: JSON.stringify(photo) }));
    const v = new AnthropicVisionProvider({ ...opts, caller });
    expect((await v.checkPhoto(img)).value.ok).toBe(true);
    expect(calls.map((c) => c.maxTokens)).toEqual([8000, 8000]);
    expect(calls.map((c) => c.effort)).toEqual([undefined, undefined]);
    expect(calls[1].content).toMatch(/cut off because it was too long/);
    const page = { likenessScore: 0.9, likenessIssues: [], storyScore: 0.9, missing: [] };
    const pc = recording((n) => ({ text: n === 1 ? "{" : JSON.stringify(page) }));
    await new AnthropicVisionProvider({ ...opts, caller: pc.caller }).checkPage({ page: img, sheet: null, bible: null, childName: "Teddy", pageText: "Hi.", mustShow: [], continuity: "" });
    expect(pc.calls[1].content).toMatch(/not valid JSON/);
  });

  it("photo checks turn the fallback models off for their call, and other checks keep the default", async () => {
    const person = { faces: 1, faceClearlyVisible: true, problems: [], mainFace: null };
    const pet = { animals: 1, people: 0, animalClearlyVisible: true, problems: [], mainAnimal: null };
    const page = { likenessScore: 0.9, likenessIssues: [], storyScore: 0.9, missing: [] };
    const answers = [person, person, pet, page];
    const { caller, calls } = recording((n) => ({ text: JSON.stringify(answers[n - 1]) }));
    // The provider itself has fallbacks on: only the photo checks turn them off.
    const v = new AnthropicVisionProvider({ ...opts, fallbacks: true, caller });
    await v.checkPhoto(img, "child");
    await v.checkPhoto(img, "grownup");
    await v.checkPhoto(img, "pet");
    await v.checkPage({ page: img, sheet: null, bible: null, childName: "Teddy", pageText: "Hi.", mustShow: [], continuity: "" });
    expect(calls.map((c) => c.fallbacks)).toEqual([false, false, false, undefined]);
  });

  it("a word check that gets a bad answer tries again knowing what was wrong", async () => {
    const { caller, calls } = recording((n) => ({ text: n === 1 ? "{" : JSON.stringify({ allowed: true, categories: [], friendlyMessage: "" }) }));
    const m = new AnthropicModerationProvider({ ...opts, caller });
    expect((await m.check("Our dog is dead and we miss him")).ok).toBe(true);
    expect(calls[1].content).toMatch(/not valid JSON/);
  });
});
