import type { Prisma } from "@prisma/client";
import { db } from "../db";
import type { JobType } from "./queue";
import { picturesMissing } from "../books/missing";
import { giveChangeBack, givesChangeBack } from "../books/paid";

/**
 * Jobs that spend money on AI. Blocking an account stops these; clean-up, orders, print files
 * and collecting overnight pictures already paid for always run.
 */
export const AI_JOBS: JobType[] = ["preview.words", "preview.picture", "book.outline", "book.pages", "book.artdirect", "book.set", "book.check", "book.cover", "book.batch", "page.illustrate", "page.edit", "page.revise", "character.sheet", "character.bible", "sample.make", "sample.voice", "story.draft"];
export const AI_JOB_SET = new Set<string>(AI_JOBS);

/**
 * Stops books that are being made (blocked accounts, or books left with no work queued):
 * pages waiting for a picture keep the one they have or are marked failed, and the book is
 * marked failed, so it sets nothing aside and shows "Try again" once that's possible. A job still
 * running finishes on a book that is no longer "generating", so it isn't marked ready.
 */
export async function stopBooks(where: Prisma.BookWhereInput) {
  const making = { ...where, status: "generating" };
  await db.page.updateMany({ where: { book: making, imageStatus: "pending", imageKey: { not: null } }, data: { imageStatus: "ready" } });
  await db.page.updateMany({ where: { book: making, imageStatus: "pending", imageKey: null }, data: { imageStatus: "failed" } });
  return db.book.updateMany({ where: making, data: { status: "failed" } });
}

/** Stops an account's AI work: queued AI jobs, books being made and characters being drawn. */
export async function stopAccountWork(userId: string, reason: string) {
  const queued = { userId, status: "queued", type: { in: AI_JOBS } };
  const changes = (await db.generationJob.findMany({ where: { ...queued, bookId: { not: null } }, select: { id: true, bookId: true, payload: true } })).filter((j) => givesChangeBack(j.payload));
  const stopped = { status: "failed", error: reason, finishedAt: new Date() };
  // Picture changes that never ran are given back, as when they fail: "Try again" counts them again.
  for (const j of changes) if ((await db.generationJob.updateMany({ where: { id: j.id, status: "queued" }, data: stopped })).count) await giveChangeBack(j.bookId!);
  await db.generationJob.updateMany({ where: queued, data: stopped });
  await stopBooks({ userId });
  // A finished book whose page was being redrawn keeps the picture it has, or it would wait for the new one for good.
  await db.page.updateMany({ where: { book: { userId, status: "ready" }, imageStatus: "pending", imageKey: { not: null } }, data: { imageStatus: "ready" } });
  await db.page.updateMany({ where: { book: { userId, status: "ready" }, imageStatus: "pending", imageKey: null }, data: { imageStatus: "failed" } });
  await db.characterSheet.updateMany({ where: { child: { userId }, status: "generating" }, data: { status: "failed", error: reason } });
  await db.characterSheet.updateMany({ where: { child: { userId }, bibleStatus: "pending" }, data: { bibleStatus: "failed" } });
}

/**
 * Books stuck "generating" for over an hour with no work queued or running (a lost job, an
 * earlier block): stopped the same way, so they show "Try again" and set nothing aside.
 */
export async function repairStuckBooks(now = new Date()) {
  const stale = await db.book.findMany({ where: { status: "generating", updatedAt: { lt: new Date(now.getTime() - 3600_000) } }, select: { id: true }, take: 200 });
  if (!stale.length) return 0;
  const active = new Set(
    (await db.generationJob.findMany({ where: { bookId: { in: stale.map((b) => b.id) }, status: { in: ["queued", "running"] } }, select: { bookId: true } })).map((j) => j.bookId),
  );
  const stuck: string[] = [];
  for (const { id } of stale) {
    if (active.has(id)) continue;
    // Every picture is there, and only the last step was lost: it is finished, not stopped.
    if (!(await picturesMissing(id))) {
      await db.page.updateMany({ where: { bookId: id, book: { status: "generating" }, imageStatus: "pending" }, data: { imageStatus: "ready" } });
      const { maybeFinalizeBook } = await import("./handlers/finalize");
      if ((await maybeFinalizeBook(id)) || (await db.generationJob.count({ where: { bookId: id, status: { in: ["queued", "running"] } } }))) continue;
    }
    stuck.push(id);
  }
  if (!stuck.length) return 0;
  const { count } = await stopBooks({ id: { in: stuck } });
  const { notifyPaidBookStopped } = await import("../books/notify");
  for (const id of stuck) await notifyPaidBookStopped(id);
  return count;
}
