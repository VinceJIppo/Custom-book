/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { allStories } from "@/lib/samples";
import { sampleEstimateUsd, samplesToMake } from "@/lib/samples/make";
import { SAMPLE_PEOPLE } from "@/lib/samples/people";
import { sampleReadings, type SampleReading } from "@/lib/samples/reading";
import { sampleStages, type SampleStage } from "@/lib/samples/state";
import type { PictureSpeed } from "@/lib/schemas/book";
import { storyPictures } from "@/lib/themeSamples";
import { MakeAllSamples, SampleButton } from "@/components/SampleForms";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { makeAllSamplesAction, readSamplesAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sample books | StoryStar" };

const STAGE: Record<SampleStage, string> = { unchosen: "Placeholder", ready: "Ready to make", making: "Being made", reading: "Ready to read", stopped: "Stopped", finished: "Ready to publish" };

const READING: Record<SampleReading["at"], string> = { none: "Not recorded", making: "Being recorded", stopped: "Recording stopped", read: "Recorded" };

/** Every story with where its sample book stands. */
export default async function AdminSamples() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const [stages, rows, toMake, readings] = await Promise.all([sampleStages(), db.sampleBook.findMany({ select: { storyId: true } }), samplesToMake(), sampleReadings()]);
  const toRead = readings.filter((r) => r.at === "none" || r.at === "stopped");
  const making = readings.filter((r) => r.at === "making").length;
  const published = new Set(rows.map((r) => r.storyId));
  const usd = (speed: PictureSpeed) => toMake.reduce((sum, id) => sum + sampleEstimateUsd(id, speed), 0);
  const stories = allStories().map(({ theme, starter: { id, title } }) => {
    const stage = stages.get(id) ?? (SAMPLE_PEOPLE[id] ? "ready" : "unchosen");
    // A published one says what is happening to its next version only while something is.
    const state = !published.has(id) ? STAGE[stage] : stage === "making" || stage === "reading" || stage === "stopped" ? `Published. New one: ${STAGE[stage].toLowerCase()}` : "Published";
    const reading = readings.find((r) => r.storyId === id);
    return { id, title, state: reading ? `${state}. ${READING[reading.at]}` : state, cover: storyPictures(theme.id, [id])[id] };
  });
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div className="max-w-2xl">
        <h1 className="heading">Sample books</h1>
        <p className="mt-2 text-ink-muted" data-testid="samples-ready">
          {published.size} of {stories.length} published. Open a story to make its sample, look it over and publish it. Customers see a sample only once it is published.
        </p>
      </div>
      {toMake.length > 1 && (
        <div className="ss-card max-w-2xl space-y-3" data-testid="samples-to-make">
          <h2 className="title">Make the rest</h2>
          <p>
            {toMake.length} stories have their made-up people chosen and no sample yet. Making them all costs about ${usd("now").toFixed(0)}. Customers&apos; books go first, so it takes several hours.
          </p>
          <p className="text-ink-muted">Their pictures start as soon as the words are written. You read each book when it is finished, and can change anything before you publish it. To read a story before its pictures, open it and make it on its own.</p>
          <MakeAllSamples count={toMake.length} usd={{ now: usd("now"), overnight: usd("overnight") }} action={makeAllSamplesAction} />
        </div>
      )}
      {readings.length > 0 && (
        <div className="ss-card max-w-2xl space-y-3" data-testid="sample-readings">
          <h2 className="title">Read aloud</h2>
          <p>
            Google&apos;s Friendly voice reads {readings.length - toRead.length - making} of {readings.length} published sample books{making > 0 && `, and ${making} more ${making === 1 ? "is" : "are"} being recorded`}.{toRead.length + making > 0 && " Until a book is recorded, Read uses the voice in the reader's own phone or computer."}
          </p>
          {toRead.length > 0 && (
            <>
              <p>
                Recording {toRead.length === 1 ? "the last one" : `the other ${toRead.length}`} costs about ${toRead.reduce((sum, r) => sum + r.usd, 0).toFixed(2)}, once. To hear one whole book first, open its story and record only that one.
              </p>
              <SampleButton story="" action={readSamplesAction} label="Record the rest" busyLabel="Starting..." primary={toMake.length < 2} testId="read-samples" />
            </>
          )}
          <p className="text-ink-muted">A sample you publish from now on is recorded by itself. Pages that didn&apos;t change cost nothing.</p>
        </div>
      )}
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4" data-testid="samples">
        {stories.map((s) => (
          <li key={s.id} className="min-w-0">
            <Link href={`/admin/samples/${s.id}`} className="ss-link block font-semibold">
              {s.cover && <img src={s.cover} alt="" loading="lazy" className="mb-3 block aspect-square w-full rounded-[var(--radius-book)] object-cover shadow-book" />}
              {s.title}
            </Link>
            <p className="body-s mt-1 text-ink-muted">{s.state}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
