import type { JobType } from "../queue";
import type { JobHandler } from "../types";
import { outlineHandler, pagesHandler } from "./story";
import { coverHandler, editHandler, illustrateHandler } from "./illustrate";
import { setHandler } from "./set";
import { maybeFinalizeBook } from "./finalize";
import { bookCheckHandler } from "./bookCheck";
import { batchHandler, batchPollHandler } from "./batch";
import { artDirectHandler } from "../../books/review";
import { bibleHandler, sheetHandler } from "./characters";
import { bookletHandler, exportHandler, validateHandler } from "./export";
import { orderStatusHandler, orderSubmitHandler } from "./orders";
import { storyDraftHandler } from "./storyDraft";
import { sweepDeletedAccount } from "../../accounts/deleteAccount";
import { sweepDeletedBook } from "../../books/deleteBook";
import { previewPictureHandler, previewWordsHandler } from "./preview";
import { sampleMakeHandler } from "../../samples/make";
import { sampleVoiceHandler } from "../../samples/reading";

export const handlers: Record<JobType, JobHandler> = {
  // The cover and first pages of a book that isn't bought yet: the words, then each picture.
  "preview.words": previewWordsHandler,
  "preview.picture": previewPictureHandler,
  "book.outline": outlineHandler,
  "book.pages": pagesHandler,
  "page.illustrate": illustrateHandler,
  "page.edit": editHandler,
  // Text revisions run inline and are only recorded as jobs for cost tracking.
  "page.revise": async () => ({}),
  "book.cover": coverHandler,
  "book.batch": batchHandler,
  "book.artdirect": artDirectHandler,
  // The places, clothes and made-up characters every page copies, drawn before the pages.
  "book.set": setHandler,
  // One look at the whole book after its last picture, for breaks between pages (and a few continuity redraws).
  "book.check": bookCheckHandler,
  "book.batch.poll": batchPollHandler,
  "character.sheet": sheetHandler,
  "book.export": exportHandler,
  "export.validate": validateHandler,
  "export.booklet": bookletHandler,
  "character.bible": bibleHandler,
  // One step of making a story's sample book: its made-up people, then its book.
  "sample.make": sampleMakeHandler,
  // The recordings of a published sample book, for its Read button.
  "sample.voice": sampleVoiceHandler,
  "order.submit": orderSubmitHandler,
  "order.status": orderStatusHandler,
  // After an account is deleted: removes anything a job already running at the time wrote afterwards.
  "account.sweep": async (job) => ({ result: await sweepDeletedAccount((job.payload as { userId: string }).userId, job.id) }),
  // The admin story maker: three ideas, an outline, or a round of changes (lib/storyMaker.ts).
  "story.draft": storyDraftHandler,
  // After a book is deleted: the same, for its files and its presents in gift links.
  "book.sweep": async (job) => ({ result: await sweepDeletedBook(job.userId, job.payload as { childId: string; bookId: string }) }),
  "book.finalize": async (job) => {
    if (job.bookId) await maybeFinalizeBook(job.bookId);
    return {};
  },
};
