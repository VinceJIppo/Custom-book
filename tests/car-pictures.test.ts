import { describe, expect, it } from "vitest";
import { CAR_CHECK, carIsNoPlace, carIsWrong, carPaintRule, carProblems, showsTheCar } from "@/lib/books/car";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { artDirectionPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import { buildEditPrompt, buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import type { CastMemberSnapshot } from "@/lib/schemas/child";
import type { Scene, SetSheet } from "@/lib/schemas/story";
import { loadBuiltInThemeFiles } from "@/lib/themes";

/*
 * The Littlest Hat's first sample showed a car cut open from the side, with the baby's car seat facing the
 * way it drove, Mama in a row of her own and once no front to the car. In test pictures the seat came out the
 * wrong way round whenever the car was seen from outside, so the baby's pages look out from inside (lib/books/car.ts).
 */
const themes = loadBuiltInThemeFiles();
const themeOf = (id: string) => themes.find((t) => t.id === id)!;
const mama: CastMemberSnapshot = { id: "m", kind: "grownup", name: "Jess", nickname: "Mama", relationship: "Mom", pronouns: "she" };
const daddy: CastMemberSnapshot = { id: "d", kind: "grownup", name: "Sam", nickname: "Daddy", relationship: "Dad", pronouns: "he" };
const kid = (name: string, age: number): CastMemberSnapshot => ({ id: name, kind: "child", name, age, pronouns: "he" });
const ctxFor = (cast: CastMemberSnapshot[], id = "littlest-hat"): StoryContext => ({
  child: { id: "r", firstName: "Rosie", age: 0, newborn: true, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] },
  theme: themeOf(id),
  cast,
  options: { length: 20, readingLevel: "2-4", style: "painted-whimsy", trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "big-hearted", starterId: themeOf(id).starters?.[0].id },
});
const scene = (s: Partial<Scene> = {}): Scene => ({ action: "Rosie yawns", characters: ["Rosie"], setting: "a front hall", mood: "warm", framing: "medium", mustShow: [], continuity: "", place: "", ...s });
const inCar = scene({ action: "Mama holds out one finger to Rosie in the parked car", framing: "from the rear window, looking forward" });

const set = (over: Partial<SetSheet> = {}): SetSheet => ({
  world: "a small chilly town with red roofs",
  places: [
    { id: "Little Car", name: "inside the little car", indoor: false, layout: "seen from the side with the near side cut away, the seats run from left to right", spots: [{ id: "baby-seat", at: "the baby's car seat on the back seat" }, { id: "wheel", at: "behind the steering wheel" }] },
    { id: "hall", name: "the front hall", indoor: true, layout: "a warm hall with one long row of hooks", spots: [] },
    { id: "street", name: "the street outside the car", indoor: false, layout: "a quiet street with red brick houses", spots: [] },
  ],
  props: [{ name: "car", look: "a small round green car", place: "little-car", fromPage: 3, untilPage: 0 }],
  platePlace: "Little Car",
  states: [
    { subject: "Rosie", aspect: "where", steps: [{ page: 3, spot: "baby-seat", facing: "", value: "buckled in", because: "" }, { page: 16, spot: "hall", facing: "", value: "in Daddy's arms", because: "" }] },
    { subject: "Daddy", aspect: "where", steps: [{ page: 4, spot: "Little Car", facing: "right", value: "", because: "" }] },
  ],
  ...over,
});
const plan = (over: Partial<SetSheet> = {}) => ({
  pages: [
    { pageNumber: 1, scene: scene({ place: "hall" }) },
    { pageNumber: 4, scene: scene({ action: "the car goes slowly", framing: "side view of the car, cut away so we see everyone", place: "little-car" }) },
    { pageNumber: 11, scene: scene({ action: "the car on the hill, whole and never cut open", place: "street" }) },
  ],
  coverScene: scene({ place: "little-car" }),
  set: set(over),
});

describe("the car in a picture plan", () => {
  it("is a whole small car with one back seat, seen from inside or through its open door, and never a place", async () => {
    const outline = (await new MockStoryProvider().generateOutline(ctxFor([mama, daddy]))).value;
    const art = (cast: CastMemberSnapshot[], id?: string) => artDirectionPrompt(ctxFor(cast, id), outline, [{ pageNumber: 1, text: "A line." }]);
    const two = art([mama, daddy]);
    expect(two).toContain("THE CAR: it is a thing, not a place");
    for (const view of ["from the rear window, looking forward", "through the open back door"]) expect(two).toContain(`"${view}"`);
    expect(two).toContain("There is no third row.");
    expect(two).toContain("the baby is never alone in the car");
    expect(two).toContain("Never show the car from outside with the baby in it");
    expect(two).toContain("facing the rear window (never the way the car drives)");
    // The baby, a grown-up beside them and one more child fill the back seat; a bigger family needs another row, behind it.
    expect(art([mama, daddy, kid("Oliver", 4)])).toContain("There is no third row.");
    expect(art([mama, daddy, kid("Oliver", 4), kid("June", 6)])).toContain("sit in one more row behind it");
    expect(art([mama, kid("Oliver", 4), kid("June", 6)])).toContain("There is no third row.");
    expect(art([mama, daddy], "welcome-little-one")).not.toMatch(/THE CAR|car seat/);
  });

  it("is asked about once when it is listed as a place or cut open", () => {
    expect(carProblems(plan())).toEqual([
      expect.stringContaining('"inside the little car" is the car, which is never a place'),
      expect.stringContaining("Page 4 shows the car cut open"),
    ]);
    expect(carProblems({ pages: [plan().pages[2]], set: set({ places: set().places.slice(1) }) })).toEqual([]);
    const framed = (framing: string) => carProblems({ pages: [{ pageNumber: 4, scene: scene({ action: "a duck walks past", framing }) }] });
    for (const f of ["the whole car from outside, wide", "side view of the car", "the car seen from behind", "wide, outside the car"]) expect(framed(f), f).toEqual([expect.stringContaining("Page 4 shows the car from outside")]);
    for (const f of ["from the rear window, looking forward, with the street outside the car", "through the open back door of the car, from the side", "wide, from outside the front door"]) expect(framed(f), f).toEqual([]);
  });

  it("is taken out of the places if it is still there, and everyone keeps their seat in words", () => {
    const out = carIsNoPlace(plan());
    expect(out.set.places.map((p) => p.id)).toEqual(["hall", "street"]);
    expect(out.pages.map((p) => p.scene.place)).toEqual(["hall", "", "street"]);
    expect(out.coverScene.place).toBe("");
    expect(out.set).toMatchObject({ platePlace: "", props: [{ name: "car", place: "" }] });
    expect(out.set.states[0].steps.map((s) => [s.spot, s.value])).toEqual([["", "the baby's car seat on the back seat, buckled in"], ["hall", "in Daddy's arms"]]);
    // Daddy "facing right" in the car is the way it drives, which the baby never faces: no one is given a way.
    expect(out.set.states[1].steps[0]).toMatchObject({ spot: "", facing: "", value: "in the car" });
    const walks = { subject: "Daddy", aspect: "where" as const, steps: [{ page: 15, spot: "", facing: "right" as const, value: "strapped in the car", because: "" }, { page: 16, spot: "hall", facing: "right" as const, value: "by the hooks", because: "" }] };
    const without = carIsNoPlace({ ...plan(), set: set({ places: set().places.slice(1), states: [walks] }) });
    expect(without.set.states[0].steps.map((s) => s.facing)).toEqual(["", "right"]);
    expect(without.set.places).toEqual(set().places.slice(1));
  });

  it("is not mistaken for the places around it", () => {
    for (const name of ["the street outside the car", "the big glass doors", "the curb by the little green car", "the garage"]) {
      const places = [{ id: "car-spot", name, indoor: false, layout: "a quiet corner of the town", spots: [] }];
      expect(carProblems({ pages: [], set: set({ places }) }), name).toEqual([]);
    }
    for (const name of ["the car", "inside the little round car", "the back seat", "Daddy's car"]) {
      const places = [{ id: "p", name, indoor: true, layout: "cream seats and round windows", spots: [] }];
      expect(carProblems({ pages: [], set: set({ places }) }), name).toHaveLength(1);
    }
  });

  it("gets one more try from the planner, and then the code settles it, for this story only", async () => {
    const run = async (id: string) => {
      const ctx = ctxFor([mama, daddy], id);
      const mock = new MockStoryProvider();
      const outline = (await mock.generateOutline(ctx)).value;
      const made = (await mock.generatePages(outline, ctx)).value;
      const art = { set: set({ states: [] }), storySummary: made.storySummary ?? "A drive home.", coverScene: made.coverScene, props: [], pages: made.pages.map((p) => ({ pageNumber: p.pageNumber, scene: { ...p.scene, place: "little-car" }, layout: p.layout, textZone: p.textZone })) };
      const prompts: string[] = [];
      const caller: ModelCaller = async (args) => {
        prompts.push(JSON.stringify(args));
        return { text: JSON.stringify(art), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } };
      };
      const res = await new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller }).directArt(outline, made.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })), ctx);
      return { prompts, set: res.value.set!, places: new Set(res.value.pages.map((p) => p.scene.place)) };
    };
    const hat = await run("littlest-hat");
    expect(hat.prompts).toHaveLength(2);
    expect(hat.prompts[1]).toContain("is the car, which is never a place");
    expect(hat.set.places.map((p) => p.id)).toEqual(["hall", "street"]);
    expect(hat.set.platePlace).toBe("");
    expect([...hat.places]).toEqual([""]);
    const other = await run("welcome-little-one");
    expect(other.prompts.join(" ")).not.toContain("is the car");
    expect(other.set.places.map((p) => p.id)).toContain("little-car");
  });
});

