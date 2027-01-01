import { approvalProblem, spendProblem } from "../spending";
import { LOCK_BUSY, SITE_BUSY, withMoneyLock, withSiteLock } from "../spending/lock";
import { freeBudgetProblem } from "../cost/siteBudget";
import { moderate } from "../safety/moderate";
import type { Book, Prisma } from "@prisma/client";
import { db } from "../db";
import { changesProblem, countChanges, givesChangeBack, mustPayFirst, UNPAID } from "./paid";
import { isApproved } from "../accounts/mode";
import { getConfig } from "../config";
import { enqueue, NOT_BOOK_JOBS, retryJob } from "../jobs/queue";
import { BookOptionsSchema, GRANDPARENT_STAR_READING_LEVEL, type BookOptions } from "../schemas/book";
import { DEFAULT_VOICE } from "../schemas/voices";
import { getThemeForUser } from "../themes";
import { childSnapshot, getChild } from "../children/service";
import { checkFieldsForProtectedNames } from "../safety/protectedNames";
import { activeProviderNames, imageProviderChoice } from "../providers/registry";
import { approvedSheetFor } from "../characters/service";
import { ART_STYLE_LABELS, maxCastFor } from "../schemas/theme";
import { CastMemberSnapshotSchema, canStarInGrandparentStory, canStarInPetStory, isGrandparent, notAGrandparent, notFourLegged, parseBabyLook, type CastMemberSnapshot } from "../schemas/child";
import { callThemFor, coStarCall, heroCallName } from "./familyNames";
import { estimateBookCost, pictureExtras } from "../cost/estimate";
import { dailyUsage } from "../cost/usage";
import { underBudget } from "./pages";
import { waitsToBeRead } from "./readFirst";
import { plateOf } from "./set";
import { newBookCheckKey } from "./state";
import { bookSpentSoFar, jobEstimate } from "../spending/hold";
import { startOfToday } from "../cost/siteBudget";
import { isPayer } from "../payments/payer";
import { isHouseAccount, isSamplesEmail } from "../samples/account";
import { recent, DAY } from "../rateLimit";
import type { RecordedUsage } from "../jobs/queue";

export type CreateBookResult =
  | { ok: true; bookId: string; /** Saved only: it is written once it is bought (lib/books/paid.ts). */ unpaid: boolean }
  | { ok: false; message: string; errors?: Record<string, string>; suggestedThemeIds?: string[] };

export function estimateFor(options: Pick<BookOptions, "length"> & Partial<Pick<BookOptions, "cast">>, { overnight = false }: { overnight?: boolean } = {}) {
  const p = activeProviderNames();
  return estimateBookCost({ storyPages: options.length, storyProvider: p.story, storyModel: p.storyModel, imageProvider: p.image, upscaler: p.upscaler, overnight, ...pictureExtras(options.cast?.length) });
}

export { dailyUsage };

/** Validate everything, check caps, freeze the inputs onto the book, and queue the outline job, or save the book to be bought first (lib/books/paid.ts). */
export async function createAndStartBook(userId: string, input: { childId: string; themeId: string; options: unknown }): Promise<CreateBookResult> {
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as CreateBookResult, () => createAndStartBookLocked(userId, input));
}

