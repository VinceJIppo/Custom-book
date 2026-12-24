import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { bookletLinks, listBooklets } from "@/lib/books/booklets";
import { bookThumbs } from "@/lib/books/thumbs";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { CounterSteps } from "@/components/BookletSection";
import { DownloadIcon } from "@/components/DownloadIcon";
import { RefreshButton } from "@/components/RefreshButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "FedEx booklets | StoryStar" };

/** How long the download links work: time to save every book's files in one go. */
const LINK_SECONDS = 3600;
const DOWNLOAD = "ss-btn ss-btn--secondary ss-btn--sm";

/** Every finished book of the signed-in admin's own account, with its booklet files for a FedEx Office counter. */
export default async function AdminBooklets() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const lines = await listBooklets(me.id);
  const thumbs = await bookThumbs(lines.map((l) => ({ id: l.bookId, coverImageKey: l.coverImageKey })));
  const rows = await Promise.all(lines.map(async (l) => ({ ...l, links: l.state === "ready" ? await bookletLinks(l.booklet, l.title, LINK_SECONDS) : null })));
  const ready = lines.flatMap((l) => (l.state === "ready" ? [l.booklet] : []));
  const sizes = new Set(ready.map((b) => `${b.widthIn} x ${b.heightIn} inches`));

  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">FedEx booklets</h1>
        <p className="mt-2 text-ink-muted" data-testid="booklets-ready">
          {lines.length ? `${ready.length} of ${lines.length} finished ${lines.length === 1 ? "book" : "books"} ready to print. Each has two files: the cover and the inside.` : "No finished books in your account yet. Each one shows up here once it's done."}
        </p>
      </div>

      {ready.length > 0 && (
        <details className="ss-card ss-card--sunk min-w-0">
          <summary className="ss-summary title">What to tell the counter</summary>
          <div className="mt-3">
            <CounterSteps size={sizes.size === 1 ? [...sizes][0] : null} />
          </div>
        </details>
      )}

      {lines.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <RefreshButton />
          <p className="body-s min-w-0 flex-1 basis-56 text-ink-muted">Download links work for an hour. Refresh for new ones.</p>
        </div>
      )}

      <ul className="grid gap-4 lg:grid-cols-2" data-testid="booklets">
        {rows.map((l) => (
          <li key={l.bookId} className="ss-card min-w-0">
            <div className="flex items-start gap-4">
              <span className="block h-20 w-20 shrink-0 overflow-hidden rounded-[var(--radius-book)] bg-paper-sunk" aria-hidden="true">
                {thumbs[l.bookId] && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumbs[l.bookId]} alt="" loading="lazy" className="h-full w-full object-cover" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="title break-words">{l.title}</h2>
                {l.state === "ready" && (
                  <p className="body-s mt-1 text-ink-muted">
                    {l.booklet.widthIn} x {l.booklet.heightIn} inches · cover 1 sheet · inside {l.booklet.insideSheets} sheets
                  </p>
                )}
                {l.state === "making" && <p className="body-s mt-1 text-delft">Being made now. This takes a few minutes.</p>}
                {l.state === "waiting" && <p className="body-s mt-1 text-ink-muted">Not ready yet. It is made on its own, one book at a time, usually within a few hours.</p>}
                {l.state === "problem" && <p className="body-s mt-1 font-semibold text-ink">{l.message}</p>}
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
              {l.links && (
                <>
                  <a href={l.links.coverUrl} className={DOWNLOAD} aria-label={`Cover PDF for ${l.title}`} data-testid="booklet-cover">
                    <DownloadIcon />
                    Cover PDF
                  </a>
                  <a href={l.links.insideUrl} className={DOWNLOAD} aria-label={`Inside PDF for ${l.title}`} data-testid="booklet-inside">
                    <DownloadIcon />
                    Inside PDF
                  </a>
                </>
              )}
              <Link href={`/books/${l.bookId}/print`} className="ss-link body-s inline-flex min-h-11 items-center" aria-label={`Print files for ${l.title}`}>
                Print files
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
