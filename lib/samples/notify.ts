/** Emails to the admins about the sample books: when a story is ready to read, when a sample is finished and when making it stops. */
import { emailAdminsOnce } from "../adminMail";
import { picturesMissing } from "../books/missing";
import { getConfig } from "../config";
import { db } from "../db";
import { brandedHtml } from "../email/layout";
import { errorMessage, log } from "../log";
import { storyOf } from "./index";

const HOUR = 3600_000;

async function tellAdmins(m: { kind: "admin.alert" | "book.stopped"; key: string; windowMs: number; storyId: string; subject: string; heading: string; line: string; idempotencyKey: string }): Promise<boolean> {
  const link = `${getConfig().APP_URL.replace(/\/$/, "")}/admin/samples/${m.storyId}`;
  return emailAdminsOnce({
    kind: m.kind,
    key: m.key,
    windowMs: m.windowMs,
    what: "Sample book",
    summary: m.subject,
    meta: { storyId: m.storyId },
    build: (to) => ({
      subject: `[StoryStar admin] ${m.subject}`,
      text: `${m.line}\n\n${link}`,
      html: brandedHtml({ eyebrow: "Sample books", heading: m.heading, lines: [m.line], button: { label: "Open the sample", href: link } }),
      idempotencyKey: `${m.idempotencyKey}-${to}`,
    }),
  });
}

/** Making a sample stopped (`event` names this stop, so the same one is told once). */
export async function tellAdminsSampleStopped(storyId: string, event: string) {
  try {
    const title = storyOf(storyId)?.starter.title ?? storyId;
    await tellAdmins({
      kind: "book.stopped",
      key: `sample:${event}`,
      // Short, so a second stop after "Try again" is told as well.
      windowMs: HOUR,
      storyId,
      subject: `A sample book stopped: ${title}`,
      heading: "A sample book stopped",
      line: `Making the sample book for "${title}" stopped before it was finished. Its page says why. Press Try again there and it carries on from where it was.`,
      idempotencyKey: `sample-stopped-${event}`,
    });
  } catch (err) {
    log.warn("Couldn't email about a sample book that stopped", { storyId, err: errorMessage(err) });
  }
}

/** The draft a sample's book belongs to. By its star as well: the book can stop before the draft has its id. */
const draftOf = async (book: { id: string; childId: string }) => (await db.sampleDraft.findMany()).find((d) => d.bookId === book.id || (d.people as string[])[0] === book.childId);

/** The words of a sample are written, or written again: an admin reads them before its pictures are painted. Best effort. */
export async function tellAdminsStoryReady(book: { id: string; childId: string; updatedAt: Date }) {
  try {
    const draft = await draftOf(book);
    if (!draft) return;
    const title = storyOf(draft.storyId)?.starter.title ?? draft.storyId;
    const event = `${book.id}:${book.updatedAt.getTime()}`;
    await tellAdmins({
      kind: "admin.alert",
      key: `sample-story:${event}`,
      windowMs: 24 * HOUR,
      storyId: draft.storyId,
      subject: `A sample story is ready to read: ${title}`,
      heading: "A sample story is ready to read",
      line: `The words of the sample book for "${title}" are written. Read them, change what you like, then press Draw the pictures. Nothing is painted until you do.`,
      idempotencyKey: `sample-story-${event}`,
    });
  } catch (err) {
    log.warn("Couldn't email about a sample story", { bookId: book.id, err: errorMessage(err) });
  }
}

/**
 * A sample's book was finished, or stopped. Finished is told once for each time it is made from nothing: a
 * picture redrawn later finishes the book again and says nothing. Best effort, like every email about a book.
 */
export async function tellAdminsOfSample(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, select: { id: true, childId: true, status: true, updatedAt: true } });
    if (!book) return;
    const draft = await draftOf(book);
    if (!draft) return;
    if (book.status === "failed" || (book.status === "ready" && (await picturesMissing(book.id)))) return await tellAdminsSampleStopped(draft.storyId, `${book.id}:${book.updatedAt.getTime()}`);
    if (book.status !== "ready" || draft.toldAt) return;
    const title = storyOf(draft.storyId)?.starter.title ?? draft.storyId;
    const told = await tellAdmins({
      kind: "admin.alert",
      key: `sample:${book.id}`,
      windowMs: 24 * HOUR,
      storyId: draft.storyId,
      subject: `A sample book is finished: ${title}`,
      heading: "A sample book is finished",
      line: `The sample book for "${title}" is finished. Read it through, change what you like, then press Publish sample to put it on the site. Until then only admins can see it.`,
      idempotencyKey: `sample-ready-${book.id}`,
    });
    if (told) await db.sampleDraft.updateMany({ where: { storyId: draft.storyId, round: draft.round }, data: { toldAt: new Date() } });
  } catch (err) {
    log.warn("Couldn't email about a sample book", { bookId, err: errorMessage(err) });
  }
}
