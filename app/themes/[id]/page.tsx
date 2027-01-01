import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getOwnTheme } from "@/lib/customThemes";
import { ThemeEditor } from "@/components/ThemeForms";
import { CopyBox } from "@/components/CopyBox";
import { Disclosure } from "@/components/Disclosure";
import { deleteThemeAction, duplicateThemeAction } from "@/app/actions";
import { isAdminEmail } from "@/lib/admin";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { finishedStory, type FinishedStory } from "@/lib/storyFile";
import { storyForTheme } from "@/lib/storyMaker";
import { testStoryOf } from "@/lib/books/testBook";
import { outlineHref } from "@/lib/storyEdit";

export const dynamic = "force-dynamic";

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="body-s mt-2 list-disc space-y-1 break-words pl-5">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** What is wrong with the story's names and wording, what comes after, and the file it becomes (lib/storyFile.ts). Nothing here publishes it. */
function ReadyForParents({ story, canTest }: { story: FinishedStory; canTest: boolean }) {
  const { left, settled } = story;
  return (
    <section className="ss-card ss-card--sunk space-y-4" data-testid="ready-for-parents">
      <h2 className="title">Before parents see it</h2>
      {left.length === 0 ? (
        <p data-testid="story-ready">Its names and wording keep the house rules.</p>
      ) : (
        <div data-testid="things-to-know">
          <h3 className="text-[19px] leading-[26px]">Names and wording to fix</h3>
          <Lines lines={left} />
          <p className="body-s mt-2 text-ink-muted">None of it stops you from saving{canTest && " or making a test book"}.</p>
        </div>
      )}
      <p data-testid="still-hidden">This page checks only names and wording. How the story reads and how its pictures turn out are tested at the story gate, and the story stays hidden from parents until it has passed.</p>
      {settled.length > 0 && (
        <div data-testid="settled-later">
          <h3 className="text-[19px] leading-[26px]">Fixed when it joins the app</h3>
          <Lines lines={settled} />
          <p className="body-s mt-2 text-ink-muted">There is nothing for you to do about this. The finished story file already has a new short name.</p>
        </div>
      )}
      <Disclosure className="border-t border-line pt-2" summary="The finished story file" summaryClassName="ss-summary font-semibold" testId="finished-file">
        <div className="space-y-3 pt-2">
          <p className="body-s break-words">
            This is your story as you last saved it, in a file called <strong className="font-semibold">{story.path}</strong>. Whoever adds it to the app will find the steps in README.md, under &quot;Add a story made in the story maker&quot;.
          </p>
          {left.length > 0 && <p className="ss-note ss-note--warn">There is still something on the list above. Fix it and save first, then copy the file.</p>}
          <CopyBox text={story.text} label="What goes in the file" testId="story-file" />
        </div>
      </Disclosure>
    </section>
  );
}

/** Editing one of the admin's own themes (admins only, like the rest of the theme builder). */
export default async function EditTheme({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ drafted?: string; saved?: string; deleteError?: string }> }) {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  const theme = await getOwnTheme(user.id, (await params).id);
  if (!theme) notFound();
  const sp = await searchParams;
  const { config } = theme;
  // Only for a theme with one story. The house rules it still breaks never stop a save.
  const story = finishedStory(config, loadBuiltInThemeFiles());
  // The same rule as the page it opens: one story, with a child as its star.
  const canTest = !!testStoryOf(theme);
  const testBook = `/books/new?story=${theme.id}`;
  // The outline it was saved from, if it was made in the story maker.
  const madeFrom = await storyForTheme(user.id, theme.id);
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
      {sp.saved && (
        <p className="ss-note ss-note--success" role="status">
          Story saved.
          {canTest && (
            <>
              {" "}
              <Link href={testBook} className="ss-link -my-2.5 inline-flex min-h-11 items-center" data-testid="saved-test-book">
                Make a test book
              </Link>{" "}
              to read it with a real child&apos;s name.
            </>
          )}
        </p>
      )}
      {/* What comes after a save, before the long editor: on a phone the bottom of this page is many screens away. */}
      {(canTest || madeFrom) && (
        <div className="space-y-2" data-testid="next-steps">
          <div className="flex flex-wrap items-center gap-3">
            {canTest && (
              <Link href={testBook} className="ss-btn ss-btn--secondary" data-testid="make-test-book">
                Make test book
              </Link>
            )}
            {madeFrom && (
              <Link href={outlineHref(madeFrom)} className="ss-btn ss-btn--secondary" data-testid="ask-for-changes">
                Ask for changes
              </Link>
            )}
          </div>
          <p className="body-s text-ink-muted">{canTest && madeFrom ? "Both use the story as you last saved it." : canTest ? "A test book uses the story as you last saved it." : "Changes start from the story as you last saved it."}</p>
        </div>
      )}
      {story && <ReadyForParents story={story} canTest={canTest} />}
      {/* Its own key: a duplicate opens on this same page, and must not keep the boxes of the theme before it. */}
      <ThemeEditor key={theme.id} themeId={theme.id} config={config} filledFrom={theme.hash} />
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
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
      </div>
    </div>
  );
}
