/**
 * Draw a sample story (from scripts/sample-stories.ts --json) as a whole illustrated book, through the
 * app's own pipeline: art direction, the set picture, every page with its continuity plan and picture
 * check, the cover, and the whole-book look. For the owner's tests only.
 *
 * The family is made up, so it has no photos: each person's character drawing is drawn from a short
 * description instead (the way the app draws a newborn), then approved, so the app writes their details.
 * The book is planned by the real writer, then its 20 pages get the sample's exact words before any
 * pictures are drawn, so the pictures follow the story you already read.
 *
 *   IMAGE_PROVIDER=gemini GEMINI_API_KEY=... STORY_REVIEW=true AUTO_PRINT_FILES=false \
 *     npx tsx scripts/draw-sample-book.ts --json story-lab/giant.json --family giant --out story-lab/giant-book
 *
 * In a cloud session whose network proxy holds the Gemini key, also set NODE_USE_ENV_PROXY=1 and pass any
 * GEMINI_API_KEY: Node's fetch skips the proxy without it, so the proxy never swaps in the real key.
 * Add --dry to run every step with stand-in pictures first (free).
 *
 * Uses the local database and storage. Stop the dev server first: its worker would pick up the jobs
 * with its own (stand-in) providers. Costs about $5 to $6 for a 20-page book with Gemini pictures.
 * Output: the page pictures, the cover and the set picture as JPEGs, plus book.json with the words,
 * the picture checks and what everything cost.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

/** Made-up families for the samples: who they are and how each one looks. */
const FAMILIES: Record<string, { hero: { name: string; age: number; pronouns: "he" | "she"; look: string }; grownups: Array<{ name: string; relationship: string; pronouns: "he" | "she"; look: string }>; pet?: { name: string; species: string; pronouns: "he" | "she"; look: string } }> = {
  giant: {
    hero: { name: "Leo", age: 5, pronouns: "he", look: "a five-year-old boy with short wavy dark brown hair, warm light-brown skin, big brown eyes and a few freckles across his nose; he wears a navy and green striped sweater, brown corduroy trousers and red sneakers" },
    grownups: [
      { name: "Rita", relationship: "Mom", pronouns: "she", look: "a woman in her thirties with shoulder-length straight black hair, warm tan skin and dark brown eyes; she wears a cream knit sweater, blue jeans and brown loafers" },
      { name: "Sam", relationship: "Dad", pronouns: "he", look: "a man in his thirties with short brown hair and a short neat brown beard, fair skin and hazel eyes; he wears a grey hoodie under a dark charcoal jacket, dark jeans and brown boots" },
    ],
    pet: { name: "Biscuit", species: "dog", pronouns: "he", look: "a small scruffy tan and white terrier mix with floppy ears, a short wagging tail and a red collar" },
  },
};

