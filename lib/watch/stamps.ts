/**
 * What a page watches while background work runs, and a short stamp of it (app/api/busy, asked by
 * components/AutoRefresh.tsx). The page re-renders only when the stamp changes, instead of on a
 * timer: a quiet poll is one or two small queries, and never a whole page's worth.
 * Each stamp is made from the rows the page shows (each changes its updatedAt on any edit) and the
 * jobs on their way, so a finished, failed or newly started piece of work always changes it.
 * `busy` is the same test the page itself makes for "work is still running".
 */
import crypto from "node:crypto";
import { db } from "../db";
import { waitsForApproval } from "../books/paid";
import { previewOf } from "../books/preview";
import { READY_MAX_PEOPLE } from "../family";
import { SAMPLES_EMAIL } from "../samples/account";
import { sampleReadings } from "../samples/reading";
import { redrawing, sampleState } from "../samples/state";
import { HOUSE_STYLE } from "../schemas/theme";

/** An order still waiting for its payment stops asking after this (components/AutoRefresh.tsx): the parent may have left checkout. */
export const AWAITING_PAYMENT_MS = 5 * 60_000;

export const WATCH_KINDS = ["book", "page", "print", "drawing", "family", "cart", "order", "sample", "story", "preview"] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];

/**
 * What a page watches: a book's pictures (book: its edit page), one page's picture (page), a book's
 * print files (print), a person's drawings (drawing: their character page), several people's drawings
 * (family: `id` lists them, or is empty for everyone waiting), the cart's print files (cart, no id),
 * an order (order), a story's sample book being made (sample: `id` is the story's; admins only), an
 * admin's story in the story maker (story), or the first pages of a book that isn't bought yet
 * (preview: `id` is the book's).
 */
export type Watch = { kind: WatchKind; id?: string };
export type WatchAnswer = { busy: boolean; stamp: string };

const LIVE = ["queued", "running"];
const ms = (d: Date | null | undefined) => (d ? d.getTime() : 0);
const stampOf = (parts: Array<string | number>) => crypto.createHash("sha256").update(parts.join("|")).digest("base64url").slice(0, 16);

/** The ids a family watch lists, as the family pages read them (lib/family READY_MAX_PEOPLE). */
export function familyIds(id: string | undefined): string[] {
  return (id ?? "")
    .split(",")
    .filter((x) => /^[a-z0-9]{8,40}$/i.test(x))
    .slice(0, READY_MAX_PEOPLE);
}

/**
 * The stamp for what the signed-in person (`userId`, `admin`) watches, or null when it isn't theirs
 * (or doesn't exist). Admins may watch anyone's order and the sample books' pictures, as they may open them.
 */
