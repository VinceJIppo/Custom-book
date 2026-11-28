import Link from "next/link";
import type { ReactNode } from "react";
import { getOptionalUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { STATUS_LABELS, type OrderStatus } from "@/lib/orders/status";
import { CATEGORIES, isCategory, SUPPORT_CATEGORIES, type SupportCategory } from "@/lib/support/categories";
import { MAX_SUPPORT_PHOTOS, turnstileEnabled } from "@/lib/support/service";
import { ContactForm } from "@/components/ContactForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Contact us | StoryStar", description: "Questions about a book, an order, your account or your privacy: the quickest answer first, then a message straight to us." };

type SP = { topic?: string; order?: string; book?: string; ref?: string; from?: string };

const arrival = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

/** The answer most parents need for each choice, from their own account where we can. Shown before the form. */
function SelfServe({ topic, signedIn, orders, books }: { topic: SupportCategory; signedIn: boolean; orders: OrderRow[]; books: BookRow[] }): ReactNode {
  const signIn = (
    <p className="body-s text-ink-muted">
      <Link href="/signin" className="ss-link">
        Sign in
      </Link>{" "}
      to see your own orders and books here.
    </p>
  );
  switch (topic) {
    case "where":
      return (
        <div className="space-y-3">
          <p>
            Lulu, our print partner, prints each book in about 3 to 5 business days, then it travels by the option you chose. Your order page shows each step, the tracking link once it ships and the estimated arrival
            date. The <Link href="/shipping#lost-or-late-packages" className="ss-link">Shipping page</Link> explains delays and what happens if a parcel goes missing.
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
                    <p className="m-0">{STATUS_LABELS[o.status as OrderStatus] ?? o.status}</p>
                    {o.trackingUrl && (
                      <p className="m-0">
                        <a href={o.trackingUrl} className="ss-link" target="_blank" rel="noreferrer">
                          Track the parcel
                        </a>
                      </p>
                    )}
                    {o.estimatedArrival && o.status !== "delivered" && <p className="m-0 text-ink-muted">Estimated arrival: {arrival(o.estimatedArrival)}</p>}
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
            Lulu, our print partner, replaces books that arrive damaged, have a printing or binding fault, or turn out to be the wrong book. We make the claim for you. Please tell us within [REPORT WINDOW DAYS] days of
            the date it shipped, and keep the book and its box until you hear from us.
          </p>
          <p className="body-s text-ink-muted">
            Small color differences from your screen and slight shifts on the page are normal in printing on demand, and a spelling or picture in the book you approved isn&apos;t a printing fault.{" "}
            <Link href="/shipping#damaged-or-misprinted-books" className="ss-link">
              What counts as a fault
            </Link>
          </p>
        </div>
      );
    case "changes":
      return (
        <div className="space-y-3">
          <p>
            Before you order, you can change it yourself: open the book, choose Edit pages, then change the words on any page or redraw its picture. Before the pictures are drawn you can also ask for the whole story to
            be rewritten.
          </p>
          <p>Once a book is ordered, Lulu prints exactly what you approved, so a change means a new copy. Tell us below if something went wrong that you couldn&apos;t fix.</p>
          {signedIn && books.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0" data-testid="contact-books">
              {books.slice(0, 6).map((b) => (
                <li key={b.id}>
                  <Link href={`/books/${b.id}`} className="ss-btn ss-btn--secondary ss-btn--sm">
                    {b.title || "Untitled book"}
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
            Your <Link href="/credits" className="ss-link">Credits page</Link> shows your balance, when credits expire and every charge. Payments are taken by Stripe, so we never see your card number.
          </p>
          <p>
            Every book is made to order for one child, so we can&apos;t refund a change of mind, but we always put right a printing problem or a charge that went wrong. The{" "}
            <Link href="/terms#cancellations-and-refunds" className="ss-link">refund rules</Link> are in our Terms.
          </p>
          <p className="body-s text-ink-muted">Charged twice? Choose that below and we&apos;ll look at it first.</p>
        </div>
      );
    case "account":
      return (
        <div className="space-y-3">
          <p>
            StoryStar signs you in with a link we email you, and each link works once. If yours has expired or gone missing,{" "}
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
            <li>Delete photos, a character or everything about a child from that child&apos;s page.</li>
            <li>
              Delete your whole account from your <Link href="/account" className="ss-link">Account page</Link>.
            </li>
            <li>
              Read where photos go and how long they stay on the <Link href="/photo-privacy" className="ss-link">Photo privacy page</Link>.
            </li>
          </ul>
          <p className="body-s text-ink-muted">Anything else, or a copy of your data, ask below. We handle privacy requests before almost anything else.</p>
        </div>
      );
    case "safety":
      return <p>Tell us what you saw and where. We look at these before anything else.</p>;
    case "other":
      return null;
  }
}

type OrderRow = { id: string; bookTitle: string; status: string; trackingUrl: string | null; estimatedArrival: string | null };
type BookRow = { id: string; title: string | null };

/** Contact us: pick what it's about, see the quickest answer, and only then write to us (plan: contact page triage). */
export default async function ContactPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const user = await getOptionalUser();
  const cfg = getConfig();
  const topic = isCategory(sp.topic) ? sp.topic : null;
  const [orders, books] = user
    ? await Promise.all([
        db.order.findMany({ where: { userId: user.id, paidAt: { not: null } }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, bookTitle: true, status: true, trackingUrl: true, estimatedArrival: true } }),
        db.book.findMany({ where: { userId: user.id }, orderBy: { updatedAt: "desc" }, take: 20, select: { id: true, title: true } }),
      ])
    : [[] as OrderRow[], [] as BookRow[]];
  // Keep the order, book, error reference and page they came from as they change topic.
  const carry = new URLSearchParams(Object.entries({ order: sp.order, book: sp.book, ref: sp.ref, from: sp.from }).filter((e): e is [string, string] => !!e[1]));
  const href = (t: SupportCategory) => `/contact?${new URLSearchParams([["topic", t], ...carry]).toString()}#help`;
  const info = topic ? CATEGORIES[topic] : null;
  const replyTime = cfg.SUPPORT_RESPONSE_TIME ?? "[RESPONSE TIME]";

  return (
    <article className="mx-auto max-w-3xl space-y-10 text-[17px] leading-[26px]">
      <header className="space-y-3">
        <p className="eyebrow">Contact us</p>
        <h1 className="display-l break-words">How can we help?</h1>
        <p className="text-ink-muted">
          Pick what it&apos;s about and we&apos;ll show you the quickest answer first. If that doesn&apos;t do it, send us a message: it comes straight to us, and we reply {replyTime}.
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
                  className={`ss-option h-full min-w-0 flex-col items-start gap-1 no-underline ${on ? "border-2 border-delft" : ""}`}
                >
                  <span className="font-semibold text-ink">{CATEGORIES[t].label}</span>
                  <span className="body-s text-ink-muted">{CATEGORIES[t].hint}</span>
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
            <SelfServe topic={topic} signedIn={!!user} orders={orders} books={books} />
          </div>
          <div className="ss-card space-y-4">
            <h2 className="title">{topic === "safety" || topic === "other" ? "Send us a message" : "Still need help? Send us a message"}</h2>
            <ContactForm
              category={topic}
              info={info}
              signedIn={!!user}
              orders={orders.map((o) => ({ id: o.id, label: `${o.bookTitle || "Your book"} · order ${o.id.slice(-8).toUpperCase()} · ${STATUS_LABELS[o.status as OrderStatus] ?? o.status}` }))}
              books={books.map((b) => ({ id: b.id, label: b.title || "Untitled book" }))}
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
            {cfg.SUPPORT_EMAIL}
          </a>
          .
        </p>
      )}
    </article>
  );
}
