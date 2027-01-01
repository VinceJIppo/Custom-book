/**
 * Reasoning effort levels, and per-step overrides for the story steps
 * (STORY_STEP_EFFORT), so a step's effort can be compared on the story
 * scorecard without a code change. No SDK import here: config reads it.
 */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** The story steps whose effort can be set on its own. Each step's label in the logs is in brackets. */
export const STORY_STEPS = [
  "opening", // (opening: the title, cover and first pages before a book is bought)
  "outline", // (outline)
  "setup", // (setup)
  "manuscript", // (manuscript)
  "blind", // (blind reader)
  "editor", // (editor)
  "fullRewrite", // (full rewrite)
  "rewrite", // (rewrite: page fixes after a serious review)
  "polish", // (polish: the light final fixes)
  "lastRead", // (last read, and last mend: single sentences that made a listener stop)
  "verse", // (verse)
  "art", // (art direction)
  "planRead", // (plan read, and plan repair: the picture plan read against the words)
  "revisePages", // (rewrite pages: a parent's change to a range of pages)
  "reviseText", // (revise: a parent's change to one page)
  "theme", // (draftTheme, and the story maker: suggestStories, planStory, planStory change)
] as const;
export type StoryStep = (typeof STORY_STEPS)[number];
export type StepEffort = Partial<Record<StoryStep, Effort>>;

/**
 * Parses "setup=medium,manuscript=medium" into overrides. Throws on an unknown
 * step or level, so a typo can't quietly run a comparison at today's levels.
 */
export function parseStepEffort(s: string): StepEffort {
  const out: StepEffort = {};
  for (const part of s.split(",").map((x) => x.trim()).filter(Boolean)) {
    const [step, level, ...rest] = part.split("=").map((x) => x.trim());
    if (rest.length || !(STORY_STEPS as readonly string[]).includes(step) || !(EFFORTS as readonly string[]).includes(level))
      throw new Error(`"${part}" is not step=level. Steps: ${STORY_STEPS.join(", ")}. Levels: ${EFFORTS.join(", ")}.`);
    out[step as StoryStep] = level as Effort;
  }
  return out;
}
