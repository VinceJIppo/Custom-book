import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "file:./.data/test.db",
      STORAGE_LOCAL_DIR: ".data/test-storage",
      STORAGE_SIGNING_SECRET: "test-signing-secret-test-signing-secret",
      STORAGE_ENCRYPTION_KEY: "test-encryption-key-test-encryption-key",
      STORY_PROVIDER: "mock",
      // The newest steps, on for every made-up story too. Who gets them for real: tests/new-steps.test.ts.
      STORY_STEPS: "all",
      // Tests never call real AI services, even when a key is set in the environment.
      ANTHROPIC_API_KEY: "",
      STORYSTAR_ANTHROPIC_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENAI_API_KEY: "",
      // Most tests make whole books in one go and check the automatic redraw; both have their own tests.
      STORY_REVIEW: "false",
      // The set picture (drawn before the pages) has its own tests (tests/set-picture.test.ts).
      SET_PICTURE: "false",
      // Most tests make books straight away; buying first has its own tests (tests/buy-first.test.ts).
      PAY_FIRST: "false",
      // Tests of the first pages before buying turn them on (tests/first-pages.test.ts).
      FREE_PREVIEW: "off",
      PICTURE_CHECK: "redraw",
      BATCH_POLL_SECONDS: "0",
      // Print files are made on their own in tests that need them (tests/order-flow.test.ts).
      AUTO_PRINT_FILES: "false",
      // Tests aren't memory-bound: prepare print pictures in parallel so PDF tests stay fast.
      PRINT_IMAGE_CONCURRENCY: "4",
    },
  },
});
