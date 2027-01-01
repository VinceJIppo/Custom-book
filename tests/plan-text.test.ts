import { describe, expect, it } from "vitest";
import { earlyPropProblems, setProblems, propArrival } from "@/lib/providers/anthropic/story";
import { realProblems } from "@/lib/providers/anthropic/vision";
import { SetSpotSchema, StateStepSchema } from "@/lib/schemas/story";

const scene = (action: string) => ({ action, characters: [], setting: "", mood: "", framing: "", mustShow: [], continuity: "" });

describe("when a prop arrives, held to the words", () => {
  // The story says "a rock" on page 3 and only names "the round rock" on page 14.
  const words = [
    { pageNumber: 1, text: "Theo rode his bike to the trail." },
    { pageNumber: 3, text: "The rain rolled a rock right into the middle of the bend." },
    { pageNumber: 9, text: "Theo looked at the rock." },
    { pageNumber: 14, text: "The round rock was small and far behind him now." },
  ];

  it("keeps the art director's page between the first loose and the first full naming", () => {
    expect(propArrival("the round rock", 3, words)).toBe(3);
    expect(propArrival("the round rock", 1, words)).toBe(3); // never before the words could speak of it
    expect(propArrival("the round rock", 16, words)).toBe(14); // always there once the words name it in full
    expect(propArrival("a blue kite", 5, words)).toBe(5); // never named: kept as planned
  });

  it("matches a name with or without its article, the way the words use it", () => {
    const named = [{ pageNumber: 3, text: "The rain rolled a round rock into the bend." }, { pageNumber: 14, text: "The round rock was far behind." }];
    expect(propArrival("the round rock", 9, named)).toBe(3);
  });

  it("a picture is only told to drop a prop before the words could be speaking of it", () => {
    const pages = [2, 3, 4, 5].map((n) => ({ pageNumber: n, scene: scene(`Theo at the bend by the round rock (page ${n})`) }));
    const problems = earlyPropProblems(pages, words, [{ name: "the round rock" }]);
    // Pages 3 to 5 may show it ("a rock" on page 3); page 2 may not.
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^Page 2's picture shows "round rock", but the words only bring it in on page 3/);
  });
});

describe("a picture that says something is not there", () => {
  it("never counts as showing it", () => {
    const words = [
      { pageNumber: 1, text: "Theo walked the low wall." },
      { pageNumber: 2, text: "Mama buckled Theo's green helmet." },
    ];
    const ok = [{ pageNumber: 1, scene: scene("Theo walks the wall, no helmet, without his helmet") }];
    expect(earlyPropProblems(ok, words, [{ name: "helmet" }])).toEqual([]);
    const shown = [{ pageNumber: 1, scene: scene("Theo walks the wall in his green helmet") }];
    expect(earlyPropProblems(shown, words, [{ name: "helmet" }])).toHaveLength(1);
    // A page that is painted already can't be asked to change.
    const set = { world: "", platePlace: "", places: [], states: [], props: [{ name: "helmet", look: "green", fromPage: 2 }] } as unknown as Parameters<typeof setProblems>[0]["set"];
    expect(setProblems({ pages: shown, set }, words)).toHaveLength(1);
    expect(setProblems({ pages: shown, set }, words, new Set([1]))).toEqual([]);
  });
});

describe("plan phrases cut to a whole phrase", () => {
  it("cuts at the last comma when a phrase is too long", () => {
    const value = "in the middle of the narrowest bend, filling nearly all of it, leaving one wheel-wide strip of smooth dirt on the near side";
    expect(StateStepSchema.parse({ page: 3, value }).value).toBe(value);
    const long = `${value}, with wet yellow leaves stuck all over its round top and a thin stream of brown rain water still running down past it to the big oak tree`;
    expect(long.length).toBeGreaterThan(240);
    expect(StateStepSchema.parse({ page: 3, value: long }).value).toBe(value);
  });

  it("drops a dangling little word when there is no comma to cut at", () => {
    const at = "on the thin smooth strip of dirt at the narrowest point on the near side between the flowers and the round rock";
    expect(SetSpotSchema.parse({ id: "strip", at }).at).toBe(at);
    const spot = SetSpotSchema.parse({ id: "strip", at: `${at} that rolled down in the rain last night and came to rest between the old oak tree and the two small pines on the far side of the trail` });
    expect(spot.at.length).toBeLessThanOrEqual(200);
    expect(spot.at).not.toMatch(/\b(the|and|of|on|between)$/);
    expect(spot.at.startsWith("on the thin smooth strip of dirt")).toBe(true);
  });

  it("leaves a short phrase alone", () => {
    expect(StateStepSchema.parse({ page: 1, value: "holds Mama's hand" }).value).toBe("holds Mama's hand");
  });
});

describe("the picture check keeps only real problems", () => {
  it("drops items that say they are fine and keeps real ones", () => {
    const items = [
      "helmet is green here, as the scene calls for, so no drift",
      "Shirt and trousers match sheet; no other drift",
      "trousers and shirt are sage and brown, not sand colored (matches sheet)",
      "helmet is green instead of orange (scene calls for green, so fine)",
      "Mama is touching the bike? no, she is not",
      "his shoes are grey, acceptable",
      "wears a sand-colored shirt and shorts instead of the sage green tee and brown trousers",
      "the rock should fill the narrow bend, but it sits in open ground",
      "the bike doesn't match the sheet",
    ];
    expect(realProblems(items)).toEqual([
      "wears a sand-colored shirt and shorts instead of the sage green tee and brown trousers",
      "the rock should fill the narrow bend, but it sits in open ground",
      "the bike doesn't match the sheet",
    ]);
  });
});
