import type { GenerationJob, Prisma } from "@prisma/client";
import { db } from "../../db";
import { enqueue } from "../queue";
import { getConfig } from "../../config";
import { queuePictures } from "../../books/pictures";
import { getStoryProvider } from "../../providers/registry";
import { outlineFor, storyContextFor } from "../../books/context";
import { completeGuide, storyContextWithLooks } from "../../books/appearance";
import { approvedWords } from "../../books/approvedWords";
import { callThemFor, heroCallName, realPeopleInGuide, starsOf } from "../../books/familyNames";
import { heroIsGrownUp, heroIsPet } from "../../schemas/child";
import { log } from "../../log";
import type { JobOutcome } from "../types";
import { afterPaid, PermanentProviderError, sumUsage, type Usage, type WithUsage } from "../../providers/types";
import { applySetup } from "../../books/setup";
import { keepPlan, keepSetup, keepWords } from "../../books/opening";
import { newSteps } from "../../books/newSteps";
import { bindFixed } from "../../books/fixedPictures";
import { keepPainted, openingToKeep, paintedFor, paintedOpening, coverCheckOf, paintedPage } from "../../books/preview";
import type { DraftCheckpoint, ManuscriptResult } from "../../providers/story/types";
import type { StoryPagesResult } from "../../schemas/story";
import { notifyStoryReady } from "../../books/notify";
import { nameWaitingOrder } from "../../books/paid";
import { waitsToBeRead } from "../../books/readFirst";
import { settleLayouts } from "../../books/paginate";
import { applyPlans, newBookCheckKey, planNames, withEveryGrandkid } from "../../books/state";

async function loadBook(job: GenerationJob) {
  if (!job.bookId) throw new PermanentProviderError("Job has no book");
  const book = await db.book.findUnique({ where: { id: job.bookId } });
  if (!book) throw new PermanentProviderError("Book no longer exists");
  return book;
}

export async function outlineHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = await loadBook(job);
  // What the parent saw before buying it stays: the title, the people and the first pages (lib/books/opening.ts).
  const opening = await openingToKeep(book.id);
  const ctx = { ...(await storyContextWithLooks(book, storyContextFor(book))), ...(opening ? { opening } : {}) };
  let outline = outlineFor(book);
  const provider = getStoryProvider();
  // Only calls that returned; a step that fails after them (a save, the setup step) still owes them.
  const usages: Usage[] = [];
  return afterPaid(usages, async () => {
    if (!outline) {
      const res = await provider.generateOutline(ctx);
      usages.push(res.usage);
      // Every theme character and the pet get a stated kind of animal, even if the plan left them out,
      // and a real grown-up's entry is named by what the words call them ("Mom", never "Mom Jess").
      const planned = keepPlan(res.value, opening);
      outline = { ...planned, characters: realPeopleInGuide(completeGuide(planned.characters, ctx), ctx) };
      // Approved words come with their title, unless the parent asked for changes to an earlier version (or saw its first pages with one).
      const title = opening || ctx.options.storyFeedback ? null : approvedWords(ctx)?.title;
      if (title) outline.title = title;
      // Saved before the setup step, so a retry doesn't plan the spine again.
      await db.book.update({ where: { id: book.id }, data: { outline: outline as unknown as Prisma.InputJsonValue, title: outline.title } });
      await nameWaitingOrder(db, book.id, outline.title);
    }
    // A newborn hero never sets off or decides anything, so their book skips the opening planner.
    if (!outline.setup && !ctx.child.newborn) {
      // The setup agent plans the opening: the hero's world, what goes wrong, and why they set off.
      const res = await provider.planSetup(outline, ctx);
      usages.push(res.usage);
      outline = applySetup(outline, keepSetup(res.value, opening), getConfig().HOLD_TO_IDEA && newSteps(ctx.theme));
      await db.book.update({ where: { id: book.id }, data: { outline: outline as unknown as Prisma.InputJsonValue } });
    }
    await enqueue("book.pages", {}, { userId: book.userId, bookId: book.id });
    return { usage: usages.length ? sumUsage(usages[0].provider, usages) : undefined, result: { title: outline.title } };
  });
}

