import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getChild, listPeople } from "@/lib/children/service";
import { listThemesForUser, type ThemeListing } from "@/lib/themes";
import { getOwnTheme } from "@/lib/customThemes";
import { testStoryOf } from "@/lib/books/testBook";
import { sampleHrefs } from "@/lib/samples";
import { storyPictures, themeSamples } from "@/lib/themeSamples";
import { isAdminEmail } from "@/lib/admin";
import { ALL_OPTIONS_LABEL } from "@/lib/adminPages";
import { HOUSE_STYLE, houseStories, maxCastFor, type HouseStory } from "@/lib/schemas/theme";
import { VOICES } from "@/lib/schemas/voices";
import { SimpleBookForm } from "@/components/SimpleBookForm";
import { estimateFor } from "@/lib/books/service";
import { mustPayFirst } from "@/lib/books/paid";
import { previewOffer } from "@/lib/books/preview";
import { DEFAULT_STORY_LENGTH, GRANDPARENT_STAR_READING_LEVEL, PET_STAR_READING_LEVEL, readingLevelForAge, STORY_LENGTHS } from "@/lib/schemas/book";
import { activeProviderNames } from "@/lib/providers/registry";
import { approvedStyles } from "@/lib/characters/service";
import { BookWizard } from "@/components/BookWizard";
import type { CastOption } from "@/components/CastPicker";
import { PersonPicture } from "@/components/PersonPicture";
import { portraits } from "@/lib/books/thumbs";
import { canStarInGrandparentStory, canStarInPetStory, profileSubject } from "@/lib/schemas/child";
import { heroCallName } from "@/lib/books/familyNames";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { summaryFor } from "@/lib/books/summary";

export const dynamic = "force-dynamic";

/**
 * ?story= is an admin making a test book of one of their own stories (/themes/[id]). Null for anyone else,
 * for a story that isn't theirs and for one a child can't star in: they get the ordinary page, which says
 * nothing about it.
 */
async function testStoryFor(user: { id: string; email: string }, themeId: unknown): Promise<HouseStory<ThemeListing> | null> {
  if (typeof themeId !== "string" || !isAdminEmail(user.email)) return null;
  const theme = await getOwnTheme(user.id, themeId);
  return theme && testStoryOf(theme);
}

/** Which story a test book is for, with the way back to it. */
function TestStoryLine({ story, children }: { story: HouseStory<ThemeListing>; children?: React.ReactNode }) {
  return (
    <p className="text-ink-muted" data-testid="test-story">
      This test book is for your story{" "}
      <Link href={`/themes/${story.theme.id}`} className="ss-link">
        {story.starter.title}
      </Link>
      .{children}
    </p>
  );
}

