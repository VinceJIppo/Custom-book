import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getOwnTheme } from "@/lib/customThemes";
import { ThemeEditor } from "@/components/ThemeForms";
import { deleteThemeAction, duplicateThemeAction } from "@/app/actions";
import { isAdminEmail } from "@/lib/admin";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { storyProblems } from "@/lib/schemas/storyRules";
import { onlyStory } from "@/lib/storyEdit";

export const dynamic = "force-dynamic";

/** Editing one of the admin's own themes (admins only, like the rest of the theme builder). */
export default async function EditTheme({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ drafted?: string; deleteError?: string }> }) {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  const theme = await getOwnTheme(user.id, (await params).id);
  if (!theme) notFound();
  const sp = await searchParams;
  const { config } = theme;
  const story = onlyStory(config);
  // The house rules this story still breaks, next to the stories parents can pick. They never stop a save.
  const toKnow = story ? [...new Set(storyProblems(config, loadBuiltInThemeFiles().filter((t) => !t.hidden)))] : [];
  // A child stars in every test book, so there is none for a story only a newborn, a pet or a grandparent stars in.
  const canTest = !!story && !config.forNewborns && !config.forPets && !config.forGrandparents;
  return (
    <div className="space-y-6">
      <Link href="/themes" className="ss-link body-s inline-flex min-h-11 items-center">
        ← Themes
      </Link>
      <h1 className="heading break-words">{config.name}</h1>
      {sp.drafted && (
        <p className="ss-note ss-note--success" role="status">
          Here&apos;s your draft. Change anything you like, then save.
        </p>
      )}
      {toKnow.length > 0 && (
        <section className="ss-card ss-card--sunk" data-testid="things-to-know">
          <h2 className="title">Things to know</h2>
          <p className="body-s mt-1 text-ink-muted">What this story would still need before parents could pick it. None of it stops you from saving.</p>
          <ul className="body-s mt-3 list-disc space-y-1 break-words pl-5">
            {toKnow.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
      <ThemeEditor themeId={theme.id} config={config} />
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
        {canTest && (
          <Link href={`/books/new?story=${theme.id}`} className="ss-btn ss-btn--secondary" data-testid="make-test-book">
            Make test book
          </Link>
        )}
        <form action={duplicateThemeAction}>
          <input type="hidden" name="themeId" value={theme.id} />
          <button className="ss-btn ss-btn--secondary">Duplicate</button>
        </form>
        <form action={deleteThemeAction}>
          <input type="hidden" name="themeId" value={theme.id} />
          <button className="ss-btn ss-btn--danger">Delete theme</button>
        </form>
        {sp.deleteError && (
          <p className="ss-note ss-note--error" role="alert">
            Books use this theme, so it can&apos;t be deleted.
          </p>
        )}
        {canTest && <p className="body-s w-full text-ink-muted">A test book uses the story as you last saved it.</p>}
      </div>
    </div>
  );
}
