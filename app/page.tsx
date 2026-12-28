import Link from "next/link";
import { db } from "@/lib/db";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { bookStatusLabel, bookStatusPill } from "@/lib/books/statusLabels";
import { getOptionalUser } from "@/lib/auth";
import { Landing } from "@/components/Landing";
import { publicMetadata } from "@/lib/shareMeta";
import { nextGiftDate } from "@/lib/orders/giftDates";
import { getConfig } from "@/lib/config";
import { Star } from "@/components/brand/Star";
import { titleBeforeWriting } from "@/lib/books/paid";
import { bookThumbs, portraits } from "@/lib/books/thumbs";
import { activeProviderNames } from "@/lib/providers/registry";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { drawingsWaiting } from "@/lib/characters/ready";
import { couponLabel } from "@/lib/coupons/rules";
import { savedCoupon } from "@/lib/coupons/service";
import { HomeScreenTip } from "@/components/HomeScreenTip";
import { HideTips } from "@/components/homeScreen/HideTips";
import { homeScreenTipsWanted } from "@/lib/homeScreen/tips";
import { sampleHrefs } from "@/lib/samples";

export const dynamic = "force-dynamic";

export const generateMetadata = () =>
  publicMetadata("/", "StoryStar | Picture books where your child is the star", "Upload one photo and your child becomes the hero of a hardcover picture book. Pick a story, add a dedication and see every page before it is printed.");

/** Monogram fills for children without a character picture (text on them is on-accent). */
const MONO = ["bg-ballet", "bg-buttercup", "bg-sage"];

