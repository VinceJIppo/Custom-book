import { accountProblem, spendProblem } from "../spending";
import { LOCK_BUSY, withMoneyLock } from "../spending/lock";
import { moderate } from "../safety/moderate";
import { failedCallMessage, recordFailedInlineSpend, recordInlineSpend } from "../spending/spend";
import { addCost } from "../providers/types";
import { ceilingFor, storyTryUsd, withCostCeiling } from "../cost/ceiling";
import { INPUT_TOKENS, MAX_TOKENS } from "../providers/anthropic/limits";
import type { Book, Prisma } from "@prisma/client";
import { db } from "../db";
import { changesProblem, countChanges, isBookPaid, unpaidProblem } from "./paid";
import { enqueue } from "../jobs/queue";
import { getStoryProvider } from "../providers/registry";
import { checkFieldsForProtectedNames } from "../safety/protectedNames";
import { OutlineSchema, STORY_LAYOUTS, TEXT_ZONES, type StoryLayout, type TextZone } from "../schemas/story";
import type { PageSurroundings } from "../providers/story/types";
import { VIGNETTE_STYLES } from "../schemas/theme";
import { storyContextFor } from "./context";
import { getConfig } from "../config";
import { dailyUsage } from "../cost/usage";
import { isHouseAccount } from "../samples/account";
import { BUSY_MESSAGE, oneAtATime } from "../cost/inlineGuard";
import { jobEstimate } from "../spending/hold";
import { whileVisitorWaits } from "../visitorWait";

/**
 * Single-page editing. Every change that alters a page first saves the current
 * state as a PageVersion, so any page can be restored. Nothing here touches
 * other pages or regenerates the book.
 */

export type EditResult = { ok: true } | { ok: false; message: string };

async function ownedPage(userId: string, pageId: string) {
  return db.page.findFirst({ where: { id: pageId, book: { userId } }, include: { book: { include: { user: { select: { email: true } } } } } });
}

/** Saves the page's current state as a version and bumps its version number. Returns the new version. */
export async function snapshotPage(pageId: string, note?: string, tx: Prisma.TransactionClient = db): Promise<number> {
  const page = await tx.page.findUniqueOrThrow({ where: { id: pageId } });
  await tx.pageVersion.create({
    data: {
      pageId,
      version: page.version,
      text: page.text,
      scene: page.scene ?? undefined,
      layout: page.layout,
      textZone: page.textZone,
      imageKey: page.imageKey,
      workingImageKey: page.workingImageKey,
      note: note?.slice(0, 300),
    },
  });
  const next = page.version + 1;
  await tx.page.update({ where: { id: pageId }, data: { version: next } });
  return next;
}

export async function checkNote(note: string, userId?: string, allow?: string[]): Promise<string | null> {
  const hit = checkFieldsForProtectedNames({ note }, { allow });
  if (hit) return hit.match.message;
  const mod = await moderate(note, userId ? { userId } : undefined);
  return mod.ok ? null : (mod.message ?? "Please rephrase that note.");
}

/**
 * Null when the account may start work estimated at `usd`, else why not. Work on a book passes its
 * `bookId`: the book has to be bought first (lib/books/paid.ts), and once it is, its order pays for the
 * work, so the free drawings and the free accounts' budget don't come into it.
 */
export async function underBudget(userId: string, usd: number, bookId?: string): Promise<string | null> {
  if (bookId) {
    const owner = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
    const unpaid = owner && (await unpaidProblem(owner.email, bookId));
    if (unpaid) return unpaid;
  }
  const paid = !!bookId && (await isBookPaid(bookId));
  const money = paid ? null : await spendProblem(userId, usd);
  // Work on a bought book is never refused for its own size alone, or no day would ever be the right one: work that
  // needs more than the whole daily limit can start on a day with nothing else. The caller still sets all of it aside.
  const cap = getConfig().DAILY_COST_CAP_USD;
  return money ?? underDailyCap(userId, paid && cap > 0 ? Math.min(usd, cap) : usd);
}

/** The checks every account's paid work gets, whoever pays for it: the account isn't blocked, and its own daily limit. */
export async function underDailyCap(userId: string, usd: number): Promise<string | null> {
  const account = await accountProblem(userId);
  if (account) return account;
  // Admins and the sample books are charged but never blocked.
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (user && isHouseAccount(user.email)) return null;
  const cap = getConfig().DAILY_COST_CAP_USD;
  const today = await dailyUsage(userId);
  return today.costUsd + usd > cap ? `That's more than we can make for one family in a day. Please try again tomorrow.` : null;
}

