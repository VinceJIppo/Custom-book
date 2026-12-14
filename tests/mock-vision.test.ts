import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { MOCK_REFUSE_SHARE, MockVisionProvider, magentaShare } from "@/lib/providers/vision/mock";

const FIXTURES = path.join(process.cwd(), "e2e", "fixtures", "family-photos");

/** An 800 x 1000 JPEG of one color, with a pure magenta band over `share` of it (at the top). */
async function photo(share = 0, background = "#a08060") {
  const band = Math.round(1000 * share);
  const base = sharp({ create: { width: 800, height: 1000, channels: 3, background } });
  const data = band
    ? await base.composite([{ input: await sharp({ create: { width: 800, height: band, channels: 3, background: "#ff00ff" } }).png().toBuffer(), left: 0, top: 0 }]).jpeg({ quality: 90 }).toBuffer()
    : await base.jpeg({ quality: 90 }).toBuffer();
  return { data, mimeType: "image/jpeg", width: 800, height: 1000 };
}

describe("the mock photo check", () => {
  it("refuses a photo that is 5% magenta, with the real checker's own words", async () => {
    const vision = new MockVisionProvider();
    const p = await photo(0.05);
    expect(await magentaShare(p.data)).toBeGreaterThanOrEqual(MOCK_REFUSE_SHARE);
    expect((await vision.checkPhoto(p, "child")).value).toEqual({
      faces: 2,
      ok: false,
      problems: ["We found 2 faces. Crop the photo to just the child, or use a photo with only them in it."],
      relaxedOk: false,
    });
    expect((await vision.checkPhoto(p, "grownup")).value.problems).toEqual(["We found 2 faces. Crop the photo to just this person, or use a photo with only them in it."]);
    // A pet's check says it found a person, as the real one does.
    expect((await vision.checkPhoto(p, "pet")).value).toEqual({
      faces: 1,
      ok: false,
      problems: ["We found a person in this photo. Crop the photo to just your pet, or use a photo with no people in it."],
      relaxedOk: false,
    });
    // It costs nothing.
    expect((await vision.checkPhoto(p)).usage.costUsd).toBe(0);
  });

  it("passes the three e2e photos and a plain photo", async () => {
    const vision = new MockVisionProvider();
    for (const f of ["family-1.jpg", "family-2.jpg", "family-3.jpg"]) {
      const data = fs.readFileSync(path.join(FIXTURES, f));
      const meta = await sharp(data).metadata();
      expect(await magentaShare(data), f).toBeLessThan(MOCK_REFUSE_SHARE);
      expect((await vision.checkPhoto({ data, mimeType: "image/jpeg", width: meta.width ?? 0, height: meta.height ?? 0 }, "child")).value, f).toMatchObject({ ok: true, faces: 1 });
    }
    expect((await vision.checkPhoto(await photo(0), "pet")).value).toEqual({ faces: 1, ok: true, problems: [], relaxedOk: true });
  });

  it("reads bytes that aren't a photo as no magenta at all", async () => {
    expect(await magentaShare(Buffer.from("not an image"))).toBe(0);
  });
});
