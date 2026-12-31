import { screenUrl } from "../images/screen";
import { db } from "../db";
import { HOUSE_STYLE } from "../schemas/theme";
import { parseBabyLook, petDescription, profileSubject, type ProfileSubject } from "../schemas/child";
import { approveSheetOption } from "./service";
import { LOCK_BUSY } from "../spending/lock";
import { READY_MAX_PEOPLE } from "../family";

/** A failed try is shown on the "Your new characters" page for this long, then only on the person's own page. */
const FAILED_SHOWN_MS = 24 * 60 * 60 * 1000;

/** One person on the "Your new characters" page: their newest try, still being drawn, waiting to be used, or failed. */
export interface ReadyCard {
  childId: string;
  name: string;
  subject: ProfileSubject;
  sheetId: string;
  status: "generating" | "draft" | "failed";
  /** generating: whether the drawing has started, or is still waiting its turn. */
  started: boolean;
  /** draft: a picture link per option. */
  urls: string[];
  /** The parent's change for this try, if any. */
  note: string | null;
  /** failed: why. */
  error: string | null;
  /** The person can be drawn again right here (photos, a description, or a newborn's look). */
  canDraw: boolean;
  /** A redraw of someone who already has a character: using it replaces that character (so it starts unticked). */
  replaces: boolean;
  createdAt: Date;
}

/**
 * Everyone on this account whose newest house-style try still needs the parent: being drawn,
 * waiting to be used, or (for a day) failed. People whose newest drawing is their chosen
 * character are left out. Oldest profile first, the order they were added. `only`: just these
 * people (the ones a family screen save just added).
 */
export async function charactersWaiting(userId: string, opts: { only?: string[]; now?: Date } = {}): Promise<ReadyCard[]> {
  const now = opts.now ?? new Date();
  const profiles = await db.childProfile.findMany({
    where: { userId, ...(opts.only ? { id: { in: opts.only } } : {}) },
    orderBy: { createdAt: "asc" },
    include: {
      characterSheets: { where: { style: HOUSE_STYLE, status: { notIn: ["rejected", "deleted"] } }, orderBy: { createdAt: "desc" } },
      // Whether they already have a character: a newer try then replaces it.
      _count: { select: { photos: true } },
    },
  });
  const tops = profiles
    .map((p) => {
      const subject = profileSubject(p);
      // Only drawings of who they are now (a newborn's, or the ones from photos), as on the character page.
      const own = p.characterSheets.filter((s) => s.newborn === (subject === "newborn"));
      const top = own[0];
      return top ? { p, subject, top, replaces: own.some((s) => s.status === "approved") } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .filter(({ top }) => top.status === "generating" || top.status === "draft" || (top.status === "failed" && now.getTime() - top.createdAt.getTime() < FAILED_SHOWN_MS));
  // Whether each drawing has started or is still waiting its turn in the queue.
  const jobs = tops.length
    ? await db.generationJob.findMany({ where: { type: "character.sheet", status: "running", childId: { in: tops.map((t) => t.p.id) } }, select: { payload: true } })
    : [];
  const running = new Set(jobs.map((j) => (j.payload as { sheetId?: string } | null)?.sheetId));
  return Promise.all(
    tops.map(async ({ p, subject, top, replaces }) => ({
      childId: p.id,
      name: p.nickname || p.firstName,
      subject,
      sheetId: top.id,
      status: top.status as ReadyCard["status"],
      started: running.has(top.id),
      urls: top.status === "draft" ? await Promise.all((top.imageKeys as string[]).map((k) => screenUrl(k))) : [],
      note: top.note,
      error: top.status === "failed" ? top.error : null,
      canDraw: subject === "newborn" ? !!parseBabyLook(p.babyLook) : p._count.photos > 0 || !!petDescription(p),
      replaces,
      createdAt: top.createdAt,
    })),
  );
}

/**
 * How many new characters on this account are waiting to be used (the home page's note). A redraw
 * of someone who already has a character isn't counted: it waits on their own page.
 */
export async function drawingsWaiting(userId: string): Promise<number> {
  return (await charactersWaiting(userId)).filter((c) => c.status === "draft" && !c.replaces).length;
}

export type ApproveManyResult = { approved: string[]; failed: Record<string, string> };

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Uses several drawings at once ("sheetId:option" picks), one at a time through the same approval
 * as the character page: each takes the account's money lock, sets aside its description and
 * deletes that person's photos when they asked. Busy with another money decision, a pick is tried
 * once more a second later. Returns the people whose drawing is now their character, and why the
 * others weren't used.
 */
export async function approveMany(userId: string, picks: string[]): Promise<ApproveManyResult> {
  const parsed = [...new Set(picks)]
    .map((p) => /^([a-z0-9]{8,40}):(\d{1,2})$/i.exec(p))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ sheetId: m[1], index: Number(m[2]) }));
  // One pick per drawing (a second option of the same try would replace the first).
  const bySheet = new Map(parsed.map((p) => [p.sheetId, p]));
  const owned = await db.characterSheet.findMany({ where: { id: { in: [...bySheet.keys()] }, child: { userId } }, select: { id: true, childId: true } });
  const childOf = new Map(owned.map((s) => [s.id, s.childId]));
  const result: ApproveManyResult = { approved: [], failed: {} };
  for (const { sheetId, index } of bySheet.values()) {
    const childId = childOf.get(sheetId);
    if (!childId) {
      result.failed[sheetId] = "That drawing can't be used any more.";
      continue;
    }
    let res = await approveSheetOption(userId, sheetId, index);
    if (!res.ok && res.message === LOCK_BUSY) {
      await pause(1000);
      res = await approveSheetOption(userId, sheetId, index);
    }
    if (res.ok) result.approved.push(childId);
    else result.failed[sheetId] = res.message;
  }
  return result;
}

