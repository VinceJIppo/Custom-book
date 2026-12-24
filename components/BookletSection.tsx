import type { BookletState } from "@/lib/books/export";
import { BOOKLET_SHEET } from "@/lib/print/geometry";
import { DownloadIcon } from "./DownloadIcon";

type Booklet = Exclude<BookletState, { state: "ready" }> | (Extract<BookletState, { state: "ready" }> & { url: string });

const PAPER = `${BOOKLET_SHEET.heightIn} x ${BOOKLET_SHEET.widthIn}`;

/** What to say at the print shop's counter. `size`: the finished size, or null when books differ and each says its own. */
export function CounterSteps({ size }: { size: string | null }) {
  return (
    <>
      <ul className="body-s mt-1 list-disc space-y-1 pl-5" data-testid="booklet-steps">
        <li>One stapled booklet from one file. {size ? `Finished size ${size}.` : "The finished size is under each book's name."}</li>
        <li>Print on {PAPER} inch paper at 100% actual size. Do not fit to page.</li>
        <li>Color on both sides. Flip on the short edge.</li>
        <li>The pages are already in booklet order. Leave booklet printing off.</li>
        <li>The first sheet (pages 1 and 2) is the cover: print it on 100 lb gloss cover, and the rest on gloss text. If they can&apos;t mix papers, print every sheet on gloss text.</li>
        <li>Crease the cover, fold, staple on the fold, then trim to the crop marks.</li>
        <li>One proof first, please.</li>
      </ul>
      <p className="body-s mt-3 text-ink-muted">Call first: not every store staples on the fold and trims all three open sides. Ask for the full price too.</p>
    </>
  );
}

/** Admins, on the print files page: the book as a stapled booklet to print at a FedEx Office counter, and what to say there. */
export function BookletSection({ bookId, exportId, booklet, canMake, action }: { bookId: string; exportId: string; booklet: Booklet; canMake: boolean; action: (fd: FormData) => Promise<void> }) {
  return (
    <div className="ss-card ss-card--sunk min-w-0" data-testid="booklet">
      <h3 className="title">3. Print it at FedEx Office</h3>
      {booklet.state !== "ready" && (
        <p className="body-s text-ink-muted">
          Lays the book out as a stapled booklet on {PAPER} inch paper, with marks to cut on. Take the file to the staffed counter. Online orders and self-service leave a white border.
        </p>
      )}
      {booklet.state === "failed" && <p className="ss-note ss-note--error mt-3">Making the booklet failed: {booklet.message}</p>}
      {booklet.state === "making" && <p className="mt-2 animate-pulse text-delft">Making the booklet...</p>}
      {(booklet.state === "none" || booklet.state === "failed") && (
        <form action={action} className="mt-3 flex flex-wrap items-center gap-3">
          <input type="hidden" name="bookId" value={bookId} />
          <input type="hidden" name="exportId" value={exportId} />
          <button disabled={!canMake} className="ss-btn ss-btn--secondary" data-testid="make-booklet">
            {booklet.state === "failed" ? "Try again" : "Make FedEx booklet"}
          </button>
          {!canMake && <span className="body-s text-ink-muted">Fix the preflight problems first.</span>}
        </form>
      )}
      {booklet.state === "ready" && (
        <>
          <div className="mt-3 flex flex-wrap gap-3">
            <a href={booklet.url} className="ss-btn ss-btn--secondary ss-btn--sm h-auto min-h-11 max-w-full py-2 text-center" data-testid="download-booklet">
              <DownloadIcon />
              Booklet PDF ({booklet.sheets} sheets)
            </a>
          </div>
          <p className="mt-4 font-semibold">What to tell the counter</p>
          <CounterSteps size={`${booklet.widthIn} x ${booklet.heightIn} inches`} />
        </>
      )}
    </div>
  );
}
