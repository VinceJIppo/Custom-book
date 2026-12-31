import type { ModerationProvider, ModerationResult } from "./types";
import { ALWAYS_BLOCKED, wordsIn } from "../../safety/blockedWords";

/**
 * Offline moderation: a small word list that keeps parent free text G-rated.
 * In front of the Claude check it runs as a free first pass (firstPassOnly).
 */

/**
 * Fine in many gentle books ("our dog is dead", "root beer floats", "a blood test", "a volcano
 * that explodes", "he hates bath time"). With a Claude check, Claude decides; offline they are
 * blocked.
 */
const CONTEXT_WORDS = [
  "blood", "shoot", "bomb", "explode", "beer", "wine", "naked",
  "hate", "stupid", "idiot", "dumb", "shut up", "die", "dead", "zombie", "demon", "devil", "horror",
];

const MESSAGE = "Let's keep it gentle: StoryStar books stay G-rated, so please rephrase without scary, violent or grown-up words.";

export class MockModerationProvider implements ModerationProvider {
  readonly name = "mock";
  private readonly words: readonly string[];

  /** firstPassOnly: block only the never-fine words (used in front of the Claude check). */
  constructor(opts: { firstPassOnly?: boolean } = {}) {
    this.words = opts.firstPassOnly ? ALWAYS_BLOCKED : [...ALWAYS_BLOCKED, ...CONTEXT_WORDS];
  }

  async check(text: string): Promise<ModerationResult> {
    const hits = wordsIn(text, this.words);
    return hits.length ? { ok: false, message: MESSAGE, categories: hits } : { ok: true, categories: [] };
  }
}