export async function updatePageText(userId: string, pageId: string, text: string): Promise<EditResult> {
  const page = await ownedPage(userId, pageId);
  if (!page) return { ok: false, message: "Page not found." };
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return { ok: false, message: "The page needs some text." };
  if (clean.length > 900) return { ok: false, message: "That's a lot of words for one page. Keep it under 900 characters." };
  const problem = await checkNote(clean, userId);
  if (problem) return { ok: false, message: problem };
  await db.$transaction(async (tx) => {
    await snapshotPage(page.id, "Text edited", tx);
    await tx.page.update({ where: { id: page.id }, data: { text: clean } });
  });
  return { ok: true };
}

/** The story pages on either side and the book's character guide, so a one-page edit still fits the book. */
async function pageSurroundings(page: { bookId: string; storyNumber: number | null; book: Pick<Book, "outline"> }): Promise<PageSurroundings> {
  const plan = OutlineSchema.safeParse(page.book.outline);
  const characters = plan.success ? plan.data.characters.map((c) => ({ name: c.name, species: c.species })) : [];
  const n = page.storyNumber;
  if (n == null) return { characters };
  const near = await db.page.findMany({ where: { bookId: page.bookId, kind: "story", storyNumber: { in: [n - 1, n + 1] } }, select: { storyNumber: true, text: true } });
  return { before: near.find((p) => p.storyNumber === n - 1)?.text ?? null, after: near.find((p) => p.storyNumber === n + 1)?.text ?? null, characters };
}

/** A high-side figure for rewriting one page (the money checks and its cost ceiling). */
const REWRITE_USD = 0.05;

/** Ask the story model to rewrite one page's text. Runs inline: it takes a few seconds. */
export async function reviseTextWithAI(userId: string, pageId: string, instruction: string): Promise<EditResult & { text?: string }> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as EditResult & { text?: string }, () => reviseTextWithAILocked(userId, pageId, instruction));
}

async function reviseTextWithAILocked(userId: string, pageId: string, instruction: string): Promise<EditResult & { text?: string }> {
  const page = await ownedPage(userId, pageId);
  if (!page || page.kind !== "story") return { ok: false, message: "Page not found." };
  const note = instruction.trim().slice(0, 300);
  if (!note) return { ok: false, message: "Tell us what to change." };
  // The free checks first, then the (paid) word check.
  const budget = await underBudget(userId, REWRITE_USD, page.bookId);
  if (budget) return { ok: false, message: budget };
  const problem = await checkNote(note, userId);
  if (problem) return { ok: false, message: problem };
  const ctx = storyContextFor(page.book);
  const around = await pageSurroundings(page);
  const spend = { bookId: page.bookId, pageId: page.id, payload: { pageId: page.id, note } };
  let res;
  try {
    // At most COST_CEILING_FACTOR times a rewrite's usual cost, and room for one full try more, before a new try (lib/cost/ceiling.ts).
    // The parent waits for it: the shorter time limits (lib/visitorWait.ts).
    res = await whileVisitorWaits(() =>
      oneAtATime(userId, () =>
        withCostCeiling("page.revise", ceilingFor(REWRITE_USD, storyTryUsd(MAX_TOKENS.revise, INPUT_TOKENS.revise)), () => getStoryProvider().reviseText({ text: page.text, scene: (page.scene as never) ?? null }, note, ctx, around)),
      ),
    );
  } catch (err) {
    // A failed rewrite is charged for what it cost (it doesn't use up a rewrite) and the page stays as it was.
    await recordFailedInlineSpend(userId, "page.revise", err, spend);
    return { ok: false, message: failedCallMessage(err, "We couldn't rewrite this page just now. Try saying it differently.") };
  }
  if (!res) return { ok: false, message: BUSY_MESSAGE };
  try {
    await db.$transaction(async (tx) => {
      await snapshotPage(page.id, `Text revised: ${note}`, tx);
      await tx.page.update({ where: { id: page.id }, data: { text: res.value.text } });
      // Record the spend against the book like any other generation, and log the cost.
      await recordInlineSpend(userId, "page.revise", res.usage, spend, tx);
    });
  } catch (err) {
    // The save failed after the paid rewrite (the page may have been deleted meanwhile): still charged.
    await recordFailedInlineSpend(userId, "page.revise", addCost(err, res.usage), spend);
    return { ok: false, message: "We couldn't save the new words just now. Please try again." };
  }
  return { ok: true, text: res.value.text };
}

