import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { bookletLink, listHomePrints } from "@/lib/books/booklets";
import type { Printout } from "@/lib/books/export";
import { bookThumbs } from "@/lib/books/thumbs";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { LINK_SECONDS, PrintList, type PrintOffer } from "@/app/admin/PrintList";

export const dynamic = "force-dynamic";
export const metadata = { title: "Home printing | StoryStar" };

const about = (name: string, f: Printout) => `${name}: ${f.widthIn} x ${f.heightIn} inches, ${f.sheets} sheets`;

/** Every finished book of the signed-in admin's own account, laid out for letter paper in two sizes, and how to put it together. */
export default async function AdminHomePrinting() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const lines = await listHomePrints(me.id);
  const thumbs = await bookThumbs(lines.map((l) => ({ id: l.bookId, coverImageKey: l.coverImageKey })));
  const offers = Object.fromEntries(
    await Promise.all(
      lines
        .flatMap((l) => (l.state === "ready" && l.booklet.home ? [{ ...l, ...l.booklet.home }] : []))
        .map(async ({ bookId, title, large, small }): Promise<[string, PrintOffer]> => [
          bookId,
          {
            about: [about("Large", large), about("Small", small)],
            files: [
              { label: "Large PDF", url: await bookletLink(large, title, LINK_SECONDS, "home-large"), testId: "home-large" },
              { label: "Small PDF", url: await bookletLink(small, title, LINK_SECONDS, "home-small"), testId: "home-small" },
            ],
          },
        ]),
    ),
  );
  const ready = Object.keys(offers).length;

  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">Home printing</h1>
        <p className="mt-2 text-ink-muted" data-testid="home-ready">
          {lines.length ? `${ready} of ${lines.length} finished ${lines.length === 1 ? "book" : "books"} ready for regular 8.5 x 11 paper. Each file has the cover and every page.` : "No finished books in your account yet. Each one shows up here once it's done."}
        </p>
      </div>

      {ready > 0 && (
        <details className="ss-card ss-card--sunk min-w-0">
          <summary className="ss-summary title">How to print and staple</summary>
          <div className="body-s mt-3 space-y-4" data-testid="home-steps">
            <div>
              <p className="font-semibold">Large</p>
              <p className="text-ink-muted">One page of the book on each side of the paper. The easiest to read and to put together.</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li>Print in color on both sides. Flip on the long edge.</li>
                <li>Stack the sheets in order with the cover on top. Put three staples down the white strip on the left, about a quarter inch in. On heavy paper that takes a heavy duty stapler.</li>
                <li>Cut the other three sides at the marks, or leave the white border.</li>
              </ul>
            </div>
            <div>
              <p className="font-semibold">Small</p>
              <p className="text-ink-muted">A folded booklet on half the paper. Good for checking a story before you order it.</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li>Print in color on both sides. Flip on the short edge.</li>
                <li>The pages are already in booklet order. Leave booklet printing off.</li>
                <li>Keep the sheets in order, fold them in half together and staple on the fold. That takes a long reach stapler.</li>
                <li>Cut the three open sides at the marks.</li>
              </ul>
            </div>
            <div>
              <p className="font-semibold">For both</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li>Choose letter paper at 100% or actual size. If your printer shrinks it a little, the marks still line up.</li>
                <li>Heavier paper (28 or 32 lb) keeps pictures from showing through.</li>
                <li>If your printer only prints one side, print the odd pages, put the stack back in and print the even pages. Try it with pages 3 to 6 first, to see which way the paper goes back in.</li>
                <li>On an iPhone, open the downloaded file, tap Share and then Print.</li>
                <li>Every page is full color, which uses a lot of ink. Print one book before the rest.</li>
              </ul>
            </div>
          </div>
        </details>
      )}

      <PrintList lines={lines} thumbs={thumbs} offers={offers} testId="home-prints" />
    </div>
  );
}
