import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { listStories } from "@/lib/storyMaker";
import { storyStatus } from "@/lib/storyPage";
import { listThemesForUser } from "@/lib/themes";
import { themeSamples } from "@/lib/themeSamples";
import { ThemeSamples } from "@/components/ThemeSamples";
import { duplicateThemeAction } from "@/app/actions";
import { isAdminEmail } from "@/lib/admin";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { ALL_OPTIONS_LABEL } from "@/lib/adminPages";

export const dynamic = "force-dynamic";

/** The theme builder's list (admins only, like the admin pages): stories in the story maker, the admin's own themes, then the built-in ones to duplicate. */
export default async function Themes({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  const { deleted } = await searchParams;
  // The admin's own themes are always listed (an old copy of a hidden theme too); hidden built-ins aren't.
  const themes = (await listThemesForUser(user.id)).filter((t) => !t.isBuiltIn || !t.config.hidden);
  const mine = themes.filter((t) => !t.isBuiltIn);
  const builtIn = themes.filter((t) => t.isBuiltIn);
  const stories = await listStories(user.id);
  const samples = await themeSamples(user.id, themes.map((t) => ({ id: t.id, slug: t.slug })));
  const Card = ({ t, own }: { t: (typeof themes)[number]; own: boolean }) => (
    <li className="ss-card min-w-0 overflow-hidden p-0">
      <ThemeSamples samples={samples[t.id]} palette={t.config.artDirection.palette} name={t.config.name} tall />
      <div className="space-y-2 p-4">
        <p className="title">{t.config.name}</p>
        <p className="text-sm text-ink-muted">{t.config.pitch}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          {own && (
            <Link href={`/themes/${t.id}`} className="ss-btn ss-btn--secondary ss-btn--sm">
              Edit
            </Link>
          )}
          <form action={duplicateThemeAction}>
            <input type="hidden" name="themeId" value={t.id} />
            <button className="ss-btn ss-btn--secondary ss-btn--sm">Duplicate</button>
          </form>
        </div>
      </div>
    </li>
  );
  return (
    <div className="space-y-8">
      <BackToAdmin />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="heading">Themes</h1>
          <p className="mt-1 max-w-2xl text-ink-muted" data-testid="themes-intro">
            Themes you make or duplicate here can be picked in &quot;{ALL_OPTIONS_LABEL}&quot; when you make a book for a child. They don&apos;t appear in the parents&apos; story list. Copies of the stories made for pets or grandparents can be edited but can&apos;t be used for a book yet.
          </p>
        </div>
        <div className="flex flex-wrap gap-3 sm:shrink-0">
          <Link href="/themes/new" className="ss-btn ss-btn--primary">
            Create a theme
          </Link>
          <Link href="/themes/stories/new" className="ss-btn ss-btn--secondary" data-testid="create-story">
            Create a story
          </Link>
        </div>
      </div>
      {deleted && (
        <p className="ss-note ss-note--success" role="status">
          {deleted === "story" ? "Story deleted." : "Theme deleted."}
        </p>
      )}
      {stories.length > 0 && (
        <section data-testid="stories-in-progress">
          <h2 className="title">Stories in progress</h2>
          <ul className="ss-card mt-3 divide-y divide-line py-1 sm:py-2">
            {stories.map((s) => (
              <li key={s.id}>
                <Link href={`/themes/stories/${s.id}`} className="flex min-h-11 flex-col items-start gap-x-4 gap-y-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="ss-link min-w-0 [overflow-wrap:anywhere]">{s.title}</span>
                  <span className={`ss-pill shrink-0 ${s.state === "working" ? "ss-pill--working" : ""}`}>{storyStatus(s)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="title">My themes</h2>
        {mine.length === 0 ? (
          <p className="mt-2 text-ink-muted">None yet. Create one, or duplicate a built-in theme to make it your own.</p>
        ) : (
          <ul className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {mine.map((t) => (
              <Card key={t.id} t={t} own />
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2 className="title">Built-in themes</h2>
        <ul className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {builtIn.map((t) => (
            <Card key={t.id} t={t} own={false} />
          ))}
        </ul>
      </section>
    </div>
  );
}