/**
 * Regenerate one illustration. mode "redraw" draws the scene again (optionally
 * with a note); mode "edit" changes the current picture per the note.
 */
export async function requestNewArt(userId: string, pageId: string, mode: "redraw" | "edit", note?: string): Promise<EditResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as EditResult, () => requestNewArtLocked(userId, pageId, mode, note));
}

async function requestNewArtLocked(userId: string, pageId: string, mode: "redraw" | "edit", note?: string): Promise<EditResult> {
  const page = await ownedPage(userId, pageId);
  if (!page || page.kind !== "story") return { ok: false, message: "Only story pages have pictures to redraw." };
  if (page.book.status === "generating") return { ok: false, message: "You can redraw pictures once the book is finished." };
  const clean = note?.trim().slice(0, 300) || undefined;
  if (mode === "edit" && !clean) return { ok: false, message: "Tell us what to change in the picture." };
  if (mode === "edit" && !page.imageKey) return { ok: false, message: "This page has no picture yet. Use Redraw instead." };
  const active = await db.generationJob.count({ where: { pageId, status: { in: ["queued", "running"] } } });
  if (active) return { ok: false, message: "This page is already being redrawn." };
  // Room for a second try, each with its check.
  const price = jobEstimate(mode === "edit" ? "page.edit" : "page.illustrate") * 2;
  // A page that never got its picture isn't being changed: drawing it is part of making the book.
  const counted = !!page.imageKey;
  const budget = (await underBudget(userId, price, page.bookId)) ?? (counted ? await changesProblem(page.book.user.email, page.bookId, "picture") : null);
  if (budget) return { ok: false, message: budget };
  // The (paid) word check after the free ones.
  if (clean) {
    const problem = await checkNote(clean, userId);
    if (problem) return { ok: false, message: problem };
  }

  await db.$transaction(async (tx) => {
    await tx.page.update({ where: { id: page.id }, data: { imageStatus: "pending" } });
    if (counted) await countChanges(tx, page.bookId, "picture");
    // An earlier try that failed is replaced by this one, so "Try again" never draws both.
    await tx.generationJob.updateMany({ where: { pageId: page.id, type: { in: ["page.illustrate", "page.edit"] }, status: "failed" }, data: { status: "cancelled" } });
    if (mode === "edit") await enqueue("page.edit", { pageId: page.id, note: clean, counted }, { userId, bookId: page.bookId, pageId: page.id }, tx);
    else await enqueue("page.illustrate", { pageId: page.id, note: clean, redraw: true, counted }, { userId, bookId: page.bookId, pageId: page.id }, tx);
  });
  return { ok: true };
}

/** Draw the cover again (optionally with a note). The old cover stays until the new one is ready. */
export async function requestNewCover(userId: string, bookId: string, note?: string): Promise<EditResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as EditResult, () => requestNewCoverLocked(userId, bookId, note));
}

async function requestNewCoverLocked(userId: string, bookId: string, note?: string): Promise<EditResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, include: { user: { select: { email: true } } } });
  if (!book) return { ok: false, message: "Book not found." };
  if (book.status !== "ready") return { ok: false, message: "The cover can be redrawn once the book is finished." };
  const clean = note?.trim().slice(0, 300) || undefined;
  const active = await db.generationJob.count({ where: { bookId, type: "book.cover", status: { in: ["queued", "running"] } } });
  if (active) return { ok: false, message: "The cover is already being redrawn." };
  const price = jobEstimate("book.cover");
  const counted = !!book.coverImageKey;
  const budget = (await underBudget(userId, price, book.id)) ?? (counted ? await changesProblem(book.user.email, book.id, "picture") : null);
  if (budget) return { ok: false, message: budget };
  // The (paid) word check after the free ones, so a redraw that would be refused never pays for one.
  if (clean) {
    const problem = await checkNote(clean, userId);
    if (problem) return { ok: false, message: problem };
  }
  await db.$transaction(async (tx) => {
    // "generating" shows progress; the cover job sets the book back to ready when it's done.
    // The cover it starts from is kept, so a page done meanwhile doesn't finish the book without the new one (lib/jobs/handlers/finalize.ts).
    const now = await tx.book.findUniqueOrThrow({ where: { id: book.id }, select: { outline: true, coverImageKey: true } });
    await tx.book.update({ where: { id: book.id }, data: { status: "generating", ...(now.outline ? { outline: { ...(now.outline as object), coverRedraw: { oldCover: now.coverImageKey } } as Prisma.InputJsonValue } : {}) } });
    if (counted) await countChanges(tx, book.id, "picture");
    await tx.generationJob.updateMany({ where: { bookId: book.id, type: "book.cover", status: "failed" }, data: { status: "cancelled" } });
    await enqueue("book.cover", { note: clean, redraw: true, counted }, { userId, bookId: book.id }, tx);
  });
  return { ok: true };
}

