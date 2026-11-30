import { afterEach, describe, expect, it } from "vitest";
import { getConfig, resetConfigCache } from "@/lib/config";

describe("Anthropic key", () => {
  const saved = { a: process.env.ANTHROPIC_API_KEY, s: process.env.STORYSTAR_ANTHROPIC_API_KEY };
  afterEach(() => {
    for (const [k, v] of [["ANTHROPIC_API_KEY", saved.a], ["STORYSTAR_ANTHROPIC_API_KEY", saved.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetConfigCache();
  });

  it("can come from STORYSTAR_ANTHROPIC_API_KEY (cloud sessions keep ANTHROPIC_API_KEY for themselves)", () => {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.STORYSTAR_ANTHROPIC_API_KEY = "sk-ant-test-fallback";
    resetConfigCache();
    expect(getConfig().ANTHROPIC_API_KEY).toBe("sk-ant-test-fallback");
  });

  it("prefers ANTHROPIC_API_KEY when both are set, and a blank one counts as unset", () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-main";
    process.env.STORYSTAR_ANTHROPIC_API_KEY = "sk-ant-test-fallback";
    resetConfigCache();
    expect(getConfig().ANTHROPIC_API_KEY).toBe("sk-ant-test-main");
    process.env.ANTHROPIC_API_KEY = " ";
    resetConfigCache();
    expect(getConfig().ANTHROPIC_API_KEY).toBe("sk-ant-test-fallback");
  });
});

describe("per-step story effort", () => {
  const saved = process.env.STORY_STEP_EFFORT;
  afterEach(() => {
    if (saved === undefined) delete process.env.STORY_STEP_EFFORT;
    else process.env.STORY_STEP_EFFORT = saved;
    resetConfigCache();
  });

  it("is empty by default, so every step keeps today's level", () => {
    delete process.env.STORY_STEP_EFFORT;
    resetConfigCache();
    expect(getConfig().STORY_STEP_EFFORT).toEqual({});
  });

  it("parses step=level pairs and refuses a typo at start-up", () => {
    process.env.STORY_STEP_EFFORT = "setup=medium,manuscript=medium";
    resetConfigCache();
    expect(getConfig().STORY_STEP_EFFORT).toEqual({ setup: "medium", manuscript: "medium" });
    process.env.STORY_STEP_EFFORT = "setpu=medium";
    resetConfigCache();
    expect(() => getConfig()).toThrow(/STORY_STEP_EFFORT/);
  });
});
