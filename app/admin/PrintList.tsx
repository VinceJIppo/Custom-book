import Link from "next/link";
import type { BookletLine } from "@/lib/books/booklets";
import { DownloadIcon } from "@/components/DownloadIcon";
import { RefreshButton } from "@/components/RefreshButton";

/** How long the download links on these pages work: time to save every book's file in one go. */
export const LINK_SECONDS = 3600;

/** What a finished book offers: its size and sheets in words, and its files. */
export interface PrintOffer {
  about: string[];
  files: Array<{ label: string; url: string; testId: string }>;
}

/** The books of an admin's print page, one card each: where it stands and its downloads (`offers`, by book). */
export function PrintList({ lines, thumbs, offers, testId }: { lines: BookletLine[]; thumbs: Record<string, string>; offers: Record<string, PrintOffer>; testId: string }) {
  if (!lines.length) return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <RefreshButton />
        <p className="body-s min-w-0 flex-1 basis-56 text-ink-muted">Download links work for an hour. Refresh for new ones.</p>
      </div>

      <ul className="grid gap-4 lg:grid-cols-2" data-testid={testId}>
        {lines.map((l) => {
          const offer = offers[l.bookId];
          return (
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
                  {offer?.about.map((line, i) => (
                    <p key={line} className={`body-s text-ink-muted ${i ? "" : "mt-1"}`}>
                      {line}
                    </p>
                  ))}
                  {l.state === "making" && <p className="body-s mt-1 text-delft">Being made now. This takes a few minutes.</p>}
                  {l.state === "waiting" && <p className="body-s mt-1 text-ink-muted">Not ready yet. It is made on its own, one book at a time, usually within a few hours.</p>}
                  {l.state === "problem" && <p className="body-s mt-1 font-semibold text-ink">{l.message}</p>}
                </div>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
                {offer?.files.map((f) => (
                  <a key={f.testId} href={f.url} className="ss-btn ss-btn--secondary ss-btn--sm" aria-label={`${f.label} for ${l.title}`} data-testid={f.testId}>
                    <DownloadIcon />
                    {f.label}
                  </a>
                ))}
                <Link href={`/books/${l.bookId}/print`} className="ss-link body-s inline-flex min-h-11 items-center" aria-label={`Print files for ${l.title}`}>
                  Print files
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
