import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { storiesOf } from "@/lib/books/storyCounts";
import { bookStatusLabel, bookStatusPill } from "@/lib/books/statusLabels";
import { viewerTimes } from "@/lib/time";
import { EmailText } from "@/components/EmailText";

export const dynamic = "force-dynamic";
export const metadata = { title: "Stories for one account | StoryStar" };

const LIST = "divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const books = (n: number) => `${n} ${n === 1 ? "book" : "books"}`;

/** One account's stories: how many, and which. The books themselves stay the parent's: no pictures, words or links to them. */
export default async function AdminStoriesOf({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const [s, times] = await Promise.all([storiesOf((await params).id), viewerTimes()]);
  if (!s) notFound();
  const notYet = [s.writing > 0 && `${books(s.writing)} being written now`, s.unpaid > 0 && `${books(s.unpaid)} chosen but not bought yet`].filter(Boolean).join(", and ");
  return (
    <div className="space-y-6">
      <Link href="/admin/stories" className="ss-link body-s inline-flex min-h-11 items-center">
        ← Story counts
      </Link>
      <div>
        <h1 className="heading" data-testid="story-count">
          {s.stories.toLocaleString("en-US")} {s.stories === 1 ? "story" : "stories"} written
        </h1>
        <p className="mt-2 break-words">
          <EmailText email={s.email} />
          {(s.admin || s.tester) && <span className="text-ink-muted"> · {s.admin ? "Admin" : "Tester"}</span>}
        </p>
        {s.deleted > 0 && (
          <p className="body-s mt-1 text-ink-muted">
            {s.deleted} of them {s.deleted === 1 ? "was" : "were"} in {s.deleted === 1 ? "a book" : "books"} deleted since.
          </p>
        )}
        {notYet && <p className="body-s mt-1 text-ink-muted">Not counted: {notYet}.</p>}
      </div>
      {s.books.length > 0 && (
        <ul className={LIST} data-testid="stories-of">
          {s.books.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
              <span className="min-w-0 break-words">
                <span className="font-semibold text-ink">{b.title}</span>
                <span className="block text-sm text-ink-muted">
                  {b.story !== b.title && `${b.story} · `}started {times.moment(b.startedAt, "date")}
                </span>
              </span>
              <span className={bookStatusPill(b.status)}>{bookStatusLabel(b.status)}</span>
            </li>
          ))}
        </ul>
      )}
      {s.kept > s.books.length && <p className="body-s text-ink-muted">Showing the newest {s.books.length} of {s.kept}.</p>}
    </div>
  );
}
