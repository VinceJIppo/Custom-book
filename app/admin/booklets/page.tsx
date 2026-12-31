import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { bookletLink, listBooklets } from "@/lib/books/booklets";
import { bookThumbs } from "@/lib/books/thumbs";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { LINK_SECONDS, PrintList, type PrintOffer } from "@/app/admin/PrintList";
import { CounterSteps } from "@/components/BookletSection";

export const dynamic = "force-dynamic";
export const metadata = { title: "FedEx booklets | StoryStar" };

/** Every finished book of the signed-in admin's own account, with its booklet file for a FedEx Office counter. */
export default async function AdminBooklets() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const lines = await listBooklets(me.id);
  const thumbs = await bookThumbs(lines.map((l) => ({ id: l.bookId, coverImageKey: l.coverImageKey })));
  const ready = lines.flatMap((l) => (l.state === "ready" ? [l] : []));
  const offers = Object.fromEntries(
    await Promise.all(
      ready.map(async ({ bookId, title, booklet: b }): Promise<[string, PrintOffer]> => [
        bookId,
        { about: [`${b.widthIn} x ${b.heightIn} inches · ${b.sheets} sheets with the cover`], files: [{ label: "Download PDF", url: await bookletLink(b, title, LINK_SECONDS), testId: "booklet-download" }] },
      ]),
    ),
  );
  const sizes = new Set(ready.map(({ booklet: b }) => `${b.widthIn} x ${b.heightIn} inches`));

  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">FedEx booklets</h1>
        <p className="mt-2 text-ink-muted" data-testid="booklets-ready">
          {lines.length ? `${ready.length} of ${lines.length} finished ${lines.length === 1 ? "book" : "books"} ready to print. Each is one file with the cover and every page.` : "No finished books in your account yet. Each one shows up here once it's done."}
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

      <PrintList lines={lines} thumbs={thumbs} offers={offers} testId="booklets" />
    </div>
  );
}
