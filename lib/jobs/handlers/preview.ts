/** Making a book's cover and first pages before it is bought (lib/books/preview.ts): the words, then each picture. */
import { Prisma, type Book, type GenerationJob, type Page } from "@prisma/client";
import { db } from "../../db";
import { deleteWithScreenCopy, storeScreenCopy } from "../../images/screen";
import { completeGuide, storyContextWithLooks } from "../../books/appearance";
import { realPeopleInGuide } from "../../books/familyNames";
import { storyContextFor } from "../../books/context";
import { notifyPreviewReady } from "../../books/notify";
import { openingBook, readOpening } from "../../books/opening";
import { pageOf, PREVIEW_PICTURES, queuePreviewPictures, type PreviewPicture } from "../../books/preview";
import { getStoryProvider } from "../../providers/registry";
import { afterPaid, PermanentProviderError } from "../../providers/types";
import type { OpeningPage } from "../../schemas/opening";
import { getStorage, keys } from "../../storage";
import type { JobOutcome } from "../types";
import { coverArtArgs, extFor, pageArtArgs, priorDraws, renderArt } from "./illustrate";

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
    const opening = { ...res.value, characters: realPeopleInGuide(completeGuide(res.value.characters, ctx), ctx) };
    await db.$transaction(async (tx) => {
      const saved = await tx.bookPreview.updateMany({ where: { bookId: book.id, opening: { equals: Prisma.AnyNull } }, data: { opening: opening as unknown as Prisma.InputJsonValue } });
      if (saved.count) await queuePreviewPictures(tx, { userId: book.userId, bookId: book.id });
    });
    return { usage: res.usage, result: { title: opening.title } };
  });
}

/** A page of the opening as the painter reads a page. It is never saved. */
function pageLike(book: Book, p: OpeningPage): Page {
  return {
    id: `preview-${p.pageNumber}`,
    bookId: book.id,
    index: p.pageNumber,
    kind: "story",
    storyNumber: p.pageNumber,
    firstNumber: null,
    text: p.text,
    scene: p.scene as unknown as Prisma.JsonValue,
    layout: p.layout,
    textZone: p.textZone,
    imageKey: null,
    workingImageKey: null,
    imageStatus: "pending",
    qaScore: null,
    qaIssues: null,
    version: 1,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
  };
}

/** Paints one picture of a preview at full size, for the book it may become part of. */
export async function previewPictureHandler(job: GenerationJob): Promise<JobOutcome> {
  const { book, preview } = await loadPreview(job);
  const which = (job.payload as { which?: PreviewPicture } | null)?.which;
  const opening = readOpening(preview.opening);
  if (!which || !PREVIEW_PICTURES.includes(which) || !opening) throw new PermanentProviderError("No first pages to paint");
  if (preview[`${which}Key`]) return { result: { skipped: "painted already" } };
  const made = openingBook(book, opening);
  const number = pageOf(which);
  const page = opening.pages.find((p) => p.pageNumber === number);
  const args = page ? await pageArtArgs({ ...pageLike(book, page), book: made }) : await coverArtArgs(made);
  // What the other page shows, which a bought book reads from its pages.
  const other = opening.pages.find((p) => p.pageNumber !== number)?.scene.action;
  const story = page && args.story ? { ...args.story, ...(number === 1 ? { nextMoment: other } : { previousMoment: other }) } : args.story;
  // Painted once and not checked, so it is ready sooner and costs less: a parent who buys the book looks it over.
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
    const data = which === "cover" ? { coverKey: key } : which === "page1" ? { page1Key: key, page1WorkingKey: working } : { page2Key: key, page2WorkingKey: working };
    if (!(await db.bookPreview.updateMany({ where: { bookId: book.id }, data })).count) {
      // The book was deleted while this was painted: the files go too, and the picture is still charged.
      for (const k of new Set([key, working])) await deleteWithScreenCopy(k);
      return { usage: r.usage, result: { gone: true } };
    }
    // The last picture says so, once, even when two finish together.
    const done = await db.bookPreview.updateMany({ where: { bookId: book.id, readyAt: null, coverKey: { not: null }, page1Key: { not: null }, page2Key: { not: null } }, data: { readyAt: new Date() } });
    if (done.count) await notifyPreviewReady(book.id);
    return { usage: r.usage, result: { key } };
  });
}
