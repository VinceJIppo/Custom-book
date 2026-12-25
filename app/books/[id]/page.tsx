import { bookCreditUse, creditsEnabled } from "@/lib/credits";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getBookForUser } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { getBookProgress } from "@/lib/books/progress";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { BookLive } from "@/components/BookLive";
import { isAdminEmail } from "@/lib/admin";
import { StoryReview } from "@/components/StoryReview";
import { pictureSpeedOf } from "@/lib/books/pictures";
import { canEmail, emailsWhenPicturesDone } from "@/lib/books/notify";
import { newerDrawingsToShow } from "@/lib/books/currentDrawing";
import { NewerDrawing } from "@/components/NewerDrawing";
import { homeScreenTipsWanted } from "@/lib/homeScreen/tips";
import { giftAllowed, giftOf } from "@/lib/books/gift";
import { bookDeletion, type BookDeletion } from "@/lib/books/deleteBook";
import { DeleteBookSection } from "@/components/DeleteBookSection";

export const dynamic = "force-dynamic";

export default async function BookPageRoute({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const user = await requireOnboardedUser();
  const book = await getBookForUser(user.id, (await params).id);
  if (!book) notFound();
  // Someone in the book drawn again since it was made: offer their current drawing (lib/books/currentDrawing.ts).
  // Each lookup below reuses the book read above instead of reading it again.
  const cards = (newer: Awaited<ReturnType<typeof newerDrawingsToShow>>) =>
    newer.map((d) => (
      <NewerDrawing key={d.personId} bookId={book.id} personId={d.personId} name={d.name} finished={book.status === "ready"} ready={d.ready} pages={d.pages} cover={d.cover} estimateUsd={d.estimateUsd} credits={creditsEnabled()} old={d.old} kind={d.kind} retired={d.retired} oldUrl={d.oldUrl} newUrl={d.newUrl} />
    ));
  const remove = (deletion: BookDeletion) => <DeleteBookSection bookId={book.id} title={book.title} making={book.status === "generating"} credits={creditsEnabled()} deletion={deletion} />;
  if (book.status === "story_review") {
    const [newer, deletion, sp] = await Promise.all([newerDrawingsToShow(user.id, book), bookDeletion(user.id, book.id), searchParams]);
    const pages = book.pages.filter((p) => p.kind === "story").map((p) => ({ id: p.id, storyNumber: p.storyNumber ?? p.index, text: p.text }));
    return (
      <div className="space-y-4">
        <Link href={`/children/${book.childId}/character`} className="ss-link body-s inline-flex min-h-11 items-center">
          ← {book.child.nickname || book.child.firstName}
        </Link>
        {cards(newer)}
        <StoryReview bookId={book.id} title={book.title ?? "Your story"} dedication={book.dedication} pages={pages} speed={pictureSpeedOf(book)} emailsWhenDone={canEmail(user.email)} error={sp.error} />
        {remove(deletion)}
      </div>
    );
  }
  const error = (await searchParams).error;
  const [newer, creditUse, view, progress, tips, gift, deletion] = await Promise.all([
    newerDrawingsToShow(user.id, book),
    bookCreditUse(user.id, book.id),
    book.pages.length ? buildBookView(book, { screen: true }) : null,
    getBookProgress(book.id, (book.options as { length?: number }).length ?? DEFAULT_STORY_LENGTH, { withProblems: isAdminEmail(user.email), book }),
    // The home screen tips while the pictures are painted and under the finished book, unless hidden (lib/homeScreen/tips.ts).
    homeScreenTipsWanted(user),
    // "Send gift link": for a book that is ordered or has a gift link already (lib/books/gift.ts).
    book.status === "ready" && (!!giftOf(book) || giftAllowed(user, book.id)),
    bookDeletion(user.id, book.id),
  ]);
  return (
    <div className="space-y-4">
      <Link href={`/children/${book.childId}/character`} className="ss-link body-s inline-flex min-h-11 items-center">
        ← {book.child.nickname || book.child.firstName}
      </Link>
      {error && (
        <p className="ss-note ss-note--error" role="alert" data-testid="book-error">
          {error.slice(0, 300)}
        </p>
      )}
      {cards(newer)}
      <BookLive key={book.status} bookId={book.id} initial={{ status: book.status, title: book.title, progress, view }} admin={isAdminEmail(user.email)} emailsWhenDone={emailsWhenPicturesDone(book, user.email)} homeScreenTips={tips} gift={gift} />
      <p className="body-s text-ink-muted">
        Something not right with this book?{" "}
        <Link href={`/contact?topic=changes&book=${book.id}#help`} className="ss-link" data-testid="report-book-problem">
          Tell us
        </Link>
      </p>
      {creditUse > 0 && (
        <p className="body-s text-ink-muted" data-testid="book-credit-use">
          This book has used ${creditUse.toFixed(2)} of credits so far. <Link href="/credits" className="ss-link">See your credits</Link>
        </p>
      )}
      {remove(deletion)}
    </div>
  );
}
