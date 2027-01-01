import { PRINT_TIME } from "@/lib/legal/printTime";
import { LOOK_OVER_HOURS } from "@/lib/books/lookOver";
import Link from "next/link";
import type { ReactNode } from "react";
import { getOptionalUser } from "@/lib/auth";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { BOOK_FOR_LABEL, orderLabel, showsArrival, type Labelled } from "@/lib/orders/status";
import { CATEGORIES, isCategory, SUPPORT_CATEGORIES, type SupportCategory } from "@/lib/support/categories";
import { MAX_SUPPORT_PHOTOS, turnstileEnabled } from "@/lib/support/service";
import { ContactForm } from "@/components/ContactForm";
import { EstimatedArrival } from "@/components/EstimatedArrival";
import { EmailText } from "@/components/EmailText";

export const dynamic = "force-dynamic";
export const metadata = { title: "Contact us | StoryStar", description: "Questions about a book, an order, your account or your privacy: the quickest answer first, then a message straight to us." };

type SP = { topic?: string; order?: string; book?: string; ref?: string; from?: string };

/**
 * The answer most parents need for each choice, from their own account where we can. Shown before the form.
 * The claim windows (21 days for damage, 45 for a lost book) and the rule that an order at the printer can't be cancelled
 * or changed (except cancelling a late order, Terms sections 10 and 12) are the same as on the Shipping and Terms
 * pages: change them in all three places.
 */
