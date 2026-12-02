/**
 * Throwaway workshop runner (not part of the app). Writes sample stories in the
 * draft "straight-faced" voice from the draft base stories in ./themes, using the
 * app's own story pipeline. The voice guide is read from ./voice-guide.md, so
 * editing the guide changes the next run. Nothing in lib/, app/ or themes/ changes:
 * the draft voice is added to the in-memory voice list only while this runs.
 *
 *   npx tsx workshop/run-samples.ts --voice straight-faced --stories a-perfectly-normal-day,cookies-for-the-moon \
 *     --hero Theo --age 5 --pronouns he --grownup "Mom:Mama:she" --siblings "" --out workshop/straight-faced/round-1-raw.md
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const NEVER_COPY =
  "Never quote or closely imitate any published book. Never use another author's invented words, catchphrases, characters or titles, and never mention real authors in the story.";

function section(md: string, heading: string): string {
  const start = md.indexOf(`## ${heading}`);
  if (start < 0) throw new Error(`voice-guide.md has no "## ${heading}" section`);
  const rest = md.slice(md.indexOf("\n", start) + 1);
  const end = rest.search(/\n## |\n---/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

async function main() {
  const { values } = parseArgs({
    options: {
      // The workshop folder holding voice-guide.md and themes/ (also the voice id).
      voice: { type: "string", default: "straight-faced" },
      stories: { type: "string", default: "a-perfectly-normal-day,cookies-for-the-moon" },
      hero: { type: "string", default: "Theo" },
      age: { type: "string", default: "5" },
      pronouns: { type: "string", default: "he" },
      siblings: { type: "string", default: "" },
      grownup: { type: "string", default: "" },
      length: { type: "string", default: "16" },
      // Workshop test only: the app's editor sees just the voice label, so this appends a note to it.
      "editor-note": { type: "boolean", default: false },
      // Use the voice already in the app (by id) instead of the draft guide; themes still come from --voice.
      "app-voice": { type: "string", default: "" },
      out: { type: "string", default: path.join("workshop", "straight-faced", "samples-raw.md") },
    },
  });

  const VOICE_ID = values.voice!;
  const DIR = path.join(process.cwd(), "workshop", VOICE_ID);
  const { VOICES } = await import("../lib/schemas/voices");
  const { ThemeConfigSchema } = await import("../lib/schemas/theme");
  const { getStoryProvider } = await import("../lib/providers/registry");
  const { applySetup } = await import("../lib/books/setup");
  const { BookOptionsSchema, readingLevelForAge } = await import("../lib/schemas/book");

  // The draft voice, from the workshop guide.
  const md = fs.readFileSync(path.join(DIR, "voice-guide.md"), "utf8");
  const levels = section(md, "Reading levels");
  const level = (label: string) => {
    const m = levels.match(new RegExp(`\\*\\*${label}:\\*\\*\\s*(.+)`));
    if (!m) throw new Error(`No reading level "${label}" in voice-guide.md`);
    return m[1].trim();
  };
  const appVoice = values["app-voice"] || "";
  if (!appVoice) (VOICES as Record<string, unknown>)[VOICE_ID] = {
    id: VOICE_ID,
    label: values["editor-note"]
      ? `${section(md, "Label")} (${md.includes("## Editor note") ? section(md, "Editor note (proposed; the workshop runner passes it to the editor with --editor-note)") : "a dry, deadpan voice: jokes, odd facts, make-believe and a grown-up's calm are left unexplained on purpose, so do not ask for reasons; flag only real plot gaps a child could not follow"})`
      : section(md, "Label"),
    description: section(md, "Description (one line for the wizard)"),
    sample: section(md, "Sample (shown to parents before they choose)").replace(/^> ?/gm, ""),
    guide: `${section(md, "Guide (given to the story writer)")}\n\n${NEVER_COPY}`,
    readingLevels: { "2-4": level("2 to 4"), "4-6": level("4 to 6"), "6-8": level("6 to 8") },
  };

  const story = getStoryProvider();
  if (story.name === "mock") console.log("No Anthropic key found: using the offline mock writer.\n");

  const age = Number(values.age);
  const cast = [
    ...values.siblings!.split(",").map((s) => s.trim()).filter(Boolean).map((s, i) => {
      const [name, a, pr] = s.split(":");
      return { id: `sib-${i}`, kind: "child" as const, name, age: Number(a) || undefined, pronouns: (pr || "they") as "he" | "she" | "they", relationship: "sibling" };
    }),
    ...(values.grownup
      ? [(() => {
          const [name, nickname, pr] = values.grownup!.split(":");
          return { id: "grownup", kind: "grownup" as const, name, nickname: nickname || undefined, pronouns: (pr || "she") as "he" | "she" | "they", relationship: "parent" };
        })()]
      : []),
  ];

  const sections: string[] = [];
  let total = 0;
  for (const id of values.stories!.split(",").map((s) => s.trim()).filter(Boolean)) {
    const theme = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync(path.join(DIR, "themes", `${id}.json`), "utf8")));
    const starter = theme.starters![0];
    const options = BookOptionsSchema.parse({
      length: Number(values.length),
      readingLevel: readingLevelForAge(age),
      style: theme.artDirection.defaultStyle,
      trimSize: "square-8.5",
      includePet: false,
      includeFriend: false,
      voice: "classic",
      cast: cast.map((c) => ({ profileId: c.id })),
      starterId: starter.id,
    });
    (options as { voice: string }).voice = appVoice || VOICE_ID; // a draft voice isn't in the app's list
    const child = { id: "sample-hero", firstName: values.hero!, age, pronouns: values.pronouns as "he" | "she" | "they", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] };
    const ctx = { child, theme, options, cast } as never;

    console.log(`${starter.title}`);
    const t0 = Date.now();
    const spine = await story.generateOutline(ctx);
    const setup = await story.planSetup(spine.value, ctx);
    const outline = applySetup(spine.value, setup.value);
    const written = await story.writeManuscript(outline, ctx, {});
    const cost = spine.usage.costUsd + setup.usage.costUsd + written.usage.costUsd;
    total += cost;
    console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)}s, $${cost.toFixed(3)}`);

    const w = written.value;
    sections.push(
      [
        `## ${outline.title}`,
        "",
        `Base story: ${starter.title} · ${options.length} pages · ${child.firstName} (${age}) with ${cast.map((c) => c.name).join(", ") || "no one else"} · $${cost.toFixed(3)}`,
        "",
        `**Plan.** Problem: ${outline.problem}. ${outline.attempts.map((a, i) => `Try ${i + 1}: ${a.attempt} (fails: ${a.whyItFails})`).join(" ")} Turning point: ${outline.turningPoint}. Resolution: ${outline.resolution}.`,
        "",
        "**Editor notes.**",
        ...w.editorNotes.flatMap((n) => [`- ${n.verdict}: ${n.overall}`, ...n.issues.map((x) => `  - (${x.severity ?? "major"}) p${x.page}: ${x.problem}`)]),
        "",
        ...w.pages.flatMap((p) => [`**Page ${p.pageNumber}**`, "", p.text.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"), ""]),
        `**Dedication:** ${w.dedication}`,
        "",
        `**Back cover:** ${w.backCoverBlurb}`,
        "",
        "---",
        "",
      ].join("\n"),
    );
  }

  fs.writeFileSync(path.join(process.cwd(), values.out!), `# Raw Samples\n\nTotal cost $${total.toFixed(3)}\n\n${sections.join("\n")}`);
  console.log(`Saved ${values.out} (total $${total.toFixed(3)})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
