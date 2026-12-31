import { changesLeft, mustPayFirst, needsBuying, reversedPayment, switchIncluded, titleBeforeWriting, UNPAID, waitingOrderFor } from "@/lib/books/paid";
import { LOOK_OVER_LINE } from "@/lib/books/lookOver";
import { LookOverBy } from "@/components/LookOverBy";
import { isTestOrder } from "@/lib/orders/status";
import { viewerTimes } from "@/lib/time";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Page } from "@prisma/client";
import { requireOnboardedUser } from "@/lib/session";
import { getBookForUser } from "@/lib/books/service";
import { bookEditor, type BookEditor } from "@/lib/samples/editor";
import { buildBookView } from "@/lib/books/view";
import { getBookProgress } from "@/lib/books/progress";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { BookLive } from "@/components/BookLive";
import { isAdminEmail } from "@/lib/admin";
import { StoryReview } from "@/components/StoryReview";
import { pictureSpeedOf } from "@/lib/books/pictures";
import { canEmail, emailsWhenPicturesDone } from "@/lib/books/notify";
import { newerDrawingsToShow } from "@/lib/books/currentDrawing";
import { plannedLines, storyHrefOf } from "@/lib/books/testBook";
import { getOwnTheme } from "@/lib/customThemes";
import { NewerDrawing } from "@/components/NewerDrawing";
import { homeScreenTipsWanted } from "@/lib/homeScreen/tips";
import { giftAllowed, giftOf } from "@/lib/books/gift";
import { bookDeletion, type BookDeletion } from "@/lib/books/deleteBook";
import { DeleteBookSection } from "@/components/DeleteBookSection";
import { Disputed } from "@/components/Disputed";
import { ShortQuestion } from "@/components/feedback/ShortQuestion";
import { pageChoices, shouldAsk } from "@/lib/feedback/service";

export const dynamic = "force-dynamic";

/** A story's sample, for an admin: its words are read here before its pictures, like a parent's. Everything else is on the sample's own page. */
async function SampleStory({ editor, bookId, emailsWhenDone, error }: { editor: BookEditor; bookId: string; emailsWhenDone: boolean; error?: string }) {
  const book = await getBookForUser(editor.id, bookId);
  if (book?.status !== "story_review") redirect(editor.home);
  return (
    <div className="space-y-4">
      <Link href={editor.home} className="ss-link body-s inline-flex min-h-11 items-center">
        ← Back to the sample
      </Link>
      <StoryReview bookId={book.id} title={book.title ?? "Your story"} dedication={book.dedication} pages={reviewPages(book.pages)} speed={pictureSpeedOf(book)} emailsWhenDone={emailsWhenDone} error={error} />
    </div>
  );
}

const reviewPages = (pages: Page[]) => pages.filter((p) => p.kind === "story").map((p) => ({ id: p.id, storyNumber: p.storyNumber ?? p.index, text: p.text }));

