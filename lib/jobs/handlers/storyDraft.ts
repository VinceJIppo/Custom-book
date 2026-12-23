import type { GenerationJob, Prisma, StoryProject } from "@prisma/client";
import { db } from "../../db";
import { getStoryProvider } from "../../providers/registry";
import type { UsedInStories } from "../../providers/story/types";
import { afterPaid, PermanentProviderError, type Usage } from "../../providers/types";
import { IdeaSetSchema, StoryDraftPayloadSchema, StoryFeelSchema, StoryVersionSchema, StoryVoiceSchema, type IdeaSet, type StoryVersion } from "../../schemas/storyMaker";
import { ThemeConfigSchema, type ThemeConfig } from "../../schemas/theme";
import { cardAt, cardPlaceOf, ideaSetsJson, readChosen, readIdeaSets, readVersions, sameWords, savedThemeOf, versionsJson, withHandEdits } from "../../storyMaker";
import { lineOf } from "../../storyPage";
import { loadBuiltInThemeFiles } from "../../themes";
import type { JobOutcome } from "../types";

/** What a story holds, read and checked, or a failure that trying again can't fix. */
function held(project: StoryProject): { ideaSets: IdeaSet[]; versions: StoryVersion[] } {
  const ideaSets = readIdeaSets(project);
  const versions = readVersions(project);
  if (!ideaSets || !versions) throw new PermanentProviderError("The story's stored ideas or outlines can't be read");
  return { ideaSets, versions };
}

/**
 * What every other story already uses: the ones parents pick from, and this admin's own themes and
 * stories, without this story and the theme it was saved as. For a change (`current`), what the outline
 * already has isn't held against it either: a copy the admin made of its theme has all the same names.
 */
async function usedElsewhere(project: StoryProject, current?: ThemeConfig): Promise<UsedInStories> {
  const [themes, stories] = await Promise.all([
    db.theme.findMany({ where: { ownerId: project.userId, isBuiltIn: false, ...(project.themeId ? { id: { not: project.themeId } } : {}) }, select: { config: true } }),
    db.storyProject.findMany({ where: { userId: project.userId, id: { not: project.id } }, select: { versions: true } }),
  ]);
  const others: ThemeConfig[] = [
    ...loadBuiltInThemeFiles().filter((t) => t.houseOrder !== undefined && !t.hidden),
    ...themes.flatMap((t) => ThemeConfigSchema.safeParse(t.config).data ?? []),
    ...stories.flatMap((s) => readVersions(s)?.at(-1)?.theme ?? []),
  ];
  const own = current?.starters?.[0];
  const list = (words: Array<string | undefined>, ours: Array<string | undefined>) => [...new Set(words.filter((w): w is string => !!w && !ours.some((o) => sameWords(o, w))))];
  return {
    // A theme with no ready-made story is known by its name.
    titles: list(others.flatMap((t) => (t.starters?.length ? t.starters.map((s) => s.title) : [t.name])), [own?.title]),
    traits: list(others.flatMap((t) => (t.starters ?? []).map((s) => s.trait)), [own?.trait]),
    characters: list(others.flatMap((t) => t.supportingCast.map((c) => c.name)), (current?.supportingCast ?? []).map((c) => c.name)),
  };
}

/** The notes that led to a version, oldest first, since the first outline it came from. */
const notesUpTo = (versions: StoryVersion[], version: number): string[] =>
  lineOf(versions, version)
    .reverse()
    .flatMap((i) => versions[i].note ?? []);

/**
 * Stores a step's answer, once: only while this job is still the story's own and its answer isn't in
 * yet. The answer joins what the story holds at that moment, so nothing saved while it was written is
 * lost: hand edits made meanwhile are stored first, as a version of their own, and the answer goes last.
 * With an answer in, the count of steps that failed in a row starts over. False when there is nothing to store it in: the story was deleted or has moved on, or a second
 * copy of this job got there first. What the call cost is charged either way.
 */
