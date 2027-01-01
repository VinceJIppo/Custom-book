import type { BookCheck, PageCheck, PhotoCheck, PhotoSubject, VisionProvider } from "./types";
import type { ImageData, WithUsage } from "../types";

/** A photo with at least this share of pure magenta pixels is refused (the e2e's failing crop). */
export const MOCK_REFUSE_SHARE = 0.03;

/** Share of pixels with r >= 200, g <= 60, b >= 200, read from a copy at most 128 px on its long edge (nearest neighbour). 0 for bytes sharp can't read. */
export async function magentaShare(data: Buffer): Promise<number> {
  try {
    const sharp = (await import("sharp")).default;
    const { data: px, info } = await sharp(data)
      .resize(128, 128, { fit: "inside", withoutEnlargement: true, kernel: "nearest" })
      .removeAlpha()
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    const step = info.channels;
    const total = info.width * info.height;
    if (!total || step < 3) return 0;
    let hits = 0;
    for (let i = 0; i + 2 < px.length; i += step) {
      if (px[i] >= 200 && px[i + 1] <= 60 && px[i + 2] >= 200) hits++;
    }
    return hits / total;
  } catch {
    return 0;
  }
}

/**
 * Offline vision: trusts photos (local size checks still run) and passes every page and every book.
 * One exception, so the tests can see a refusal without a paid check: a photo that is at least
 * MOCK_REFUSE_SHARE pure magenta is refused with the real checker's own words.
 */
export class MockVisionProvider implements VisionProvider {
  readonly name = "mock";
  readonly model = "mock-vision";
  async checkPhoto(photo: ImageData, subject: PhotoSubject = "child"): Promise<WithUsage<PhotoCheck>> {
    if ((await magentaShare(photo.data)) >= MOCK_REFUSE_SHARE) {
      const value: PhotoCheck =
        subject === "pet"
          ? { faces: 1, ok: false, problems: ["We found a person in this photo. Crop the photo to just your pet, or use a photo with no people in it."], relaxedOk: false }
          : { faces: 2, ok: false, problems: [`We found 2 faces. Crop the photo to just ${subject === "grownup" ? "this person" : "the child"}, or use a photo with only them in it.`], relaxedOk: false };
      return { value, usage: { provider: "mock", costUsd: 0 } };
    }
    return { value: { faces: 1, ok: true, problems: [], relaxedOk: true }, usage: { provider: "mock", costUsd: 0 } };
  }
  async checkPage(input: { sheet: unknown; people?: unknown; ask?: string[] }): Promise<WithUsage<PageCheck>> {
    return { value: { likeness: input.sheet ? { score: 1, issues: [] } : null, story: { score: 1, missing: [] }, plan: [], ...(input.people ? { people: [] } : {}), ...(input.ask?.length ? { asked: input.ask.map((question) => ({ question, answer: "yes" as const, how: "mock" })) } : {}), ok: true }, usage: { provider: "mock", costUsd: 0 } };
  }
  async checkBook(): Promise<WithUsage<BookCheck>> {
    return { value: { breaks: [], planGaps: [] }, usage: { provider: "mock", costUsd: 0 } };
  }
}
