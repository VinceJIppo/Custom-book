/**
 * Who works on a book. A parent works on their own; an admin on their own too, and on every story's sample
 * book, which belongs to the site (account.ts). The book's pages and their forms are the same for both: they
 * ask here first, and then everything is looked up and changed as the account this answers with, so each
 * change still checks that the book, or the page, is that account's.
 */
import type { Prisma } from "@prisma/client";
import { isAdminEmail } from "../admin";
import { db } from "../db";
import { SAMPLES_EMAIL } from "./account";

export interface BookEditor {
  /** The account the book is looked up and changed as. */
  id: string;
  email: string;
  /** The story whose sample this is, or null for a book of their own. */
  sample: string | null;
  /** Where the book is looked at: its own page, or the admin's page of the sample. */
  home: string;
}

/** The account to open and change this book as. Only an admin ever gets another account than their own, and only for a story's sample as it is now. */
export async function bookEditor(me: { id: string; email: string }, bookId: string): Promise<BookEditor> {
  const own = { id: me.id, email: me.email, sample: null, home: `/books/${bookId}` };
  if (!bookId || !isAdminEmail(me.email)) return own;
  const book = await db.book.findFirst({ where: { id: bookId, user: { email: SAMPLES_EMAIL } }, select: { user: { select: { id: true, email: true } } } });
  const draft = book && (await db.sampleDraft.findFirst({ where: { bookId }, select: { storyId: true } }));
  return draft ? { ...book.user, sample: draft.storyId, home: `/admin/samples/${draft.storyId}` } : own;
}

/**
 * A picture an admin asks for on one sample is drawn before the other samples' waiting pictures: they all share
 * one account, whose oldest job is next (claimNext in lib/jobs/queue.ts), and "Make all samples" fills it for
 * hours. Customers' books still go before any of them.
 */
export async function drawNext(userId: string, bookId: string) {
  const waiting = { userId, status: "queued" } satisfies Prisma.GenerationJobWhereInput;
  const first = await db.generationJob.findFirst({ where: waiting, orderBy: { runAfter: "asc" }, select: { runAfter: true } });
  if (!first) return;
  await db.generationJob.updateMany({ where: { ...waiting, bookId, type: { in: ["page.illustrate", "page.edit", "book.cover"] } }, data: { runAfter: new Date(first.runAfter.getTime() - 1) } });
}
