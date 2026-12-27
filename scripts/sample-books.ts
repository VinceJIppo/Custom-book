/**
 * Makes the full sample books visitors can read (lib/samples.ts, /examples/<story>), with the app's own
 * pipeline: the same writer, editor, pictures and checks a parent's book gets.
 *
 *   npm run sample-books -- --story lumas-glow      one story
 *   npm run sample-books -- --story lumas-glow --export-only   writes the files again from a finished book
 *
 * Every hero is made up (HEROES below) and drawn from words, never from a photo, so no real child is in a
 * sample. Costs real money (about the price of a customer's book; the total is printed at the end).
 *
 * Run it with its own DATABASE_URL and STORAGE_LOCAL_DIR, never the live ones: it refuses anything but a
 * local file database. Stopping and running it again carries on with the same book.
 * Files go to public/samples/<story>/: book.json (the reader's BookView) and one WebP per picture.
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

interface Hero {
  name: string;
  age: number;
  pronouns: "she" | "he" | "they";
  look: string;
}

/** The made-up star of each sample. Add a story's hero here before making its sample. */
const HEROES: Record<string, Hero> = {
  "lumas-glow": {
    name: "Hazel",
    age: 5,
    pronouns: "she",
    look: "a five-year-old girl with warm brown skin, brown eyes, a gap-toothed smile and springy dark brown curls in two puffs, wearing a mustard yellow corduroy pinafore over a cream striped long-sleeved shirt, cream tights and small green ankle boots",
  },
};

const SCREEN_PX = 1100;
/** Jobs run at once: a whole book's pictures side by side, as the live worker does. */
const LOOPS = 6;

