/**
 * Changing the story while the parent reviews it, before any picture is drawn:
 * - rewrite the whole story from their notes (a fresh plan and manuscript);
 * - rewrite a range of pages from their notes (the rest stays as it is);
 * - undo the last change;
 * - when the words changed after the picture plans were made, refresh the
 *   plans (scenes, layouts, cover) before the pictures start.
 */
import { Prisma, type Book, type GenerationJob } from "@prisma/client";
import { LOCK_BUSY, withMoneyLock } from "../spending/lock";
import { db } from "../db";
import { changesProblem, countChanges } from "./paid";
import { enqueue } from "../jobs/queue";
import { getStoryProvider } from "../providers/registry";
import { addCost, afterPaid, PermanentProviderError } from "../providers/types";
import { SceneSchema, StoryLayoutSchema, TextZoneSchema } from "../schemas/story";
import { storyContextFor, outlineFor } from "./context";
import { storyContextWithLooks } from "./appearance";
import { checkNote, restoreVersion, snapshotPage, underBudget } from "./pages";
import { applyPlans, newBookCheckKey, planNames, withEveryGrandkid } from "./state";
import { BUSY_MESSAGE, oneAtATime } from "../cost/inlineGuard";
import { bookSpentSoFar } from "../spending/hold";

/** A high-side figure for writing the whole story again (plan and words). */
const STORY_REWRITE_USD = 1.2;
/** A high-side figure for rewriting a range of pages (the money checks and its cost ceiling). */
const PAGES_REWRITE_USD = 0.15;
import { dropReferences } from "./outfitDrawings";
import { queuePictures } from "./pictures";
import { referencesOf } from "./references";
import { settleLayouts } from "./paginate";
import { bindFixed } from "./fixedPictures";
import { keepPainted, paintedFor, paintedOpening, coverCheckOf, paintedPage } from "./preview";
import { failedCallMessage, recordFailedInlineSpend, recordInlineSpend } from "../spending/spend";
import { ceilingFor, storyTryUsd, withCostCeiling } from "../cost/ceiling";
import { INPUT_TOKENS, MAX_TOKENS } from "../providers/anthropic/limits";
import type { JobOutcome } from "../jobs/types";
import { whileVisitorWaits } from "../visitorWait";

export type ReviewResult = { ok: true; message: string; undoTag?: string } | { ok: false; message: string };

async function reviewingBook(userId: string, bookId: string) {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, include: { pages: { orderBy: { index: "asc" } } } });
  if (!book) return { error: "Book not found." } as const;
  if (book.status !== "story_review") return { error: "The story can only be changed before the pictures start." } as const;
  return { book } as const;
}

async function recordSpend(tx: Prisma.TransactionClient, book: Book, note: string, usage: { provider: string; costUsd: number }) {
  // Its cost counts against the book.
  await recordInlineSpend(book.userId, "page.revise", usage, { bookId: book.id, payload: { note, scope: "story" } }, tx);
}

async function vetNote(userId: string, bookId: string, raw: string, usd: number): Promise<string | { error: string }> {
  const note = raw.trim().replace(/\s+/g, " ").slice(0, 600);
  if (!note) return { error: "Tell us what you'd like to change." };
  // The free checks first, then the (paid) word check.
  const owner = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const budget = (await underBudget(userId, usd, bookId)) ?? (await changesProblem(owner.email, bookId, "rewrite"));
  if (budget) return { error: budget };
  const problem = await checkNote(note, userId);
  if (problem) return { error: problem };
  return note;
}

/** Starts the story over from the parent's notes: a new plan and manuscript, then back to review. */
export async function rewriteWholeStory(userId: string, bookId: string, instruction: string): Promise<ReviewResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as ReviewResult, () => rewriteWholeStoryLocked(userId, bookId, instruction));
}