/**
 * Merges fields into the book's stored outline JSON (progress and drafts live there while writing).
 * If the book was deleted meanwhile, the writing stops here for good instead of paying for more
 * steps (the provider adds what the steps so far cost to the error).
 */
async function patchOutline(bookId: string, patch: Record<string, unknown>) {
  const cur = await db.book.findUnique({ where: { id: bookId }, select: { outline: true } });
  const saved = cur ? await db.book.updateMany({ where: { id: bookId }, data: { outline: { ...((cur.outline ?? {}) as object), ...patch } as Prisma.InputJsonValue } }) : { count: 0 };
  if (saved.count === 0) throw new PermanentProviderError("Book no longer exists");
}

export async function pagesHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = await loadBook(job);
  const opening = await openingToKeep(book.id);
  const ctx = { ...(await storyContextWithLooks(book, storyContextFor(book))), ...(opening ? { opening } : {}) };
  const outline = outlineFor(book);
  if (!outline) throw new PermanentProviderError("Book has no outline yet");
  const raw = (book.outline ?? {}) as { draft?: DraftCheckpoint | null };
  const review = getConfig().STORY_REVIEW;
  // Written the same way either way: a sample made with all the others goes on to its pictures by itself.
  const wait = waitsToBeRead(book);
  // With no reading first, the plans made below are final, so they are made around the pictures there are.
  const painted = opening && !review ? await paintedOpening(book, opening.pages) : null;
  // Progress is saved after every stage, so a retry picks up where it stopped.
  const opts = {
    resume: raw.draft ?? null,
    save: (cp: DraftCheckpoint) => patchOutline(book.id, { draft: cp }),
    onStage: (stage: string) => patchOutline(book.id, { drafting: stage }),
  };
  const provider = getStoryProvider();
  // With story review on, picture plans wait until the parent approves the words.
  const result = review ? await provider.writeManuscript(outline, ctx, opts) : await provider.generatePages(outline, painted ? { ...ctx, ...paintedFor(painted) } : ctx, opts);
  const { value: made, usage } = result as WithUsage<ManuscriptResult & Partial<StoryPagesResult>>;
  const value = { ...made, pages: keepWords(made.pages, opening) };
  const dedication = ctx.options.dedication || value.dedication;
  // "This book belongs to": the child, for a pet's own book the family's first child (or a line to write
  // a name on), and for a grandparent's book the grandparents who star in it ("Grandma and Grandpa").
  const firstKid = ctx.cast?.find((m) => m.kind === "child" && !m.newborn);
  const childName = heroIsPet(ctx.child) ? (firstKid ? callThemFor(firstKid, ctx.cast ?? []) || firstKid.nickname || firstKid.name : "") : heroIsGrownUp(ctx.child) ? starsOf(ctx) : heroCallName(ctx.child);

  // If laying out the pages or saving them fails, the error still carries what the words cost.
  const saved = await afterPaid(usage, async () => {
    // When this call made the picture plans, every provider's continuity plan is cleaned and each
    // page's lines frozen into its scene (lib/books/state.ts).
    const art = value.coverScene ? applyPlans(bindFixed(withEveryGrandkid(value as StoryPagesResult, ctx), ctx), value.pages, planNames(ctx, outline.characters, value.set)) : null;
    const pages = (art?.pages ?? value.pages) as Array<{ pageNumber: number; scene?: unknown; layout?: string; textZone?: string }>;
    // Every provider's plans get the layouts this book can print (the vignette looks use one layout).
    const planned = new Map(settleLayouts(art ? keepPainted(art.pages, painted) : pages, book.style).map((p) => [p.pageNumber, p]));
    return db.$transaction(async (tx) => {
      // The book (or its child) was deleted while the words were written: nothing to save, but the words are still charged.
      if (!(await tx.book.findUnique({ where: { id: book.id }, select: { id: true } }))) return false;
      // Safe to re-run: replace any pages from an earlier partial attempt.
      await tx.page.deleteMany({ where: { bookId: book.id } });
      const rows: Prisma.PageCreateManyInput[] = [
        { bookId: book.id, index: 0, kind: "belongsTo", layout: "belongsTo", text: childName, textZone: "bottom" },
        { bookId: book.id, index: 1, kind: "dedication", layout: "dedication", text: dedication, textZone: "bottom" },
        { bookId: book.id, index: 2, kind: "title", layout: "title", text: book.title ?? outline.title, textZone: "top" },
        ...value.pages.map((p, i) => {
          const plan = planned.get(p.pageNumber);
          return {
            bookId: book.id,
            index: 3 + i,
            kind: "story",
            storyNumber: p.pageNumber,
            text: p.text,
            // No picture plan yet in review mode: made after approval.
            scene: plan?.scene ? (plan.scene as Prisma.InputJsonValue) : undefined,
            layout: plan?.layout ?? "fullBleed",
            textZone: plan?.textZone ?? "bottom",
            imageStatus: "pending",
            ...paintedPage(painted, p.pageNumber),
          };
        }),
        { bookId: book.id, index: 3 + value.pages.length, kind: "theEnd", layout: "theEnd", text: "The End", textZone: "bottom" },
      ];
      await tx.page.createMany({ data: rows });
      const cur = ((await tx.book.findUnique({ where: { id: book.id }, select: { outline: true } }))?.outline ?? {}) as Record<string, unknown>;
      const next: Record<string, unknown> = { ...cur, editorNotes: value.editorNotes, wordsNote: value.wordsNote ?? null, draft: null, drafting: null };
      if (art) {
        // The illustrator reads the summary before every page.
        // artText: the words the picture plans were made for, so later edits know to refresh them.
        // set: the book's land, places, props and continuity plan; setPlate and references: the drawings every page
        // copies, made before the pages (lib/books/set.ts, lib/books/references.ts).
        // bookCheckKey: these plans get one look at the whole book once their pictures are drawn (lib/jobs/handlers/bookCheck.ts).
        Object.assign(next, { coverScene: painted?.cover ? painted.opening.coverScene : art.coverScene, storySummary: value.storySummary, artText: Object.fromEntries(value.pages.map((p) => [p.pageNumber, p.text])), set: art.set, setPlate: null, references: null, bookCheckKey: newBookCheckKey(), bookCheck: null });
      }
      if (painted?.cover) Object.assign(next, { coverFit: "below-title", coverVersion: book.version, coverCheck: coverCheckOf(painted.opening) });
      await tx.book.update({ where: { id: book.id }, data: { dedication, backBlurb: value.backCoverBlurb, ...(painted?.cover ? { coverImageKey: painted.cover } : {}), outline: next as Prisma.InputJsonValue } });
      if (review && !wait) {
        await enqueue("book.artdirect", {}, { userId: book.userId, bookId: book.id }, tx);
      } else if (review) {
        // Stop here: the parent (an admin, for a sample book) reads and can edit the words before any picture is paid for.
        await tx.book.update({ where: { id: book.id }, data: { status: "story_review" } });
      } else {
        await queuePictures(painted?.cover ? { ...book, coverImageKey: painted.cover } : book, tx);
      }
      return true;
    });
  });
  if (!saved) return { usage, result: { gone: true } };
  // Never the words themselves in the log: a real child is in them.
  const left = value.wordsNote?.length ?? 0;
  if (left) log.warn("A story was finished with something an admin should look at", { bookId: book.id, left });
  if (wait) await notifyStoryReady(book.id);
  return { usage, result: { pages: value.pages.length, ...(left ? { left } : {}) } };
}
