import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getOptionalUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { getConfig } from "@/lib/config";
import { getBookForUser } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { getBookProgress } from "@/lib/books/progress";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";

export const dynamic = "force-dynamic";

type StampedBook = { status: string; title: string | null; updatedAt: Date; child?: { updatedAt: Date } | null; pages: Array<{ id: string; updatedAt: Date }> };

/**
 * A short stamp of everything the page view is built from: the book's row, its child's and each
 * page's (each changes its updatedAt on any edit, a new picture included), plus the current window
 * of half a picture link's lifetime, so the links a browser holds are always replaced well before
 * they expire. Reading it costs nothing more than the book this route loads anyway.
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
 * answer). Building the view signs a link for every picture, so a poll with nothing new skips it.
 * An answer without "view" means the browser keeps the one it has; "view": null means no pages yet.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getOptionalUser();
  if (!user) return NextResponse.json({ error: "Signed out" }, { status: 401 });
  const book = await getBookForUser(user.id, (await params).id);
  if (!book) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const stamp = viewStamp(book, Date.now());
  const withView = new URL(req.url).searchParams.get("since") !== stamp;
  const [progress, view] = await Promise.all([
    getBookProgress(book.id, (book.options as { length?: number }).length ?? DEFAULT_STORY_LENGTH, { withProblems: isAdminEmail(user.email) }),
    withView && book.pages.length ? buildBookView(book, { screen: true }) : null,
  ]);
  return NextResponse.json({ status: book.status, title: book.title, progress, stamp, ...(withView ? { view } : {}) }, { headers: { "Cache-Control": "no-store" } });
}
