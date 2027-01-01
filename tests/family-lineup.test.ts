import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import * as lineupModule from "@/lib/images/lineup";
import { buildLineup, lineupColumns, MAX_LINEUP, viewCuts } from "@/lib/images/lineup";
import { castRefsFor, withLineup } from "@/lib/jobs/handlers/illustrate";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { MAX_PAGE_REFERENCES } from "@/lib/cost/pictures";
import { referenceImages, type IllustrationRequest } from "@/lib/providers/image/types";
import type { ImageData } from "@/lib/providers/types";
import { makeUser, resetDb } from "./helpers";

type Ctx = Parameters<typeof castRefsFor>[0];

/** A stand-in character sheet: three panels side by side, each its own color (front, three-quarter, face). */
async function fakeSheet(colors: [number, number, number][]): Promise<ImageData> {
  const w = 900;
  const h = 600;
  const panels = await Promise.all(colors.map(([r, g, b]) => sharp({ create: { width: w / 3, height: h, channels: 3, background: { r, g, b } } }).png().toBuffer()));
  const data = await sharp({ create: { width: w, height: h, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite(panels.map((input, i) => ({ input, left: (i * w) / 3, top: 0 })))
    .png()
    .toBuffer();
  return { data, mimeType: "image/png", width: w, height: h };
}

const RED: [number, number, number] = [220, 30, 30];
const GREEN: [number, number, number] = [30, 200, 30];
const BLUE: [number, number, number] = [30, 30, 220];

describe("the family lineup picture", () => {
  it("puts each person's front view beside their face close-up, in rows, names under them", async () => {
    const sheet = await fakeSheet([RED, GREEN, BLUE]);
    const lineup = await buildLineup(["Ava", "Ben", "Cleo & Co <3"].map((name) => ({ name, sheet })));
    expect(lineup).not.toBeNull();
    expect(lineup!.names).toEqual(["Ava", "Ben", "Cleo & Co <3"]);
    expect([lineup!.columns, lineup!.rows]).toEqual([3, 1]);
    const { data, info } = await sharp(lineup!.image.data).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    // The first tile: the sheet's left third (front view) then its right third (face), never the middle view.
    const left = at(22 + 90, 22 + 180);
    const right = at(22 + 270, 22 + 180);
    expect(left[0]).toBeGreaterThan(150);
    expect(left[2]).toBeLessThan(100);
    expect(right[2]).toBeGreaterThan(150);
    expect(right[0]).toBeLessThan(100);
    expect(lineup!.image.width).toBeLessThanOrEqual(2000);
  });

  it("cuts each drawing at the empty gaps between its views, not at fixed thirds", async () => {
    // Three figures on cream paper, set off-center as real drawings are: 30-330, 420-560 and 640-890.
    const figures = [
      [30, 300],
      [420, 140],
      [640, 250],
    ];
    const blocks = await Promise.all(figures.map(([, w]) => sharp({ create: { width: w, height: 500, channels: 3, background: { r: 60, g: 40, b: 30 } } }).png().toBuffer()));
    const data = await sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 251, g: 246, b: 236 } } })
      .composite(blocks.map((input, i) => ({ input, left: figures[i][0], top: 50 })))
      .png()
      .toBuffer();
    const [a, b] = await viewCuts({ data, mimeType: "image/png", width: 900, height: 600 });
    // Inside the gaps (330-420 and 560-640), where a fixed third (300) would slice the first figure.
    expect(a).toBeGreaterThan(330);
    expect(a).toBeLessThan(420);
    expect(b).toBeGreaterThan(560);
    expect(b).toBeLessThan(640);
    // No clear gap (one figure across the page): thirds.
    const solid = await sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 60, g: 40, b: 30 } } }).extend({ top: 4, bottom: 4, left: 4, right: 4, background: { r: 251, g: 246, b: 236 } }).png().toBuffer();
    const [ta, tb] = await viewCuts({ data: solid, mimeType: "image/png", width: 908, height: 608 });
    expect(Math.abs(ta - 908 / 3)).toBeLessThan(3);
    expect(Math.abs(tb - (2 * 908) / 3)).toBeLessThan(3);
  });

  it("keeps the faces large: rows of up to five, and at most twelve people", async () => {
    expect([1, 3, 5, 6, 8, 10, 11, 12].map(lineupColumns)).toEqual([1, 3, 5, 3, 4, 5, 4, 4]);
    const sheet = await fakeSheet([RED, GREEN, BLUE]);
    const many = await buildLineup(Array.from({ length: 15 }, (_, i) => ({ name: `Kid ${i + 1}`, sheet })));
    expect(many!.names).toHaveLength(MAX_LINEUP);
    expect(Math.max(many!.image.width, many!.image.height)).toBeLessThanOrEqual(2000);
    expect(await buildLineup([])).toBeNull();
  });
});