function SelfServe({ topic, signedIn, orders, books, errorRef }: { topic: SupportCategory; signedIn: boolean; orders: OrderRow[]; books: BookRow[]; errorRef?: string }): ReactNode {
  const signIn = (
    <p className="body-s text-ink-muted">
      <Link href="/signin" className="ss-link">
        Sign in
      </Link>{" "}
      to see your orders and their tracking here.
    </p>
  );
  switch (topic) {
    case "where":
      return (
        <div className="space-y-3">
          <p>
            Lulu, our print partner, makes each book to order. Printing can be {PRINT_TIME}. Then it travels by the option you chose. Your order page shows each step, the
            tracking link once it ships and the estimated arrival date. The <Link href="/shipping#lost-or-late-packages" className="ss-link">Shipping page</Link> explains delays and what happens if a parcel goes
            missing.
          </p>
          <p>
            If it hasn&apos;t arrived by the latest date you were given, tell us below no later than 45 days after it shipped. Spotted a mistake in the address? Tell us straight away: Lulu can sometimes
            change the address before the book ships, but it can&apos;t promise to.
          </p>
          {signedIn ? (
            orders.length ? (
              <ul className="m-0 list-none space-y-2 p-0" data-testid="contact-orders">
                {orders.slice(0, 5).map((o) => (
                  <li key={o.id} className="ss-card ss-card--sunk body-s space-y-1 p-4">
                    <p className="m-0 font-semibold">
                      <Link href={`/orders/${o.id}`} className="ss-link">
                        {o.bookTitle || "Your book"}
                      </Link>{" "}
                      <span className="font-normal text-ink-muted">· order {o.id.slice(-8).toUpperCase()}</span>
                    </p>
                    <p className="m-0">{orderLabel(o)}</p>
                    {o.trackingUrl && (
                      <p className="m-0">
                        <a href={o.trackingUrl} className="ss-link" target="_blank" rel="noreferrer">
                          Track the parcel
                        </a>
                      </p>
                    )}
                    {o.estimatedArrival && showsArrival(o.status) && <EstimatedArrival orderId={o.id} day={o.estimatedArrival} shipped={o.status === "shipped"} short />}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="body-s text-ink-muted">You haven&apos;t ordered a printed book yet.</p>
            )
          ) : (
            signIn
          )}
        </div>
      );
    case "damaged":
      return (
        <div className="space-y-3">
          <p>
            If your book arrives damaged, has a printing or binding fault, or is the wrong book, we ask Lulu, our print partner, to replace it for you. Lulu decides each case from photos of the problem. Please tell us
            within 21 days of the date it shipped, and keep the book and its box until you hear from us.
          </p>
          <p className="body-s text-ink-muted">
            Small color differences from your screen and slight shifts on the page are normal in printing on demand. A spelling mistake, a name typed wrong or a picture that was in the book isn&apos;t a printing fault.{" "}
            <Link href="/shipping#printing-problems-and-normal-variation" className="ss-link">
              What counts as a fault
            </Link>
          </p>
        </div>
      );
    case "changes":
      return (
        <div className="space-y-3">
          <p>
            Before you approve it for printing, you can change it yourself: open the book, choose Edit pages, then change the words on any page or redraw its picture. Before the pictures are drawn you can also ask for the whole story to
            be rewritten.
          </p>
          <p>You have {LOOK_OVER_HOURS} hours for that once a book you bought is finished. Then, or as soon as you approve it, Lulu prints the book exactly as it is, so a change means a new copy. Tell us below if something went wrong that you couldn&apos;t fix.</p>
          {signedIn && books.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0" data-testid="contact-books">
              {books.slice(0, 6).map((b) => (
                <li key={b.id}>
                  <Link href={`/books/${b.id}`} className="ss-btn ss-btn--secondary ss-btn--sm">
                    {nameOf(b)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      );
    case "billing":
      return (
        <div className="space-y-3">
          <p>
            Each order in <Link href="/orders" className="ss-link">Your orders</Link> shows what you paid for it. Payments are taken by Stripe, so we never see your full card number.
          </p>
          <p>
            You can cancel a book for a full refund until you approve its words. After that it is made for one child, so we can&apos;t refund a change of mind. If a book arrives damaged or misprinted, we make the claim with Lulu for you, and if a charge went wrong we put it
            right. The <Link href="/terms#cancellations-and-refunds" className="ss-link">refund rules</Link> are in our Terms.
          </p>
          <p>
            Once a book is with the printer, the order can&apos;t be cancelled or changed. The only exception to cancelling is an order that is running late: if we tell you it won&apos;t ship in time, you can cancel it for a
            full refund before it ships. Spotted a mistake in the shipping address? Tell us below straight away: Lulu can sometimes change the address before the book ships, but it can&apos;t promise to.
          </p>
          <p className="body-s text-ink-muted">Charged twice? Choose that below and we&apos;ll look at it first.</p>
        </div>
      );
    case "account":
      return (
        <div className="space-y-3">
          <p>
            StoryStar signs you in with a link or a 6-digit code we email you, and each works once. On a phone&apos;s Home Screen app, type the code there, since the link opens in
            your browser instead. If yours has expired or gone missing,{" "}
            <Link href="/signin" className="ss-link">ask for a new one</Link>, and check your spam folder.
          </p>
          <p>New accounts can wait for a quick approval before they can make a book. You&apos;ll get an email as soon as yours is ready.</p>
        </div>
      );
    case "privacy":
      return (
        <div className="space-y-3">
          <p>Most of this you can do yourself, straight away:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              Delete photos or a character under Photos &amp; character on that child&apos;s page, or everything about them with Delete everything at the bottom of their page.
            </li>
            <li>Delete a book with Delete this book at the bottom of its page, unless a print order still needs it.</li>
            <li>
              Delete your whole account from your <Link href="/account" className="ss-link">Account page</Link>.
            </li>
            <li>
              Read what we collect, where photos go and how long we keep things in our <Link href="/privacy" className="ss-link">privacy policy</Link>.
            </li>
          </ul>
          <p className="body-s text-ink-muted">Anything else, or a copy of your data, ask below. We handle privacy requests before almost anything else.</p>
        </div>
      );
    case "safety":
      return <p>Tell us what you saw and where. We look at these before anything else.</p>;
    case "other":
      return errorRef ? (
        <p>
          Tell us what you were doing when it went wrong. We&apos;ll send the error reference <span className="break-words font-semibold">{errorRef}</span> with your message so we can find it in our logs.
        </p>
      ) : (
        <p>Ideas, partnerships, press or anything we haven&apos;t listed: tell us below and it comes straight to us.</p>
      );
  }
}

type OrderRow = Labelled & { id: string; bookTitle: string; trackingUrl: string | null; estimatedArrival: string | null };
const BOOK = { id: true, title: true, preview: { select: { title: true } } } satisfies Prisma.BookSelect;
type BookRow = Prisma.BookGetPayload<{ select: typeof BOOK }>;
/** Its title, or the one on its first pages while it isn't bought (lib/books/preview.ts). */
const nameOf = (b: BookRow) => b.title || b.preview?.title || "Untitled book";

/** Contact us: pick what it's about, see the quickest answer, and only then write to us (plan: contact page triage). */
export default async function ContactPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const user = await getOptionalUser();
  const cfg = getConfig();
  const topic = isCategory(sp.topic) ? sp.topic : null;
  const orderSelect = { id: true, bookTitle: true, status: true, prepaid: true, printApprovedAt: true, paymentProvider: true, book: BOOK_FOR_LABEL, trackingUrl: true, estimatedArrival: true } as const;
  const [orders, books]: [OrderRow[], BookRow[]] = user
    ? await Promise.all([
        db.order.findMany({ where: { userId: user.id, paidAt: { not: null } }, orderBy: { createdAt: "desc" }, take: 10, select: orderSelect }),
        db.book.findMany({ where: { userId: user.id }, orderBy: { updatedAt: "desc" }, take: 20, select: BOOK }),
      ])
    : [[], []];
  // A link from an older order or book still picks it (same ownership rules as the server).
  if (user && sp.order && !orders.some((o) => o.id === sp.order)) {
    const extra = await db.order.findFirst({ where: { id: sp.order, userId: user.id, paidAt: { not: null } }, select: orderSelect });
    if (extra) orders.unshift(extra);
  }
  if (user && sp.book && !books.some((b) => b.id === sp.book)) {
    const extra = await db.book.findFirst({ where: { id: sp.book, userId: user.id }, select: BOOK });
    if (extra) books.unshift(extra);
  }
  // Keep the order, book, error reference and page they came from as they change topic.
  const carry = new URLSearchParams(Object.entries({ order: sp.order, book: sp.book, ref: sp.ref, from: sp.from }).filter((e): e is [string, string] => !!e[1]));
  const href = (t: SupportCategory) => `/contact?${new URLSearchParams([["topic", t], ...carry]).toString()}#help`;
  const info = topic ? CATEGORIES[topic] : null;

  return (
    <article className="mx-auto max-w-3xl space-y-10 text-[17px] leading-[26px]">
      <header className="space-y-3">
        <p className="eyebrow">Contact us</p>
        <h1 className="display-l break-words">How can we help?</h1>
        <p className="text-ink-muted">
          Pick what it&apos;s about and we&apos;ll show you the quickest answer first. If that doesn&apos;t do it, send us a message: it comes straight to us, and we reply {cfg.SUPPORT_RESPONSE_TIME}.
        </p>
      </header>

      <nav aria-label="What is it about?">
        <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2" data-testid="contact-topics">
          {SUPPORT_CATEGORIES.map((t) => {
            const on = t === topic;
            return (
              <li key={t}>
                <Link
                  href={href(t)}
                  aria-current={on ? "true" : undefined}
                  data-testid={`topic-${t}`}
                  className={`ss-option h-full min-w-0 flex-col items-start gap-1 no-underline ${on ? "border-2 border-delft bg-delft-wash" : ""}`}
                >
                  <span className="font-semibold text-ink">{CATEGORIES[t].label}</span>
                  <span className={`body-s ${on ? "text-ink" : "text-ink-muted"}`}>{CATEGORIES[t].hint}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {topic && info && (
        <section id="help" className="scroll-mt-6 space-y-6" aria-labelledby="help-title">
          <div className="ss-card ss-card--piped space-y-3">
            <h2 id="help-title" className="title">
              {info.label}
            </h2>
            <SelfServe topic={topic} signedIn={!!user} orders={orders} books={books} errorRef={sp.ref?.slice(0, 80)} />
          </div>
          <div className="ss-card space-y-4">
            <h2 className="title">{topic === "safety" || topic === "other" ? "Send us a message" : "Still need help? Send us a message"}</h2>
            <ContactForm
              category={topic}
              info={info}
              signedIn={!!user}
              orders={orders.map((o) => ({ id: o.id, label: `${o.bookTitle || "Your book"} · order ${o.id.slice(-8).toUpperCase()} · ${orderLabel(o)}` }))}
              books={books.map((b) => ({ id: b.id, label: nameOf(b) }))}
              defaults={{
                orderId: orders.some((o) => o.id === sp.order) ? sp.order : undefined,
                bookId: books.some((b) => b.id === sp.book) ? sp.book : undefined,
                fromPath: sp.from?.startsWith("/") ? sp.from.slice(0, 200) : undefined,
                errorRef: sp.ref?.slice(0, 80),
              }}
              turnstileSiteKey={!user && turnstileEnabled() ? cfg.TURNSTILE_SITE_KEY : undefined}
              maxPhotos={MAX_SUPPORT_PHOTOS}
            />
          </div>
        </section>
      )}

      {cfg.SUPPORT_EMAIL && (
        <p className="body-s text-ink-muted">
          You can also email us at{" "}
          <a href={`mailto:${cfg.SUPPORT_EMAIL}`} className="ss-link">
            <EmailText email={cfg.SUPPORT_EMAIL} />
          </a>
          .
        </p>
      )}
    </article>
  );
}
