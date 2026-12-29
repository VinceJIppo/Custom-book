import { describe, expect, it } from "vitest";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { familyPartFor, familyPartLabels, houseStories, HOUSE_STYLE, HOUSE_THEME_ID, scriptHeroProblem, type ThemeConfig } from "@/lib/schemas/theme";
import { describeContext, NO_GROWN_UP } from "@/lib/providers/anthropic/storyPrompts";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { sampleHero } from "@/lib/themeSamples";
import type { StoryContext } from "@/lib/providers/story/types";
import type { CastMemberSnapshot } from "@/lib/schemas/child";

const forChildren = houseStories(loadBuiltInThemeFiles());
const forNewborns = houseStories(loadBuiltInThemeFiles(), { newborn: true });
const forPets = houseStories(loadBuiltInThemeFiles(), { pet: true });
const forGrandparents = houseStories(loadBuiltInThemeFiles(), { grandparent: true });
// Every rule below holds for all four lists: the stories for children, the ones made for a newborn hero
// (First Year at Home is in both, so it is counted once), the ones made for a pet star and the ones
// made for a grandparent star.
const stories = [...forChildren, ...forNewborns.filter((s) => !s.theme.newbornGrows), ...forPets, ...forGrandparents];
const themes = stories.map((s) => s.theme);