export async function changeLayout(userId: string, pageId: string, layout: string, textZone: string): Promise<EditResult> {
  const page = await ownedPage(userId, pageId);
  if (!page || page.kind !== "story") return { ok: false, message: "Only story pages can change layout." };
  if (!(STORY_LAYOUTS as readonly string[]).includes(layout)) return { ok: false, message: "Unknown layout." };
  if (!(TEXT_ZONES as readonly string[]).includes(textZone)) return { ok: false, message: "Unknown text position." };
  // The vignette looks print one picture under the words on every page; a spread would put its subject on the fold.
  if (layout === "spread" && VIGNETTE_STYLES.has(page.book.style)) return { ok: false, message: "This look shows one picture per page." };
  const zone: TextZone = layout === "imageTop" || layout === "textSpot" ? "bottom" : (textZone as TextZone);
  await db.$transaction(async (tx) => {
    await snapshotPage(page.id, `Layout: ${layout}`, tx);
    await tx.page.update({ where: { id: page.id }, data: { layout: layout as StoryLayout, textZone: zone } });
  });
  return { ok: true };
}

/** Move a story page one place earlier or later among the story pages. */
export async function movePage(userId: string, pageId: string, direction: "up" | "down"): Promise<EditResult> {
  const page = await ownedPage(userId, pageId);
  if (!page || page.kind !== "story") return { ok: false, message: "Only story pages can be reordered." };
  const story = await db.page.findMany({ where: { bookId: page.bookId, kind: "story" }, orderBy: { index: "asc" } });
  const i = story.findIndex((p) => p.id === page.id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= story.length) return { ok: false, message: "That page can't move further." };
  const other = story[j];
  await db.$transaction([
    db.page.update({ where: { id: page.id }, data: { index: other.index, storyNumber: other.storyNumber, firstNumber: page.firstNumber ?? page.storyNumber } }),
    db.page.update({ where: { id: other.id }, data: { index: page.index, storyNumber: page.storyNumber, firstNumber: other.firstNumber ?? other.storyNumber } }),
  ]);
  return { ok: true };
}

export async function listVersions(userId: string, pageId: string) {
  const page = await ownedPage(userId, pageId);
  if (!page) return [];
  return db.pageVersion.findMany({ where: { pageId }, orderBy: { version: "desc" }, take: 20 });
}

export async function restoreVersion(userId: string, pageId: string, versionId: string): Promise<EditResult> {
  const page = await ownedPage(userId, pageId);
  if (!page) return { ok: false, message: "Page not found." };
  const v = await db.pageVersion.findFirst({ where: { id: versionId, pageId } });
  if (!v) return { ok: false, message: "Version not found." };
  const drawing = await db.generationJob.count({ where: { pageId, type: { in: ["page.illustrate", "page.edit"] }, status: { in: ["queued", "running"] } } });
  if (drawing) return { ok: false, message: "This page's picture is being drawn. Restore it once it's done." };
  await db.$transaction(async (tx) => {
    await snapshotPage(page.id, `Restored version ${v.version}`, tx);
    // Words from before the page was painted: the picture stays, with the layout that was planned for it.
    if (page.imageKey && !v.imageKey) {
      await tx.page.update({ where: { id: page.id }, data: { text: v.text } });
      return;
    }
    await tx.page.update({
      where: { id: page.id },
      data: {
        text: v.text,
        scene: v.scene ?? undefined,
        layout: v.layout,
        textZone: v.textZone,
        imageKey: v.imageKey,
        workingImageKey: v.workingImageKey,
        imageStatus: v.imageKey ? "ready" : page.imageStatus,
        // What the check said was about the other picture.
        ...(v.imageKey === page.imageKey ? {} : { qaScore: null, qaIssues: [] }),
      },
    });
  });
  return { ok: true };
}

/** Accept a flagged picture as-is (the parent decides the likeness is fine). */
export async function acceptFlagged(userId: string, pageId: string): Promise<EditResult> {
  const page = await ownedPage(userId, pageId);
  if (!page || page.imageStatus !== "flagged") return { ok: false, message: "Nothing to accept." };
  await db.page.update({ where: { id: page.id }, data: { imageStatus: "ready" } });
  return { ok: true };
}
