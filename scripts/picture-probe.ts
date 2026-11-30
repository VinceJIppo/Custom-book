/**
 * Picture probe: draws the same sample scenes with the current picture prompt, so a change to
 * the house style can be compared before and after by eye. No photos are used.
 *
 *   npx tsx scripts/picture-probe.ts --themes red-rock-loop,low-tide-shore --label before
 *
 * Draws the first story moment of each theme at 1K (about $0.04 a picture) and saves
 * story-lab/pictures/<label>/<theme>.jpg.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

async function main() {
  const { values } = parseArgs({ options: { themes: { type: "string", default: "red-rock-loop,low-tide-shore" }, label: { type: "string", default: "probe" } } });
  const sharp = (await import("sharp")).default;
  const { getConfig } = await import("../lib/config");
  const { GeminiImageProvider } = await import("../lib/providers/gemini/image");
  const { loadBuiltInThemeFiles } = await import("../lib/themes");
  const cfg = getConfig();
  if (!cfg.GEMINI_API_KEY) throw new Error("Set GEMINI_API_KEY to draw pictures.");
  const image = new GeminiImageProvider({ apiKey: cfg.GEMINI_API_KEY, model: cfg.GEMINI_IMAGE_MODEL, pageSize: "1K" });
  const all = loadBuiltInThemeFiles();
  const dir = path.join(process.cwd(), "story-lab", "pictures", values.label!);
  fs.mkdirSync(dir, { recursive: true });
  let spent = 0;
  for (const id of values.themes!.split(",")) {
    const t = all.find((x) => x.id === id.trim());
    if (!t) throw new Error(`No theme ${id}`);
    const gear = t.contentRules.some((r) => /helmet/i.test(r)) ? " wearing a buckled bike helmet" : "";
    const friend = t.supportingCast[0];
    const req = {
      characterRef: null,
      bible: null,
      childName: "the child",
      scene: {
        action: `A cheerful young child (about five)${gear}${friend ? ` and ${friend.name}` : ""} in a moment of "${t.storyBeats[0]}"`,
        characters: ["the child", ...(friend ? [friend.name] : [])],
        setting: t.setting,
        mood: t.artDirection.mood,
        framing: "medium-wide storybook scene, whole figures in view",
        mustShow: friend ? [`${friend.name}: ${friend.look}`] : [],
        continuity: "",
      },
      style: t.artDirection.defaultStyle,
      aspect: 1,
      textZone: null,
      palette: t.artDirection.palette,
      label: `${t.name} probe`,
    };
    const r = await image.generateIllustration(req as Parameters<typeof image.generateIllustration>[0]);
    spent += r.usage.costUsd;
    const file = path.join(dir, `${t.id}.jpg`);
    await sharp(r.value.data).resize(720, 720, { fit: "cover" }).jpeg({ quality: 85 }).toFile(file);
    console.log(`${t.name}: saved ${file}`);
  }
  console.log(`About $${spent.toFixed(2)} of image generation.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