async function createAndStartBookLocked(userId: string, input: { childId: string; themeId: string; options: unknown }): Promise<CreateBookResult> {
  const parsed = BookOptionsSchema.safeParse(input.options);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const i of parsed.error.issues) errors[i.path.join(".")] ??= i.message;
    return { ok: false, message: "Please check the book options.", errors };
  }
  // New books always record their voice; the default is the rhyming, mischievous one.
  const options = { ...parsed.data, voice: parsed.data.voice ?? DEFAULT_VOICE };
  const [child, theme] = await Promise.all([getChild(userId, input.childId), getThemeForUser(input.themeId, userId)]);
  if (!child) return { ok: false, message: "Child profile not found." };
  // A book stars a child, the family's pet in a story made for pets, or a grandparent in a story made
  // for grandparents (both checked below with the story).
  // A newborn's book is written from how they look: a profile whose description can't be read is fixed first.
  if (child.newborn && !parseBabyLook(child.babyLook)) {
    return { ok: false, message: `Tell us how ${child.nickname || child.firstName} looks first: edit ${child.nickname || child.firstName}'s profile and pick their hair, eyes and skin tone.` };
  }
  if (!theme) return { ok: false, message: "That theme is not available." };
  // A grown-up stars only when they are a grandparent (in a story made for grandparents, below).
  if (child.kind === "grownup" && !canStarInGrandparentStory(child)) return { ok: false, message: notAGrandparent(child.nickname || child.firstName) };
  // Stories for newborns are written for a baby who is held, and every other story needs a child who
  // can walk and talk: each goes only with its own kind of hero (for admins too). A story that follows
  // the first year (newbornGrows) also takes a newborn, who grows over the book.
  const heroName = child.nickname || child.firstName;
  if (theme.config.forNewborns && !child.newborn) {
    return { ok: false, message: `That story is made for a newborn baby. Please pick another story for ${heroName}.` };
  }
  if (child.newborn && !theme.config.forNewborns && !theme.config.newbornGrows) {
    return { ok: false, message: `${heroName} is a newborn, so ${heroName}'s book needs a story made for newborns. Please pick one of those.` };
  }
  // A pet stars only in a story made for pets, and those always star a pet.
  if (theme.config.forPets && child.kind !== "pet") {
    return { ok: false, message: `That story is made for a pet to star in. Please pick another story for ${heroName}.` };
  }
  if (child.kind === "pet" && !theme.config.forPets) {
    return { ok: false, message: `${heroName} is a pet, so ${heroName}'s book needs a story made for pets. Please pick one of those.` };
  }
  // Those stories have the star walk on four paws, carry things in its mouth and dig.
  if (child.kind === "pet" && !canStarInPetStory(child.species)) return { ok: false, message: notFourLegged(heroName, child.species) };
  // A grown-up stars only in a story made for grandparents, and only when they are a grandparent;
  // those stories always star one.
  if (theme.config.forGrandparents && child.kind !== "grownup") {
    return { ok: false, message: `That story is made for grandparents to star in. Please pick another story for ${heroName}.` };
  }
  if (child.kind === "grownup" && !theme.config.forGrandparents) {
    return { ok: false, message: `${heroName} is a grown-up, so ${heroName}'s book needs a story made for grandparents. Please pick one of those.` };
  }
  // The story picked is one of this theme's own (none is fine: a brand-new story in its world). Without this
  // the writer never finds the story, and quietly writes a different one.
  if (options.starterId && !theme.config.starters?.some((s) => s.id === options.starterId)) {
    return { ok: false, message: "We can't find that story any more. Refresh the page and pick a story again." };
  }
  // Dreams go only to a story with pages for them, and never more than it has.
  const dreamPages = theme.config.starters?.find((s) => s.id === options.starterId)?.words?.dreams?.pages.length ?? 0;
  options.dreams = options.dreams?.length && dreamPages ? options.dreams.slice(0, dreamPages) : undefined;

  const character = await approvedSheetFor(child.id, options.style);
  if (!character && imageProviderChoice() !== "mock") {
    return {
      ok: false,
      message: `First create ${child.nickname || child.firstName}'s character in the ${ART_STYLE_LABELS[options.style]} style, so every page shows the same recognizable hero.`,
      errors: { style: "No approved character in this style yet" },
    };
  }

  // Other people in the story.
  const castInput = (options.cast ?? []).filter((c, i, all) => c.profileId !== child.id && all.findIndex((x) => x.profileId === c.profileId) === i);
  const castProfiles = castInput.length ? await db.childProfile.findMany({ where: { userId, id: { in: castInput.map((c) => c.profileId) } } }) : [];
  if (castProfiles.length !== castInput.length) return { ok: false, message: "One of the people you picked wasn't found. Refresh and try again." };
  // Most stories have room for 3 other people; a story made for a whole family says how many.
  const maxCast = maxCastFor(theme.config);
  if (castInput.length > maxCast) {
    return { ok: false, message: `This story has room for up to ${maxCast} other ${maxCast === 1 ? "person" : "people"}. Please pick fewer.`, errors: { cast: `Choose up to ${maxCast}` } };
  }
  if (theme.config.needsGrownUp && !castProfiles.some((p) => p.kind === "grownup")) {
    return { ok: false, message: `This story needs a grown-up from the family. Please add whoever looks after ${heroName}.`, errors: { cast: "Add a grown-up" } };
  }
  const cast: CastMemberSnapshot[] = [];
  const undrawn: Array<{ name: string; pet: boolean }> = [];
  for (const c of castInput) {
    const p = castProfiles.find((x) => x.id === c.profileId)!;
    const sheet = await approvedSheetFor(p.id, options.style);
    if (!sheet && !p.look && imageProviderChoice() !== "mock") {
      undrawn.push({ name: p.nickname || p.firstName, pet: p.kind === "pet" });
      continue;
    }
    const kind = p.kind === "grownup" || p.kind === "pet" ? p.kind : "child";
    cast.push(
      CastMemberSnapshotSchema.parse({
        id: p.id,
        kind,
        name: p.firstName,
        nickname: p.nickname ?? undefined,
        relationship: p.relationship ?? undefined,
        pronouns: p.pronouns,
        age: kind === "child" ? p.age : undefined,
        newborn: kind === "child" && p.newborn ? true : undefined,
        species: kind === "pet" ? (p.species ?? undefined) : undefined,
        about: p.about ?? undefined,
        look: p.look ?? undefined,
        hairLength: p.hairLength ?? undefined,
        part: c.part || undefined,
        characterSheetId: sheet?.sheet.id ?? null,
      }),
    );
  }
  if (undrawn.length) {
    const style = ART_STYLE_LABELS[options.style];
    const one = undrawn[0];
    const names = undrawn.map((u) => u.name);
    return {
      ok: false,
      // A whole family (a grandparent's book) hears every name at once; any other book names the first person, as always.
      message:
        undrawn.length > 1 && child.kind === "grownup"
          ? `To draw everyone the same way on every page, create a character in the ${style} style for ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}, or describe how each of them looks on their page.`
          : one.pet
            ? `To draw ${one.name} the same way on every page, add photos of ${one.name} and create their character in the ${style} style, or describe how ${one.name} looks on their page.`
            : `To draw ${one.name} the same way on every page, create their character in the ${style} style, or add a short description of how they look on their profile.`,
      errors: { cast: "Needs a character or a description" },
    };
  }
  // A grandparent's book: two people the words would call by the same name ("Nana" and "Nana", or two
  // grandkids called Ava) read as one on every page, so one of them needs another name first.
  if (child.kind === "grownup") {
    const called = [
      heroCallName({ ...child, nickname: child.nickname ?? undefined }),
      ...cast.map((m) => (m.kind === "grownup" ? (isGrandparent(m) ? coStarCall(m, cast) : (callThemFor(m, cast) ?? m.name)) : m.nickname || m.name)),
    ];
    const twice = called.find((n, i) => called.findIndex((o) => o.trim().toLowerCase() === n.trim().toLowerCase()) !== i);
    if (twice) {
      return { ok: false, message: `Two people in this book go by ${twice}. Give one of them a nickname on their page so every page can tell them apart.`, errors: { cast: "Two people share a name" } };
    }
  }
  if (options.spotlightId && options.spotlightId !== child.id && !cast.some((c) => c.id === options.spotlightId)) {
    return { ok: false, message: "The person the story centers on must be in the story.", errors: { spotlightId: "Pick someone in the story" } };
  }
  // A pet's own book is about the pet: the story never moves to someone else, and the typed pet and
  // best friend of a child's profile don't apply.
  // A grandparent's book is about the grandparents (the other grandparent in the cast stars with
  // them), and it is read aloud to grandkids of many ages, so it is always written for 6 to 8.
  if (child.kind === "pet" || child.kind === "grownup") {
    options.spotlightId = undefined;
    options.includePet = false;
    options.includeFriend = false;
  }
  if (child.kind === "grownup") options.readingLevel = GRANDPARENT_STAR_READING_LEVEL;
  // The child's typed pet ("Pet's name") is the same animal as a pet profile with that name in the
  // cast: it comes in once, as the cast pet (drawn from its own character).
  const sameName = (a: string | undefined, b: string) => !!a && a.trim().toLowerCase() === b.trim().toLowerCase();
  const petName = child.petName;
  if (options.includePet && petName && cast.some((c) => c.kind === "pet" && (sameName(c.name, petName) || sameName(c.nickname, petName)))) {
    options.includePet = false;
  }

  const hit = checkFieldsForProtectedNames({
    instructions: options.instructions,
    lesson: options.lesson,
    dedication: options.dedication,
    storyAbout: options.storyAbout,
    dreams: options.dreams,
    cast: cast.map((c) => c.part).filter((x): x is string => !!x),
  });
  if (hit) {
    return { ok: false, message: hit.match.message, errors: { [hit.field]: hit.match.message }, suggestedThemeIds: hit.match.suggestedThemeIds };
  }
  const cfg = getConfig();
  const owner0 = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, approval: true } });
  const estimate = estimateFor(options);
  const today = await dailyUsage(userId);
  if (today.books >= cfg.DAILY_BOOK_CAP && !isSamplesEmail(owner0.email)) {
    return { ok: false, message: `You've reached today's limit of ${cfg.DAILY_BOOK_CAP} books. Try again tomorrow.` };
  }
  // Bought before it's written (lib/books/paid.ts): it is only saved now, so nothing is set aside for it.
  const payFirst = mustPayFirst(owner0.email);
  if (payFirst) {
    if (!isApproved(owner0)) return { ok: false, message: approvalProblem(owner0.approval) };
  } else {
    const problem = await spendProblem(userId, estimate.totalUsd);
    if (problem) return { ok: false, message: problem };
    // Room for this book and for the pictures of today's other stories still waiting to be read.
    if (today.costUsd + (await reviewReserve(userId)) + estimate.totalUsd > cfg.DAILY_COST_CAP_USD && !isHouseAccount(owner0.email)) {
      return { ok: false, message: `This book would go over today's generation budget of $${cfg.DAILY_COST_CAP_USD.toFixed(2)}. Try again tomorrow.` };
    }
  }
  // The (paid) word check only after the free checks above.
  const freeText = [options.instructions, options.lesson, options.dedication, options.storyAbout, ...(options.dreams ?? []), ...cast.map((c) => c.part)].filter(Boolean).join(". ");
  if (freeText) {
    const mod = await moderate(freeText, { userId });
    if (!mod.ok) return { ok: false, message: mod.message ?? "Please rephrase." };
  }

  // The free accounts' budget, checked again together with the save that reserves this
  // book's money, so books started at the same moment by different accounts can't all fit.
  const owner = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
  return withSiteLock(async (): Promise<CreateBookResult> => {
  const busy = payFirst ? null : await freeBudgetProblem(owner, estimate.totalUsd);
  if (busy) return { ok: false, message: busy };
  const book = await db.$transaction(async (tx) => {
    const b = await tx.book.create({
      data: {
        userId,
        childId: child.id,
        themeId: theme.id,
        characterSheetId: character?.sheet.id ?? null,
        themeSnapshot: theme.config as unknown as Prisma.InputJsonValue,
        childSnapshot: childSnapshot(child) as unknown as Prisma.InputJsonValue,
        castSnapshot: cast as unknown as Prisma.InputJsonValue,
        style: options.style,
        trimSize: options.trimSize,
        options: options as unknown as Prisma.InputJsonValue,
        dedication: options.dedication ?? null,
        status: payFirst ? UNPAID : "generating",
        estimatedCostUsd: estimate.totalUsd,
      },
    });
    if (!payFirst) await enqueue("book.outline", {}, { userId, bookId: b.id }, tx);
    // Counts toward today's book limit even if the book is deleted later.
    await tx.rateEvent.create({ data: { kind: "book.start", key: userId } });
    return b;
  });
  return { ok: true, bookId: book.id, unpaid: payFirst };
  }, { busy: { ok: false, message: SITE_BUSY } });
}

