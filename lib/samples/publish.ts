/**
 * Publishing a story's sample: the book as it is now is copied, with light pictures of its own, to where
 * everyone can read it (/examples/<story>). The copy never changes until it is published again, whatever
 * happens to the book. Nothing of the book's ids or storage keys is in it.
 */
import crypto from "node:crypto";
import type { Page, Prisma } from "@prisma/client";
import { buildBookView } from "../books/view";
import type { BookView } from "../books/viewTypes";
import { db } from "../db";
import { screenKeyFor } from "../images/screen";
import { isSampleCopied } from "../feedback/record";
import { errorMessage, log } from "../log";
import { getStorage } from "../storage";
import { forgetSamples, samplePicturePrefix, samplePictureUrl } from "./index";
import type { SampleResult } from "./make";
import { readSample } from "./reading";
import { redrawing, sampleState } from "./state";

/** A picture in a published sample: as tall as a page shows on a sharp screen, a spread's twice as wide. */
const PICTURE_HEIGHT = 1100;
const PICTURE_WIDTH = 1600;
/** Pictures made at once: the website shares its memory with every visitor. */
const AT_ONCE = 3;

async function lightPicture(key: string): Promise<Buffer> {
  const storage = getStorage();
  const obj = (await storage.get(screenKeyFor(key))) ?? (await storage.get(key));
  if (!obj) throw new Error("A picture of this sample is missing from storage.");
  const sharp = (await import("sharp")).default;
  const wide = await sharp(obj.data).metadata().then((m) => (m.width ?? 0) > 1.5 * (m.height ?? 0));
  return sharp(obj.data)
    .resize(wide ? PICTURE_WIDTH : PICTURE_HEIGHT, PICTURE_HEIGHT, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .webp({ quality: 80 })
    .toBuffer();
}

/** The view with nothing of the database in it. */
function publicView(view: BookView, storyId: string, version: string): BookView {
  return {
    ...view,
    id: `sample-${storyId}`,
    contentKey: `sample-${storyId}-${version}`,
    warnings: [],
    pages: view.pages.map((p) => ({ ...p, pageId: p.pageId ? `p${p.number}` : null, imageStatus: p.imageStatus === "flagged" ? "ready" : p.imageStatus })),
  };
}

const dropFiles = (prefix: string) =>
  getStorage()
    .deletePrefix(prefix)
    .catch((err) => log.warn("Couldn't delete the pictures of an earlier sample", { prefix, err: errorMessage(err) }));

/** Deletes the pictures of a version that isn't public any more, unless a tester wrote about it: their feedback still shows them. Those stay, also once the feedback is deleted: they are small, and nobody in them is real. */
async function dropVersion(storyId: string, version: string) {
  const prefix = samplePicturePrefix(storyId, version);
  // When that can't be told now, a few small pictures of made-up people stay behind.
  if (!(await isSampleCopied(prefix).catch(() => true))) await dropFiles(prefix);
}

/** What the form sends back once the admin was told which pages are flagged: the pages, and which pictures they had. */
const seenMark = (flagged: Page[]) => flagged.map((p) => `${p.storyNumber}:${p.imageKey}`).join(",");

/** "page 3", "pages 3 and 9", "pages 3, 9 and 12" */
function pagesSaid(numbers: Array<number | null>): string {
  const said = numbers.length > 1 ? `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}` : `${numbers[0]}`;
  return `${numbers.length > 1 ? "pages" : "page"} ${said}`;
}

/**
 * Publishes the book as it is now. With pages its checks weren't sure of, it asks first: the answer names them and
 * brings `ask`, and only a second press that sends it back as `seen` publishes. A page flagged since asks again.
 */
export async function publishSample(storyId: string, seen = ""): Promise<SampleResult & { ask?: string }> {
  const state = await sampleState(storyId);
  const { book } = state;
  if (state.at !== "finished" || !book) return { ok: false, message: "There is no finished sample to publish yet." };
  if (redrawing(state)) return { ok: false, message: "A picture is still being drawn. Publish once it is done." };
  const flagged = book.pages.filter((p) => p.kind === "story" && p.imageStatus === "flagged");
  if (flagged.length && seen !== seenMark(flagged)) {
    const one = flagged.length === 1;
    return { ok: false, ask: seenMark(flagged), message: `The ${one ? "picture" : "pictures"} on ${pagesSaid(flagged.map((p) => p.storyNumber))} may be wrong, and nothing is published yet. Look at ${one ? "it" : "them"} first. To publish ${one ? "it" : "them"} as ${one ? "it is" : "they are"}, press Publish anyway.` };
  }
  const before = await db.sampleBook.findUnique({ where: { storyId }, select: { version: true } });
  const version = `${Date.now().toString(36)}${crypto.randomBytes(6).toString("hex")}`;
  const prefix = samplePicturePrefix(storyId, version);
  const files = new Map<string, string>();
  for (const p of book.pages) if (p.imageKey) files.set(p.imageKey, `page-${String(p.index).padStart(2, "0")}.webp`);
  if (book.coverImageKey) files.set(book.coverImageKey, "cover.webp");
  try {
    const todo = [...files];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let next = todo.shift(); next; next = todo.shift()) await getStorage().put(`${prefix}${next[1]}`, await lightPicture(next[0]), "image/webp");
      }),
    );
    const view = await buildBookView(book, { resolveUrl: (key) => samplePictureUrl(storyId, version, files.get(key)!) });
    const data = {
      bookId: book.id,
      title: view.title,
      cover: "cover.webp",
      view: publicView(view, storyId, version) as unknown as Prisma.InputJsonValue,
      version,
      contentKey: view.contentKey,
      publishedAt: new Date(),
    };
    // Only over the version seen above: of two presses at once, one is published and the other says so.
    const saved = before
      ? (await db.sampleBook.updateMany({ where: { storyId, version: before.version }, data })).count === 1
      : await db.sampleBook.create({ data: { storyId, ...data } }).then(
          () => true,
          (err) => {
            if ((err as { code?: string }).code === "P2002") return false;
            throw err;
          },
        );
    if (!saved) {
      await dropFiles(prefix);
      return { ok: false, message: "This sample was published or taken down at the same moment. Look at the page, then try again." };
    }
    // Whoever published it knows it is finished: a cover redrawn later sends no email that says it still has to be published.
    await db.sampleDraft.updateMany({ where: { storyId, bookId: book.id, toldAt: null }, data: { toldAt: new Date() } });
  } catch (err) {
    log.error("Couldn't publish a sample book", { storyId, err: errorMessage(err) });
    // Never the pictures of a version that did go public (its save went through and only the answer was lost).
    const live = await db.sampleBook.findUnique({ where: { storyId }, select: { version: true } }).catch(() => ({ version }));
    if (live?.version !== version) await dropFiles(prefix);
    return { ok: false, message: "We couldn't publish this sample just now, so nothing changed. Please try again." };
  }
  forgetSamples();
  if (before) await dropVersion(storyId, before.version);
  // Its pages that didn't change keep their recordings. Until the others are made, Read uses the phone's own voice.
  await readSample(storyId).catch((err) => log.warn("Couldn't start reading a sample aloud", { storyId, err: errorMessage(err) }));
  return { ok: true };
}

/** Takes a sample off the site: its page, its links and its pictures. The book itself stays with the admins, and so do its recordings, which cost money and are only given out while it is public (reading.ts). */
export async function takeSampleDown(storyId: string): Promise<SampleResult> {
  const row = await db.sampleBook.findUnique({ where: { storyId }, select: { version: true } });
  if (!row) return { ok: true };
  const gone = await db.sampleBook.deleteMany({ where: { storyId, version: row.version } });
  if (!gone.count) return { ok: false, message: "This sample was published again at the same moment. Look at the page, then try again." };
  forgetSamples();
  await dropVersion(storyId, row.version);
  return { ok: true };
}
