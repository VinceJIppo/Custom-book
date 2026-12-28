/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { getOptionalUser } from "@/lib/auth";
import { sampleStories } from "@/lib/samples";
import { publicMetadata } from "@/lib/shareMeta";
import { Star } from "@/components/brand/Star";

export const dynamic = "force-dynamic";
export const generateMetadata = () => publicMetadata("/examples", "Peek inside a StoryStar book", "Pages from a real StoryStar hardcover picture book, where the child is the hero of the story.");

/** Pages from a sample book made with StoryStar. Swap the files in public/examples/ to change them. */
const SAMPLE = {
  title: "Charlie and the Stream That Goes",
  spread: { src: "/examples/charlie/spread.jpg", alt: "A two-page spread: Charlie and her brothers by the stream" },
  pages: [
    { src: "/examples/charlie/title.jpg", alt: "The title page" },
    { src: "/examples/charlie/meadow.jpg", alt: "Charlie and her brothers in the meadow" },
    { src: "/examples/charlie/oak.jpg", alt: "Meeting woodland friends at the old oak" },
    { src: "/examples/charlie/stones.jpg", alt: "Crossing the stepping stones" },
    { src: "/examples/charlie/pond.jpg", alt: "A pink pond at sunset" },
    { src: "/examples/charlie/lantern.jpg", alt: "Friends on the log bench at night" },
  ],
};

/** Peek inside: pages from a real sample book. */
export default async function ExamplesPage() {
  const user = await getOptionalUser();
  const startHref = user ? "/books/new" : "/signin";
  const samples = await sampleStories();
  return (
    <div className="space-y-12">
      <div className="max-w-2xl">
        <p className="ss-eyebrow">Peek inside</p>
        <h1 className="ss-h1 !mb-4">Every page made just for them</h1>
        <p className="ss-lede">
          Pages from <span className="italic">{SAMPLE.title}</span>, a sample book starring a one-year-old and her big brothers. Every page is illustrated from the family&apos;s photos, with a story written to be read aloud.
        </p>
      </div>
      {samples.length > 0 && (
        <section data-testid="sample-books">
          <h2 className="ss-h2">Read a whole book</h2>
          <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6">
            {samples.map((s) => (
              <li key={s.id}>
                <Link href={s.href} className="ss-link block font-semibold">
                  <img src={s.cover} alt="" loading="lazy" className="mb-3 block aspect-square w-full rounded-[var(--radius-book)] object-cover shadow-book" />
                  {s.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <figure>
        <img src={SAMPLE.spread.src} alt={SAMPLE.spread.alt} className="block w-full rounded-[var(--radius-book)] shadow-book" />
      </figure>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6">
        {SAMPLE.pages.map((p) => (
          <li key={p.src} className="overflow-hidden rounded-[var(--radius-book)] bg-paper-raised shadow-book">
            <img src={p.src} alt={p.alt} loading="lazy" className="block aspect-square w-full object-cover" />
          </li>
        ))}
      </ul>
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
        <Link href={startHref} className="ss-btn ss-btn--primary">
          <Star />
          Make their book
        </Link>
        <Link href="/how-it-works#how" className="ss-link">
          How it works
        </Link>
      </div>
    </div>
  );
}