export async function getBookForUser(userId: string, bookId: string) {
  return db.book.findFirst({ where: { id: bookId, userId }, include: { pages: { orderBy: { index: "asc" } }, child: true } });
}

/**
 * Null when the account may press "Try again" on this book now, else why not. Each try costs
 * money again: it needs the book to be bought and room in the daily budget, and accounts that haven't paid
 * get FREE_RETRIES_PER_BOOK_PER_DAY tries per book a day.
 */
export async function retryProblem(userId: string, bookId: string): Promise<string | null> {
  const failedJobs = await db.generationJob.findMany({ where: { bookId, userId, status: "failed", type: { notIn: NOT_BOOK_JOBS } }, select: { type: true, costUsd: true, usage: true, payload: true } });
  if (!failedJobs.length) return null;
  const budget = await underBudget(userId, failedJobs.reduce((s, j) => s + jobEstimate(j.type), 0), bookId);
  if (budget) return budget;
  // Changes given back when they failed count again.
  const changes = countedIn(failedJobs);
  const owner = changes ? await db.user.findUnique({ where: { id: userId }, select: { email: true } }) : null;
  const over = owner && (await changesProblem(owner.email, bookId, "picture", changes));
  if (over) return over;
  // Only rounds whose failed tries cost money count (pictures drawn, then rejected). A failure
  // that cost nothing (a provider outage, a timeout) can be tried again freely.
  const lastRoundCost = failedJobs.reduce((s, j) => s + Math.max(0, j.costUsd - ((j.usage as RecordedUsage | null)?.earlierCostUsd ?? 0)), 0);
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (lastRoundCost > 0 && user && !isHouseAccount(user.email) && !(await isPayer(userId))) {
    // A refused press isn't recorded, so it can't keep the limit closed.
    if ((await recent("book.retry", bookId, DAY)) >= getConfig().FREE_RETRIES_PER_BOOK_PER_DAY) {
      return "This book has been tried again several times in the last day. Please try again tomorrow, or tell us on the contact page and we'll take a look.";
    }
    await db.rateEvent.create({ data: { kind: "book.retry", key: bookId } });
  }
  return null;
}

