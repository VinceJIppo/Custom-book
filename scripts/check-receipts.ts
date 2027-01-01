/**
 * Stops a build that would show parents a story without a passing receipt (lib/storyReceipts.ts). It runs first
 * in "build" and "build:production", so a deploy fails here and the site that is up stays up.
 * Free and quick: it reads only files, and needs no database and no keys.
 */
import { builtInStories, readReceipts, receiptProblems } from "../lib/storyReceipts";

const stories = builtInStories();
const problems = receiptProblems(stories, readReceipts());
if (problems.length) {
  console.error(
    [
      "These stories can't be shown to parents, so the build stops here:",
      ...problems.map((p) => `- ${p}`),
      "A new story: run the story gate (npm run story-gate -- <story id>), or hide it again with \"hidden\": true.",
      "One of the 20 stories from before the gate: test it again, or park it with npm run story-receipt -- --refresh",
      "README.md has the steps, under \"Add a story made in the story maker\".",
    ].join("\n"),
  );
  process.exit(1);
}
console.log(`Receipts: all ${stories.filter((s) => !s.hidden).length} stories parents can see have one for their file as it is.`);