async function rewriteWholeStoryLocked(userId: string, bookId: string, instruction: string): Promise<ReviewResult> {
  const found = await reviewingBook(userId, bookId);
  if ("error" in found) return { ok: false, message: found.error! };
  const { book } = found;
  const note = await vetNote(userId, book.id, instruction, STORY_REWRITE_USD);
  if (typeof note !== "string") return { ok: false, message: note.error };
  // What the book may still cost from here: what it has spent plus a new story (the hold).
  const estimatedCostUsd = (await bookSpentSoFar(book.id)) + STORY_REWRITE_USD;
  const outline = book.outline as { storySummary?: string; premise?: string } | null;
  const options = {
    ...(book.options as object),
    storyFeedback: { note, previousTitle: book.title ?? undefined, previousSummary: (outline?.storySummary || outline?.premise || "").slice(0, 1500) || undefined },
  };
  // Its first pages were for the story it had. Their files go with the book.
  await db.$transaction(async (tx) => {
    await tx.bookPreview.deleteMany({ where: { bookId: book.id } });
    await tx.page.deleteMany({ where: { bookId: book.id } });
    await countChanges(tx, book.id, "rewrite");
    await tx.book.update({ where: { id: book.id }, data: { status: "generating", outline: Prisma.DbNull, coverImageKey: null, options: options as Prisma.InputJsonValue, estimatedCostUsd } });
    await recordSpend(tx, book, `Whole story: ${note}`, { provider: getStoryProvider().name, costUsd: 0 });
    await enqueue("book.outline", {}, { userId: book.userId, bookId: book.id }, tx);
  });
  return { ok: true, message: "Writing a new version of the story..." };
}

/** Rewrites pages from..to from the parent's notes. The other pages stay exactly as they are. */
export async function rewritePageRange(userId: string, bookId: string, from: number, to: number, instruction: string): Promise<ReviewResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as ReviewResult, () => rewritePageRangeLocked(userId, bookId, from, to, instruction));
}

async function rewritePageRangeLocked(userId: string, bookId: string, from: number, to: number, instruction: string): Promise<ReviewResult> {
  const found = await reviewingBook(userId, bookId);
  if ("error" in found) return { ok: false, message: found.error! };
  const { book } = found;
  const story = book.pages.filter((p) => p.kind === "story" && p.storyNumber != null);
  const lo = Math.max(1, Math.min(from, to));
  const hi = Math.min(story.length, Math.max(from, to));
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return { ok: false, message: "Choose which pages to change." };
  // Free refusals before vetNote, which ends in the (paid) word check.
  const outline = outlineFor(book);
  if (!outline) return { ok: false, message: "This story has no plan to work from. Rewrite the whole story instead." };
  const note = await vetNote(userId, book.id, instruction, PAGES_REWRITE_USD);
  if (typeof note !== "string") return { ok: false, message: note.error };
  const ctx = await storyContextWithLooks(book, storyContextFor(book));
  const target = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  const spend = { bookId: book.id, payload: { note, scope: "pages" } };
  let res;
  try {
    // At most COST_CEILING_FACTOR times a rewrite's usual cost, and room for one full try more, before a new try (lib/cost/ceiling.ts).
    // The parent waits for it: the shorter time limits (lib/visitorWait.ts).
    res = await whileVisitorWaits(() =>
      oneAtATime(userId, () =>
        withCostCeiling("page.revise", ceilingFor(PAGES_REWRITE_USD, storyTryUsd(MAX_TOKENS.revisePages, INPUT_TOKENS.revisePages)), () =>
          getStoryProvider().revisePages(
            outline,
            story.map((p) => ({ pageNumber: p.storyNumber!, text: p.text })),
            target,
            note,
            ctx,
          ),
        ),
      ),
    );
  } catch (err) {
    // A failed rewrite is charged for what it cost (it doesn't use up a rewrite) and the pages stay as they were.
    await recordFailedInlineSpend(book.userId, "page.revise", err, spend);
    return { ok: false, message: failedCallMessage(err, "We couldn't rewrite those pages just now. Try saying it differently.") };
  }
  if (!res) return { ok: false, message: BUSY_MESSAGE };
  const paid = res;
  const changed = res.value.pages.filter((p) => p.text.trim());
  if (!changed.length) {
    // The call still cost money: charge it like any other rewrite.
    await recordInlineSpend(book.userId, "page.revise", res.usage, { bookId: book.id, payload: { note, scope: "pages", unchanged: true } });
    return { ok: false, message: "The rewrite didn't change anything. Try describing the change differently." };
  }
  const tag = `Story rewrite ${Date.now().toString(36)}`;
  try {
    await db.$transaction(async (tx) => {
      for (const c of changed) {
        const page = story.find((p) => p.storyNumber === c.pageNumber);
        if (!page) continue;
        await snapshotPage(page.id, `${tag}: ${note}`, tx);
        await tx.page.update({ where: { id: page.id }, data: { text: c.text } });
      }
      await countChanges(tx, book.id, "rewrite");
      await recordSpend(tx, book, `Pages ${lo} to ${hi}: ${note}`, paid.usage);
    });
  } catch (err) {
    // The save failed after the paid rewrite (the book may have been deleted meanwhile): still charged.
    await recordFailedInlineSpend(book.userId, "page.revise", addCost(err, paid.usage), spend);
    return { ok: false, message: "We couldn't save the new words just now. Please try again." };
  }
  const which = changed.map((c) => c.pageNumber);
  return { ok: true, message: `Rewrote ${which.length === 1 ? `page ${which[0]}` : `pages ${which.join(", ")}`}.`, undoTag: tag };
}

