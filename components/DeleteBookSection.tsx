import Link from "next/link";
import { DeleteBook } from "@/components/DeleteBook";
import { Disclosure } from "@/components/Disclosure";
import type { BookBlocker, BookDeletion } from "@/lib/books/deleteBook";

/** What has to happen to an order before the book can go. */
function Wait({ order }: { order: BookBlocker }) {
  if (order.waitsFor === "shipping") return "you can delete the book once this order has shipped.";
  if (order.waitsFor === "approval")
    return (
      <>
        you&apos;ve paid for it, so approve it for printing once it&apos;s finished, or{" "}
        <Link href={`/contact?topic=billing&order=${order.orderId}#help`} className="ss-link">
          write to us
        </Link>{" "}
        if you need to cancel.
      </>
    );
  if (order.waitsFor === "bank") return "this has to be settled with your bank first.";
  return (
    <>
      open it to send it to the printer again, or{" "}
      <Link href={`/contact?topic=billing&order=${order.orderId}#help`} className="ss-link">
        ask us for a refund
      </Link>
      .
    </>
  );
}

/** The orders that hold the book up, each with what it waits for. */
function Blocked({ orders }: { orders: BookBlocker[] }) {
  return (
    <div className="space-y-3" data-testid="delete-book-blocked">
      <p>This book can&apos;t be deleted yet, because {orders.length === 1 ? "a print order still needs" : "some print orders still need"} it:</p>
      <ul className="list-disc space-y-2 pl-5">
        {orders.map((o) => (
          <li key={o.orderId} className="break-words">
            <Link href={`/orders/${o.orderId}`} className="ss-link">
              {o.title}
            </Link>{" "}
            ({o.label}): <Wait order={o} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Deleting a book is rare: it sits closed at the foot of the book's page. It says what goes and what
 * stays, or which print order still needs the book (lib/books/deleteBook.ts).
 */
export function DeleteBookSection({ bookId, title, making, deletion }: { bookId: string; title: string | null; making: boolean; deletion: BookDeletion }) {
  return (
    <Disclosure className="border-t border-line pt-4" summaryClassName="ss-summary body-s font-semibold text-ink-muted" summary="Delete this book" testId="delete-book-section">
      <div className="ss-card ss-card--sunk mt-3 space-y-3">
        {deletion.blockers.length > 0 ? (
          <Blocked orders={deletion.blockers} />
        ) : (
          <>
            <p>
              This erases the story, the pictures and the print files for good, and it can&apos;t be undone. A gift link to only this book stops working, and the book comes out of any link with several
              books. It leaves your cart too, and a checkout with it that you haven&apos;t paid for is cancelled.
            </p>
            {deletion.justShipped && (
              <p className="ss-note ss-note--warn" data-testid="delete-book-shipped">
                A printed copy shipped recently. Please keep this book until you have the copy and have checked it: without the book we may not be able to arrange a replacement.
              </p>
            )}
            <p className="body-s text-ink-muted">
              {/* The page may have watched it finish since this was written. */}
              {making && "If it is still being made, the work stops. "}
              The people in it and their characters stay.{deletion.ordered && " So do the records of your past orders."}
            </p>
            <DeleteBook bookId={bookId} title={title} />
          </>
        )}
      </div>
    </Disclosure>
  );
}