async function storeAnswer(
  job: GenerationJob,
  projectId: string,
  add: (now: { ideaSets: IdeaSet[]; versions: StoryVersion[] }) => Prisma.StoryProjectUpdateManyMutationInput,
): Promise<boolean> {
  for (let tries = 0; tries < 5; tries++) {
    const now = await db.storyProject.findUnique({ where: { id: projectId } });
    if (!now || now.jobId !== job.id || now.savedJobId === job.id) return false;
    const { ideaSets, versions: stored } = held(now);
    const { versions, keep } = withHandEdits(now, stored, await savedThemeOf(now));
    const r = await db.storyProject.updateMany({
      where: { id: projectId, jobId: job.id, updatedAt: now.updatedAt, OR: [{ savedJobId: null }, { savedJobId: { not: job.id } }] },
      data: { ...keep(), ...add({ ideaSets, versions }), savedJobId: job.id, tries: 0 },
    });
    if (r.count === 1) return true;
  }
  throw new Error("The story kept changing while its answer was being stored");
}

/** One step of the admin story maker (lib/storyMaker.ts): three ideas, a first outline, or a round of changes. */
export async function storyDraftHandler(job: GenerationJob): Promise<JobOutcome> {
  const payload = StoryDraftPayloadSchema.safeParse(job.payload).data;
  if (!payload) throw new PermanentProviderError("The story step can't be read");
  const project = await db.storyProject.findFirst({ where: { id: payload.projectId, userId: job.userId } });
  if (!project) throw new PermanentProviderError("Story no longer exists");
  // The answer is already in (the worker stopped just after storing it), or the story has moved on to a
  // newer step: the writer isn't asked, and paid, again.
  if (project.savedJobId === job.id || project.jobId !== job.id) return { result: { step: payload.step, stored: false } };
  const { ideaSets, versions } = held(project);
  const about = { idea: project.idea, voice: StoryVoiceSchema.parse(project.voice), feel: StoryFeelSchema.parse(project.feel) };
  const provider = getStoryProvider();
  // Only a call that returned: a step that fails after it (a bad answer, a save) still owes it.
  const usages: Usage[] = [];
  return afterPaid(usages, async () => {
    let stored: boolean;
    if (payload.step === "ideas") {
      const res = await provider.suggestStories({ ...about, note: payload.note, shown: ideaSets.flatMap((s) => s.cards), used: await usedElsewhere(project) });
      usages.push(res.usage);
      const set = IdeaSetSchema.parse({ note: payload.note, cards: res.value.cards });
      stored = await storeAnswer(job, project.id, (now) => ({ ideaSets: ideaSetsJson([...now.ideaSets, set]) }));
    } else if (payload.step === "outline") {
      const chosen = { set: payload.set, card: payload.card };
      const card = cardAt(ideaSets, chosen);
      if (!card) throw new PermanentProviderError("The story has no such card");
      const res = await provider.planStory({ ...about, card, cardNote: ideaSets[chosen.set].note, used: await usedElsewhere(project) });
      usages.push(res.usage);
      const version = StoryVersionSchema.parse({ ...res.value, kind: "outline", note: null, at: new Date().toISOString() });
      stored = await storeAnswer(job, project.id, (now) => ({ versions: versionsJson([...now.versions, version]), chosen, outlinesUsed: { increment: 1 } }));
    } else {
      const current = versions[payload.version];
      const place = current && cardPlaceOf(versions, payload.version, ideaSets, readChosen(project));
      const card = place && cardAt(ideaSets, place);
      if (!card) throw new PermanentProviderError("The story has no such version");
      // Told in the voice this version has now: it may have been changed in the theme editor since the story began.
      const voice = StoryVoiceSchema.safeParse(current.theme.starters?.[0]?.voice).data ?? about.voice;
      const change = { current: current.theme, note: payload.note, earlierNotes: notesUpTo(versions, payload.version) };
      const res = await provider.planStory({ ...about, voice, card, cardNote: ideaSets[place.set].note, used: await usedElsewhere(project, current.theme), change });
      usages.push(res.usage);
      const at = new Date().toISOString();
      // A new version at the end: the one it was made from stays as it was, and can be opened again. Another
      // story may have been saved out of this one meanwhile, so that one's place is looked up again.
      stored = await storeAnswer(job, project.id, (now) => {
        const from = now.versions.findIndex((v) => v.kind === current.kind && v.at === current.at);
        const version = StoryVersionSchema.parse({ ...res.value, kind: "change", ...(from < 0 ? {} : { from }), note: payload.note, at });
        return { versions: versionsJson([...now.versions, version]), changesUsed: { increment: 1 } };
      });
    }
    return { usage: usages[0], result: { step: payload.step, stored } };
  });
}
