import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getBookForUser } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { BookPage } from "@/components/book/BookPage";
import { BackLink } from "@/components/BackLink";
import { Reads } from "@/components/feedback/Reads";
import { storyPagesOf } from "@/lib/books/viewTypes";

export const dynamic = "force-dynamic";

/**
 * Interior pages at physical size with bleed. Phase 3 renders this route to the
 * interior PDF with Playwright; open it in a browser now to inspect print layout.
 * It opens in the same window as the book (a new window in a home screen app is a browser sheet
 * that isn't signed in), so the back link at the top is the way back; it never prints.
 */
export default async function PrintInterior({ params }: { params: Promise<{ bookId: string }> }) {
  const user = await requireOnboardedUser();
  const book = await getBookForUser(user.id, (await params).bookId);
  if (!book || !book.pages.length) notFound();
  const view = await buildBookView(book);
  return (
    <>
      <BackLink href={`/books/${book.id}`} className="print:hidden">
        Back to the book
      </BackLink>
      <Reads book={book.id} pages={storyPagesOf(view)} />
      <div className="print-root flex flex-col items-center gap-6 bg-paper-sunk py-6 print:block print:bg-paper-raised print:p-0">
        {view.pages.map((p) => (
          <div key={p.number} className="shadow-lg print:shadow-none">
            <BookPage page={p} book={view} mode="print" />
          </div>
        ))}
      </div>
    </>
  );
}