export default async function Home({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  // Visitors who aren't signed in see the home page with example books.
  if (!(await getOptionalUser())) return <Landing signedIn={false} startHref="/signin" giftDate={nextGiftDate(new Date(), getConfig().GIFT_LEAD_DAYS)} samples={await sampleHrefs()} />;
  const user = await requireOnboardedUser();
  const { deleted } = await searchParams;
  const grownUps = await db.childProfile.findMany({ where: { userId: user.id, kind: "grownup" }, orderBy: { createdAt: "asc" } });
  const pets = await db.childProfile.findMany({ where: { userId: user.id, kind: "pet" }, orderBy: { createdAt: "asc" } });
  const kids = await db.childProfile.findMany({
    where: { userId: user.id, kind: "child" },
    orderBy: { createdAt: "asc" },
    include: { books: { orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true, createdAt: true, coverImageKey: true, options: true, themeSnapshot: true } } },
  });
  // A pet or a grandparent who stars in their own book gets a shelf too, after the children.
  const starPets = await db.childProfile.findMany({
    where: { userId: user.id, kind: { in: ["pet", "grownup"] }, books: { some: {} } },
    orderBy: { createdAt: "asc" },
    include: { books: { orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true, createdAt: true, coverImageKey: true, options: true, themeSnapshot: true } } },
  });
  const children = [...kids, ...starPets];
  // A book needs someone to star in it; the new-book page picks who (and explains when nobody can yet).
  const canStartBook = kids.length + grownUps.length + pets.length > 0;
  const providers = activeProviderNames();
  const [thumbs, faces, waiting, coupon, tips] = await Promise.all([bookThumbs(children.flatMap((c) => c.books)), portraits(children), drawingsWaiting(user.id), savedCoupon(user.id), homeScreenTipsWanted(user)]);
  // A returning parent with a book to read again: a quiet home screen tip below the shelves (lib/homeScreen/tips.ts).
  const homeScreenTip = tips && children.some((c) => c.books.some((b) => b.status === "ready"));

  return (
    <div className="space-y-10">
      {deleted === "missing" ? (
        <p className="ss-note" role="status">
          That book isn&apos;t on this account&apos;s bookshelf. It may have been deleted already.
        </p>
      ) : (
        deleted && (
          <p className="ss-note ss-note--success" role="status">
            {deleted === "book" ? "Your book has been deleted." : "That profile and everything about it has been deleted."}
          </p>
        )
      )}
      {/* New drawings waiting to be used: one page to look at them all and use them in one go. */}
      {waiting > 0 && (
        <p className="ss-note" role="status" data-testid="drawings-waiting">
          {waiting === 1 ? "A new drawing is ready for you to look at." : `${waiting} new drawings are ready for you to look at.`}{" "}
          <Link href="/family/ready" className="ss-link">
            See {waiting === 1 ? "it" : "them"}
          </Link>
        </p>
      )}

      {coupon?.ok && (
        <p className="ss-note" role="status" data-testid="coupon-saved">
          Your coupon is saved: {couponLabel(coupon.coupon)}. It comes off the price by itself when you buy a book.
        </p>
      )}

      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="eyebrow mb-3">My bookshelf</p>
          <h1 className="heading flex items-center gap-3">
            Your stars
            <span className="flex items-start gap-1">
              <Star className="h-5 w-5 rotate-[-12deg] text-buttercup" />
              <Star className="h-3 w-3 rotate-[18deg] text-persimmon" />
            </span>
          </h1>
          <p className="mt-2 max-w-md text-ink-muted">Make a picture book where a child you love is the star, then hold it in your hands as a hardcover.</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {/* The one primary action here: a new book for anyone in the family. On an empty shelf the
              big "Add family members" below takes it over, since a book needs someone to star in it. */}
          {canStartBook && (
            <Link href="/books/new" className={`ss-btn ${children.length ? "ss-btn--primary" : "ss-btn--secondary"} w-full sm:w-auto`} data-testid="make-new-book">
              <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              Make a new book
            </Link>
          )}
          <Link href="/people/new" className="ss-btn ss-btn--secondary" data-testid="add-family-members">
            Add family members
          </Link>
          <Link href="/examples" className="ss-link inline-flex min-h-11 items-center">
            See examples
          </Link>
        </div>
      </div>

      {children.length === 0 ? (
        <div className="ss-card ss-card--piped px-6 py-10 text-center sm:py-12">
          <div className="flex items-end justify-center gap-2" aria-hidden="true">
            <Star className="h-4 w-4 rotate-[-18deg] text-persimmon" />
            <Star className="h-8 w-8 rotate-[8deg] text-buttercup" />
            <Star className="h-5 w-5 rotate-[24deg] text-delft" />
          </div>
          <h2 className="title mt-4">No children yet</h2>
          <p className="mx-auto mt-2 max-w-md text-ink-muted">Start by adding your family: the child who stars in the book, and anyone you&apos;d like in the story with them.</p>
          <Link href="/people/new" className="ss-btn ss-btn--primary mt-6">
            Add family members
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          {children.map((c, ci) => (
            <section key={c.id} className="ss-card ss-card--piped" data-testid="child-shelf">
              <div className="flex flex-wrap items-center justify-between gap-4">
                {/* The name link stretches over the portrait and details, so the whole block is clickable. */}
                <div className="group relative flex min-w-0 items-center gap-4">
                  <span
                    aria-hidden="true"
                    className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full ring-[1.5px] ring-ballet ring-offset-[3px] ring-offset-paper-raised"
                  >
                    {faces[c.id] ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={faces[c.id].src}
                        alt=""
                        // Until the face picture is made (offline stand-in drawings never get one): the
                        // drawing's close-up, which is in its right-hand third.
                        className={faces[c.id].face ? "h-full w-full object-cover" : "absolute right-0 top-1/2 h-[185%] w-auto max-w-none -translate-y-[42%]"}
                      />
                    ) : (
                      <span className={`flex h-full w-full items-center justify-center font-display text-2xl text-on-accent ${MONO[ci % MONO.length]}`}>{(c.nickname || c.firstName).slice(0, 1)}</span>
                    )}
                  </span>
                  <div className="min-w-0">
                    <h2 className="title break-words">
                      <Link href={`/children/${c.id}/character`} className="after:absolute after:inset-0 group-hover:text-delft">
                        {c.nickname || c.firstName}
                      </Link>
                    </h2>
                    <p className="body-s text-ink-muted">
                      {c.kind === "pet" ? (c.species ?? "Pet").replace(/^./, (x) => x.toUpperCase()) : c.kind === "grownup" ? (c.relationship ?? "Grown-up").replace(/^./, (x) => x.toUpperCase()) : c.newborn ? "Newborn" : `Age ${c.age}`} · {c.books.length} {c.books.length === 1 ? "book" : "books"}
                    </p>
                  </div>
                </div>
                <Link href={`/books/new?childId=${c.id}`} className="ss-btn ss-btn--secondary ss-btn--sm">
                  New book
                </Link>
              </div>
              {c.books.length > 0 && (
                <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-5">
                  {c.books.map((b) => (
                    <li key={b.id} className="min-w-0">
                      <Link href={`/books/${b.id}`} className="group block">
                        <span className="relative block transition-transform group-hover:-translate-y-1">
                          <span className="block aspect-square overflow-hidden rounded-[var(--radius-book)] bg-paper-sunk">
                            {thumbs[b.id] ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={thumbs[b.id]} alt="" className="h-full w-full object-cover" />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center p-3 text-center font-display text-sm text-ink-muted">{b.status === "story_review" ? "Story ready to read" : b.status === "unpaid" ? "Ready when you are" : "Painting..."}</span>
                            )}
                          </span>
                          {/* Spine and resting shadow, drawn over the picture. */}
                          <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[var(--radius-book)] shadow-book" />
                        </span>
                        <span className="mt-3 block font-display text-[17px] leading-[22px] break-words group-hover:text-delft">{b.status === "unpaid" ? titleBeforeWriting(b) : (b.title ?? "New story")}</span>
                        <span className={`mt-1.5 ${bookStatusPill(b.status)}`}>{bookStatusLabel(b.status)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          {/* Hidden inside the home screen app (ss-home-tip). "Make a new book" stays the one persimmon button. */}
          {homeScreenTip && (
            <HomeScreenTip label={null} dismiss={<HideTips />} testId="home-tip">
              Keep your bookshelf one tap away on your phone&apos;s home screen.
            </HomeScreenTip>
          )}
        </div>
      )}

      <section className="space-y-4" data-testid="grownups">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="title">Family &amp; friends</h2>
            <p className="body-s mt-1 text-ink-muted">
              {FAMILY_EXTRAS_LIVE
                ? "Grown-ups and pets who can join the children in their stories: a secret-superhero mom, what Grandpa does at work, the dog who steals socks..."
                : "Grown-ups who can join the children in their stories: a secret-superhero mom, what Grandpa does at work..."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/people/new" className="ss-btn ss-btn--secondary ss-btn--sm">
              Add a grown-up
            </Link>
            {FAMILY_EXTRAS_LIVE && (
              <Link href="/people/new?add=pet" className="ss-btn ss-btn--secondary ss-btn--sm">
                Add a pet
              </Link>
            )}
          </div>
        </div>
        {grownUps.length + pets.length > 0 && (
          <div className="flex flex-wrap gap-3">
            {/* Grown-ups first, then pets (name plus what kind of animal). */}
            {[...grownUps.map((g) => ({ p: g, detail: g.relationship })), ...pets.map((p) => ({ p, detail: p.species }))].map(({ p, detail }) => (
              <Link
                key={p.id}
                href={`/children/${p.id}/character`}
                className="inline-flex min-h-11 max-w-full flex-wrap items-baseline gap-x-2 rounded-[var(--radius-md)] border border-line bg-paper-raised px-4 py-2.5 transition-colors hover:border-delft"
              >
                <span className="font-semibold">{p.nickname || p.firstName}</span> <span className="body-s text-ink-muted">{detail}</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {isAdminEmail(user.email) && (
        <p className="body-s text-ink-muted" data-testid="admin-providers">
          Admin only: stories by <b>{providers.story}</b>
          {providers.story !== "mock" && ` (${providers.storyModel})`}, pictures by <b>{providers.image}</b>, printing by <b>{providers.print}</b>.
          {providers.story === "mock" && " Stories use the offline template until an Anthropic key is set."}
        </p>
      )}
    </div>
  );
}