describe("base stories", () => {
  it("for a newborn hero are the newborn stories and First Year at Home; nobody else sees the newborn ones", () => {
    expect(forNewborns.map((s) => s.starter.id)).toEqual(["welcome-little-one", "best-seat-in-the-house"]);
    // First Year at Home follows the first year, so it is offered to newborns and to older children alike.
    expect(forNewborns[1].theme.name).toBe("First Year at Home");
    expect(forNewborns[1].theme.newbornGrows).toBe(true);
    expect(forChildren.map((s) => s.starter.id)).toContain("best-seat-in-the-house");
    expect(forNewborns[0].theme.name).toBe("Welcome Little One");
    expect(forNewborns[0].theme.contentRules.join(" ")).toMatch(/never walks, talks, crawls, sits up alone or holds things/);
    expect(forNewborns[0].theme.contentRules.join(" ")).toMatch(/no bath, changing or undressing scenes/);
    expect(forChildren.length).toBeGreaterThanOrEqual(9);
    expect(forChildren.some((s) => s.theme.forNewborns)).toBe(false);
    // The same filter works on DB listings (anything with a config), as the new book page uses it.
    const listed = loadBuiltInThemeFiles().map((config) => ({ id: config.id, config }));
    expect(houseStories(listed, { newborn: true }).map((s) => s.theme.id)).toEqual(["welcome-little-one", "best-seat-in-the-house"]);
    expect(houseStories(listed).map((s) => s.theme.id)).not.toContain("welcome-little-one");
  });


  it("each have their own world, starting with One Treasure at Every Turn, with the four original stories (Luma's Lost Glow in the Wishing Garden first) last", () => {
    expect(stories.length).toBeGreaterThanOrEqual(6);
    expect(stories[0].starter.id).toBe("one-treasure");
    // The children's list (stories also holds the newborn, pet and grandparent lists after it).
    expect(forChildren.at(-4)!.starter.id).toBe("lumas-glow");
    expect(forChildren.at(-4)!.theme.id).toBe(HOUSE_THEME_ID);
    // One story per world, so no two stories share a setting or its characters.
    expect(new Set(themes.map((t) => t.id)).size).toBe(stories.length);
    for (const t of themes) {
      expect(t.starters).toHaveLength(1);
      expect(t.artDirection.defaultStyle).toBe(HOUSE_STYLE);
    }
  });

  it("never call the child your little one on the story card (BRAND.md: your star or the child's name)", () => {
    for (const { theme, starter } of stories) {
      for (const line of [starter.title, starter.summary ?? "", theme.name]) expect(line, starter.id).not.toMatch(/your little one|kiddo|mini me/i);
    }
    expect(forNewborns[0].starter.summary).toBe("It is your baby's very first evening at home. Everything is new and cozy, but your baby is wide awake until someone notices the one soft sound they love.");
  });

  it("are told in the quiet wisdom or big-hearted voice, with a summary and one main trait for the card", () => {
    const bigHearted = ["giant-who-flipped-the-board", "telling-the-moon", "best-seat-in-the-house", "where-is-big-cup", "monster-of-pinecone-pond", "princess-in-the-plum-tree", "long-way-home", "superpower-called-helping"];
    for (const { starter } of stories) {
      expect(starter.voice, starter.id).toBe(bigHearted.includes(starter.id) ? "big-hearted" : "quiet-wisdom");
      expect(starter.summary).toBeTruthy();
      expect(starter.trait).toBeTruthy();
      expect(starter.title).not.toMatch(/[,–—]/);
    }
    const traits = stories.map((s) => s.starter.trait!.toLowerCase());
    expect(new Set(traits).size).toBe(traits.length);
  });

  it("each show how much make-believe they hold, from real life (the first day at school) to a whole made-up world (Luma)", () => {
    for (const { starter } of stories) {
      expect(starter.whimsy, starter.id).toBeGreaterThanOrEqual(1);
      expect(starter.whimsy, starter.id).toBeLessThanOrEqual(5);
    }
    const level = (id: string) => stories.find((s) => s.starter.id === id)!.starter.whimsy;
    expect(level("lumas-glow")).toBe(5);
    expect(level("little-plant-big-school")).toBe(1);
    expect(level("rescue-at-the-red-door")).toBeGreaterThan(level("snow-house")!);
  });

  it("never share a character", () => {
    const names = themes.flatMap((t) => t.supportingCast.map((c) => c.name.toLowerCase()));
    expect(new Set(names).size).toBe(names.length);
  });

  it("never write a parent or sibling into the story itself (family members come only from the parent)", () => {
    const family = /\b(mom|mommy|mum|mama|dad|daddy|papa|brother|sister|sibling|grandma|grandpa|grandmother|grandfather|granny|aunt|uncle)s?\b/i;
    for (const t of themes) {
      const s = t.starters![0];
      const storyText = [t.pitch, t.setting, ...t.storyBeats, t.powerIdeas ?? "", ...t.contentRules, s.summary ?? "", s.idea];
      for (const line of storyText) expect(line, `${t.id}: ${line}`).not.toMatch(family);
    }
  });

  it("each offer parts for a grown-up and for younger and older children, and say what happens with no grown-up", () => {
    for (const t of themes) {
      expect(t.familyParts?.grownUp, t.id).toBeTruthy();
      expect(t.familyParts?.youngerChild, t.id).toBeTruthy();
      expect(t.familyParts?.olderChild, t.id).toBeTruthy();
      expect(t.familyParts?.withoutGrownUp, t.id).toBeTruthy();
    }
  });
});

