import { notFound } from "next/navigation";
import { startStoryAction } from "@/app/storyActions";
import { BackLink } from "@/components/BackLink";
import { StoryForm, WordsBox } from "@/components/StoryForms";
import { isAdminEmail } from "@/lib/admin";
import { activeProviderNames } from "@/lib/providers/registry";
import { IDEA_MAX, STORY_FEEL_LABELS, STORY_FEEL_LINES, STORY_FEELS } from "@/lib/schemas/storyMaker";
import { HOUSE_VOICES } from "@/lib/schemas/storyRules";
import { VOICES } from "@/lib/schemas/voices";
import { requireOnboardedUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Starting a story from an idea (admins only, like the rest of the theme builder). */
export default async function NewStory() {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  return (
    <div className="space-y-6">
      <div>
        <BackLink href="/themes">Themes</BackLink>
        <h1 className="heading mt-1">Create a story</h1>
        <p className="mt-1 max-w-2xl text-ink-muted">Describe an idea for a picture book. We suggest three stories from it, you pick one, and then you shape its outline page by page.</p>
      </div>
      {activeProviderNames().story === "mock" && <p className="body-s text-ink-muted">No writing key is set, so the ideas and outlines here are samples.</p>}
      <StoryForm
        action={startStoryAction}
        button="Show me three ideas"
        busy="Starting..."
        look="primary"
        star
        className="max-w-4xl space-y-8"
        testId="new-story"
        after="We write them in the background. You can close the page and come back to it from Themes."
      >
        <div>
          <WordsBox name="idea" label="What is the story about?" hint="A sentence or two is plenty." max={IDEA_MAX} rows={5} required placeholder="A child finds a tiny door at the bottom of the garden. Somebody very small lives behind it, and they have lost their key." testId="story-idea" />
          <p className="body-s mt-1 text-ink-muted">A child is always the star. You don&apos;t need a name: each book is written for one real child.</p>
        </div>
        {/* Nothing is chosen for the voice: a story keeps its voice, so it is worth a moment. */}
        <fieldset className="min-w-0">
          <legend className="title">How should it sound?</legend>
          <p className="body-s mt-1 text-ink-muted">A story keeps its voice, so pick the one you want to hear.</p>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            {HOUSE_VOICES.map((v) => (
              <label key={v} className="ss-option" data-testid={`voice-${v}`}>
                <input type="radio" name="voice" value={v} required className="ss-check mt-0.5" />
                <span className="min-w-0">
                  <span className="block font-semibold">{VOICES[v].label}</span>
                  <span className="body-s block text-ink-muted">{VOICES[v].description}</span>
                  <span className="story mt-3 block whitespace-pre-line">{VOICES[v].sample}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="title">How should it feel?</legend>
          <div className="mt-3 grid gap-4 md:grid-cols-3">
            {STORY_FEELS.map((f) => (
              <label key={f} className="ss-option" data-testid={`feel-${f}`}>
                <input type="radio" name="feel" value={f} defaultChecked={f === "surprise"} className="ss-check mt-0.5" />
                <span className="min-w-0">
                  <span className="block font-semibold">{STORY_FEEL_LABELS[f]}</span>
                  <span className="body-s block text-ink-muted">{STORY_FEEL_LINES[f]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </StoryForm>
    </div>
  );
}
