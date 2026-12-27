import Link from "next/link";
import { getOptionalUser } from "@/lib/auth";
import { publicMetadata } from "@/lib/shareMeta";
import { Star } from "@/components/brand/Star";

export const dynamic = "force-dynamic";
export const generateMetadata = () => publicMetadata("/our-story", "Our story | StoryStar", "Why StoryStar exists: more joy and love in reading for kids of all ages.");

const BODY = "space-y-4 text-[17px] leading-[28px]";

/** Our story, in the owner's own words (no names, by the owner's wish). Told like one of the books: "Once upon a time". */
export default async function OurStoryPage() {
  const user = await getOptionalUser();
  const startHref = user ? "/books/new" : "/signin";
  return (
    <div className="space-y-16 sm:space-y-20">
      <header className="max-w-2xl">
        <p className="ss-eyebrow">Our story</p>
        <h1 className="ss-h1 !mb-0">It started with one more story</h1>
      </header>

      <section className={`max-w-2xl ${BODY}`} aria-labelledby="once">
        <h2 id="once" className="ss-h2">
          Once upon a time three kids
        </h2>
        <p>
          Once upon a time, there were three kids who would not go to sleep without a story. Not just any story. A story about <em>them</em>.
        </p>
        <p>
          So every night, their parents made one up. The kids rode dragons to school, found treasure under the couch cushions, and rescued the dog from a very polite pirate. And the moment &ldquo;The End&rdquo; came
          out, the begging started. &ldquo;One more story!&rdquo; &ldquo;The one where I drive the rocket!&rdquo; &ldquo;No, the dinosaur one!&rdquo;
        </p>
        <p>It was always one more story, and it was almost always a repeat.</p>
      </section>

      <section className={`max-w-2xl ${BODY}`} aria-labelledby="copy">
        <h2 id="copy" className="ss-h2">
          The heroes wanted their own copy
        </h2>
        <p>
          A story told out loud is gone by breakfast. The kids wanted to keep theirs. They wanted to curl up with their favorite adventures, flip back to the page where they saved the day, and point at themselves in
          the pictures.
        </p>
        <p>
          So their parents made it happen. They turned the stories into real hardcover picture books, illustrated from photos, with the kids right there on every page. That was the start of StoryStar.
        </p>
      </section>

      <section className="grid items-center gap-10 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]" aria-labelledby="heroes">
        <div className={BODY}>
          <h2 id="heroes" className="ss-h2">
            Heroes worth growing into
          </h2>
          <p>
            Kids love being the hero, so a StoryStar book lets them be the kind of hero worth becoming. A big brother teaches his little sister to be brave. A shy kid says hi first. Someone shares the last cookie
            (well, half of it). Kids get to see themselves at their best, in whatever way matters most to their family. With any luck, they try it out the next day.
          </p>
        </div>
        {/* A sample page: printed-book paper, so it keeps its fixed colors in both themes. */}
        <figure className="m-0 -rotate-1 rounded-[var(--radius-book)] bg-white p-7 text-[#1e2a4f] shadow-book sm:p-8">
          <p className="m-0 font-display text-[19px] leading-[31px]">
            The hallway was very long and very dark. Lily held her blanket tight. So her big brother Sam gave her his flashlight, the good one with the green button. &ldquo;You go first,&rdquo; he whispered, &ldquo;and
            I&apos;ll be right behind you.&rdquo;
          </p>
          <figcaption className="mt-4 text-[13px] font-semibold uppercase tracking-[0.12em] text-[#5b6385]">A sample page</figcaption>
        </figure>
      </section>

      <section className="full-bleed ss-band-sunk" aria-labelledby="believe">
        {/* Same width and side padding as the page's main column, so the text lines up with the sections above. */}
        <div className="ss-section mx-auto max-w-6xl px-5 sm:px-10">
          <div className={`max-w-2xl ${BODY}`}>
            <h2 id="believe" className="ss-h2">
              We believe in one more story
            </h2>
            <p>
              We believe in the magic of storytelling and imagination, and in passing a love of reading on to our kids. Making up stories at bedtime will never go out of style. But there&apos;s something special about
              holding your own adventure in your hands, turning the page, and watching your imagination come to life.
            </p>
            <p className="ss-lede">StoryStar is here to bring more joy and love to reading, for the kids being read to and the grown-ups doing the voices.</p>
          </div>
        </div>
      </section>

      <div className="flex justify-center">
        <Link href={startHref} className="ss-btn ss-btn--primary">
          <Star />
          Make their book
        </Link>
      </div>
    </div>
  );
}
