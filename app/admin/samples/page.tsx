/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { allStories } from "@/lib/samplePlaceholders";
import { hasSample } from "@/lib/samples";
import { storyPictures } from "@/lib/themeSamples";
import { BackToAdmin } from "@/app/admin/BackToAdmin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sample books | StoryStar" };

/** Every story with its sample book: finished, or still a stand-in to page through. */
export default async function AdminSamples() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const stories = allStories().map(({ theme, starter }) => ({ id: starter.id, title: starter.title, ready: hasSample(starter.id), cover: storyPictures(theme.id, [starter.id])[starter.id] }));
  const ready = stories.filter((s) => s.ready).length;
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div className="max-w-2xl">
        <h1 className="heading">Sample books</h1>
        <p className="mt-2 text-ink-muted" data-testid="samples-ready">
          {ready} of {stories.length} finished. The rest are placeholders that only admins can see. Customers see a sample once it is finished.
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4" data-testid="samples">
        {stories.map((s) => (
          <li key={s.id} className="min-w-0">
            <Link href={`/admin/samples/${s.id}`} className="ss-link block font-semibold">
              {s.cover && <img src={s.cover} alt="" loading="lazy" className="mb-3 block aspect-square w-full rounded-[var(--radius-book)] object-cover shadow-book" />}
              {s.title}
            </Link>
            <p className="body-s mt-1 text-ink-muted">{s.ready ? "Finished" : "Placeholder"}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