describe("a crowded page gets everyone's likeness", () => {
  let userId: string;
  const NAMES = ["Joe", "Ava", "Ben", "Cleo", "Dev", "Eli"];

  /** The grandkids and Grandpa, each with an approved drawing stored like the real ones. */
  async function family(withDrawing: (name: string) => boolean = () => true): Promise<Ctx> {
    const cast = [];
    for (const [i, name] of NAMES.entries()) {
      const kind = name === "Joe" ? "grownup" : "child";
      const child = await db.childProfile.create({ data: { userId, firstName: name, age: kind === "child" ? 3 + i : 70, pronouns: i % 2 ? "he" : "she", kind, favorites: {}, friends: [] } as unknown as Prisma.ChildProfileUncheckedCreateInput });
      let characterSheetId: string | null = null;
      if (withDrawing(name)) {
        const key = `users/${userId}/children/${child.id}/sheets/${name}.png`;
        await getStorage().put(key, (await fakeSheet([RED, GREEN, BLUE])).data, "image/png");
        const sheet = await db.characterSheet.create({
          data: { childId: child.id, style: "painted-whimsy", status: "approved", round: 1, imageKeys: [key], selectedIndex: 0, approvedAt: new Date(), bibleStatus: "ready", bible: { hair: `${name}'s hair`, eyes: "brown", skinTone: "warm", faceShape: "round", glasses: "none", freckles: "none", signatureOutfit: `${name}'s outfit`, otherDetails: "" } as unknown as Prisma.InputJsonValue },
        });
        characterSheetId = sheet.id;
      }
      cast.push(kind === "grownup" ? { id: child.id, kind, name, relationship: "Grandpa", pronouns: "he", characterSheetId } : { id: child.id, kind, name, pronouns: i % 2 ? "he" : "she", age: 3 + i, characterSheetId });
    }
    return {
      child: { id: "gma", firstName: "Linda", age: 0, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [], kind: "grownup", relationship: "Grandma" },
      cast,
    } as unknown as Ctx;
  }
  const everyone = { action: "the whole family around the kitchen table", characters: ["Grandma Linda", ...NAMES.map((n) => (n === "Joe" ? "Grandpa Joe" : n))], setting: "the kitchen", mood: "joyful", framing: "wide", mustShow: [], continuity: "" };

  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser()).id;
  });

  it("sends two drawings on their own and everyone else's in the lineup, never words alone", async () => {
    const ctx = await family();
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24 });
    expect(refs.map((r) => r.name).sort()).toEqual([...NAMES].sort());
    const own = refs.filter((r) => r.image);
    const lined = refs.filter((r) => r.lineupSlot);
    expect(own).toHaveLength(2);
    expect(lined).toHaveLength(4);
    // The other grandparent is first, with a drawing of his own.
    expect(own[0].name).toBe("Joe");
    expect(lined.every((r) => r.lineupSheet && !r.image)).toBe(true);

    const { cast, lineup } = await withLineup(refs);
    expect(lineup!.names).toEqual(lined.map((r) => r.name));
    // The drawings themselves never ride along in the request.
    expect(cast.some((c) => c.lineupSheet)).toBe(false);
    expect(cast.filter((c) => c.lineupSlot).map((c) => c.lineupSlot)).toEqual([1, 2, 3, 4]);

    const hero: ImageData = { data: Buffer.from("hero"), mimeType: "image/png", width: 10, height: 10 };
    const req: IllustrationRequest = { characterRef: hero, bible: null, childName: "Grandma Linda", scene: everyone, aspect: 1.5, textZone: "top", palette: [], label: "Page 24", style: "painted-whimsy", cast, lineup, heroGrownUp: true };
    // Attached: Grandma Linda's drawing, the two own drawings, then the lineup.
    const images = referenceImages(req);
    expect(images).toHaveLength(4);
    expect(images[3]).toBe(lineup!.image);
    // With the set picture, no more than a picture is priced for (lib/cost/pictures.ts).
    expect(images.length + 1).toBeLessThanOrEqual(MAX_PAGE_REFERENCES);
    const prompt = buildIllustrationPrompt(req);
    expect(prompt).toContain(`The fourth attached image is the family lineup: the approved character drawings of 4 people in this picture, in one row, numbered left to right, each with their name printed under it: 1 ${lineup!.names[0]}, 2 ${lineup!.names[1]}`);
    expect(prompt).not.toContain("real animal");
    expect(prompt).toContain(`${lineup!.names[0]}, Grandma Linda's grandchild, is number 1 in the family lineup (the fourth attached image). Draw ${lineup!.names[0]} exactly like that drawing`);
    expect(prompt).toContain("never write any name, number or label in the picture");
    // Nobody is left to a written description only.
    expect(prompt).not.toMatch(/looks like this: a friendly child/);
  });

  it("with a note, everyone in other clothes keeps their usual ones at hand: in a drawing, or in words for the lineup", async () => {
    const ctx = await family();
    const worn = { data: (await fakeSheet([BLUE, BLUE, BLUE])).data, mimeType: "image/png", width: 900, height: 600 };
    const key = `users/${userId}/rain.png`;
    await getStorage().put(key, worn.data, "image/png");
    const wears = () => ({ who: "", subject: "", value: "", outfit: "a yellow raincoat", from: "", key, usd: 0 });
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24, wears, usual: true });
    expect(refs).toHaveLength(6);
    expect(refs.every((r) => r.usual && !r.usual.data.equals(worn.data) && (r.image ?? r.lineupSheet)!.data.equals(worn.data))).toBe(true);
    const { cast, lineup } = await withLineup(refs);
    const hero: ImageData = { data: Buffer.from("hero"), mimeType: "image/png", width: 10, height: 10 };
    const plate: ImageData = { data: Buffer.from("plate"), mimeType: "image/png", width: 10, height: 10 };
    const req = { characterRef: hero, bible: null, childName: "Grandma Linda", scene: everyone, aspect: 1.5, textZone: "top", palette: [], label: "Page 24", style: "painted-whimsy", cast, lineup, heroGrownUp: true, note: "no raincoats please", set: { world: "", indoor: true, props: [], plate: { image: plate, placeName: "the kitchen", same: true } } } as unknown as IllustrationRequest;
    const own = cast.filter((c) => c.image);
    const lined = cast.filter((c) => c.lineupSlot);
    expect([own.length, lined.length]).toEqual([2, 4]);
    // Grandma Linda, the two with their own drawing, the lineup, those two in their usual clothes, then the kitchen.
    expect(referenceImages(req)).toEqual([hero, own[0].image, own[1].image, lineup!.image, own[0].usual, own[1].usual, plate]);
    const prompt = buildIllustrationPrompt(req);
    expect(prompt).toContain("The fourth attached image is the family lineup");
    expect(prompt).toContain(`The fifth attached image shows ${own[0].name} in ${own[0].name}'s usual clothes.`);
    expect(prompt).toContain(`The sixth attached image shows ${own[1].name} in ${own[1].name}'s usual clothes.`);
    for (const c of lined) expect(prompt).toContain(`${c.name}'s usual clothes: ${c.name}'s outfit.`);
    // Without a note only the clothes of the page are sent.
    expect((await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24, wears })).some((r) => r.usual)).toBe(false);
  });

  it("labels a grown-up with the role the page calls them by, and finds a role typed with a note", async () => {
    const ctx = await family();
    const cast = (ctx as unknown as { cast: Array<Record<string, unknown>> }).cast;
    // Grandpa typed as "Pop (Mom's dad)": the words call him Pop.
    cast[0] = { ...cast[0], name: "Joe", relationship: "Pop (Mom's dad)" };
    const scene = { ...everyone, characters: ["Grandma Linda", ...NAMES.filter((n) => n !== "Joe")], action: "Pop passes the peppermints round" };
    const refs = await castRefsFor(ctx, scene, "Grandma Linda", { page: 24, words: "Pop laughed." });
    expect(refs.map((r) => r.name)).toContain("Joe");
    // Someone in the lineup who is a grown-up gets their role beside their name.
    const lined = refs.filter((r) => r.lineupSlot);
    expect(lined.every((r) => r.lineupName === r.name || /\(/.test(r.lineupName ?? ""))).toBe(true);
  });

  it("keeps out of the lineup anyone this page's plan leaves out of the picture", async () => {
    const ctx = await family();
    const planned = { ...everyone, plan: { lines: [], away: ["Eli is at school"], changed: [] } } as unknown as typeof everyone;
    const refs = await castRefsFor(ctx, planned, "Grandma Linda", { page: 24 });
    expect(refs.find((r) => r.name === "Eli")?.lineupSlot).toBeUndefined();
    expect(refs.filter((r) => r.lineupSlot)).toHaveLength(3);
  });

  it("describes in words anyone whose drawing can't be read, instead of failing the picture", async () => {
    const ctx = await family();
    const eli = await db.characterSheet.findFirstOrThrow({ where: { child: { firstName: "Eli", userId } } });
    await getStorage().delete((eli.imageKeys as string[])[0]);
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24 });
    const e = refs.find((r) => r.name === "Eli")!;
    expect(e.lineupSlot).toBeUndefined();
    expect(e.image).toBeNull();
    const { lineup } = await withLineup(refs);
    expect(lineup!.names).not.toContain("Eli");
  });

  it("treats two grandpas told apart by a note as sharing their word: Pop names neither", async () => {
    const ctx = await family();
    const cast = (ctx as unknown as { cast: Array<Record<string, unknown>> }).cast;
    cast[0] = { ...cast[0], relationship: "Pop (Mom's dad)" };
    cast.push({ ...cast[0], id: "pop2", name: "Sam", relationship: "Pop (Dad's dad)", characterSheetId: null });
    const scene = { ...everyone, characters: ["Grandma Linda", "Ben"], action: "Pop reads to Ben" };
    const refs = await castRefsFor(ctx, scene, "Grandma Linda", { page: 5, words: "Pop read Ben a story." });
    expect(refs.map((r) => r.name)).toEqual(["Ben"]);
  });

  it("tells the model a pet in the lineup is a real animal", () => {
    const pic: ImageData = { data: Buffer.from("x"), mimeType: "image/png", width: 10, height: 10 };
    const req: IllustrationRequest = {
      characterRef: pic, bible: null, childName: "Teddy", scene: everyone, aspect: 1.5, textZone: "top", palette: [], label: "Page 4", style: "painted-whimsy",
      cast: [
        { name: "Mom", label: "Teddy's mom", kind: "grownup", image: pic, bible: null },
        { name: "Dad", label: "Teddy's dad", kind: "grownup", image: pic, bible: null },
        { name: "Gran", label: "Teddy's gran", kind: "grownup", image: null, bible: null, lineupSlot: 1 },
        { name: "Biscuit", label: "Teddy's dog", kind: "pet", species: "dog", image: null, bible: null, lineupSlot: 2 },
      ],
      lineup: { image: pic, names: ["Gran", "Biscuit"], columns: 2, rows: 1 },
    };
    const prompt = buildIllustrationPrompt(req);
    expect(prompt).toContain("the approved character drawings of 2 family members (people and a pet)");
    expect(prompt).toContain("Biscuit is a real animal: match the coat, markings, size and eyes, never people's hair, skin, clothes or glasses.");
  });

  it("changes nothing on a page with room for everyone's own drawing", async () => {
    const ctx = await family();
    const three = { ...everyone, characters: ["Grandma Linda", "Grandpa Joe", "Ava", "Ben"], action: "Grandpa Joe, Ava and Ben bake" };
    const refs = await castRefsFor(ctx, three, "Grandma Linda", { page: 3 });
    expect(refs.filter((r) => r.image).map((r) => r.name).sort()).toEqual(["Ava", "Ben", "Joe"]);
    expect(refs.some((r) => r.lineupSlot)).toBe(false);
    const { cast, lineup } = await withLineup(refs);
    expect(lineup).toBeUndefined();
    // Grandma Linda, these three and the set picture: exactly what a picture is priced for (lib/cost/pictures.ts).
    // The star's, theirs, the place's and one for a made-up character.
    expect(1 + cast.filter((c) => c.image).length + 1 + 1).toBe(MAX_PAGE_REFERENCES);
  });

  it("gives the drawing places to people who have a drawing, before anyone who has none", async () => {
    // Ava has no drawing yet: she is described in words, and the places go to people with one.
    const ctx = await family((n) => n !== "Ava");
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24 });
    const ava = refs.find((r) => r.name === "Ava")!;
    expect(ava.image).toBeNull();
    expect(ava.lineupSlot).toBeUndefined();
    expect(refs.filter((r) => r.image)).toHaveLength(2);
    expect(refs.filter((r) => r.lineupSlot)).toHaveLength(3);
  });

  it("always gives the other grandparent their own drawing, even when the parent's note names two others", async () => {
    const ctx = await family();
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24, asked: "make Ben and Cleo look like their drawings" });
    const own = refs.filter((r) => r.image).map((r) => r.name);
    expect(own).toHaveLength(2);
    expect(own).toContain("Joe");
    expect(own.filter((n) => n === "Ben" || n === "Cleo")).toHaveLength(1);
  });

  it("reads an away line by the person before its note, and gives nobody away a drawing place", async () => {
    const ctx = await family();
    const planned = { ...everyone, plan: { lines: [], away: ["Eli (went to the shop with Joe's dog)", "Ava is at school"], changed: [] } } as unknown as typeof everyone;
    const refs = await castRefsFor(ctx, planned, "Grandma Linda", { page: 24, asked: "Ava waves" });
    const joe = refs.find((r) => r.name === "Joe")!;
    expect(joe.away).toBeUndefined();
    expect(joe.image).not.toBeNull();
    for (const name of ["Eli", "Ava"]) {
      const r = refs.find((x) => x.name === name)!;
      expect(r.away).toBe(true);
      expect(r.image).toBeNull();
      expect(r.lineupSlot).toBeUndefined();
    }
    // Four people in the picture with drawings: a crowd, so two own drawings and two in the lineup.
    expect(refs.filter((r) => r.image)).toHaveLength(2);
    expect(refs.filter((r) => r.lineupSlot)).toHaveLength(2);
  });

  it("gives the third drawing back to the first in line when the lineup picture can't be made", async () => {
    const ctx = await family();
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24 });
    const firstInLine = refs.filter((r) => r.lineupSlot).sort((a, b) => a.lineupSlot! - b.lineupSlot!)[0];
    const spy = vi.spyOn(lineupModule, "buildLineup").mockRejectedValueOnce(new Error("out of memory"));
    try {
      const { cast, lineup, drawings } = await withLineup(refs, { book: "b1", label: "Page 24" });
      expect(lineup).toBeUndefined();
      expect(cast.filter((c) => c.image).map((c) => c.name)).toContain(firstInLine.name);
      expect(cast.filter((c) => c.image)).toHaveLength(3);
      expect(cast.some((c) => c.lineupSlot || c.lineupSheet)).toBe(false);
      // Everyone's drawing is still at hand for fixing one person later.
      expect([...drawings.keys()].sort()).toEqual([...NAMES].sort());
    } finally {
      spy.mockRestore();
    }
  });

  it("falls back to words if the lineup picture can't be made", async () => {
    const ctx = await family();
    const refs = await castRefsFor(ctx, everyone, "Grandma Linda", { page: 24 });
    const broken = refs.map((r) => (r.lineupSheet ? { ...r, lineupSheet: { data: Buffer.from("not an image"), mimeType: "image/png", width: 1, height: 1 } } : r));
    const { cast, lineup } = await withLineup(broken);
    expect(lineup).toBeUndefined();
    expect(cast.some((c) => c.lineupSlot || c.lineupSheet)).toBe(false);
  });
});