/** The rest of the estimates of today's books whose stories wait to be read (their pictures come next). */
async function reviewReserve(userId: string): Promise<number> {
  const books = await db.book.findMany({ where: { userId, status: "story_review", createdAt: { gte: startOfToday() } }, select: { id: true, estimatedCostUsd: true } });
  let total = 0;
  for (const b of books) total += Math.max(0, (b.estimatedCostUsd ?? 0) - (await bookSpentSoFar(b.id)));
  return total;
}

/** "Try again" on a book: the checks and the re-queue together, one at a time per account. */
export async function retryBook(userId: string, bookId: string): Promise<{ ok: true; retried: number } | { ok: false; message: string }> {
  return withMoneyLock(userId, { ok: false as const, message: LOCK_BUSY }, async () => {
    const problem = await retryProblem(userId, bookId);
    if (problem) return { ok: false as const, message: problem };
    return { ok: true as const, retried: await retryFailedJobs(userId, bookId) };
  });
}

/** How many of these jobs count toward the picture changes that come with a book. */
const countedIn = (jobs: Array<{ payload: Prisma.JsonValue }>) => jobs.filter((j) => givesChangeBack(j.payload)).length;

/** Re-queue the failed jobs of a book (the UI "Try again" button). Check retryProblem first. */
export async function retryFailedJobs(userId: string, bookId: string) {
  const book = await db.book.findFirst({ where: { id: bookId, userId } });
  if (!book) return 0;
  const failedJobs = await db.generationJob.findMany({ where: { bookId, status: "failed", type: { notIn: NOT_BOOK_JOBS } }, select: { id: true, type: true, pageId: true, payload: true } });
  const failed = failedJobs.length;
  if (!failed) return book.status === "failed" ? startLostWork(book) : 0;
  // A picture change given back when it failed counts again (giveChangeBack in lib/books/paid.ts).
  const counted = countedIn(failedJobs);
  if (counted) await countChanges(db, bookId, "picture", counted);
  // A page that kept its earlier picture waits for the new one too, so the book isn't finished before the last of them.
  const redrawn = failedJobs.flatMap((j) => (j.pageId && (j.type === "page.illustrate" || j.type === "page.edit") ? [j.pageId] : []));
  // The drawings the pages copy come first again: once they are settled, that job queues every picture itself. The
  // look at the whole book had few pictures to look at or none, so it gets another.
  const waits = (await drawingsFirst(book, failedJobs)) ? failedJobs.filter((j) => PICTURES.includes(j.type) && !ownRedraw(j.payload)).map((j) => j.id) : [];
  const outline = waits.length ? ({ ...((book.outline ?? {}) as object), setPlate: null, bookCheckKey: newBookCheckKey(), bookCheck: null } as Prisma.InputJsonValue) : undefined;
  await db.$transaction([
    db.page.updateMany({ where: { bookId, OR: [{ imageStatus: "failed" }, { id: { in: redrawn } }] }, data: { imageStatus: "pending" } }),
    db.book.update({ where: { id: bookId }, data: { status: "generating", ...(outline ? { outline } : {}) } }),
    db.generationJob.updateMany({ where: { id: { in: waits }, status: "failed" }, data: { status: "cancelled" } }),
  ]);
  // Each job gets a fresh picture budget; earlier draws stay on record.
  for (const j of failedJobs) if (!waits.includes(j.id)) await retryJob(j.id, userId);
  return failed;
}