describe("family parts", () => {
  const parts = { grownUp: "Waits at the door.", youngerChild: "Holds the bucket.", olderChild: "Cheers from the step.", withoutGrownUp: "A voice from the doorway." };
  it("pick the part by who the person is: a grown-up, or a child younger or older than the hero", () => {
    expect(familyPartFor(parts, { kind: "grownup" }, 5)).toBe("Waits at the door.");
    expect(familyPartFor(parts, { kind: "child", age: 3 }, 5)).toBe("Holds the bucket.");
    expect(familyPartFor(parts, { kind: "child", age: 8 }, 5)).toBe("Cheers from the step.");
    expect(familyPartFor({ grownUp: "Waits at the door." }, { kind: "child", age: 3 }, 5)).toBeUndefined();
    expect(familyPartFor(undefined, { kind: "grownup" }, 5)).toBeUndefined();
    expect(familyPartLabels(parts)).toEqual(["a grown-up", "a younger child", "an older child"]);
  });

  const snow = themes.find((t) => t.id === "first-big-snow") as ThemeConfig;
  const ctx = (cast: CastMemberSnapshot[]): StoryContext => ({
    child: { id: "c1", firstName: "Isla", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] },
    cast,
    theme: snow,
    options: { length: 16, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: "snow-house" },
  });
  const brief = (cast: CastMemberSnapshot[]) => JSON.parse(describeContext(ctx(cast)));

  it("send the writer only the parts for people the parent added, and nothing about anyone else", () => {
    const alone = brief([]);
    expect(alone.otherPeopleInTheStory).toBeNull();
    expect(alone.family.ifNoGrownUp).toBe(snow.familyParts!.withoutGrownUp);
    expect(JSON.stringify(alone)).not.toContain(snow.familyParts!.youngerChild!);
    expect(JSON.stringify(alone)).not.toContain(snow.familyParts!.grownUp!);
    expect(JSON.stringify(alone)).not.toContain("familyParts");

    const withBaby = brief([{ id: "p1", kind: "child", name: "Max", age: 2, pronouns: "he" }]);
    expect(withBaby.otherPeopleInTheStory[0].theirPartInThisStory).toBe(snow.familyParts!.youngerChild);
    expect(withBaby.family.ifNoGrownUp).toBe(snow.familyParts!.withoutGrownUp);

    const withDad = brief([{ id: "p2", kind: "grownup", name: "Sam", relationship: "Dad", pronouns: "he" }]);
    expect(withDad.otherPeopleInTheStory[0].theirPartInThisStory).toBe(snow.familyParts!.grownUp);
    expect(withDad.family.ifNoGrownUp).toBeNull();
  });

  it("let the parent's own words for a person win over the story's part", () => {
    const b = brief([{ id: "p2", kind: "grownup", name: "Sam", relationship: "Dad", pronouns: "he", part: "Dad builds a snowman that looks just like the dog." }]);
    expect(b.otherPeopleInTheStory[0].theirPartInThisStory).toBe("Dad builds a snowman that looks just like the dog.");
  });

  it("fall back to an unnamed grown-up with no face when a world has no rule of its own", () => {
    const b = JSON.parse(describeContext({ ...ctx([]), theme: { ...snow, familyParts: undefined } }));
    expect(b.family.ifNoGrownUp).toBe(NO_GROWN_UP);
    expect(NO_GROWN_UP).toMatch(/never Mom, Dad/);
  });
});