async function main() {
  const { values } = parseArgs({ options: { json: { type: "string" }, family: { type: "string", default: "giant" }, out: { type: "string" }, dry: { type: "boolean", default: false }, story: { type: "string", default: "giant-who-flipped-the-board:giant-who-flipped-the-board" } } });
  if (!values.json || !values.out) throw new Error("Pass --json <sample-stories JSON> and --out <folder>.");
  const sample = JSON.parse(fs.readFileSync(values.json, "utf8"))[0] as { title: string; pages: Array<{ n: number; text: string }>; dedication: string; blurb: string; voice: string };
  const family = FAMILIES[values.family!];
  if (!family) throw new Error(`No family called ${values.family}`);
  const [themeSlug, starterId] = values.story!.split(":");
  const out = path.resolve(values.out);
  fs.mkdirSync(out, { recursive: true });

  const sharp = (await import("sharp")).default;
  const { db } = await import("../lib/db");
  const { getConfig } = await import("../lib/config");
  const { getStorage, keys } = await import("../lib/storage");
  const { createChild, createGrownUp, createPet } = await import("../lib/children/service");
  const { approveSheetOption } = await import("../lib/characters/service");
  const { createAndStartBook } = await import("../lib/books/service");
  const { approveStory } = await import("../lib/books/pictures");
  const { drainQueue } = await import("../lib/jobs/runner");
  const { listThemesForUser, syncBuiltInThemes } = await import("../lib/themes");
  const { GeminiImageProvider } = await import("../lib/providers/gemini/image");
  const { techniqueOf, NO_TEXT_RULE, SAFETY_RULE } = await import("../lib/providers/image/prompt");
  const { HOUSE_STYLE } = await import("../lib/schemas/theme");
  const { imageProviderChoice } = await import("../lib/providers/registry");

  const cfg = getConfig();
  // --dry: the same steps with the stand-in providers (free), to check the run before paying for it.
  if (!values.dry && imageProviderChoice() !== "gemini") throw new Error("Set IMAGE_PROVIDER=gemini and GEMINI_API_KEY to draw real pictures.");
  const storage = getStorage();
  const gemini = new GeminiImageProvider({ apiKey: cfg.GEMINI_API_KEY!, model: cfg.GEMINI_IMAGE_MODEL, pageSize: cfg.GEMINI_PAGE_SIZE });
  const placeholder = async () => ({ value: { data: await sharp({ create: { width: 900, height: 600, channels: 3, background: "#c9a27e" } }).png().toBuffer(), mimeType: "image/png" }, usage: { costUsd: 0 } });
  const draw = values.dry ? placeholder : (gemini as unknown as { call: (prompt: string, images: unknown[], aspect: number, size: string) => Promise<{ value: { data: Buffer; mimeType: string }; usage: { costUsd: number } }> }).call.bind(gemini);
  const t0 = Date.now();
  const log = (m: string) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${m}`);

  const user = await db.user.findFirst({ where: { deletedAt: null }, orderBy: { createdAt: "asc" } });
  if (!user) throw new Error("No local account: open the app once first.");
  await syncBuiltInThemes();

  // 1. The family, each with a character drawing made from their description.
  const empty = { colors: [], animals: [], foods: [], activities: [] };
  const made = async (r: { ok: boolean; id?: string; message?: string }) => {
    if (!r.ok || !r.id) throw new Error(`Couldn't save a family member: ${JSON.stringify(r)}`);
    return r.id;
  };
  const hero = await made(await createChild(user.id, { firstName: family.hero.name, age: family.hero.age, pronouns: family.hero.pronouns, favorites: empty, friends: [] }));
  const people = [];
  for (const g of family.grownups) people.push({ id: await made(await createGrownUp(user.id, { kind: "grownup", firstName: g.name, relationship: g.relationship, pronouns: g.pronouns })), look: g.look, kind: "grown-up" as const });
  if (family.pet) people.push({ id: await made(await createPet(user.id, { kind: "pet", firstName: family.pet.name, species: family.pet.species, pronouns: family.pet.pronouns })), look: family.pet.look, kind: "pet" as const });
  const everyone = [{ id: hero, look: family.hero.look, kind: "child" as const }, ...people];
  let sheetsUsd = 0;
  for (const p of everyone) {
    const views = p.kind === "pet"
      ? "Show the same animal three times side by side on a plain light background: on the left a front view of the whole animal with the face toward us, in the middle a side view nose to tail, on the right a close-up of the face. Happy, gentle expression. A real animal with natural anatomy, never standing like a person."
      : "Show the same person three times side by side on a plain light background: on the left a front view of the whole body standing, in the middle a three-quarter view, on the right a close-up portrait of the face. Warm, friendly expression.";
    const prompt = [`Create a character turnaround sheet for a children's picture book, in this art style: ${techniqueOf(HOUSE_STYLE)}.`, `There are no photos. Draw an original illustrated ${p.kind === "pet" ? "family pet" : p.kind === "child" ? "child" : "grown-up"}, exactly as described: ${p.look}.`, views, NO_TEXT_RULE, SAFETY_RULE].join("\n");
    const sheet = await db.characterSheet.create({ data: { childId: p.id, style: HOUSE_STYLE, status: "generating", imageKeys: [] } });
    const img = await draw(prompt, [], 3 / 2, "2K");
    sheetsUsd += img.usage.costUsd;
    const key = keys.sheetImage(user.id, p.id, sheet.id, 0, img.value.mimeType === "image/png" ? "png" : "jpg");
    await storage.put(key, img.value.data, img.value.mimeType);
    await db.characterSheet.update({ where: { id: sheet.id }, data: { imageKeys: [key], status: "draft", costUsd: img.usage.costUsd } });
    const ok = await approveSheetOption(user.id, sheet.id, 0);
    if (!ok.ok) throw new Error(`Couldn't approve a drawing: ${ok.message}`);
    fs.writeFileSync(path.join(out, `character-${p.kind}-${p.id.slice(-4)}.jpg`), await sharp(img.value.data).resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer());
    log(`drew the ${p.kind} character`);
  }
  await drainQueue();
  log("character details written");

  // 2. The book: planned and written by the real writer, then given the sample's exact words.
  const theme = (await listThemesForUser(user.id)).find((t) => t.slug === themeSlug);
  if (!theme) throw new Error(`No theme ${themeSlug}`);
  const started = await createAndStartBook(user.id, {
    childId: hero,
    themeId: theme.id,
    options: { length: sample.pages.length, readingLevel: family.hero.age < 4 ? "2-4" : family.hero.age < 6 ? "4-6" : "6-8", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, starterId, cast: people.map((p) => ({ profileId: p.id })), pictureSpeed: "now" },
  });
  if (!started.ok) throw new Error(`Couldn't start the book: ${started.message}`);
  const bookId = started.bookId;
  const book = () => db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
  for (let i = 0; i < 60 && (await book()).status === "generating"; i++) await drainQueue();
  if ((await book()).status !== "story_review") throw new Error(`The story didn't reach review: ${(await book()).status}`);
  log("plan and draft written; putting in the sample's words");
  const b = await book();
  const story = b.pages.filter((p) => p.kind === "story").sort((x, y) => (x.storyNumber ?? 0) - (y.storyNumber ?? 0));
  if (story.length !== sample.pages.length) throw new Error(`The book has ${story.length} pages, the sample ${sample.pages.length}.`);
  for (const [i, p] of story.entries()) await db.page.update({ where: { id: p.id }, data: { text: sample.pages[i].text } });
  for (const p of b.pages) {
    if (p.kind === "title") await db.page.update({ where: { id: p.id }, data: { text: sample.title } });
    if (p.kind === "dedication") await db.page.update({ where: { id: p.id }, data: { text: sample.dedication } });
  }
  await db.book.update({ where: { id: bookId }, data: { title: sample.title, backBlurb: sample.blurb } });

  // 3. The pictures, exactly as a parent's "Draw the pictures" makes them.
  const approved = await approveStory(user.id, bookId, "now");
  if (!approved.ok) throw new Error(`Couldn't start the pictures: ${approved.message}`);
  for (let i = 0; i < 400; i++) {
    const now = await book();
    if (now.status !== "generating") break;
    await drainQueue();
    const after = await book();
    const done = after.pages.filter((p) => p.kind === "story" && p.imageStatus === "ready").length;
    log(`pictures: ${done} of ${story.length} pages done`);
  }
  const final = await book();
  log(`book ${final.status}`);

  // 4. Save the pictures and what happened.
  const save = async (key: string | null, name: string) => {
    if (!key) return null;
    const obj = await storage.get(key);
    if (!obj) return null;
    fs.writeFileSync(path.join(out, name), await sharp(obj.data).resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 84 }).toBuffer());
    return name;
  };
  const outline = (final.outline ?? {}) as { setPlate?: { key?: string } | null; bookCheck?: unknown; characters?: unknown };
  const pages = [];
  for (const p of final.pages.filter((x) => x.kind === "story").sort((x, y) => (x.storyNumber ?? 0) - (y.storyNumber ?? 0))) {
    pages.push({ n: p.storyNumber, text: p.text, file: await save(p.workingImageKey ?? p.imageKey, `page-${String(p.storyNumber).padStart(2, "0")}.jpg`), status: p.imageStatus, qaScore: p.qaScore, qaIssues: p.qaIssues, layout: p.layout });
  }
  const jobs = await db.generationJob.findMany({ where: { bookId }, select: { type: true, status: true, costUsd: true } });
  const cost = jobs.reduce((n, j) => n + (j.costUsd ?? 0), 0);
  const record = {
    title: final.title,
    status: final.status,
    cover: await save(final.coverImageKey, "cover.jpg"),
    set: await save(outline.setPlate?.key ?? null, "set.jpg"),
    pages,
    characters: outline.characters ?? null,
    bookCheck: outline.bookCheck ?? null,
    costUsd: { characters: Math.round(sheetsUsd * 100) / 100, book: Math.round(cost * 100) / 100 },
    jobs: Object.entries(jobs.reduce<Record<string, number>>((m, j) => ((m[`${j.type} ${j.status}`] = (m[`${j.type} ${j.status}`] ?? 0) + 1), m), {})),
    minutes: Math.round((Date.now() - t0) / 6000) / 10,
    bookId,
  };
  fs.writeFileSync(path.join(out, "book.json"), JSON.stringify(record, null, 2));
  log(`saved ${out}: ${pages.filter((p) => p.file).length} pages, cover ${record.cover ? "yes" : "no"}, cost $${(record.costUsd.characters + record.costUsd.book).toFixed(2)}`);
  await db.$disconnect();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