const PICTURES = ["page.illustrate", "book.cover", "book.batch", "book.batch.poll"];
/** A parent's redraw with a note, or one that used up a picture change: it goes as it is, so nothing of it is lost. */
const ownRedraw = (payload: Prisma.JsonValue) => {
  const p = payload as { redraw?: boolean; note?: string } | null;
  return !!p?.redraw && (!!p.note || givesChangeBack(p));
};

/**
 * The image service was out when a book's places, clothes and made-up characters were to be drawn
 * (lib/jobs/handlers/set.ts), and still out for the pages: nothing was painted without them yet, so "Try again"
 * draws them first. Not for an admin's redraw of a whole book, whose pages have pictures.
 */
async function drawingsFirst(book: Pick<Book, "id" | "outline">, failed: Array<{ id: string; type: string; payload: Prisma.JsonValue }>): Promise<boolean> {
  const plate = plateOf(book);
  const set = failed.find((j) => j.type === "book.set");
  if (!set || !plate || failed.some((j) => (j.payload as { whole?: boolean } | null)?.whole)) return false;
  const { createdAt } = await db.generationJob.findUniqueOrThrow({ where: { id: set.id }, select: { createdAt: true } });
  return !(await db.generationJob.count({ where: { bookId: book.id, type: { in: ["page.illustrate", "book.batch.poll"] }, status: { notIn: ["failed", "cancelled"] }, createdAt: { gte: createdAt } } }));
}

