import { describe, expect, it } from "vitest";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { artDirectionPrompt, describeContext, editorPrompt, outlinePrompt, petHeroBlock, revisePrompt, voiceBlock, whoTheyAre } from "@/lib/providers/anthropic/storyPrompts";
import { buildEditPrompt, buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { petSpeechProblems } from "@/lib/books/continuity";
import { completeGuide } from "@/lib/books/appearance";
import { sceneSet } from "@/lib/books/set";
import { summaryFor } from "@/lib/books/summary";
import { familyPartLabels, houseStories } from "@/lib/schemas/theme";
import { canStarInPetStory, ChildSnapshotSchema, heroIsPet, heroSpecies, notFourLegged, type CastMemberSnapshot, type ChildSnapshot } from "@/lib/schemas/child";
import type { StoryContext } from "@/lib/providers/story/types";
import type { CharacterBible } from "@/lib/schemas/story";
import { examplePart, type CastOption } from "@/components/CastPicker";

const saga = loadBuiltInThemeFiles().find((t) => t.id === "hearthlight")!;
const biscuit: ChildSnapshot = {
  id: "pet_1",
  firstName: "Biscuit",
  age: 0,
  pronouns: "he",
  favorites: { colors: [], animals: [], foods: [], activities: [] },
  friends: [],
  kind: "pet",
  species: "beagle",
  about: "steals socks and sleeps on his back",
};
const oliver: CastMemberSnapshot = { id: "kid_1", kind: "child", name: "Oliver", pronouns: "he", age: 6 };
const mom: CastMemberSnapshot = { id: "mom_1", kind: "grownup", name: "Bina", relationship: "Mom", pronouns: "she" };
const ctx: StoryContext = {
  child: biscuit,
  theme: saga,
  options: { length: 24, readingLevel: "6-8", style: "painted-whimsy", trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "big-hearted", starterId: "long-way-home" },
  cast: [oliver, mom],
};
const bible: CharacterBible = {
  hair: "short tan and white coat",
  eyes: "warm brown",
  skinTone: "black nose",
  faceShape: "long floppy ears",
  glasses: "none",
  freckles: "a white blaze down the nose",
  signatureOutfit: "a red collar",
  otherDetails: "",
};

describe("the star of a pet's own book", () => {
  it("is frozen onto the book as a pet, with no age rule; a child still needs an age", () => {
    expect(ChildSnapshotSchema.safeParse(biscuit).success).toBe(true);
    expect(ChildSnapshotSchema.safeParse({ ...biscuit, kind: undefined }).success).toBe(false);
    expect(heroIsPet(biscuit)).toBe(true);
    expect(heroSpecies(biscuit)).toBe("beagle");
    expect(heroSpecies({ kind: "child" })).toBeUndefined();
  });

  it("is described to the writer as the family's real animal, with the family's notes, never as a 0-year-old", () => {
    const payload = JSON.parse(describeContext(ctx));
    expect(payload.child).toMatchObject({ name: "Biscuit", species: "beagle", aboutThem: "steals socks and sleeps on his back", pet: null, bestFriend: null });
    expect(payload.child.age).toBe("not a child: the family's pet beagle, a real animal (see PET HERO)");
    expect(payload.child.favorites).toBeUndefined();
    expect(payload.family.onlyThesePeople).toMatch(/^The hero \(Biscuit\) and otherPeopleInTheStory are the whole family/);
    expect(payload.otherPeopleInTheStory[0].whoTheyAre).toBe("a child in Biscuit's family aged 6");
    expect(payload.otherPeopleInTheStory[1].whoTheyAre).toBe("Mom (a real grown-up in Biscuit's family)");
    // Both children get the story's part for a child at home (the saga gives the same part to both).
    expect(payload.otherPeopleInTheStory[0].theirPartInThisStory).toMatch(/^One of the children at home/);
  });

  it("gets the PET HERO rules in every writing step: never talks, shows choices in action, companions speak", () => {
    const block = petHeroBlock(ctx);
    expect(block).toMatch(/^PET HERO: Biscuit is the family's real beagle and the hero of this book, which is read aloud to the family's children \(a seven-year-old\)/);
    expect(block).toMatch(/never talks, asks or answers in words, never reads, writes or counts, never uses paws like hands/);
    expect(block).toMatch(/carries things only in his mouth/);
    expect(block).toMatch(/a companion or the narrator says it/);
    for (const p of [outlinePrompt(ctx), revisePrompt("Biscuit ran.", null, "make it funnier", ctx)]) expect(p).toMatch(/never talks/);
    expect(outlinePrompt(ctx)).toContain("PET HERO:");
    expect(outlinePrompt(ctx)).toContain("tell it with the family's beagle as the hero (see PET HERO)");
    expect(outlinePrompt(ctx)).toContain("includes the hero's name or nickname (child.callThem)");
    // A child's book never gets the block.
    expect(petHeroBlock({ ...ctx, child: { ...biscuit, kind: undefined, age: 6 } })).toBe("");
  });

  it("reads the voice's 'the child' as the hero, and the editor judges the pet by the same rules", () => {
    expect(voiceBlock(ctx)).not.toMatch(/\bthe child\b/i);
    expect(voiceBlock(ctx)).toMatch(/The hero is the family's beagle: where this voice has the hero speak, ask or answer, the hero shows it in action/);
    const outline = { kidSummary: [], worldRule: "", problem: "", goal: "", attempts: [], turningPoint: "", resolution: "", lessonShown: "", setups: [], continuity: [], characters: [], endingEcho: "", title: "Biscuit and the Last Ember", premise: "" } as unknown as Parameters<typeof editorPrompt>[1];
    const ed = editorPrompt(ctx, outline, [{ pageNumber: 1, text: "Biscuit slept under the lantern." }]);
    expect(ed).toContain("A draft picture book for a seven-year-old".replace("A draft", "This is a draft"));
    expect(ed).toMatch(/Flag as major any page where Biscuit talks, asks or answers in words/);
  });

  it("is planned in every picture as the real animal of its sheet, carrying things in its mouth", () => {
    const outline = { characters: [], continuity: [], kidSummary: [] } as unknown as Parameters<typeof artDirectionPrompt>[1];
    const art = artDirectionPrompt(ctx, outline, [{ pageNumber: 1, text: "Biscuit slept." }]);
    expect(art).toContain("The hero: Biscuit, the family's beagle, a real animal (never a child).");
    expect(art).toMatch(/a real beagle on four paws in every scene and on the cover, never standing up like a person/);
    expect(art).toMatch(/carries X in Biscuit's mouth/);
    expect(art).toMatch(/coverScene: Biscuit in a brave, joyful pose on four paws/);
  });

  it("is locked to its kind of animal in the character guide", () => {
    const guide = completeGuide([], { ...ctx, appearance: { hero: "tan and white coat", people: {} } });
    expect(guide.find((c) => c.name === "Biscuit")).toMatchObject({ species: "a beagle (always this same kind of animal)" });
  });
});

describe("a pet star never talks in words", () => {
  const pages = (texts: string[]) => texts.map((text, i) => ({ pageNumber: i + 1, text }));
  it("flags every page that quotes the pet speaking, and nothing the companions say", () => {
    const issues = petSpeechProblems(
      pages([
        "“Let's go,” said Biscuit.",
        'Biscuit said, "This way!"',
        "Biscuit: “Home!”",
        '"Follow me," Bramble said, and Biscuit wagged his tail.',
        "Biscuit barked once and ran for the gate.",
        "Biscuit knew the way home.",
      ]),
      "Biscuit",
    );
    expect(issues.map((x) => x.page)).toEqual([1, 2, 3]);
    expect(issues[0]).toMatchObject({ severity: "major", problem: "Page 1 has Biscuit talking in words, but Biscuit is the family's pet and never talks." });
  });

  it("catches barked words and the pet called by its kind, but never a bark, an action, a thought or someone else", () => {
    const flagged = (text: string) => petSpeechProblems(pages([text]), "Biscuit", "beagle").length > 0;
    for (const t of ['"This way!" barked Biscuit.', 'Biscuit barked, "Follow me!"', '"Home!" said the beagle.', '"Look," said Biscuit to Fenn.', '"Hurry," Biscuit whispered softly.'])
      expect(flagged(t), t).toBe(true);
    for (const t of [
      '"Woof! Woof!" barked Biscuit.',
      '"Ready?" asked Fenn. Biscuit answered with a wag.',
      '"Ready?" Biscuit answered with a wag.',
      '"Good boy," said Biscuit\'s girl.',
      '"Home," thought Biscuit.',
      "Biscuit barked once and ran.",
    ])
      expect(flagged(t), t).toBe(false);
  });
});

describe("pictures of a pet star", () => {
  const req = (over: Partial<Parameters<typeof buildIllustrationPrompt>[0]> = {}) =>
    buildIllustrationPrompt({
      characterRef: { data: Buffer.from(""), mimeType: "image/png", width: 1, height: 1 },
      bible,
      childName: "Biscuit",
      scene: { action: "Biscuit leaps from stone to stone", characters: ["Biscuit", "Fenn"], setting: "the Silver River", mood: "brave", framing: "wide", mustShow: [], continuity: "" },
      style: "painted-whimsy",
      aspect: 1,
      textZone: null,
      palette: ["#E07A3B", "#2F5D50"],
      label: "page 7",
      heroSpecies: "beagle",
      ...over,
    });

  it("draw the same animal as the sheet, never a child: no hair, skin tone or glasses", () => {
    const p = req();
    expect(p).toContain("The first attached image is the approved character sheet for Biscuit, the family's beagle. Draw Biscuit as exactly the same animal as in that sheet");
    expect(p).toContain("Biscuit (the hero, a real beagle) must look exactly like the animal in the reference image:");
    expect(p).toMatch(/Biscuit is always a real beagle with natural animal anatomy on every page: on four legs, never standing upright like a person/);
    expect(p).not.toMatch(/a young child|skin tone and proportions|glasses: none/);
  });

  it("keep the child's prompt word for word when the hero is a child", () => {
    const child = req({ heroSpecies: undefined, childName: "Teddy" });
    expect(child).toContain("(the hero, a young child)");
    expect(child).not.toMatch(/real beagle/);
  });

  it("keep the pet a real animal when a page is edited", () => {
    expect(buildEditPrompt({ instruction: "add snow", style: "painted-whimsy", childName: "Biscuit", hasCharacterRef: true, textZone: null, heroSpecies: "beagle" })).toMatch(/Biscuit is always a real beagle with natural animal anatomy/);
  });
});

describe("a journey story's pictures", () => {
  const book = {
    outline: {
      setPlate: { key: "plates/home.png", placeId: "home" },
      set: { world: "a snowy valley", places: [{ id: "home", name: "the home", layout: "a cozy house", indoor: false }, { id: "river", name: "the Silver River", layout: "a wide river", indoor: false }], props: [] },
    },
  } as unknown as Parameters<typeof sceneSet>[0];
  const scene = (place: string) => ({ action: "x", characters: [], setting: "", mood: "", framing: "", mustShow: [], continuity: "", place });

  it("use the home picture and the land only at home; far places and the cover are drawn from their own words", async () => {
    const home = await sceneSet(book, { theme: saga }, scene("home"), 2);
    const away = await sceneSet(book, { theme: saga }, scene("river"), 9);
    const cover = await sceneSet(book, { theme: saga }, scene(""), null);
    expect(home.world).not.toBe("");
    expect(away.world).toBe("");
    expect(away.plate).toBeUndefined();
    expect(cover.world).toBe("");
    // No picture drawn (switched off or it gave up): home is still the planned place, and keeps its land.
    const planned = { outline: { setPlate: { failed: true }, set: { ...(book.outline as { set: object }).set, platePlace: "home" } } } as unknown as Parameters<typeof sceneSet>[0];
    expect((await sceneSet(planned, { theme: saga }, scene("home"), 2)).world).not.toBe("");
    expect((await sceneSet(planned, { theme: saga }, scene("river"), 9)).world).toBe("");
    // With no home known at all, every outdoor page keeps the land.
    const unknown = { outline: { set: (book.outline as { set: object }).set } } as unknown as Parameters<typeof sceneSet>[0];
    expect((await sceneSet(unknown, { theme: saga }, scene("river"), 9)).world).not.toBe("");
    // The cover never does: one painted before the book is bought has no home picture yet (lib/books/preview.ts).
    expect((await sceneSet(unknown, { theme: saga }, scene(""), null)).world).toBe("");
    // Any other story keeps the land on every outdoor page.
    const other = await sceneSet(book, { theme: { ...saga, journey: undefined } }, scene("river"), 9);
    expect(other.world).not.toBe("");
  });
});

describe("which pets can star", () => {
  it("a dog, a cat or another four-legged pet; never a bird, a fish or a snake", () => {
    for (const s of ["dog", "golden retriever", "cockapoo", "cat", "kitten", "bunny", "guinea pig", "pony", "goat"]) expect(canStarInPetStory(s), s).toBe(true);
    for (const s of ["budgie", "goldfish", "corn snake", "tortoise", "parrot", "chicken", "", null]) expect(canStarInPetStory(s), String(s)).toBe(false);
    expect(notFourLegged("Kiwi", "budgie")).toBe("Kiwi is a budgie. The stories made for pets star a four-legged pet like a dog or a cat, so Kiwi can join a child's book instead.");
    expect(notFourLegged("Ollie", "owl")).toMatch(/^Ollie is an owl\./);
  });
});

describe("a child's book stays as it was", () => {
  it("keeps the title instruction word for word", () => {
    const childCtx = { ...ctx, child: { ...biscuit, kind: undefined, species: undefined, age: 6 } };
    expect(outlinePrompt(childCtx)).toContain("- title: short, includes the child's name or nickname, suits the voice, and has no commas or dashes.");
    expect(outlinePrompt(childCtx)).not.toContain("PET HERO");
  });
});

describe("starting a pet's book", () => {
  it("offers pets only the stories made for pets", () => {
    const all = loadBuiltInThemeFiles();
    expect(houseStories(all, { pet: true }).every((s) => s.theme.forPets)).toBe(true);
    expect(houseStories(all).some((s) => s.theme.forPets)).toBe(false);
  });

  it("calls the pet by name on the story card, and keeps 'your child' for a pet's book", () => {
    expect(summaryFor("When the lantern goes out, your pet sets off to save your pet's home.", "Biscuit", { pet: true })).toBe("When the lantern goes out, Biscuit sets off to save Biscuit's home.");
    expect(summaryFor("Your dog and your child", "Biscuit", { pet: true })).toBe("Biscuit and your child");
    // A child's book is unchanged.
    expect(summaryFor("Your dog and your child", "Teddy")).toBe("The dog and Teddy");
  });

  it("asks for the family at home, with parts that suit a pet's book", () => {
    expect(familyPartLabels(saga.familyParts, { heroPet: true })).toEqual(["a grown-up", "a child"]);
    const kid: CastOption = { id: "k", name: "Oliver", label: "child, 6", kind: "child", age: 6, approvedStyles: [], hasLook: false };
    expect(examplePart(kid, 0, "Biscuit", false, true)).toBe("Oliver waits by the gate every evening while Biscuit is far away.");
  });

  it("names the people around a pet star as its family in the cast lines", () => {
    expect(whoTheyAre(mom, "Biscuit", true)).toBe("Mom (a real grown-up in Biscuit's family)");
    expect(whoTheyAre({ ...oliver, newborn: true, pronouns: "she" }, "Biscuit", true)).toMatch(/the new baby in Biscuit's family/);
  });

  it("the offline writer tells the pet's lines in action, never in words", async () => {
    const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
    const pages = (await new MockStoryProvider().generatePages(outline, ctx)).value.pages;
    expect(petSpeechProblems(pages, "Biscuit")).toEqual([]);
    expect(outline.characters[0]).toMatchObject({ name: "Biscuit", species: "a beagle" });
  });
});
