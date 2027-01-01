/**
 * The whole-book check (book.check): one vision call over every story page in reading order, after
 * the last picture and the cover, for breaks between pages that each page's own check can't see
 * (someone on the wrong side of a landmark, a carrier that comes and goes, a ride that turns back).
 * In "redraw" mode (BOOK_CHECK) a few pages get one continuity redraw each; a redraw that is not
 * better keeps the old picture, flagged. Other breaks are flagged for the parent. Then the book is
 * ready. It runs once per set of plans (Book.outline.bookCheckKey) and never on old books.
 */
import type { GenerationJob, Prisma } from "@prisma/client";
import sharp from "sharp";
import { db } from "../../db";
import { getConfig } from "../../config";
import { getVisionProvider } from "../../providers/registry";
import { afterPaid, PermanentProviderError, type ImageData } from "../../providers/types";
import { BREAK_KINDS, type BookBreak, type BookCheckPage } from "../../providers/vision/types";
import { storyContextFor } from "../../books/context";
import { guideLines } from "../../books/appearance";
import { referencesOf } from "../../books/references";
import { plateOf, setOf, worldOf } from "../../books/set";
import { freshScene, spotOrderText } from "../../books/state";
import { errorMessage, log } from "../../log";
import { enqueue } from "../queue";
import type { JobOutcome } from "../types";
import { loadImage } from "./characters";
import { bookGuide } from "./illustrate";
import { bookCheckKeyOf, maybeFinalizeBook, recordBookCheck } from "./finalize";
import { heroCallName } from "../../books/familyNames";
import { pagesFromPreview } from "../../books/preview";

/** Which pages get one continuity redraw, which are flagged, and what each is told. */
export interface FixPlan {
  redraw: Array<{ page: number; fix: string; notes: string[] }>;
  flag: Array<{ page: number; notes: string[] }>;
}

/** A break as the parent reads it on the page ("Continuity: Oliver: on the ground; should be: in the carrier on Dad's back"). */
export const continuityNote = (b: Pick<BookBreak, "subject" | "seen" | "expected">) => `Continuity: ${b.subject}: ${b.seen}; should be: ${b.expected}`;

/** A fix cut to at most `max` characters, at a word where it can be. */
function clip(s: string, max: number) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 3);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/**
 * Plain code: which pages the breaks redraw and which they flag.
 * - Only breaks on pages 1..n that the checker is sure of (0.7 when the plan says what is right, 0.8 for drift).
 * - At most max(2, ceil(n/4)) redraws in "redraw" mode, none in "flag" mode.
 * - A break that runs through more pages than that (one subject and kind) is systematic: it usually comes
 *   from the sheet or the guide, so redraws would repeat it, and fixing some pages would leave a mix. All
 *   its pages are flagged and none is redrawn.
 * - A page in `keep` (one the parent chose the book for) is only ever flagged, and takes no redraw from the others.
 * - The rest are ranked by their worst kind (where first, sky last), then by how sure: the first pages
 *   with no systematic break are redrawn, the others flagged.
 */
export function pagesToFix(breaks: BookBreak[], n: number, mode: "flag" | "redraw", keep: ReadonlySet<number> = new Set()): FixPlan {
  const kept = breaks.filter((b) => Number.isInteger(b.page) && b.page >= 1 && b.page <= n && b.sure >= (b.basis === "plan" ? 0.7 : 0.8));
  const budget = mode === "redraw" ? Math.max(2, Math.ceil(n / 4)) : 0;
  const groupOf = (b: BookBreak) => `${b.subject.toLowerCase().trim()}|${b.kind}`;
  const groups = new Map<string, Set<number>>();
  for (const b of kept) groups.set(groupOf(b), (groups.get(groupOf(b)) ?? new Set()).add(b.page));
  const systematic = new Set([...groups.entries()].filter(([, pages]) => pages.size > budget).map(([k]) => k));
  const rank = (b: BookBreak) => BREAK_KINDS.indexOf(b.kind);
  const byPage = new Map<number, BookBreak[]>();
  for (const b of kept) byPage.set(b.page, [...(byPage.get(b.page) ?? []), b]);
  const pages = [...byPage.entries()].map(([page, bs]) => {
    const best = [...bs].sort((x, y) => rank(x) - rank(y) || y.sure - x.sure)[0];
    return { page, bs, best, systematic: bs.some((b) => systematic.has(groupOf(b))) };
  });
  pages.sort((x, y) => rank(x.best) - rank(y.best) || y.best.sure - x.best.sure || x.page - y.page);
  const out: FixPlan = { redraw: [], flag: [] };
  for (const pg of pages) {
    const notes = [...new Set(pg.bs.map(continuityNote))];
    if (!pg.systematic && !keep.has(pg.page) && out.redraw.length < budget) {
      const fixes = [...new Set(pg.bs.filter((b) => !systematic.has(groupOf(b))).map((b) => b.fix.trim()).filter(Boolean))];
      out.redraw.push({ page: pg.page, fix: clip(fixes.join(" "), 500), notes });
    } else {
      out.flag.push({ page: pg.page, notes });
    }
  }
  return out;
}