/** Puts back every page the given rewrite changed. */
export async function undoRewrite(userId: string, bookId: string, tag: string): Promise<ReviewResult> {
  const found = await reviewingBook(userId, bookId);
  if ("error" in found) return { ok: false, message: found.error! };
  if (!/^Story rewrite [a-z0-9]+$/.test(tag)) return { ok: false, message: "Nothing to undo." };
  const versions = await db.pageVersion.findMany({ where: { page: { bookId }, note: { startsWith: `${tag}:` } } });
  if (!versions.length) return { ok: false, message: "Nothing to undo." };
  for (const v of versions) await restoreVersion(userId, v.pageId, v.id);
  return { ok: true, message: "Undone." };
}

/** True when the words changed after the picture plans were made. */
export function plansAreStale(book: Pick<Book, "outline">, pages: Array<{ storyNumber: number | null; text: string; kind: string; scene?: unknown }>) {
  // Picture plans are made after approval (or the words changed after they were made).
  if (pages.some((p) => p.kind === "story" && p.scene == null)) return true;
  const artText = (book.outline as { artText?: Record<string, string> } | null)?.artText;
  if (!artText) return false;
  return pages.some((p) => p.kind === "story" && p.storyNumber != null && artText[String(p.storyNumber)] !== p.text);
}

/**
 * Job: refresh the picture plans for the edited words, then start the pictures. For an admin's
 * whole-book redraw (payload `whole`, lib/books/redraw.ts) the plans are made afresh from the words
 * alone, and each page keeps its layout and text position (the parent may have changed them).
 */