export async function watchStamp(userId: string, watch: Watch, opts: { admin?: boolean } = {}): Promise<WatchAnswer | null> {
  const id = watch.id ?? "";
  // The pages an admin edits a sample book on are the parents' own (lib/samples/editor.ts).
  const theirs = opts.admin ? { OR: [{ userId }, { user: { email: SAMPLES_EMAIL } }] } : { userId };
  switch (watch.kind) {
    case "book": {
      // The edit page: every story picture.
      const book = await db.book.findFirst({ where: { id, ...theirs }, select: { status: true, updatedAt: true, pages: { select: { id: true, kind: true, imageStatus: true, updatedAt: true }, orderBy: { index: "asc" } } } });
      if (!book) return null;
      const busy = book.pages.some((p) => p.kind === "story" && p.imageStatus === "pending");
      return { busy, stamp: stampOf([book.status, ms(book.updatedAt), ...book.pages.map((p) => `${p.id}:${p.imageStatus}:${ms(p.updatedAt)}`)]) };
    }
    case "page": {
      // One page's edit screen: its picture, and its last picture job (a failed one shows a note).
      const page = await db.page.findFirst({
        where: { id, book: theirs },
        select: { imageStatus: true, updatedAt: true, jobs: { where: { type: { in: ["page.edit", "page.illustrate"] } }, orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true } } },
      });
      if (!page) return null;
      const job = page.jobs[0];
      return { busy: page.imageStatus === "pending", stamp: stampOf([page.imageStatus, ms(page.updatedAt), job ? `${job.id}:${job.status}` : ""]) };
    }
    case "print": {
      // The print files page and the order page: the newest files, and the jobs making or checking them.
      const book = await db.book.findFirst({
        where: { id, userId },
        select: {
          status: true,
          exports: { orderBy: { createdAt: "desc" }, take: 5, select: { id: true, status: true, validationStatus: true, bookletStatus: true, updatedAt: true } },
          jobs: { where: { type: { in: ["book.export", "export.validate", "export.booklet"] }, status: { in: LIVE } }, select: { id: true, type: true, status: true } },
        },
      });
      if (!book) return null;
      // Files (and a print shop's booklet) are being made only while a job is on them (lib/books/export.ts ensurePrintFiles, bookletOf), or checked by the printer.
      const making = book.exports.some((e) => e.status === "rendering") && book.jobs.some((j) => j.type === "book.export");
      const checking = book.exports.some((e) => e.validationStatus === "running");
      const booklet = book.exports.some((e) => e.bookletStatus === "making") && book.jobs.some((j) => j.type === "export.booklet");
      return {
        busy: making || checking || booklet,
        stamp: stampOf([book.status, ...book.exports.map((e) => `${e.id}:${e.status}:${e.validationStatus}:${e.bookletStatus}:${ms(e.updatedAt)}`), ...book.jobs.map((j) => `${j.id}:${j.status}`)]),
      };
    }
    case "drawing": {
      // A person's page: their drawings, and the details written for a chosen one.
      const child = await db.childProfile.findFirst({ where: { id, userId }, select: { updatedAt: true, characterSheets: { orderBy: { createdAt: "desc" }, select: { id: true, status: true, bibleStatus: true, updatedAt: true } } } });
      if (!child) return null;
      const busy = child.characterSheets.some((s) => s.status === "generating" || (s.status === "approved" && s.bibleStatus === "pending"));
      return { busy, stamp: stampOf([ms(child.updatedAt), ...child.characterSheets.map((s) => `${s.id}:${s.status}:${s.bibleStatus}:${ms(s.updatedAt)}`)]) };
    }
    case "family": {
      // "Your new characters" and the family screen: the house-style drawings of the people listed
      // (everyone, when none are), and which have started (a running job shows as being drawn now).
      const only = familyIds(id);
      const people = await db.childProfile.findMany({
        where: { userId, ...(only.length ? { id: { in: only } } : {}) },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          updatedAt: true,
          characterSheets: { where: { style: HOUSE_STYLE }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, bibleStatus: true, updatedAt: true } },
          jobs: { where: { type: "character.sheet", status: { in: LIVE } }, select: { id: true, status: true } },
        },
      });
      const busy = people.some((p) => p.characterSheets.some((s) => s.status === "generating"));
      return {
        busy,
        stamp: stampOf(people.flatMap((p) => [`${p.id}:${ms(p.updatedAt)}`, ...p.characterSheets.map((s) => `${s.id}:${s.status}:${s.bibleStatus}:${ms(s.updatedAt)}`), ...p.jobs.map((j) => `${j.id}:${j.status}`)])),
      };
    }
    case "cart": {
      // The cart: each book's print files, as the cart's "Getting your books ready" waits for them.
      const items = await db.cartItem.findMany({
        where: { userId },
        orderBy: { createdAt: "asc" },
        select: {
          bookId: true,
          quantity: true,
          updatedAt: true,
          book: {
            select: {
              status: true,
              updatedAt: true,
              exports: { orderBy: { createdAt: "desc" }, take: 5, select: { id: true, status: true, updatedAt: true } },
              jobs: { where: { type: "book.export", status: { in: LIVE } }, select: { id: true, status: true } },
            },
          },
        },
      });
      const busy = items.some((i) => i.book.exports.some((e) => e.status === "rendering") && i.book.jobs.length > 0);
      return {
        busy,
        stamp: stampOf(
          items.flatMap((i) => [`${i.bookId}:${i.quantity}:${ms(i.updatedAt)}:${i.book.status}:${ms(i.book.updatedAt)}`, ...i.book.exports.map((e) => `${e.id}:${e.status}:${ms(e.updatedAt)}`), ...i.book.jobs.map((j) => `${j.id}:${j.status}`)]),
        ),
      };
    }
    case "order": {
      const order = await db.order.findFirst({ where: { id, ...(opts.admin ? {} : { userId }) }, select: { status: true, prepaid: true, printApprovedAt: true, updatedAt: true } });
      if (!order) return null;
      return { busy: order.status === "awaiting_payment" || (order.status === "paid" && !waitsForApproval(order)), stamp: stampOf([order.status, ms(order.updatedAt)]) };
    }
    case "preview": {
      // The first pages of a book that isn't bought yet: what is written and painted, and whether anything is on its way.
      const book = await db.book.findFirst({ where: { id, userId }, select: { status: true } });
      const preview = book && (await previewOf(id));
      if (!book || !preview) return null;
      return { busy: preview.state === "making", stamp: stampOf([book.status, preview.state, String(!!preview.opening), ...preview.painted]) };
    }
    case "sample": {
      // The admin's page of one story's sample: the steps that make it, its book and every picture.
      const state = opts.admin ? await sampleState(id) : null;
      if (!state?.draft) return null;
      const { at, draft, book, live } = state;
      const [reading] = await sampleReadings(id);
      return {
        busy: at === "making" || redrawing(state) || reading?.at === "making",
        stamp: stampOf([at, reading?.at ?? "", String(!!reading?.waiting), draft.round, ms(draft.updatedAt), book ? `${book.status}:${ms(book.updatedAt)}` : "", ...(book?.pages ?? []).map((p) => `${p.id}:${p.imageStatus}:${ms(p.updatedAt)}`), ...live.map((j) => j.id)]),
      };
    }
    case "story": {
      // The story maker: the step on its way (ideas, an outline or a round of changes), read from its job.
      const story = await db.storyProject.findFirst({ where: { id, userId }, select: { jobId: true, updatedAt: true } });
      if (!story) return null;
      const job = story.jobId ? await db.generationJob.findUnique({ where: { id: story.jobId }, select: { id: true, status: true } }) : null;
      return { busy: !!job && LIVE.includes(job.status), stamp: stampOf([ms(story.updatedAt), job ? `${job.id}:${job.status}` : ""]) };
    }
  }
}
