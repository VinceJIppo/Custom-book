import type { BookCheck, PageCheck, PhotoCheck, VisionProvider } from "./types";
import type { WithUsage } from "../types";

/** Offline vision: trusts photos (local size checks still run) and passes every page and every book. */
export class MockVisionProvider implements VisionProvider {
  readonly name = "mock";
  readonly model = "mock-vision";
  async checkPhoto(): Promise<WithUsage<PhotoCheck>> {
    return { value: { faces: 1, ok: true, problems: [], relaxedOk: true }, usage: { provider: "mock", costUsd: 0 } };
  }
  async checkPage(input: { sheet: unknown; people?: unknown }): Promise<WithUsage<PageCheck>> {
    return { value: { likeness: input.sheet ? { score: 1, issues: [] } : null, story: { score: 1, missing: [] }, plan: [], ...(input.people ? { people: [] } : {}), ok: true }, usage: { provider: "mock", costUsd: 0 } };
  }
  async checkBook(): Promise<WithUsage<BookCheck>> {
    return { value: { breaks: [], planGaps: [] }, usage: { provider: "mock", costUsd: 0 } };
  }
}
