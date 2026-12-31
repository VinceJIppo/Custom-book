/**
 * How many stories each account has had written, for the admin's Story counts page (/admin/stories).
 *
 * A story counts once its words are written, and once per book however often they were rewritten since. A
 * book chosen but not bought, or still being written, isn't one yet. A deleted book's story still counts:
 * what deletes a book adds it to User.storiesDeleted (countDeletedStories), which holds only the number.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { isAdminEmail } from "../admin";
import { SAMPLES_EMAIL } from "../samples/account";

/** Books whose words are written. One whose whole story is being rewritten has no pages meanwhile, but had them (rewriteWholeStory). */
export const WRITTEN = { OR: [{ pages: { some: { kind: "story" } } }, { storyRewrites: { gt: 0 } }] } satisfies Prisma.BookWhereInput;

/** The sample books' account isn't anyone's. */
const ACCOUNTS = { deletedAt: null, email: { not: SAMPLES_EMAIL } } satisfies Prisma.UserWhereInput;
const HAS_STORIES = { OR: [{ books: { some: WRITTEN } }, { storiesDeleted: { gt: 0 } }] } satisfies Prisma.UserWhereInput;

/** Accounts shown at once: the ones with the most stories, or the newest that match a search. */
export const STORY_COUNTS_SHOWN = 200;
export const BOOKS_SHOWN = 200;

/** Before a book is deleted: its account keeps the count of it. Does nothing for a book with no story yet. */
export async function countDeletedStories(userId: string, books: Prisma.BookWhereInput, tx: Prisma.TransactionClient) {
  const written = await tx.book.count({ where: { AND: [books, { userId }, WRITTEN] } });
  if (written) await tx.user.updateMany({ where: { id: userId }, data: { storiesDeleted: { increment: written } } });
}

/** Stories written per account, deleted books' included, for the accounts asked for (the Users page). */
export async function storyTotals(userIds: string[]): Promise<Map<string, number>> {
  if (!userIds.length) return new Map();
  const [kept, users] = await Promise.all([
    db.book.groupBy({ by: ["userId"], where: { userId: { in: userIds }, ...WRITTEN }, _count: { _all: true } }),
    db.user.findMany({ where: { id: { in: userIds }, storiesDeleted: { gt: 0 } }, select: { id: true, storiesDeleted: true } }),
  ]);
  const total = new Map(kept.map((k) => [k.userId, k._count._all]));
  for (const u of users) total.set(u.id, (total.get(u.id) ?? 0) + u.storiesDeleted);
  return total;
}

export interface StoryCount {
  id: string;
  email: string;
  admin: boolean;
  tester: boolean;
  stories: number;
  /** When its newest book with a story was started, or null when every one of them is deleted. */
  latest: Date | null;
}

export interface StoryCounts {
  rows: StoryCount[];
  /** Accounts that belong in `rows`, shown or not. */
  accounts: number;
  /** Their stories in all. */
  stories: number;
  /** Accounts with no story yet. Not looked up in a search, which lists those too. */
  none: number;
}

/** Every account with a story, the most stories first. With `find`, every account whose email has it, stories or not. */
export async function storyCounts(find = ""): Promise<StoryCounts> {
  const part = find.trim().toLowerCase();
  const where: Prisma.UserWhereInput = { AND: [ACCOUNTS, part ? { email: { contains: part } } : HAS_STORIES] };
  const [found, kept, none] = await Promise.all([
    db.user.findMany({ where, orderBy: { createdAt: "desc" }, select: { id: true, email: true, testerAt: true, storiesDeleted: true } }),
    db.book.groupBy({ by: ["userId"], where: { ...WRITTEN, user: where }, _count: { _all: true }, _max: { createdAt: true } }),
    part ? 0 : db.user.count({ where: { AND: [ACCOUNTS, { NOT: HAS_STORIES }] } }),
  ]);
  // To the database "_" and "%" stand for any letters, so "jane_doe" finds janexdoe too: not here.
  const users = part ? found.filter((u) => u.email.toLowerCase().includes(part)) : found;
  const books = new Map(kept.map((k) => [k.userId, k]));
  const rows = users
    .map((u) => ({
      id: u.id,
      email: u.email,
      admin: isAdminEmail(u.email),
      tester: !!u.testerAt,
      stories: (books.get(u.id)?._count._all ?? 0) + u.storiesDeleted,
      latest: books.get(u.id)?._max.createdAt ?? null,
    }))
    .sort((a, b) => b.stories - a.stories || (b.latest?.getTime() ?? 0) - (a.latest?.getTime() ?? 0));
  return { rows: rows.slice(0, STORY_COUNTS_SHOWN), accounts: rows.length, stories: rows.reduce((n, r) => n + r.stories, 0), none };
}

/** One account's stories, newest first, or null when there is no such account. */
export async function storiesOf(userId: string) {
  const user = await db.user.findFirst({ where: { AND: [ACCOUNTS, { id: userId }] }, select: { id: true, email: true, testerAt: true, storiesDeleted: true } });
  if (!user) return null;
  const [books, kept, unpaid, writing] = await Promise.all([
    db.book.findMany({ where: { userId, ...WRITTEN }, orderBy: { createdAt: "desc" }, take: BOOKS_SHOWN, select: { id: true, title: true, status: true, createdAt: true, theme: { select: { name: true } } } }),
    db.book.count({ where: { userId, ...WRITTEN } }),
    db.book.count({ where: { userId, status: "unpaid", NOT: WRITTEN } }),
    db.book.count({ where: { userId, status: "generating", NOT: WRITTEN } }),
  ]);
  return {
    email: user.email,
    admin: isAdminEmail(user.email),
    tester: !!user.testerAt,
    /** Every story written, deleted books' included. */
    stories: kept + user.storiesDeleted,
    kept,
    deleted: user.storiesDeleted,
    /** Books with no story yet: chosen but not bought, and being written now. */
    unpaid,
    writing,
    books: books.map((b) => ({ id: b.id, title: b.title || b.theme.name, story: b.theme.name, status: b.status, startedAt: b.createdAt })),
  };
}