/** A stored picture made small for the check (JPEG), or null when it is missing. Any other storage error fails the try. */
async function smallImage(key: string, px: number): Promise<ImageData | null> {
  let image: ImageData;
  try {
    image = await loadImage(key);
  } catch (err) {
    if (err instanceof PermanentProviderError) return null;
    throw err;
  }
  const { data, info } = await sharp(image.data).resize({ width: px, height: px, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  return { data, mimeType: "image/jpeg", width: info.width, height: info.height };
}

const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const issuesOf = (raw: unknown) => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);

/** The check didn't run, or found nothing to check: it is recorded, and the book finishes. */
async function skip(bookId: string, key: string, why: string): Promise<JobOutcome> {
  await recordBookCheck(bookId, key, { key, skipped: why });
  await maybeFinalizeBook(bookId);
  return { result: { skipped: why } };
}

export async function bookCheckHandler(job: GenerationJob): Promise<JobOutcome> {
  const key = String((job.payload as { key?: unknown } | null)?.key ?? "");
  const book = job.bookId
    ? await db.book.findUnique({ where: { id: job.bookId }, include: { pages: { where: { kind: "story" }, orderBy: { index: "asc" } } } })
    : null;
  // Nothing has been paid for yet.
  if (!book) throw new PermanentProviderError("Book no longer exists");
  const recorded = (book.outline as { bookCheck?: unknown } | null)?.bookCheck;
  // New plans since it was queued, a result already saved, or a book no longer being made: nothing to do.
  // A book still being made is finished here (or its new plans' check is queued): "Try again" on a check
  // that gave up re-runs this job, and the book must not wait for anything else.
  if (book.status !== "generating" || !key || bookCheckKeyOf(book.outline) !== key || recorded) {
    if (book.status === "generating") await maybeFinalizeBook(book.id);
    return { result: { skipped: "nothing to check" } };
  }
  const mode = getConfig().BOOK_CHECK;
  const vision = getVisionProvider();
  if (mode === "off" || !getConfig().CONSISTENCY_QA || !vision.checkBook) return skip(book.id, key, "switched off after it was queued");

  const ctx = storyContextFor(book);
  const set = setOf(book);
  const pages: BookCheckPage[] = [];
  for (const p of book.pages) {
    const imageKey = p.workingImageKey ?? p.imageKey;
    if (!imageKey || p.storyNumber == null) continue;
    const image = await smallImage(imageKey, 640);
    if (!image) continue;
    let scene: ReturnType<typeof freshScene> | null;
    try {
      scene = freshScene(p, book);
    } catch {
      scene = null;
    }
    const placeId = scene?.place ?? "";
    const place = placeId ? set?.places.find((pl) => pl.id === placeId) : undefined;
    const plan = scene?.plan?.lines.length ? [...scene.plan.lines, ...scene.plan.away.map((a) => `${capFirst(a)} is not in this picture.`)] : [];
    pages.push({
      page: p.storyNumber,
      image,
      text: p.text,
      place: place?.name ?? "",
      spotOrder: place ? spotOrderText({ name: place.name, spots: place.spots.map((s) => s.at) }) : "",
      plan,
      flagged: p.imageStatus === "flagged" ? issuesOf(p.qaIssues) : [],
    });
  }
  if (pages.length < 2) return skip(book.id, key, "fewer than two pictures to compare");
  // The pictures of its places the pages were drawn to match (only the main one, in books made before the others).
  const plate = plateOf(book);
  const drawn = referencesOf(book).places;
  const plates = drawn.length ? drawn : plate && "key" in plate ? [{ id: plate.placeId, key: plate.key }] : [];
  const setPictures = (await Promise.all(plates.map(async (p) => ({ image: await smallImage(p.key, 512), placeName: set?.places.find((pl) => pl.id === p.id)?.name ?? "the story's main place" })))).flatMap((p) => (p.image ? [{ ...p, image: p.image }] : []));
  const childName = heroCallName(ctx.child);
  // The runner holds this under the job's cost ceiling (lib/spending/hold.ts jobCeilingUsd).
  const res = await vision.checkBook({
    childName,
    // A journey goes far from home: the land (and the set picture) describe home only.
    world: ctx.theme.journey
      ? `${worldOf(book, ctx)} (this is the land at home only: the story travels far away, and pages in faraway places look as their own words describe, which is never drift)`
      : worldOf(book, ctx),
    characters: guideLines(bookGuide(book)),
    setPictures,
    pages,
  });

  // From here a failure still carries the check's cost, so it is charged.
  return afterPaid(res.usage, async () => {
    const n = book.pages.filter((p) => p.storyNumber != null).length;
    const moved = book.pages.flatMap((p) => (p.storyNumber != null && p.firstNumber != null && p.firstNumber !== p.storyNumber ? [[p.storyNumber, p.firstNumber]] : []));
    const outcome = await db.$transaction(async (tx) => {
      const fresh = await tx.book.findUnique({ where: { id: book.id }, select: { status: true, outline: true } });
      const outline = (fresh?.outline ?? null) as { bookCheck?: unknown } | null;
      // The book changed while it was checked (new plans, deleted, stopped): the check is still charged.
      if (!fresh || fresh.status !== "generating" || bookCheckKeyOf(outline) !== key || outline?.bookCheck) return null;
      const story = await tx.page.findMany({ where: { bookId: book.id, kind: "story" }, select: { id: true, storyNumber: true, qaIssues: true, imageKey: true } });
      const busy = new Set(
        (await tx.generationJob.findMany({ where: { bookId: book.id, type: { in: ["page.illustrate", "page.edit"] }, status: { in: ["queued", "running"] } }, select: { pageId: true } })).map((j) => j.pageId),
      );
      // The pictures the parent chose the book for: a break there is pointed out, never painted over.
      const plan = pagesToFix(res.value.breaks, n, mode, await pagesFromPreview(book.id, story, tx));
      const redrawn: number[] = [];
      const flagged: number[] = [];
      const withNotes = (raw: unknown, notes: string[]) => [...new Set([...issuesOf(raw), ...notes])] as unknown as Prisma.InputJsonValue;
      const flag = async (page: (typeof story)[number], notes: string[]) => {
        await tx.page.update({ where: { id: page.id }, data: { qaIssues: withNotes(page.qaIssues, notes), imageStatus: "flagged" } });
        flagged.push(page.storyNumber!);
      };
      for (const r of plan.redraw) {
        const page = story.find((p) => p.storyNumber === r.page);
        if (!page) continue;
        // A page with a picture job already waiting or running is flagged instead of redrawn twice.
        if (busy.has(page.id) || !page.imageKey) {
          await flag(page, r.notes);
          continue;
        }
        // The note is on the page before the redraw starts, so a redraw that fails or gives up still explains the flag.
        await tx.page.update({ where: { id: page.id }, data: { qaIssues: withNotes(page.qaIssues, r.notes), imageStatus: "pending" } });
        await enqueue("page.illustrate", { pageId: page.id, fix: r.fix, redraw: true }, { userId: book.userId, bookId: book.id, pageId: page.id }, tx);
        redrawn.push(r.page);
      }
      for (const f of plan.flag) {
        const page = story.find((p) => p.storyNumber === f.page);
        if (page) await flag(page, f.notes);
      }
      await tx.book.update({
        where: { id: book.id },
        data: {
          outline: {
            ...(fresh.outline as object),
            // moved: the numbers here are the ones the pages have now. A page moved before has another in the story's own plan.
            bookCheck: { key, at: new Date().toISOString(), mode, breaks: res.value.breaks, planGaps: res.value.planGaps, redrawn, flagged, ...(moved.length ? { moved: Object.fromEntries(moved) } : {}) },
          } as unknown as Prisma.InputJsonValue,
        },
      });
      return { redrawn, flagged };
    });
    if (!outcome) return { usage: res.usage, result: { skipped: "the book changed while it was checked" } };
    // What the plans didn't cover, so new kinds of break can be added to the art director's rules.
    if (res.value.planGaps.length) log.info("Book check: things the plans don't cover", { bookId: book.id, planGaps: res.value.planGaps });
    // With no redraws the book is ready now; otherwise the last continuity redraw finishes it.
    if (!outcome.redrawn.length) await maybeFinalizeBook(book.id);
    return { usage: res.usage, result: { breaks: res.value.breaks.length, ...outcome } };
  });
}

/**
 * The check gave up (the free budget was used up, the book was refunded, its tries ran out
 * or its worker died): recorded as failed, and the book finishes the same day without it.
 */
export async function bookCheckGaveUp(job: GenerationJob, err: unknown) {
  if (!job.bookId) return;
  const key = String((job.payload as { key?: unknown } | null)?.key ?? "");
  if (key) await recordBookCheck(job.bookId, key, { key, failed: true, reason: errorMessage(err).slice(0, 300) });
  await maybeFinalizeBook(job.bookId);
}