export async function artDirectHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId }, include: { pages: { orderBy: { index: "asc" } } } }) : null;
  if (!book) throw new PermanentProviderError("Book no longer exists");
  const outline = outlineFor(book);
  if (!outline) throw new PermanentProviderError("Book has no outline");
  const whole = (job.payload as { whole?: unknown } | null)?.whole === true;
  const story = book.pages.filter((p) => p.kind === "story" && p.storyNumber != null);
  // No picture waits for these plans: "Try again" after this job gave up, once the book was drawn from the
  // plans it had (artDirectGaveUp). New plans would only fight the pictures, so nothing is paid for and
  // the book is finished instead of waiting for pictures nobody will queue.
  if (!story.some((p) => p.imageStatus === "pending" || p.imageStatus === "failed")) {
    const { maybeFinalizeBook } = await import("../jobs/handlers/finalize");
    await maybeFinalizeBook(book.id);
    return { result: { skipped: "no picture waits for new plans" } };
  }
  // Pictures the parent saw before buying the book go into it as they are, on the pages whose words they still
  // fit, and the rest is planned to match them. Never for a whole new set of pictures, or once a page has one.
  const painted = whole || story.some((p) => p.imageKey) ? null : await paintedOpening(book, story.map((p) => ({ pageNumber: p.storyNumber!, text: p.text })));
  const looks = await storyContextWithLooks(book, storyContextFor(book));
  const ctx = painted ? { ...looks, ...paintedFor(painted) } : looks;
  const res = await getStoryProvider().directArt(
    outline,
    story.map((p) => {
      const seen = painted?.pages.has(p.storyNumber!) ? painted.opening.pages.find((o) => o.pageNumber === p.storyNumber) : undefined;
      if (seen) return { pageNumber: p.storyNumber!, text: p.text, scene: seen.scene, layout: seen.layout, textZone: seen.textZone, fixedLayout: true };
      if (whole) {
        // The whole redraw keeps each page's layout and text position, so the art director frames for them.
        const layout = StoryLayoutSchema.safeParse(p.layout);
        const zone = TextZoneSchema.safeParse(p.textZone);
        return { pageNumber: p.storyNumber!, text: p.text, ...(layout.success && zone.success ? { layout: layout.data, textZone: zone.data, fixedLayout: true } : {}) };
      }
      const scene = SceneSchema.safeParse(p.scene);
      const layout = StoryLayoutSchema.safeParse(p.layout);
      const zone = TextZoneSchema.safeParse(p.textZone);
      return { pageNumber: p.storyNumber!, text: p.text, scene: scene.success ? scene.data : undefined, layout: layout.success ? layout.data : undefined, textZone: zone.success ? zone.data : undefined };
    }),
    ctx,
  );
  // If saving fails (the book was deleted meanwhile), the error still carries the paid call's cost.
  await afterPaid(res.usage, () => {
    // Every provider's continuity plan is cleaned and each page's lines frozen into its scene (lib/books/state.ts).
    const art = applyPlans(bindFixed(withEveryGrandkid(res.value, ctx), ctx), story.map((p) => ({ pageNumber: p.storyNumber!, text: p.text })), planNames(ctx, outline.characters, res.value.set));
    return db.$transaction(async (tx) => {
      // Every provider's plans get the layouts this book can print (the vignette looks use one layout). A
      // whole-book redraw keeps the layouts and text positions the pages have, and takes only the scenes.
      for (const plan of whole ? art.pages : settleLayouts(keepPainted(art.pages, painted), book.style)) {
        const page = story.find((p) => p.storyNumber === plan.pageNumber);
        if (page) await tx.page.update({ where: { id: page.id }, data: whole ? { scene: plan.scene as unknown as Prisma.InputJsonValue } : { scene: plan.scene as unknown as Prisma.InputJsonValue, layout: plan.layout, textZone: plan.textZone, ...paintedPage(painted, plan.pageNumber) } });
      }
      const cover = book.coverImageKey ? null : painted?.cover;
      await tx.book.update({
        where: { id: book.id },
        data: {
          ...(cover ? { coverImageKey: cover } : {}),
          outline: {
            ...(book.outline as object),
            ...(cover ? { coverFit: "below-title", coverVersion: book.version, coverCheck: coverCheckOf(painted!.opening) } : {}),
            coverScene: cover ? painted!.opening.coverScene : art.coverScene,
            storySummary: art.storySummary,
            artText: Object.fromEntries(story.map((p) => [p.storyNumber, p.text])),
            // The set goes with these plans; the drawings its pages copy are made again for them (lib/books/references.ts).
            set: art.set,
            setPlate: null,
            references: null,
            // New plans get one fresh look at the whole book once their pictures are drawn (lib/jobs/handlers/bookCheck.ts).
            bookCheckKey: newBookCheckKey(),
            bookCheck: null,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      await queuePictures(cover ? { ...book, coverImageKey: cover } : book, tx);
    });
  });
  await dropReferences(referencesOf(book));
  return { usage: res.usage, result: { pages: res.value.pages.length } };
}

/**
 * If refreshing the plans fails, the pictures still start from the plans the book has. A story the
 * parent read first has no plans until this job makes them: with a page that has none, no picture can
 * be drawn, so the book stops with "Try again" (which plans them) instead of queuing pictures that can
 * only fail.
 */
export async function artDirectGaveUp(job: GenerationJob) {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId }, include: { pages: { select: { kind: true, imageStatus: true, scene: true } } } }) : null;
  if (!book) return;
  const unplanned = book.pages.some((p) => p.kind === "story" && (p.imageStatus === "pending" || p.imageStatus === "failed") && !SceneSchema.safeParse(p.scene).success);
  if (unplanned) {
    await db.book.update({ where: { id: book.id }, data: { status: "failed" } });
    const { notifyPaidBookStopped } = await import("./notify");
    await notifyPaidBookStopped(book.id);
    return;
  }
  await queuePictures(book);
}