export default async function NewBook({ searchParams }: { searchParams: Promise<{ childId?: string; advanced?: string; story?: string | string[] }> }) {
  const user = await requireOnboardedUser();
  const { childId, advanced, story } = await searchParams;
  const test = await testStoryFor(user, story);
  // For anyone else it is the base story they were reading a sample of, already picked in the form.
  const startWith = typeof story === "string" ? story : undefined;
  if (!childId) {
    // Children star in books; a pet stars only in the stories made for pets, and a grandparent only in
    // the stories made for grandparents, so each is offered when there are some.
    const everyone = await listPeople(user.id);
    // A test book stars a child who can walk and talk, and nobody else.
    const kids = everyone.filter((p) => p.kind === "child" && !(test && p.newborn));
    const themes = await listThemesForUser(user.id);
    const petStories = !test && houseStories(themes, { pet: true }).length > 0;
    // Only a four-legged pet can star (the stories made for pets have it walk, carry and dig).
    const pets = petStories ? everyone.filter((p) => p.kind === "pet" && canStarInPetStory(p.species)) : [];
    const grandStories = !test && houseStories(themes, { grandparent: true }).length > 0;
    const grands = grandStories ? everyone.filter((p) => canStarInGrandparentStory(p)) : [];
    // The story stays with a test book on the way to the next step, and on the way back from adding someone.
    const backHere = encodeURIComponent(test ? `/books/new?story=${test.theme.id}` : "/books/new");
    const faces = await portraits([...kids, ...pets, ...grands]);
    const face = (p: (typeof everyone)[number], i: number) => <PersonPicture name={p.nickname || p.firstName} picture={faces[p.id]} index={i} className="-ml-2 size-8 text-sm ring-1 ring-line" />;
    return (
      <div className="space-y-4">
        <h1 className="heading">Whose book is it?</h1>
        {test ? (
          <TestStoryLine story={test}>{kids.length > 0 && " Pick the child who stars in it."}</TestStoryLine>
        ) : (
          <p className="text-ink-muted">
            {grands.length > 0
              ? `Pick a child${pets.length > 0 ? ", a pet for a story made for pets" : ""} or a grandparent for a story made for grandparents. Add family members to the story in the next step.`
              : pets.length > 0
              ? "Pick a child, or a pet for a story made for pets. Add family members and pets to the story in the next step."
              : FAMILY_EXTRAS_LIVE
                ? "Every book stars a child. Pick one, then add family members and pets to the story in the next step."
                : "Every book stars a child. Pick one, then add grown-ups to the story in the next step."}
          </p>
        )}
        {/* Someone not added yet: the family page brings the parent back here when they're done, and
            once the photo sorter's characters are used, its "Start a book" comes here (/family/ready). */}
        <p className="body-s text-ink-muted" data-testid="add-family-link">
          Someone missing?{" "}
          <Link href={`/people/new?returnTo=${backHere}`} className="ss-link inline-flex min-h-11 items-center">
            Add family members
          </Link>
        </p>
        <p className="body-s -mt-3 text-ink-muted" data-testid="add-from-photos-line">
          <Link href="/family/photos" className="ss-link inline-flex min-h-11 items-center" data-testid="add-from-photos">
            Add from photos of multiple family members at once
          </Link>
        </p>
        {kids.length === 0 ? (
          // With a grandparent ready to star, the grandkids are added in the next step instead.
          grands.length === 0 && (
            <p>
              Add a child first:{" "}
              {/* For a test book, the family page: it comes back here with the story. */}
              <Link href={test ? `/people/new?add=child&returnTo=${backHere}` : "/children/new"} className="ss-link">
                tell us about the child
              </Link>
              .{test && everyone.some((p) => p.newborn) && " A newborn can't star in this story."}
            </p>
          )
        ) : (
          kids.length > 0 && (
            <ul className="flex flex-wrap gap-3">
              {kids.map((k, i) => (
                <li key={k.id}>
                  <Link href={`/books/new?childId=${k.id}${test ? `&story=${test.theme.id}` : ""}`} className="ss-btn ss-btn--secondary">
                    {face(k, i)}
                    {k.nickname || k.firstName}
                  </Link>
                </li>
              ))}
            </ul>
          )
        )}
        {pets.length > 0 && (
          <section className="space-y-3 pt-2" data-testid="pet-stars">
            <h2 className="title">Or a pet in its own adventure</h2>
            <ul className="flex flex-wrap gap-3">
              {pets.map((k, i) => (
                <li key={k.id}>
                  <Link href={`/books/new?childId=${k.id}`} className="ss-btn ss-btn--secondary">
                    {face(k, i)}
                    {k.nickname || k.firstName}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {grands.length > 0 && (
          <section className="space-y-3 pt-2" data-testid="grandparent-stars">
            <h2 className="title">Or a grandparent in their own story</h2>
            <ul className="flex flex-wrap gap-3">
              {grands.map((k, i) => (
                <li key={k.id}>
                  <Link href={`/books/new?childId=${k.id}`} className="ss-btn ss-btn--secondary">
                    {face(k, i)}
                    {heroCallName({ ...k, nickname: k.nickname ?? undefined })}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }
  const child = await getChild(user.id, childId);
  if (!child) notFound();
  // Anyone but a child who can walk and talk gets their ordinary page, whatever ?story= says.
  const testBook = profileSubject(child) === "child" ? test : null;
  const pet = child.kind === "pet";
  // A pet stars only in the stories made for pets: with none, it joins a child's book instead.
  const petStories = pet && canStarInPetStory(child.species) ? houseStories(await listThemesForUser(user.id), { pet: true }) : [];
  // A grandparent stars only in the stories made for grandparents; any other grown-up joins a child's book.
  const grand = canStarInGrandparentStory(child);
  const grandStories = grand ? houseStories(await listThemesForUser(user.id), { grandparent: true }) : [];
  const heroName = heroCallName({ ...child, nickname: child.nickname ?? undefined });
  if ((child.kind === "grownup" && !grandStories.length) || (pet && !petStories.length)) {
    return (
      <p className="ss-note">
        {child.kind === "pet"
          ? <>Books star a child, and pets join in. Start a book from a child&apos;s page and add {child.nickname || child.firstName} to the story there.</>
          : <>Books are made for a child. Start a book from a child&apos;s page and add {child.nickname || child.firstName} to the story there.</>}
      </p>
    );
  }
  const everyone = await listPeople(user.id);
  const faces = await portraits(everyone);
  const people: CastOption[] = await Promise.all(
    everyone
      .filter((p) => p.id !== child.id)
      .map(async (p) => {
        const subject = profileSubject(p);
        return {
          id: p.id,
          name: p.nickname || p.firstName,
          firstName: p.firstName,
          picture: faces[p.id] ?? null,
          label: subject === "grownup" ? (p.relationship ?? "grown-up") : subject === "pet" ? (p.species ?? "pet") : subject === "newborn" ? "newborn" : `child, ${p.age}`,
          kind: subject === "grownup" || subject === "pet" ? subject : "child",
          newborn: subject === "newborn" || undefined,
          age: subject === "child" || subject === "newborn" ? p.age : null,
          approvedStyles: await approvedStyles(p.id),
          hasLook: !!p.look,
          relationship: subject === "grownup" ? p.relationship : null,
          nickname: subject === "grownup" ? p.nickname : null,
        };
      }),
  );
  const friendList = child.friends as string[];
  const wholeSamples = await sampleHrefs();

  // Parents pick one of the base stories (each brings its own world); admins can open the full options
  // (not for a pet's book, which only ever takes the stories made for pets). A test book is made in the
  // parents' own form, with its one story in it, so it comes out just as a parent's would.
  if (pet || grand || testBook || !(advanced && isAdminEmail(user.email))) {
    // A newborn gets only the stories made for a newborn, a pet only those made for pets, and a grandparent only those made for grandparents.
    const stories = testBook ? [testBook] : grand ? grandStories : pet ? petStories : houseStories(await listThemesForUser(user.id), { newborn: child.newborn });
    if (!stories.length) notFound();
    const samples = await themeSamples(user.id, stories.map((s) => ({ id: s.theme.id, slug: s.theme.slug })));
    const pictureOf = (s: (typeof stories)[number]) => storyPictures(s.theme.slug, [s.starter.id], samples[s.theme.id] ?? [])[s.starter.id];
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="heading">{pet || grand ? `A new book starring ${heroName}` : `A ${testBook ? "test" : "new"} book for ${child.nickname || child.firstName}`}</h1>
          {isAdminEmail(user.email) && !pet && !grand && (
            <Link href={`/books/new?childId=${child.id}&advanced=1`} className="ss-link text-sm">
              {ALL_OPTIONS_LABEL}
            </Link>
          )}
        </div>
        {testBook && <TestStoryLine story={testBook} />}
        <SimpleBookForm
          child={{ id: child.id, name: heroName, age: child.age, newborn: child.newborn, pet, grandparent: grand, species: pet ? (child.species ?? "pet") : undefined, petName: pet || grand ? null : child.petName, petType: child.petType, friend: pet || grand ? null : (friendList[0] ?? null), picture: faces[child.id] ?? null }}
          style={HOUSE_STYLE}
          // A pet's or a grandparent's book is read to the family's children: pitched at the oldest reading level.
          readingLevel={grand ? GRANDPARENT_STAR_READING_LEVEL : pet ? PET_STAR_READING_LEVEL : readingLevelForAge(child.age)}
          stories={stories.map((s) => ({
            id: s.starter.id,
            themeId: s.theme.id,
            title: s.starter.title,
            summary: summaryFor(s.starter.summary ?? s.starter.idea.slice(0, 140), child.nickname || child.firstName, { pet }),
            voice: s.starter.voice ?? "classic",
            voiceLabel: VOICES[s.starter.voice ?? "classic"].label,
            trait: s.starter.trait ?? null,
            whimsy: s.starter.whimsy ?? null,
            length: s.starter.length ?? DEFAULT_STORY_LENGTH,
            familyParts: s.theme.config.familyParts ?? null,
            familyDog: s.theme.config.familyDog,
            // Only a story that has them says so: every other card is as it was.
            ...(s.theme.config.needsGrownUp && { needsGrownUp: true }),
            ...(s.starter.words?.dreams && {
              dreams: { question: summaryFor(s.starter.words.dreams.question, child.nickname || child.firstName), ideas: s.starter.words.dreams.ideas, max: s.starter.words.dreams.pages.length },
            }),
            picture: pictureOf(s),
            // A test book is of the admin's own version: the published sample is the original story's.
            sampleHref: testBook ? null : (wholeSamples[s.starter.id] ?? null),
            palette: s.theme.config.artDirection.palette,
            maxCast: maxCastFor(s.theme.config),
          }))}
          people={people}
          needsCharacter={activeProviderNames().image !== "mock"}
          payFirst={mustPayFirst(user.email)}
          firstPages={(await previewOffer(user.id)).ok}
          startWith={startWith}
          {...(testBook && { testStory: testBook.theme.id })}
          heroReady={(await approvedStyles(child.id)).includes(HOUSE_STYLE)}
        />
      </div>
    );
  }

  const themes = await listThemesForUser(user.id);
  const samples = await themeSamples(user.id, themes.map((t) => ({ id: t.id, slug: t.slug })));
  const estimates = Object.fromEntries(STORY_LENGTHS.map((n) => [n, estimateFor({ length: n })]));
  const friends = child.friends as string[];

  return (
    <div className="space-y-6">
      <h1 className="heading">A new book for {child.nickname || child.firstName}</h1>
      <BookWizard
        child={{ id: child.id, name: child.nickname || child.firstName, age: child.age, petName: child.petName, petType: child.petType, friend: friends[0] ?? null, lesson: child.lesson, picture: faces[child.id] ?? null }}
        themes={themes.map((t) => ({
          id: t.id,
          slug: t.slug,
          name: t.config.name,
          pitch: t.config.pitch,
          palette: t.config.artDirection.palette,
          defaultStyle: t.config.artDirection.defaultStyle,
          ageRange: t.config.ageRange,
          cast: t.config.supportingCast.map((c) => c.name),
          needsGrownUp: t.config.needsGrownUp,
          maxCast: maxCastFor(t.config),
          samples: samples[t.id],
          starters: t.config.starters?.map(({ words, ...s }) => ({ ...s, dreams: words?.dreams ? { question: words.dreams.question, ideas: words.dreams.ideas, max: words.dreams.pages.length } : null, wordsKept: !!words, sampleHref: wholeSamples[s.id] ?? null })),
        }))}
        defaultReadingLevel={readingLevelForAge(child.age)}
        estimates={estimates}
        storyProvider={activeProviderNames().story}
        approvedStyles={await approvedStyles(child.id)}
        needsCharacter={activeProviderNames().image !== "mock"}
        people={people}
      />
    </div>
  );
}
