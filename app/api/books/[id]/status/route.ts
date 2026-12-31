import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getOptionalUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { errorMessage, log } from "@/lib/log";
import { getBookForUser } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { getBookProgress } from "@/lib/books/progress";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { isDatabaseBusy, OutOfTime, STATUS_BUDGET_MS, timeBudget, tryLater } from "@/lib/watch/tryLater";

export const dynamic = "force-dynamic";

type StampedBook = { status: string; title: string | null; updatedAt: Date; child?: { updatedAt: Date } | null; pages: Array<{ id: string; updatedAt: Date }> };

/**
 * A short stamp of everything the page view is built from: the book's row, its child's and each
 * page's (each changes its updatedAt on any edit, a new picture included), plus the current window
 * of half a picture link's lifetime, so the links a browser holds are always replaced well before
 * they expire. The lean read below has all of it.
 */
function viewStamp(book: StampedBook, now: number): string {
  const linkWindow = Math.floor(now / ((getConfig().SIGNED_URL_TTL_SECONDS * 1000) / 2));
  const parts = [book.status, book.title ?? "", book.updatedAt.getTime(), book.child?.updatedAt.getTime() ?? 0, linkWindow, ...book.pages.map((p) => `${p.id}:${p.updatedAt.getTime()}`)];
  return crypto.createHash("sha256").update(parts.join("|")).digest("base64url").slice(0, 16);
}

/**
 * What the book page asks for while a book is being made (components/BookLive.tsx): the status,
 * title and progress every time, and the page view (the flipbook's pages, with fresh picture links)
 * only when something changed since the stamp the browser sent as ?since= (the one from its last
 * answer). A quiet ask reads only the book's own fields, its pages' ids and picture states, and the
 * jobs; the whole book is read, and the view built (it signs a link for every picture), only when
 * the stamp changed. An answer without "view" means the browser keeps the one it has; "view": null
 * means no pages yet.
 * A busy database answers 503 with Retry-After, and so does an ask past its time budget
 * (STATUS_BUDGET_MS) or one the browser left: the work stops between stages instead of finishing
 * for nobody.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const budget = timeBudget(STATUS_BUDGET_MS, req.signal);
  try {
    const user = await getOptionalUser();
    if (!user) return NextResponse.json({ error: "Signed out" }, { status: 401 });
    const id = (await params).id;
    budget.check();
    const lean = await db.book.findFirst({
      where: { id, userId: user.id },
      select: { id: true, status: true, title: true, updatedAt: true, options: true, outline: true, coverImageKey: true, child: { select: { updatedAt: true } }, pages: { orderBy: { index: "asc" }, select: { id: true, kind: true, updatedAt: true, imageStatus: true } } },
    });
    if (!lean) return NextResponse.json({ error: "Not found" }, { status: 404 });
    budget.check();
    const now = Date.now();
    let stamp = viewStamp(lean, now);
    const withView = new URL(req.url).searchParams.get("since") !== stamp;
    const length = (lean.options as { length?: number } | null)?.length ?? DEFAULT_STORY_LENGTH;
    const withProblems = isAdminEmail(user.email);
    if (!withView) {
      const progress = await getBookProgress(lean.id, length, { withProblems, book: lean });
      return NextResponse.json({ status: lean.status, title: lean.title, progress, stamp }, { headers: { "Cache-Control": "no-store" } });
    }
    // Something changed: the whole book, and the stamp of what was read, so view and stamp match.
    const book = await getBookForUser(user.id, id);
    if (!book) return NextResponse.json({ error: "Not found" }, { status: 404 });
    budget.check();
    stamp = viewStamp(book, now);
    const [progress, view] = await Promise.all([getBookProgress(book.id, length, { withProblems, book }), book.pages.length ? buildBookView(book, { screen: true }) : null]);
    budget.check();
    return NextResponse.json({ status: book.status, title: book.title, progress, stamp, view }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof OutOfTime || isDatabaseBusy(err)) {
      log.warn("A book's progress check gave up", { why: err instanceof OutOfTime ? err.message : errorMessage(err), ms: budget.elapsed() });
      return tryLater();
    }
    throw err;
  }
}