/** The chosen drawing of each of these people (theirs only), for the "Your family is ready" view. */
export async function chosenPortraits(userId: string, childIds: string[]): Promise<Array<{ childId: string; name: string; url: string }>> {
  if (!childIds.length) return [];
  const people = await db.childProfile.findMany({
    where: { id: { in: childIds.slice(0, READY_MAX_PEOPLE) }, userId },
    include: { characterSheets: { where: { style: HOUSE_STYLE, status: "approved" }, orderBy: { approvedAt: "desc" }, take: 1 } },
  });
  const found = await Promise.all(
    childIds.map(async (id) => {
      const p = people.find((x) => x.id === id);
      const s = p?.characterSheets[0];
      const key = s && s.selectedIndex != null ? (s.imageKeys as string[])[s.selectedIndex] : undefined;
      return p && key ? { childId: p.id, name: p.nickname || p.firstName, url: await screenUrl(key) } : null;
    }),
  );
  return found.filter((x): x is { childId: string; name: string; url: string } => !!x);
}

/** Someone the family screen saved who still has no drawing on its way: photos to add, or a drawing to start. */
export interface NeedsCharacter {
  childId: string;
  name: string;
  subject: ProfileSubject;
  /** Photos already kept (up to MAX_PHOTOS). */
  photos: number;
  /** The permission box for their photos was ticked before. */
  consent: boolean;
  /** A drawing can start now (photos, a dog's description, or a newborn's look). */
  canDraw: boolean;
}

/**
 * Where each person the family screen saved has got to: drawings on their way, waiting to be used or
 * failed (cards, as on "Your new characters"); anyone with nothing on its way yet (needs); and the
 * people whose character is chosen (portraits). Only this account's own people, in the order given.
 */
export async function familyProgress(userId: string, people: string[]) {
  const ids = people.slice(0, READY_MAX_PEOPLE);
  const cards = await charactersWaiting(userId, { only: ids });
  const waiting = new Set(cards.map((c) => c.childId));
  const profiles = await db.childProfile.findMany({
    where: { userId, id: { in: ids } },
    include: { characterSheets: { where: { style: HOUSE_STYLE, status: "approved" }, select: { newborn: true } }, _count: { select: { photos: true } } },
  });
  const needs: NeedsCharacter[] = [];
  const done: string[] = [];
  for (const id of ids) {
    const p = profiles.find((x) => x.id === id);
    if (!p || waiting.has(id)) continue;
    const subject = profileSubject(p);
    if (p.characterSheets.some((s) => s.newborn === (subject === "newborn"))) {
      done.push(id);
      continue;
    }
    needs.push({
      childId: id,
      name: p.nickname || p.firstName,
      subject,
      photos: p._count.photos,
      consent: !!p.guardianConsentAt,
      canDraw: subject === "newborn" ? !!parseBabyLook(p.babyLook) : p._count.photos > 0 || !!petDescription(p),
    });
  }
  return { cards, needs, portraits: await chosenPortraits(userId, done) };
}
