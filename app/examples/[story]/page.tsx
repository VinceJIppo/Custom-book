import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { Star } from "@/components/brand/Star";
import { Flipbook } from "@/components/flipbook/Flipbook";
import { getOptionalUser } from "@/lib/auth";
import { sampleBook } from "@/lib/samples";
import { sampleStar } from "@/lib/samples/about";
import { publicMetadata } from "@/lib/shareMeta";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ story: string }> };

/** Read once for the page and its title. */
const readSample = cache(sampleBook);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { story } = await params;
  const book = await readSample(story);
  if (!book) return {};
  return publicMetadata(`/examples/${story}`, `${book.title} | StoryStar`, `Read all of ${book.title}, a sample StoryStar picture book, before you make one starring a child you love.`);
}

/** One story's whole sample book (lib/samples), for anyone to read before they buy their own. */
export default async function SampleBookPage({ params }: Props) {
  const { story } = await params;
  const book = await readSample(story);
  if (!book) notFound();
  const user = await getOptionalUser();
  const star = sampleStar(story);
  return (
    <div className="space-y-6">
      <BackLink href="/examples">All sample books</BackLink>
      <div className="max-w-2xl">
        <p className="ss-eyebrow">Sample book</p>
        <h1 className="heading break-words">{book.title}</h1>
        <p className="mt-2 text-ink-muted" data-testid="sample-intro">
          This is the whole book. {book.childName} is {star.madeUp}. In your copy the star is {star.yours}, drawn to look like them, and the words are written for them.
        </p>
      </div>
      <Flipbook book={book} />
      <div className="flex justify-center">
        <Link href={user ? "/books/new" : "/signin"} className="ss-btn ss-btn--primary" data-testid="sample-start">
          <Star />
          Make their book
        </Link>
      </div>
    </div>
  );
}