describe("the car in a painted page", () => {
  const request = (s: Scene, rides = true) => ({ childName: "Rosie", heroNewborn: true, heroRides: rides || undefined, style: "painted-whimsy", scene: s, textZone: "top", palette: [], cast: [] }) as unknown as Parameters<typeof buildIllustrationPrompt>[0];

  it("is whole, with the baby facing the rear window and the grown-up beside them, only where the picture shows the car", () => {
    const painted = buildIllustrationPrompt(request(inCar));
    expect(painted).toContain("Never draw it cut open");
    expect(painted).toContain("faces BACKWARD, away from the driver and the steering wheel: Rosie's head is at the end nearest the front of the car");
    expect(painted).toContain("looking forward, and we never see the car from outside. Nearest us, Rosie lies back in the baby's car seat and faces us");
    expect(painted).toContain("sits on that same back seat, right next to the baby's car seat");
    expect(painted).toContain("the baby is never alone in the car");
    // After the scene and its camera line, so it wins over them.
    expect(painted.indexOf("Never draw it cut open")).toBeGreaterThan(painted.indexOf("Camera:"));
    // Even when a plan asks for the outside: a seat seen from there came out the wrong way round in 6 of 9 test pictures.
    const street = buildIllustrationPrompt(request(scene({ action: "Daddy drives the car past a duck", framing: "the whole car from outside, side view" })));
    expect(street).toContain("Whatever the camera line says, we are inside the car at its rear window");
    // It names nothing that might be out there, or a duck would turn up on every page.
    expect(carPaintRule(["Rosie"], scene({ action: "Daddy drives the car" }))).not.toMatch(/duck|bus|bicycle/);
    const door = buildIllustrationPrompt(request(scene({ action: "Daddy buckles Rosie into the car seat", framing: "through the open back door, close" })));
    expect(door).toContain("looking in at the side of its back seat through its one open back door");
    expect(door).not.toContain("we are inside the car");
    // A lone grown-up climbs in the back on page 13: nobody is left at the wheel.
    expect(street).toContain("when the one who drives has climbed in the back, both front seats are empty");
    // A car that only stands there, with the baby in someone's arms, is painted where it stands.
    const parked = buildIllustrationPrompt(request(scene({ action: "Daddy carries Rosie past the parked car to the red front door", framing: "wide, through the open door" })));
    expect(parked).toContain("Never draw it cut open");
    expect(parked).not.toMatch(/we are inside the car|We stand on the sidewalk/);
    expect(buildIllustrationPrompt(request(scene()))).not.toContain("cut open");
    expect(buildIllustrationPrompt(request(inCar, false))).not.toContain("cut open");
  });

  it("keeps the rule when a parent asks for a change to the car", () => {
    const edit = (instruction: string, heroRides?: boolean) => buildEditPrompt({ instruction, style: "painted-whimsy", childName: "Rosie", hasCharacterRef: true, textZone: null, heroNewborn: true, heroRides });
    expect(edit("Turn the car seat around", true)).toContain("faces BACKWARD");
    expect(edit("Make the hooks longer", true)).not.toContain("faces BACKWARD");
    expect(edit("Turn the car seat around")).not.toContain("faces BACKWARD");
  });

  it("knows a car from a scarf, a cart and a card", () => {
    for (const s of ["a red scarf on a hook", "a cart of strawberries", "a card on the table", "she carries a hat"]) expect(showsTheCar(scene({ action: s })), s).toBe(false);
    for (const s of ["the car on the hill", "on the back seat", "two cars at a light", "through the windscreen"]) expect(showsTheCar(scene({ framing: s })), s).toBe(true);
  });
});