async function main() {
  const { values } = parseArgs({ options: { story: { type: "string", default: "" }, "export-only": { type: "boolean", default: false } } });
  const storyId = values.story!;
  const hero = HEROES[storyId];
  if (!hero) throw new Error(`No hero for "${storyId}". Known: ${Object.keys(HEROES).join(", ")}`);
  if (!process.env.DATABASE_URL?.startsWith("file:") || process.env.STORAGE_DRIVER === "s3") throw new Error("Sample books are made in a local file database and local storage only.");

  const sharp = (await import("sharp")).default;
  const { db } = await import("../lib/db");
  const { getStorage, keys } = await import("../lib/storage");
  const { getImageProvider, imageProviderChoice, getStoryProvider } = await import("../lib/providers/registry");
  const { listThemesForUser } = await import("../lib/themes");
  const { houseStories, HOUSE_STYLE } = await import("../lib/schemas/theme");
  const { DEFAULT_STORY_LENGTH, readingLevelForAge } = await import("../lib/schemas/book");
  const { insertChild, validateChildInput } = await import("../lib/children/service");
  const { approveSheetOption } = await import("../lib/characters/service");
  const { createAndStartBook } = await import("../lib/books/service");
  const { drainQueue } = await import("../lib/jobs/runner");
  const { buildBookView } = await import("../lib/books/view");
  const { samplePath } = await import("../lib/samples");
  if (!values["export-only"] && (imageProviderChoice() === "mock" || getStoryProvider().name === "mock")) throw new Error("Sample books need the real writer and the real pictures.");

  const user = await db.user.upsert({ where: { email: "samples@storystar.local" }, create: { email: "samples@storystar.local", name: "Samples", ageConfirmedAt: new Date() }, update: {} });
  const story = houseStories(await listThemesForUser(user.id)).find((s) => s.starter.id === storyId);
  if (!story) throw new Error(`"${storyId}" isn't one of the stories for a child.`);

  const drain = async (done: () => Promise<boolean>) => {
    while (!(await done())) {
      const ran = await Promise.all(Array.from({ length: LOOPS }, () => drainQueue()));
      if (!ran.some(Boolean)) await new Promise((r) => setTimeout(r, 2000));
    }
  };

  let child = await db.childProfile.findFirst({ where: { userId: user.id, firstName: hero.name } });
  if (!child) {
    const v = await validateChildInput({ firstName: hero.name, age: hero.age, pronouns: hero.pronouns, favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!v.ok) throw new Error(JSON.stringify(v));
    child = await insertChild(user.id, v.data);
  }
  let seedUsd = 0;
  if (!(await db.characterSheet.findFirst({ where: { childId: child.id, status: "approved" } }))) {
    const { value, usage } = await getImageProvider().generateIllustration({
      characterRef: null,
      bible: null,
      childName: "the child",
      scene: {
        action: `A character drawing for a picture book: ${hero.look}. The child stands facing us with a happy, open face, arms relaxed`,
        characters: ["the child"],
        setting: "plain warm white background with nothing else in the picture",
        mood: "friendly and bright",
        framing: "one single figure, head to toe, centered, with space around it",
        mustShow: [],
        continuity: "",
      },
      style: HOUSE_STYLE,
      aspect: 1,
      textZone: null,
      palette: [],
      label: `${hero.name}, character`,
    });
    seedUsd = usage.costUsd;
    const sheet = await db.characterSheet.create({ data: { childId: child.id, style: HOUSE_STYLE, status: "draft", imageKeys: [], costUsd: usage.costUsd } });
    const key = keys.sheetImage(user.id, child.id, sheet.id, 0, value.mimeType === "image/png" ? "png" : "jpg");
    await getStorage().put(key, value.data, value.mimeType);
    await db.characterSheet.update({ where: { id: sheet.id }, data: { imageKeys: [key] } });
    const r = await approveSheetOption(user.id, sheet.id, 0);
    if (!r.ok) throw new Error(r.message);
    await drain(async () => (await db.characterSheet.findUniqueOrThrow({ where: { id: sheet.id } })).bibleStatus !== "pending");
    console.log(`${hero.name} is drawn.`);
  }

  let book = await db.book.findFirst({ where: { userId: user.id, childId: child.id, themeId: story.theme.id, status: { not: "failed" } }, orderBy: { createdAt: "desc" } });
  if (!book) {
    const r = await createAndStartBook(user.id, {
      childId: child.id,
      themeId: story.theme.id,
      options: {
        length: story.starter.length ?? DEFAULT_STORY_LENGTH,
        readingLevel: readingLevelForAge(hero.age),
        style: HOUSE_STYLE,
        voice: story.starter.voice ?? "classic",
        trimSize: "square-8.5",
        includePet: false,
        includeFriend: false,
        starterId: storyId,
        pictureSpeed: "now",
        dedication: `For ${hero.name}, with love`,
      },
    });
    if (!r.ok) throw new Error(r.message);
    book = await db.book.findUniqueOrThrow({ where: { id: r.bookId } });
  }
  const id = book.id;
  await drain(async () => (await db.book.findUniqueOrThrow({ where: { id } })).status !== "generating");
  const done = await db.book.findUniqueOrThrow({ where: { id }, include: { pages: true } });
  if (done.status !== "ready") throw new Error(`The book ended as "${done.status}"`);

  // The reader's view, with every picture as a light file of its own.
  const dir = path.join(process.cwd(), "public", samplePath(storyId));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const names = new Map<string, string>([[done.coverImageKey!, "cover"], ...done.pages.filter((p) => p.imageKey).map((p) => [p.imageKey!, `page-${String(p.index).padStart(2, "0")}`] as [string, string])]);
  const view = await buildBookView(done, {
    resolveUrl: async (key) => {
      const obj = await getStorage().get(key);
      const name = names.get(key);
      if (!obj || !name) throw new Error(`Picture missing: ${key}`);
      await sharp(obj.data).resize(SCREEN_PX, SCREEN_PX, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).webp({ quality: 80 }).toFile(path.join(dir, `${name}.webp`));
      return `${samplePath(storyId)}/${name}.webp`;
    },
  });
  // Nothing from the workshop database is published: plain ids in its place.
  view.id = `sample-${storyId}`;
  view.contentKey = `sample-${storyId}-${done.updatedAt.getTime()}`;
  view.pages.forEach((p) => (p.pageId = p.pageId ? `p${p.number}` : null));
  view.warnings = [];
  fs.writeFileSync(path.join(dir, "book.json"), JSON.stringify(view));
  const spent = await db.generationJob.aggregate({ where: { userId: user.id }, _sum: { costUsd: true } });
  console.log(`Saved ${view.title} (${view.pages.length} pages). Spent on every sample in this database so far: $${((spent._sum.costUsd ?? 0) + seedUsd).toFixed(2)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
