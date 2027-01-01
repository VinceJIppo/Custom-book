/**
 * Paints one fixed picture that ships with a story (public/story-pictures, lib/books/fixedPictures.ts), once,
 * at 1K: about $0.04. Look at it before it is used: every book copies it, mistakes too.
 *
 *   npx tsx scripts/paint-fixed.ts --look words.txt --from a.jpg,b.jpg --out public/story-pictures/x.jpg
 *
 * --look is a text file with what to paint. --from: pictures to go by, if any.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import { parseArgs } from "node:util";

async function main() {
  const { values } = parseArgs({ options: { look: { type: "string" }, from: { type: "string", default: "" }, out: { type: "string" }, aspect: { type: "string", default: "1.5" } } });
  if (!values.look || !values.out) throw new Error("Pass --look and --out.");
  const sharp = (await import("sharp")).default;
  const { getConfig } = await import("../lib/config");
  const { GeminiImageProvider } = await import("../lib/providers/gemini/image");
  const cfg = getConfig();
  if (!cfg.GEMINI_API_KEY) throw new Error("Set GEMINI_API_KEY to draw pictures.");
  const image = new GeminiImageProvider({ apiKey: cfg.GEMINI_API_KEY, model: cfg.GEMINI_IMAGE_MODEL, pageSize: "1K" });
  const from = values.from!.split(",").filter(Boolean).map((f) => ({ data: fs.readFileSync(f), mimeType: f.endsWith(".png") ? "image/png" : "image/jpeg", width: 0, height: 0 }));
  // The adapter's own request, with this picture's words instead of a page's.
  type Call = (prompt: string, images: typeof from, aspect: number, size: "1K") => Promise<{ value: { data: Buffer }; usage: { costUsd: number } }>;
  const call = (image as unknown as { call: Call }).call.bind(image);
  const r = await call(fs.readFileSync(values.look, "utf8"), from, Number(values.aspect), "1K");
  await sharp(r.value.data).jpeg({ quality: 88 }).toFile(values.out);
  console.log(`${values.out}: $${r.usage.costUsd.toFixed(4)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
