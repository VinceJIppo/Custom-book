/** Making a book's cover and first pages before it is bought (lib/books/preview.ts): the words, then each picture. */
import { Prisma, type Book, type GenerationJob } from "@prisma/client";
import { db } from "../../db";
import { deleteWithScreenCopy, storeScreenCopy } from "../../images/screen";
import { completeGuide, storyContextWithLooks } from "../../books/appearance";
import { realPeopleInGuide } from "../../books/familyNames";
import { storyContextFor } from "../../books/context";
import { approvedWords, withOpeningWords } from "../../books/approvedWords";
import { notifyPreviewReady } from "../../books/notify";
import { settleLayouts } from "../../books/paginate";
import { bindFixed, copyFixed } from "../../books/fixedPictures";
import { openingBook, openingPage, readOpening } from "../../books/opening";
import { pageOf, PREVIEW_PICTURES, queuePreviewPictures, tellIfStopped, type PreviewPicture } from "../../books/preview";
import { referencesOf } from "../../books/references";
import { getConfig } from "../../config";
import { log } from "../../log";
import type { Scene } from "../../schemas/story";
import { getStoryProvider } from "../../providers/registry";
import { afterPaid, PermanentProviderError } from "../../providers/types";
import { getStorage, keys } from "../../storage";
import type { JobOutcome } from "../types";
import { bookGuide, coverArtArgs, extFor, pageArtArgs, priorDraws, renderArt } from "./illustrate";

async function loadPreview(job: GenerationJob) {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId }, include: { preview: true } }) : null;
  if (!book?.preview) throw new PermanentProviderError("Book no longer exists");
  const { preview, ...rest } = book;
  return { book: rest as Book, preview };
}

/** Writes the title, cover and first pages, then sends their pictures to be painted. */
export async function previewWordsHandler(job: GenerationJob): Promise<JobOutcome> {
  const { book, preview } = await loadPreview(job);
  // A second run after the words were saved: they went on to their pictures then.
  if (readOpening(preview.opening)) return { result: { skipped: "written already" } };
  const ctx = await storyContextWithLooks(book, storyContextFor(book));
  const res = await getStoryProvider().writeOpening(ctx);
  return afterPaid(res.usage, async () => {
    // Every theme character and pet gets a stated kind of animal, and real people the names the words use.
    // Its pages are painted in the layout they will be printed in, whichever writer planned them.
    // A story whose words are approved as they are keeps them here too, and its title.
    const words = approvedWords(ctx);
    const pages = words ? withOpeningWords(words, res.value.pages) : res.value.pages;
    // The cover and these pages happen in the places that ship with the story, as they will in the whole book.
    const bound = bindFixed({ pages, coverScene: res.value.coverScene, set: { world: res.value.world, places: res.value.places, props: [], platePlace: "", states: [] } }, ctx);
    const used = new Set([bound.coverScene, ...bound.pages.map((p) => p.scene)].map((s) => s.place));
    const opening = {
      ...res.value,
      title: words?.title ?? res.value.title,
      characters: realPeopleInGuide(completeGuide(res.value.characters, ctx), ctx),
      pages: settleLayouts(bound.pages, book.style),
      coverScene: bound.coverScene,
      places: bound.set.places.filter((p) => used.has(p.id) || res.value.places.some((o) => o.id === p.id)),
    };
    await db.$transaction(async (tx) => {
      const saved = await tx.bookPreview.updateMany({ where: { bookId: book.id, opening: { equals: Prisma.AnyNull } }, data: { title: opening.title, opening: opening as unknown as Prisma.InputJsonValue } });
      if (saved.count) await queuePreviewPictures(tx, { userId: book.userId, bookId: book.id });
      // Now it counts as one of theirs (previewsLeft), and so does one whose book was deleted while it was written.
      if (saved.count || !(await tx.bookPreview.count({ where: { bookId: book.id } }))) await tx.user.updateMany({ where: { id: book.userId }, data: { previewsUsed: { increment: 1 } } });
    });
    return { usage: res.usage, result: { title: opening.title } };
  });
}