/**
 * A book that stopped with no failed step to try again (its job was lost). One with no story is written
 * from the start; one whose words were never approved goes back to its parent to read; and otherwise the
 * pictures still missing are planned and drawn.
 */
async function startLostWork(book: Pick<Book, "id" | "userId" | "options">): Promise<number> {
  const review = waitsToBeRead(book);
  return db.$transaction(async (tx) => {
    const pages = await tx.page.findMany({ where: { bookId: book.id, kind: "story" }, select: { scene: true } });
    const unread = pages.length > 0 && review && pages.every((p) => p.scene == null);
    const r = await tx.book.updateMany({ where: { id: book.id, status: "failed" }, data: { status: unread ? "story_review" : "generating" } });
    if (r.count !== 1) return 0;
    await tx.page.updateMany({ where: { bookId: book.id, imageStatus: "failed" }, data: { imageStatus: "pending" } });
    if (!unread) await enqueue(pages.length ? "book.artdirect" : "book.outline", {}, { userId: book.userId, bookId: book.id }, tx);
    return 1;
  });
}

/** A book that had stopped, and whose order is paid now (bought again, or a bank dispute won), carries on where it was. */
export async function carryOnPaidBook(userId: string, bookId: string) {
  if (await db.book.count({ where: { id: bookId, userId, status: "failed" } })) await retryFailedJobs(userId, bookId);
}
