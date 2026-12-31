import { notFound } from "next/navigation";
import { StoryIdeas, StoryOutline } from "@/components/StoryMaker";
import { isAdminEmail } from "@/lib/admin";
import { testStoryOf } from "@/lib/books/testBook";
import { requireOnboardedUser } from "@/lib/session";
import { changeProblem, storyView } from "@/lib/storyMaker";
import { firstShown, shownVersion, storyScreen } from "@/lib/storyPage";

export const dynamic = "force-dynamic";

/**
 * One of the admin's own stories in the story maker: its idea cards, then the outline written from one of
 * them (admins only, like the rest of the theme builder). ?v= opens one version of the outline, and
 * ?ideas=1 goes back to the cards of a story that has one.
 */
export default async function Story({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string | string[]; ideas?: string | string[] }> }) {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  const view = await storyView(user.id, (await params).id);
  if (!view) notFound();
  const { v, ideas } = await searchParams;
  const story = storyScreen(view);
  if (!story.versions.length || (ideas && story.ideaSets.length)) return <StoryIdeas story={story} />;
  const shown = shownVersion(story.versions, v, firstShown(story));
  const config = story.versions[shown].theme;
  return <StoryOutline story={story} shown={shown} cannotChange={changeProblem(config)} canTest={!!testStoryOf({ config })} />;
}