/** Paints one picture of a preview at full size, for the book it may become part of. */
export async function previewPictureHandler(job: GenerationJob): Promise<JobOutcome> {
  const { book, preview } = await loadPreview(job);
  const which = (job.payload as { which?: PreviewPicture } | null)?.which;
  const opening = readOpening(preview.opening);
  if (!which || !PREVIEW_PICTURES.includes(which) || !opening) throw new PermanentProviderError("No first pages to paint");
  if (preview[`${which}Key`]) {
    // The worker stopped right after saving it: what follows the last picture is still to do.
    await sayHowItWent(book.id, job.id);
    return { result: { skipped: "painted already" } };
  }
  const number = pageOf(which);
  const page = opening.pages.find((p) => p.pageNumber === number);
  const made = await withShipped(openingBook(book, opening), page?.scene ?? opening.coverScene, job.id);
  const args = page ? await pageArtArgs({ ...openingPage(book, page), book: made }) : await coverArtArgs(made);
  // What the other page shows, which a bought book reads from its pages.
  const other = opening.pages.find((p) => p.pageNumber !== number)?.scene.action;
  const story = page && args.story ? { ...args.story, ...(number === 1 ? { nextMoment: other } : { previousMoment: other }) } : args.story;
  // Painted once and not checked, so it is ready sooner and costs less: a parent who buys the book looks it over.
  // Only one with questions of its own (starter.hardPages) is checked, and painted once more when it fails one.
  const r = await renderArt({ ...args, story, check: false, priorDraws: priorDraws(job) });
  return afterPaid(r.usage, async () => {
    const at = `${keys.bookPrefix(book.userId, book.childId, book.id)}preview/${which}-${job.id}`;
    const key = `${at}.${extFor(r.print.mimeType)}`;
    await getStorage().put(key, r.print.data, r.print.mimeType);
    await storeScreenCopy(key, r.print.data);
    let working = key;
    if (page && r.working.data !== r.print.data) {
      working = `${at}-work.${extFor(r.working.mimeType)}`;
      await getStorage().put(working, r.working.data, r.working.mimeType);
    }
    const notes = r.unchecked && r.flagged ? r.qaIssues : r.failed;
    if (notes.length || opening.notes?.[which]) await keepNotes(book.id, which, notes);
    const data = which === "cover" ? { coverKey: key } : which === "page1" ? { page1Key: key, page1WorkingKey: working } : { page2Key: key, page2WorkingKey: working };
    if (!(await db.bookPreview.updateMany({ where: { bookId: book.id }, data })).count) {
      // The book was deleted while this was painted: the files go too, and the picture is still charged.
      for (const k of new Set([key, working])) await deleteWithScreenCopy(k);
      return { usage: r.usage, result: { gone: true } };
    }
    await sayHowItWent(book.id, job.id);
    return { usage: r.usage, result: { key } };
  });
}

/** The opening's book with its own copies of the shipped pictures this one shows (lib/books/fixedPictures.ts). */
async function withShipped(made: Book, scene: Scene, job: string): Promise<Book> {
  const ctx = storyContextFor(made);
  if (!getConfig().SET_PICTURE || !ctx.theme.fixedPictures?.length) return made;
  const copies = await copyFixed({ ctx, guide: bookGuide(made), scenes: [scene], have: referencesOf(made), folder: `${keys.bookPrefix(made.userId, made.childId, made.id)}preview/`, job });
  return { ...made, outline: { ...(made.outline as object), references: copies } as unknown as Book["outline"] };
}

/** What a picture still gets wrong goes with the opening, so the page is flagged once the book is bought (paintedPage). */
async function keepNotes(bookId: string, which: PreviewPicture, failed: string[]) {
  // The three pictures are painted at the same time: one that finds the row changed under it reads it again.
  for (let tries = 0; tries < 10; tries++) {
    const row = await db.bookPreview.findUnique({ where: { bookId }, select: { opening: true, updatedAt: true } });
    if (!row) return;
    const opening = row.opening as Record<string, unknown> & { notes?: Record<string, string[]> };
    const next = { ...opening, notes: { ...opening.notes, [which]: failed } } as unknown as Prisma.InputJsonValue;
    if ((await db.bookPreview.updateMany({ where: { bookId, updatedAt: row.updatedAt }, data: { opening: next } })).count) return;
  }
  log.warn("A first picture's notes couldn't be kept", { book: bookId, which });
}

/** The last picture says the pages are ready, once, even when two finish together. One that failed before it is told about too. */
async function sayHowItWent(bookId: string, jobId: string) {
  const done = await db.bookPreview.updateMany({ where: { bookId, readyAt: null, coverKey: { not: null }, page1Key: { not: null }, page2Key: { not: null } }, data: { readyAt: new Date() } });
  if (done.count) await notifyPreviewReady(bookId);
  else await tellIfStopped(bookId, jobId);
}
