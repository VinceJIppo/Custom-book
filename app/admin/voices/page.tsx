import Link from "next/link";
import { notFound } from "next/navigation";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { saveReadingSpeedAction } from "@/app/admin/voices/actions";
import { ReadingSpeedOnly } from "@/components/ReadingSpeed";
import { ReadingVoices } from "@/components/ReadingVoices";
import { isAdminEmail } from "@/lib/admin";
import { readingSpeed } from "@/lib/books/readingSpeed";
import { getSpeechProvider } from "@/lib/providers/registry";
import { sampleStories } from "@/lib/samples";
import { voiceSamples } from "@/lib/samples/voices";
import { requireOnboardedUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reading voices | StoryStar" };

/** AI voices reading the start of a published sample book, for admins to compare (lib/samples/voices.ts). */
export default async function AdminVoices({ searchParams }: { searchParams: Promise<{ story?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const asked = (await searchParams).story;
  const stories = (await sampleStories()).map(({ id, title }) => ({ id, title }));
  const story = stories.find((s) => s.id === asked) ?? stories[0];
  const [sample, speed] = await Promise.all([story ? voiceSamples(story.id, me.id) : null, readingSpeed()]);
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div className="max-w-2xl">
        <h1 className="heading">Reading voices</h1>
        <p className="mt-2 text-ink-muted">
          Hear AI voices read the start of a sample book, and choose how fast every book is read aloud. Only admins can open this page, and the voices you make here are only for listening. The recordings customers hear are made on{" "}
          <Link href="/admin/samples" className="ss-link">
            Sample books
          </Link>
          .
        </p>
      </div>
      {story && sample ? (
        <>
          {getSpeechProvider().name === "mock" && <p className="ss-note max-w-2xl">This copy of the site isn&apos;t using Google&apos;s voices, so each one is only a short tone and costs nothing.</p>}
          <ReadingVoices stories={stories} story={story.id} voices={sample.voices} more={sample.more} own={sample.own} passage={sample.passage} usd={sample.eachUsd} speed={speed} saveSpeed={saveReadingSpeedAction} />
          <section className="ss-card max-w-2xl space-y-3" data-testid="voice-words">
            <h2 className="title">What they read</h2>
            {sample.passage.map((p, i) => (
              <p key={i} className="whitespace-pre-line">
                {p}
              </p>
            ))}
          </section>
        </>
      ) : (
        <>
          <ReadingSpeedOnly saved={speed} save={saveReadingSpeedAction} />
          <p>
            The voices read a published sample book, and there isn&apos;t one yet.{" "}
            <Link href="/admin/samples" className="ss-link">
              Open sample books
            </Link>
            .
          </p>
        </>
      )}
    </div>
  );
}
