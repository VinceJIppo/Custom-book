import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { blockedWaySketch, blocksWay, leavesGap, theName } from "@/lib/books/sketch";
import { buildSetPicturePrompt } from "@/lib/providers/image/prompt";
import { referenceImages, type IllustrationRequest, type SceneSet } from "@/lib/providers/image/types";

const rock = { name: "round rock", look: "a smooth round rust-red boulder as tall as Theo's handlebars; it fills the narrowest bend from the steep bank behind, leaving only a strip of smooth dirt one wheel wide on the near side", here: true };
const log = { name: "the fallen log", look: "a thick grey fallen pine trunk lying across the forest path from the fern bank behind to the brambles in front, as high as the hero's knees, with no gap", here: true };
const spots = ["on the trail left of the round rock", "on the thin strip in front of the round rock", "on the trail right of the round rock"];

describe("which props block the way", () => {
  it("reads a prop's look as the art director writes it", () => {
    for (const look of [rock.look, log.look, "a wide brown puddle that covers the whole lane between the hedges", "a tall green farm gate shut across the road", "a big red toy dump truck lying across the bedroom doorway", "a mossy log in the middle of the trail", "a big brown cow standing right in the way"])
      expect(blocksWay({ name: "it", look }), look).toBe(true);
    for (const [name, look] of [
      ["the rope bridge", "a wobbly rope bridge across the gap"],
      ["the basket", "a wicker basket filled with apples by the gate"],
      ["the lantern", "a brass lantern that fills the hall with warm light"],
      ["the kite", "a red kite stuck in the tree by the path"],
      ["the door", "a narrow red door at the end of the hall"],
      ["the armchair", "a big green armchair that fills the corner by the window"],
      ["the quilt", "a patchwork quilt that covers the whole bed"],
      ["the twisty tree", "an old twisty juniper just right of the narrowest bend on the near side, its trunk twisting up like a corkscrew"],
    ])
      expect(blocksWay({ name, look }), look).toBe(false);
  });

  it("knows whether a gap is left", () => {
    expect(leavesGap(rock.look)).toBe(true);
    expect(leavesGap("a log across the path, leaving just enough room to squeeze past")).toBe(true);
    expect(leavesGap(log.look)).toBe(false);
    expect(leavesGap("a wide brown puddle that covers the whole lane from the wall to the hedge, too wide to jump")).toBe(false);
  });

  it("names a prop as a sentence would", () => {
    expect(theName("round rock")).toBe("the round rock");
    expect(theName("a fallen log")).toBe("the fallen log");
    expect(theName("Grandpa's gate")).toBe("Grandpa's gate");
  });
});

describe("the layout sketch", () => {
  it("is drawn only for a side-on place whose way a prop here blocks", async () => {
    expect(await blockedWaySketch({ place: { spots }, props: [rock] }, 1.5)).not.toBeNull();
    // No spots (not drawn side-on), the prop not here yet, or nothing that blocks: no sketch.
    expect(await blockedWaySketch({ place: {}, props: [rock] }, 1.5)).toBeNull();
    expect(await blockedWaySketch({ place: { spots }, props: [{ ...rock, here: false }] }, 1.5)).toBeNull();
    expect(await blockedWaySketch({ place: { spots }, props: [{ name: "the kite", look: "a red kite stuck in the tree by the path", here: true }] }, 1.5)).toBeNull();
  });

  it("is a plain grey PNG in the picture's shape, with the way white and the prop dark in the middle", async () => {
    const k = (await blockedWaySketch({ place: { spots }, props: [rock] }, 1.5))!;
    expect(k.info).toEqual({ prop: "the round rock", gap: true });
    expect(k.image.mimeType).toBe("image/png");
    const meta = await sharp(k.image.data).metadata();
    expect(meta.width! / meta.height!).toBeCloseTo(1.5, 1);
    expect([meta.width, meta.height]).toEqual([k.image.width, k.image.height]);
    const { data, info } = await sharp(k.image.data).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (fx: number, fy: number) => {
      const i = (Math.round(fy * (info.height - 1)) * info.width + Math.round(fx * (info.width - 1))) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    expect(at(0.1, 0.68)).toEqual([255, 255, 255]); // the way, left of the rock
    expect(at(0.5, 0.6)[0]).toBeLessThan(80); // the rock, on the way
    expect(at(0.5, 0.78)).toEqual([255, 255, 255]); // the thin strip left in front of it
    const grey = (c: number[]) => c[0] === c[1] && c[1] === c[2];
    for (const [x, y] of [[0.1, 0.1], [0.1, 0.5], [0.5, 0.6], [0.1, 0.95]]) expect(grey(at(x, y))).toBe(true);
    // With no gap the prop covers the way's front edge too.
    const noGap = (await blockedWaySketch({ place: { spots }, props: [log] }, 1.5))!;
    expect(noGap.info.gap).toBe(false);
    const raw = await sharp(noGap.image.data).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const i = (Math.round(0.78 * (raw.info.height - 1)) * raw.info.width + Math.round(0.5 * (raw.info.width - 1))) * raw.info.channels;
    expect(raw.data[i]).toBeLessThan(80);
  });

  it("is attached last to the set picture, and the prompt says what each shape is", async () => {
    const k = (await blockedWaySketch({ place: { spots }, props: [rock] }, 1.5))!;
    const set: SceneSet = { world: "red dirt", indoor: false, place: { name: "the bend", layout: "seen from the side", spots }, props: [rock], sketch: { image: k.image, ...k.info } };
    const req = { kind: "set", characterRef: null, cast: [], style: "painted-whimsy", set } as unknown as IllustrationRequest;
    expect(referenceImages(req)).toEqual([k.image]);
    const p = buildSetPicturePrompt(req);
    expect(p).toContain("The attached image is a rough layout sketch made of flat grey shapes, not a picture and not a style.");
    expect(p).toContain("The dark shape on it is the round rock: it sits on the way itself");
    expect(p).toContain("down to the thin strip of way left in front of it");
    expect(p.indexOf("layout sketch")).toBeLessThan(p.indexOf("Nobody is in the picture"));
    // Without a sketch the set picture's words are as before.
    const plain = buildSetPicturePrompt({ ...req, set: { ...set, sketch: undefined } } as IllustrationRequest);
    expect(plain).not.toContain("layout sketch");
  });
});