describe("the sample pictures and the story scripts", () => {
  const newbornStory = forNewborns[0].theme;
  const helmetStory = forChildren.find((s) => s.theme.id === "red-rock-loop")!.theme;

  it("paint a tiny baby held close or in a crib for the newborn story, never a five-year-old", () => {
    const hero = sampleHero(newbornStory);
    expect(hero.newborn).toBe(true);
    expect(hero.who).toMatch(/^A tiny newborn baby a few weeks old/);
    expect(hero.who).toMatch(/held in a grown-up's arms or lying in a crib/);
    // A grown-up in a sample picture keeps their head: never a body cut off at the neck.
    expect(hero.who).toMatch(/drawn whole, with their head and a kind face in view, never cut off at the neck/);
    expect(hero.who).not.toMatch(/five/);
    // The picture prompt also gets the newborn rule (never standing, walking or sitting up alone).
    const prompt = buildIllustrationPrompt({
      characterRef: null,
      bible: null,
      childName: hero.name,
      scene: { action: `${hero.who} at the start of this story: ${forNewborns[0].starter.summary}`, characters: [hero.name], setting: newbornStory.setting, mood: newbornStory.artDirection.mood, framing: hero.framing, mustShow: [], continuity: "" },
      style: newbornStory.artDirection.defaultStyle,
      aspect: 1,
      textZone: null,
      palette: newbornStory.artDirection.palette,
      label: "sample",
      heroNewborn: hero.newborn,
    });
    expect(prompt).toContain("the baby is a tiny newborn baby on every page");
    expect(prompt).not.toMatch(/about five/);
    // Every other story keeps its storybook child, with the helmet where the story needs one.
    expect(sampleHero(helmetStory)).toMatchObject({ name: "the child", newborn: false, who: "A cheerful young child (about five) wearing a buckled bike helmet" });
    // A riding story gets a riding helmet and boots, not a bike helmet.
    const pony = forChildren.find((s) => s.theme.id === "paddock-by-the-brook")!.theme;
    expect(sampleHero(pony).who).toBe("A cheerful young child (about five) wearing a buckled riding helmet and short boots");
    expect(sampleHero(forChildren[0].theme).who).toBe("A cheerful young child (about five)");
    // No sample picture shows a grown-up cut off at the neck or by the frame.
    expect(sampleHero(forChildren[0].theme).framing).toMatch(/grown-up in the picture is drawn whole, with their head and face in view/);
    expect(sampleHero(newbornStory).framing).toMatch(/grown-up in the picture is drawn whole/);
  });

  it("leave the newborn story and the pet saga out of the scripts written for a child, and only those", () => {
    expect(scriptHeroProblem(newbornStory)).toBe("welcome-little-one is a story made for a newborn baby, and this script's hero is an older child, so it is left out.");
    expect(scriptHeroProblem(forPets[0].theme)).toBe("hearthlight is a story made for a pet star, and this script's hero is a child, so it is left out.");
    expect(scriptHeroProblem(forGrandparents[0].theme)).toBe("kettle-lane is a story made for a grandparent star, and this script's hero is a child, so it is left out.");
    for (const t of loadBuiltInThemeFiles().filter((x) => !x.forNewborns && !x.forPets && !x.forGrandparents)) expect(scriptHeroProblem(t), t.id).toBeNull();
  });

  it("paint a real dog on four legs for the pet saga, never a child", () => {
    const hero = sampleHero(forPets[0].theme);
    expect(hero).toMatchObject({ name: "the dog", newborn: false, species: "dog" });
    expect(hero.who).toMatch(/a real dog on four legs with natural animal anatomy, never standing up like a person and never in clothes/);
    expect(hero.who).not.toMatch(/child/);
  });
});

describe("big-hearted base stories", () => {
  const all = loadBuiltInThemeFiles();
  const starterOf = (themeId: string) => all.find((t) => t.id === themeId)!.starters![0];

  it("are offered after the quiet wisdom stories and before the four original stories, at the book length that fills a hardcover", () => {
    const ids = forChildren.map((s) => s.starter.id);
    expect(ids.slice(-10, -4)).toEqual(["giant-who-flipped-the-board", "telling-the-moon", "best-seat-in-the-house", "where-is-big-cup", "monster-of-pinecone-pond", "princess-in-the-plum-tree"]);
    // The pony story is the last of the quiet wisdom stories.
    expect(ids[ids.length - 11]).toBe("puddle-full-of-sky");
    // No base story sets its own length, except the long pet saga and the grandparents' story (room for
    // every grandkid): every other book is DEFAULT_STORY_LENGTH pages.
    for (const t of all) for (const s of t.starters ?? []) expect(s.length, s.id).toBe(s.id === "long-way-home" || s.id === "superpower-called-helping" ? 24 : undefined);
  });

  it("open slowly where the approved story does", () => {
    expect(starterOf("giant-who-flipped-the-board").openingPages).toBeUndefined();
    expect(starterOf("telling-the-moon").openingPages).toBe(6);
    expect(starterOf("where-is-big-cup").openingPages).toBe(6);
    expect(starterOf("pinecone-pond").openingPages).toBe(7);
    expect(starterOf("plumtree-castle").openingPages).toBe(6);
  });

  it("offer the dog and new baby story to a baby's book (age 1 and up) and to a newborn, whose baby grows over the book", () => {
    const seat = all.find((t) => t.id === "best-seat-in-the-house")!;
    expect(seat.hidden).toBeUndefined();
    expect(seat.forNewborns).toBeUndefined();
    expect(seat.starters![0].voice).toBe("big-hearted");
    expect(forChildren.some((s) => s.theme.id === "best-seat-in-the-house")).toBe(true);
    expect(forNewborns.some((s) => s.theme.id === "best-seat-in-the-house")).toBe(true);
    expect(seat.newbornGrows).toBe(true);
    // Its step 2 asks for the family's dog (components/CastPicker.tsx); no other story does.
    expect(stories.concat(forNewborns).filter((s) => s.theme.familyDog).map((s) => s.theme.id).filter((id, i, l) => l.indexOf(id) === i)).toEqual(["best-seat-in-the-house"]);
    // The dog only ever eats food that is safe for dogs.
    expect(seat.contentRules.join(" ")).toMatch(/never grapes, raisins, chocolate or onion/);
  });

  it("never print as \"A The ... story\" on the title page", () => {
    for (const id of ["giant-who-flipped-the-board", "telling-the-moon", "best-seat-in-the-house", "where-is-big-cup", "pinecone-pond", "plumtree-castle"]) expect(all.find((t) => t.id === id)!.name).not.toMatch(/^The /);
  });
});

describe("the princess story", () => {
  const princess = loadBuiltInThemeFiles().find((t) => t.id === "plumtree-castle")!;
  const text = [princess.pitch, princess.setting, ...princess.storyBeats, princess.powerIdeas ?? "", ...princess.contentRules, princess.starters![0].summary ?? "", princess.starters![0].idea].join(" ");

  it("is about her liking who she is, with no romance and no prince to be chosen by", () => {
    expect(princess.starters![0].trait).toBe("Being yourself");
    expect(text).toMatch(/Good morning, me\. I like you\./);
    expect(text).toMatch(/no romance/);
    // Nothing romantic happens in the story itself; the only mentions are in the rule that forbids them.
    const story = text.replace(princess.contentRules.find((r) => r.startsWith("no romance"))!, "");
    expect(story).not.toMatch(/\b(prince charming|suitor|kiss|wedding|marry|married|true love|crush|ball)\b/i);
  });

  it("never rests her worth on her looks, and works for any child", () => {
    expect(text).toMatch(/worth is never looks/);
    expect(text).toMatch(/no gown or makeover/);
    expect(princess.contentRules[0]).toMatch(/the prince for a boy/);
  });
});

describe("the pet saga (The Long Way Home)", () => {
  const saga = loadBuiltInThemeFiles().find((t) => t.id === "hearthlight")!;
  const starter = saga.starters![0];
  const text = [saga.pitch, saga.setting, ...saga.storyBeats, saga.powerIdeas ?? "", ...saga.contentRules, starter.summary ?? "", starter.idea].join(" ");

  it("is offered only when the book stars a pet, and a pet is offered nothing else", () => {
    expect(forPets.map((s) => s.starter.id)).toEqual(["long-way-home"]);
    expect(forChildren.map((s) => s.theme.id)).not.toContain("hearthlight");
    expect(forNewborns.map((s) => s.theme.id)).not.toContain("hearthlight");
    expect(saga).toMatchObject({ forPets: true, journey: true });
  });

  it("is the longest book, read at the oldest level, opening slowly at home", () => {
    expect(starter).toMatchObject({ length: 24, openingPages: 5, voice: "big-hearted", trait: "Loyalty" });
    expect(saga.ageRange[0]).toBeGreaterThanOrEqual(5);
  });

  it("goes far from home and back the same road, with companions who join one at a time", () => {
    for (const place of ["Whispering Wood", "Silver River", "Wind Stair", "Ember Peak", "Home Lantern"]) expect(text).toContain(place);
    expect(saga.supportingCast.map((c) => c.name)).toEqual(["Bramble", "Fenn", "Tansy"]);
    expect(saga.contentRules.join(" ")).toMatch(/met in reverse order on the way back/);
    expect(saga.contentRules.join(" ")).toMatch(/the pet runs the last stretch alone/);
  });

  it("keeps the pet a real animal who never talks, while the animals on the road do", () => {
    expect(saga.contentRules[0]).toMatch(/a real animal on four paws who never talks in words; the animals on the road \(Bramble, Fenn, Tansy\) talk/);
    expect(saga.contentRules.join(" ")).toMatch(/paws never hold like hands/);
    expect(saga.contentRules.join(" ")).toMatch(/never by magic or by talking/);
  });

  it("has a gentle winter, never a villain or a battle, and the pet saves home", () => {
    expect(saga.contentRules.join(" ")).toMatch(/never a monster or a villain: no battles, no weapons, nobody hurt/);
    expect(saga.contentRules.join(" ")).toMatch(/the pet tips the ember into the Home Lantern/);
    expect(text).not.toMatch(/\b(ring|hobbit|wizard|dark lord|orc|sword)s?\b/i);
  });

  it("speaks of your pet on its card, which becomes the pet's name on a pet's own book", () => {
    expect(starter.summary).toMatch(/your pet sets off/);
    expect(starter.title).toBe("The Long Way Home");
  });
});

describe("the grandparents' story (A Superpower Called Helping)", () => {
  const lane = loadBuiltInThemeFiles().find((t) => t.id === "kettle-lane")!;
  const starter = lane.starters![0];
  const text = [lane.pitch, lane.setting, ...lane.storyBeats, lane.powerIdeas ?? "", ...lane.contentRules, starter.summary ?? "", starter.idea].join(" ");

  it("is offered only when the book stars a grandparent, and a grandparent is offered nothing else", () => {
    expect(forGrandparents.map((s) => s.starter.id)).toEqual(["superpower-called-helping"]);
    for (const list of [forChildren, forNewborns, forPets]) expect(list.map((s) => s.theme.id)).not.toContain("kettle-lane");
    expect(lane).toMatchObject({ forGrandparents: true, maxCast: 14 });
    expect(starter).toMatchObject({ title: "A Superpower Called Helping", length: 24, voice: "big-hearted", trait: "Generosity" });
  });

  it("makes helping the only superpower: a real cardigan for a cape and no borrowed hero", () => {
    expect(lane.contentRules[0]).toMatch(/only power is helping; real world, so nobody flies, glows or has real powers/);
    expect(lane.contentRules.join(" ")).toMatch(/red cardigan tied on by its sleeves: no emblem, letter, star, bolt, spider or bat, and no mask/);
    expect(lane.contentRules.join(" ")).toMatch(/never Super, Captain, Mighty, Iron or Wonder/);
  });

  it("shows nobody seeing it all, every grandkid in the pictures and the thank-yous at the end", () => {
    expect(lane.contentRules.join(" ")).toMatch(/nobody sees it all/);
    expect(lane.contentRules.join(" ")).toMatch(/each grandkid added is in the pictures of at least two pages, even if the words never name them/);
    expect(lane.contentRules.join(" ")).toMatch(/the thank-yous fill the last pages/);
    expect(text).not.toMatch(/\b(grandma|grandpa|mom|dad)\b/i);
  });

  it("gives the other grandparent a partner's part, the grown-up kids theirs and each grandkid one by age", () => {
    const parts = lane.familyParts!;
    const grand = { heroGrandparent: true };
    expect(familyPartFor(parts, { kind: "grownup", relationship: "Grandpa" }, 0, grand)).toBe(parts.partner);
    expect(familyPartFor(parts, { kind: "grownup", relationship: "Mom" }, 0, grand)).toBe(parts.grownUp);
    expect(familyPartFor(parts, { kind: "child", age: 3 }, 0, grand)).toBe(parts.youngerChild);
    expect(familyPartFor(parts, { kind: "child", age: 9 }, 0, grand)).toBe(parts.olderChild);
    expect(familyPartLabels(parts, grand)).toEqual(["the other grandparent", "their grown-up kids", "the grandkids"]);
  });

  it("paints a grandmother at grown-up height for its samples, never a child", () => {
    const hero = sampleHero(lane);
    expect(hero).toMatchObject({ name: "the grandmother", newborn: false, grownUp: true });
    expect(hero.who).toMatch(/a real grown-up at grown-up height/);
  });
});