describe("the picture check", () => {
  it("looks for a seat facing the wrong way, a row too many and a car cut open, in a story with a drive only", async () => {
    const asked: string[] = [];
    const caller: ModelCaller = async (args) => {
      asked.push(JSON.stringify(args));
      return { text: JSON.stringify({ likenessScore: 1, likenessIssues: [], storyScore: 0.4, missing: ["The car: turn the baby's car seat to face the rear window"], plan: [] }), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } };
    };
    const checker = new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: true, caller });
    const input = { page: { data: Buffer.from("x"), mimeType: "image/png" }, sheet: null, bible: null, childName: "Rosie", pageText: "Daddy drove you home.", mustShow: ["the car"], continuity: "", heroNewborn: true } as unknown as Parameters<typeof checker.checkPage>[0];
    const r = await checker.checkPage({ ...input, heroRides: true });
    const rule = JSON.stringify(CAR_CHECK).slice(1, -1);
    expect(asked[0]).toContain(rule);
    expect(r.value).toMatchObject({ ok: false, story: { missing: ["The car: turn the baby's car seat to face the rear window"] } });
    expect(carIsWrong(r.value.story.missing)).toBe(true);
    expect(carIsWrong(["the duck is missing", "a red car should be green"])).toBe(false);
    await checker.checkPage(input);
    await checker.checkPage({ ...input, heroRides: true, subject: "set" });
    for (const a of asked.slice(1)) expect(a).not.toContain(rule);
  });
});

describe("The Littlest Hat's own picture rules", () => {
  it("say which pages look out through the car's windows, in step with the words, and keep the hat plain", () => {
    const rules = themeOf("littlest-hat").contentRules.join(" ");
    const words = themeOf("littlest-hat").starters![0].words!;
    expect(rules).toContain("pages 4, 11 and 15 look out through the car's windows");
    for (const v of [words.two, words.one]) {
      expect(v.pages[3]).toContain("A bus went past you");
      expect(v.pages[10]).toContain("From the top of the hill");
      expect(v.pages[14]).toMatch(/the way/);
    }
    // Said as what it is: a painter told "no pom-pom" paints one.
    expect(rules).toContain("the same small green knitted hat, plain and round on top");
    expect(rules).not.toMatch(/pom-?pom/i);
  });
});