export default async function BookPageRoute({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const user = await requireOnboardedUser();
  const { id } = await params;
  const editor = await bookEditor(user, id);
  if (editor.sample) return <SampleStory editor={editor} bookId={id} emailsWhenDone={canEmail(user.email)} error={(await searchParams).error} />;
  const book = await getBookForUser(user.id, id);
  if (!book) notFound();
  // Someone in the book drawn again since it was made: offer their current drawing (lib/books/currentDrawing.ts).
  // Each lookup below reuses the book read above instead of reading it again.
  const pictures = await changesLeft(user.email, book.id, "picture");
  // More pictures than the changes this book has left: the card says so, and offers no button that can only refuse.
  const included = switchIncluded(user.email, book);
  const tooMany = (d: { changes: number }) => !included && pictures !== null && book.status === "ready" && d.changes > pictures;
  const cards = (newer: Awaited<ReturnType<typeof newerDrawingsToShow>>) =>
    newer.filter((d) => d.kind !== "refresh" || !tooMany(d)).map((d) => (
      <NewerDrawing key={d.personId} bookId={book.id} personId={d.personId} name={d.name} finished={book.status === "ready"} ready={d.ready} pages={d.pages} cover={d.cover} changes={d.changes} counted={mustPayFirst(user.email)} included={included} left={tooMany(d) ? pictures : null} old={d.old} kind={d.kind} retired={d.retired} oldUrl={d.oldUrl} newUrl={d.newUrl} />
    ));
  const remove = (deletion: BookDeletion) => <DeleteBookSection bookId={book.id} title={book.title} making={book.status === "generating"} deletion={deletion} />;
  const back = (
    <Link href={`/children/${book.childId}/character`} className="ss-link body-s inline-flex min-h-11 items-center">
      ← {book.child.nickname || book.child.firstName}
    </Link>
  );
  // Chosen, not bought yet (lib/books/paid.ts): nothing has been made.
  if (book.status === UNPAID) {
    return (
      <div className="space-y-4">
        {back}
        <section className="ss-card ss-card--piped space-y-4" data-testid="unpaid-book">
          <h1 className="heading break-words">{titleBeforeWriting(book)}</h1>
          <p className="max-w-2xl text-ink-muted">
            A hardcover starring {book.child.nickname || book.child.firstName}. Your choices are saved. Once you&apos;ve bought it we write the story, you read it and change any words you like, and then we paint the pictures.
            {" "}
            {LOOK_OVER_LINE}
          </p>
          <Link href={`/books/${book.id}/order`} className="ss-btn ss-btn--primary" data-testid="buy-book">
            Buy this book
          </Link>
        </section>
        {remove(await bookDeletion(user.id, book.id))}
      </div>
    );
  }
  // Started before books were bought first, or its payment went back: it carries on once it's bought.
  const unbought = await needsBuying(book, user.email);
  const reversed = unbought ? await reversedPayment(book.id) : null;
  const buyNote = unbought && (
    <p className="ss-note ss-note--warn" data-testid="buy-to-carry-on">
      {reversed === "disputed" ? (
        <Disputed bookId={book.id} />
      ) : (
        <>
          {reversed ? "The order for this book was cancelled." : "This book hasn't been bought yet."}{" "}
          <Link href={`/books/${book.id}/order`} className="ss-link">
            {book.status === "ready" ? "Buy it to change its pictures and have it printed" : "Buy it to carry on"}
          </Link>
        </>
      )}
    </p>
  );
  if (book.status === "story_review") {
    const [newer, deletion, sp, rewrites, ask] = await Promise.all([
      newerDrawingsToShow(user.id, book),
      bookDeletion(user.id, book.id),
      searchParams,
      changesLeft(user.email, book.id, "rewrite"),
      !unbought && shouldAsk(user, "story", book.id),
    ]);
    // Admins see the outline's line under each page, and the way back to the story when it is one of their own.
    // Everything passed to StoryReview reaches the browser, so for anyone else both stay here.
    const admin = isAdminEmail(user.email);
    const story = reviewPages(book.pages);
    const planned = admin ? plannedLines(book, story.length) : null;
    const storyHref = admin ? storyHrefOf(book, await getOwnTheme(user.id, book.themeId)) : null;
    const pages = planned ? story.map((p) => ({ ...p, planned: planned[p.storyNumber - 1] })) : story;
    return (
      <div className="space-y-4">
        {back}
        {buyNote}
        {cards(newer)}
        <StoryReview bookId={book.id} title={book.title ?? "Your story"} dedication={book.dedication} pages={pages} speed={pictureSpeedOf(book)} emailsWhenDone={canEmail(user.email)} error={sp.error} rewritesLeft={rewrites} unbought={reversed === "disputed" ? "disputed" : unbought} question={ask && <ShortQuestion question="story" id={book.id} pages={pageChoices(book.pages)} />} {...(storyHref && { storyHref })} />
        {remove(deletion)}
      </div>
    );
  }
  const error = (await searchParams).error;
  const [newer, view, progress, tips, gift, deletion, waiting, times] = await Promise.all([
    newerDrawingsToShow(user.id, book),
    book.pages.length ? buildBookView(book, { screen: true }) : null,
    getBookProgress(book.id, (book.options as { length?: number }).length ?? DEFAULT_STORY_LENGTH, { withProblems: isAdminEmail(user.email), book }),
    // The home screen tips while the pictures are painted and under the finished book, unless hidden (lib/homeScreen/tips.ts).
    homeScreenTipsWanted(user),
    // "Send gift link": for a book that is ordered or has a gift link already (lib/books/gift.ts).
    book.status === "ready" && (!!giftOf(book) || giftAllowed(user, book.id)),
    bookDeletion(user.id, book.id),
    waitingOrderFor(user.id, book.id),
    viewerTimes(),
  ]);
  // A tester who approved the words without answering is asked again while they wait for the pictures, and still once
  // they are done, so what they are typing stays. Not on the finished books they had before they were a tester.
  const done = book.status === "ready" && !!user.testerAt && (!!waiting || book.createdAt >= user.testerAt);
  const [ask, askPictures] = await Promise.all([!unbought && (book.status === "generating" || done) && shouldAsk(user, "story", book.id), !unbought && done && shouldAsk(user, "pictures", book.id)]);
  return (
    <div className="space-y-4">
      {back}
      {buyNote}
      {error && (
        <p className="ss-note ss-note--error" role="alert" data-testid="book-error">
          {error.slice(0, 300)}
        </p>
      )}
      {waiting && book.status === "ready" && <LookOverBy approveBy={waiting.approveBy} times={times} test={isTestOrder(waiting)} />}
      {!unbought && cards(newer)}
      <BookLive bookId={book.id} initial={{ status: book.status, title: book.title, progress, view }} admin={isAdminEmail(user.email)} emailsWhenDone={emailsWhenPicturesDone(book, user.email)} homeScreenTips={tips} gift={gift} approve={!!waiting} unbought={reversed === "disputed" ? "disputed" : unbought} />
      {ask && progress.phase === "pictures" && <ShortQuestion question="story" id={book.id} pages={pageChoices(book.pages)} />}
      {askPictures && <ShortQuestion question="pictures" id={book.id} pages={pageChoices(book.pages)} />}
      <p className="body-s text-ink-muted">
        Something not right with this book?{" "}
        <Link href={`/contact?topic=changes&book=${book.id}#help`} className="ss-link" data-testid="report-book-problem">
          Tell us
        </Link>
      </p>
      {remove(deletion)}
    </div>
  );
}
