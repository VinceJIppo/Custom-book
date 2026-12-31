"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { DEFAULT_MAX_CAST, familyPartFor, familyPartLabels, type FamilyParts } from "@/lib/schemas/theme";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import type { Portrait } from "@/lib/books/thumbs";
import { PersonPicture } from "./PersonPicture";

/** The heading's id: where a story picked from its sample goes on to (SampleReader.tsx). */
export const CAST_HEADING = "who-else";

/** By a form's button while the question isn't answered (CastPicker's onAnswered): why it is greyed out. */
export function CastNeeded({ id, grownUp = false }: { id: string; grownUp?: boolean }) {
  return (
    <p id={id} className="body-s text-ink-muted" data-testid="cast-needed">
      To go on,{" "}
      <button
        type="button"
        className="ss-link"
        onClick={() => {
          const question = document.getElementById(CAST_HEADING);
          question?.scrollIntoView({ block: "start", behavior: "instant" });
          question?.focus({ preventScroll: true });
        }}
      >
        {grownUp ? "choose a grown-up for the story" : "choose who else is in the story"}
      </button>
      {grownUp ? "." : <> or tick &quot;No additional characters&quot;.</>}
    </p>
  );
}

export interface CastOption {
  id: string;
  /** What they are called in books: the nickname when there is one. */
  name: string;
  firstName?: string;
  /** Their character's face, beside the name (two people can have the same one). None: their initial. */
  picture?: Portrait | null;
  /** "Mom", "Grandpa", "child, 7", "newborn", or a pet's kind of animal ("dog") */
  label: string;
  kind: "child" | "grownup" | "pet";
  /** A newborn baby (kind "child"). */
  newborn?: boolean;
  /** A child's age (null for grown-ups and pets), to know whether they are younger or older than the hero. */
  age?: number | null;
  approvedStyles: string[];
  hasLook: boolean;
  /** A grown-up's relationship and nickname, so a grandparent's book can tell the other grandparent from the grown-up kids. */
  relationship?: string | null;
  nickname?: string | null;
}

const IDEAS = [
  "Mom is secretly a superhero, and the child doesn't know it until the very end.",
  "What Dad does at work as a nurse, and why it matters.",
  "Grandma comes to stay while the baby is born.",
  "Moving to a new house, and finding that home is the people you love.",
];

/** Example parts, different for each person in the list (A = them, H = the child the book is for). */
const GROWNUP_PARTS = [
  "{A} is secretly a superhero, and {H} doesn't know it until the very end.",
  "{A} takes {H} along to see what a day at work is really like.",
  "{A} tells {H} a bedtime story about when {A} was little.",
  "{A} and {H} build something together, and it goes wonderfully wrong before it goes right.",
  "{A} is the one who always knows how to make {H} feel brave.",
];
const CHILD_PARTS = [
  "{A} is {H}'s sidekick and always has a silly plan.",
  "{A} is the new baby {H} learns to help look after.",
  "{A} and {H} argue at first, then become a great team.",
  "{A} is a little scared, and {H} shows {A} how to be brave.",
  "{A} finds the clue that saves the day.",
];
const PET_PARTS = [
  "{A} comes along on every step of {H}'s adventure.",
  "{A} notices something important before anyone else does.",
  "{A} curls up next to {H} at bedtime after the big day.",
  "{A} gets into a little mischief, and {H} has to help.",
];
const BABY_PARTS = [
  "{A} is the new baby {H} sings to sleep.",
  "{A} watches everything with big eyes while {H} shows them the world.",
  "{A} gives {H} a tiny smile at just the right moment.",
];
/** When the book is for a newborn baby: {H} can't lead, help or show anyone anything, so others do. */
const WITH_BABY_HERO_PARTS = [
  "{A} is the first to notice what makes {H} smile.",
  "{A} stays close by while everyone sings {H} to sleep.",
  "{A} keeps a gentle watch beside {H}'s crib.",
];
/** When the family's pet is the star: the family is the home it goes far from, and comes back to. */
const WITH_PET_HERO_PARTS = [
  "{A} waits by the gate every evening while {H} is far away.",
  "{A} is the first to hear {H} coming home.",
  "{A} keeps {H}'s bed warm and ready by the fire.",
];
/** When a grandparent is the star: the family is the grandkids and grown-up kids they help, never know how much. */
const WITH_GRANDPARENT_HERO_PARTS = [
  "{A} is one of the grandkids {H} secretly helps every week.",
  "{A} never finds out how many things {H} fixed before breakfast.",
  "{A} is the first to spot one of {H}'s little notes.",
  "{A} saves up a big thank-you hug for {H}.",
];
export function examplePart(p: CastOption, index: number, hero: string, heroNewborn = false, heroPet = false, heroGrandparent = false) {
  const list = heroGrandparent && p.kind !== "pet" ? WITH_GRANDPARENT_HERO_PARTS : heroPet ? WITH_PET_HERO_PARTS : heroNewborn ? WITH_BABY_HERO_PARTS : p.kind === "grownup" ? GROWNUP_PARTS : p.kind === "pet" ? PET_PARTS : p.newborn ? BABY_PARTS : CHILD_PARTS;
  return list[index % list.length]
    .replaceAll("{A}", p.name)
    .replaceAll("{H}", hero);
}

const input = "ss-input mt-1";

/** "a", "a and b", "a, b and c" */
function listWords(items: string[]) {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Pick other real people for the book, their part, who the story centers on, and what it's about.
 * The pet and best friend typed on the child's profile (a name, no profile of their own) are on the
 * list too. An answer is required: at least one of them all, or "No additional characters". The form's
 * button stays greyed out until there is one (onAnswered). A browser that opens the page again keeps no old
 * ticks (autoComplete off): they would show without being counted.
 */
export function CastPicker({
  heroId,
  heroName,
  heroPicture,
  heroAge,
  heroNewborn = false,
  heroPet = false,
  heroGrandparent = false,
  max = DEFAULT_MAX_CAST,
  people,
  petName,
  petType,
  friend,
  style,
  needsCharacter,
  showAbout = true,
  step,
  storyParts,
  familyDog = false,
  needsGrownUp = false,
  storyId,
  onAnswered,
}: {
  heroId: string;
  heroName: string;
  /** The hero's own character, beside their name in "Who is the story mostly about?". */
  heroPicture?: Portrait | null;
  heroAge?: number;
  /** The hero is a newborn baby (nobody can be younger). */
  heroNewborn?: boolean;
  /** The hero is the family's pet: everyone else is the family it comes home to, and the story never moves off the pet. */
  heroPet?: boolean;
  /** The hero is a grandparent: everyone else is the grandkids' family, and the story never moves off the grandparents. */
  heroGrandparent?: boolean;
  /** How many other people the chosen story has room for (most have 3; a story for grandparents has more). */
  max?: number;
  people: CastOption[];
  /** The pet and best friend typed on the child's profile. */
  petName?: string | null;
  petType?: string | null;
  friend?: string | null;
  style: string | null;
  needsCharacter: boolean;
  /** The simple book form picks a ready-made story, so it leaves this out. */ showAbout?: boolean;
  /** A step number to put before the heading, when the picker is one numbered step of a form. */ step?: number;
  /** The base story's parts for family members: shown as the hint and as each person's default part. */
  storyParts?: FamilyParts | null;
  /** The family's own dog leads the story (ThemeConfig.familyDog), so the words ask for it. */
  familyDog?: boolean;
  /** The story happens between the star and a grown-up (ThemeConfig.needsGrownUp): one must be picked, and it is always about the star. */
  needsGrownUp?: boolean;
  /** The story picked so far: still picked after going to add someone and coming back. */
  storyId?: string;
  /** Told whether the question has its answer, now and at every change. */
  onAnswered: (answered: boolean) => void;
}) {
  const [pickedAll, setPicked] = useState<string[]>([]);
  const [nobodyElse, setNobody] = useState(false);
  const nobody = nobodyElse && !needsGrownUp;
  // Picks past the story's room are set aside, and said so below: going back to a story with more room brings them back.
  // "No additional characters" sets every pick aside; unticking it brings them back.
  const picked = nobody ? [] : pickedAll.slice(0, max);
  const setAside = nobody ? [] : people.filter((p) => pickedAll.slice(max).includes(p.id)).map((p) => p.name);
  // A pet or a child with that name on the list is the same one, with a profile of their own.
  const same = (a: string | undefined, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();
  const typed = [
    { field: "includePet", kind: "pet", name: petName, label: petType || "pet" },
    { field: "includeFriend", kind: "child", name: friend, label: "best friend" },
  ].filter((t) => t.name && !people.some((p) => p.kind === t.kind && (same(p.name, t.name!) || same(p.firstName, t.name!))));
  const [typedAll, setTyped] = useState<string[]>([]);
  const typedPicked = nobody ? [] : typedAll;
  const answered = needsGrownUp ? people.some((p) => p.kind === "grownup" && picked.includes(p.id)) : nobody || picked.length + typedPicked.length > 0;
  useEffect(() => onAnswered(answered), [answered, onAnswered]);
  // Kept while a pick is set aside, so it comes back whole.
  const [parts, setParts] = useState<Record<string, string>>({});
  const [spotlight, setSpotlight] = useState(heroId);
  const pick = (ids: string[], typedFields = typedPicked) => {
    setPicked(ids);
    setTyped(typedFields);
    setNobody(false);
  };
  const big = max > DEFAULT_MAX_CAST;
  const [about, setAbout] = useState("");
  // A story with room for the whole family shows everyone at once.
  const [showAll, setShowAll] = useState(big);
  // "Add family members" comes back to this book page afterwards. Until that page is live
  // (lib/features.ts), the link stays "Add a grown-up" and the copy names no pets.
  const path = usePathname();
  const params = new URLSearchParams(useSearchParams());
  if (storyId) params.set("story", storyId);
  const query = params.toString();
  const addPeople = FAMILY_EXTRAS_LIVE ? `/people/new?returnTo=${encodeURIComponent(query ? `${path}?${query}` : path)}` : "/people/new";
  // Grown-ups first, then other children, then pets; long lists collapse.
  const ORDER = { grownup: 0, child: 1, pet: 2 } as const;
  const sorted = [...people].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  // The color behind the initial of someone not drawn yet: the same wherever they are shown here.
  const colorOf = (id: string) => (id === heroId ? sorted.length + typed.length : sorted.findIndex((p) => p.id === id));
  const LIMIT = 6;
  const visible = showAll
    ? sorted
    : sorted.filter((p, i) => i < LIMIT || picked.includes(p.id));
  const chosen = people.filter((p) => picked.includes(p.id));
  const partLabels = familyPartLabels(storyParts ?? undefined, { heroNewborn, heroPet, heroGrandparent });
  // A grandparent star has no age to compare with: the grandkids' parts go by their own ages.
  const storyPartFor = (p: CastOption) => (storyParts && (heroGrandparent || heroAge != null) ? familyPartFor(storyParts, p, heroAge ?? 0, { heroGrandparent }) : undefined);
  const kids = sorted.filter((p) => p.kind === "child");
  const allKidsPicked = kids.length > 0 && kids.every((k) => picked.includes(k.id));
  // The link goes away once everyone is picked, so focus moves to the count that says what happened.
  const countRef = useRef<HTMLParagraphElement>(null);
  const pickAllKids = () => {
    const rest = kids.filter((k) => !picked.includes(k.id)).map((k) => k.id);
    pick([...picked, ...rest].slice(0, max));
    requestAnimationFrame(() => countRef.current?.focus());
  };
  return (
    <section className="space-y-4">
      <div>
        <h2 id={CAST_HEADING} tabIndex={-1} className="title scroll-mt-6">{step ? `${step}. ` : ""}Who else is in the story?</h2>
        {/* A grandparent star is the adult in their own story. */}
        {!heroGrandparent && (
          <div className="ss-note my-3 flex flex-wrap items-center justify-between gap-3" data-testid="grown-up-advice">
            <p className="min-w-0 flex-1 basis-60">
              {needsGrownUp ? (
                <>
                  <strong>This story needs a grown-up.</strong> Add whoever looks after {heroName}: one is enough, and there is room for the whole family.
                </>
              ) : (
                <>
                  <strong>We recommend adding a grown-up.</strong> Stories turn out best with at least one adult in them, like a parent or a grandparent.
                </>
              )}
            </p>
            {!people.some((p) => p.kind === "grownup") && (
              <Link href={addPeople} className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="add-grown-up">
                Add a grown-up
              </Link>
            )}
          </div>
        )}
        <p className="body-s text-ink-muted">
          {step ? `${heroName} is the star. ` : ""}
          {people.length + typed.length > 0 && !heroGrandparent ? "Choose one or more below. " : ""}
          {familyDog ? `This story is told from your dog's side, so ${typed.some((t) => t.kind === "pet") || people.some((p) => p.kind === "pet") ? "choose" : "add"} your dog too. ` : ""}
          {heroGrandparent
            ? `Add the grandkids, their parents and the other grandparent: up to ${max} people. We plan every grandkid you pick into the pictures, even on pages whose words don't name them, and we never make up family members.`
            : partLabels.length
            ? `This story has a part for ${listWords(partLabels)} if you add them. We never make up family members.`
            : heroPet
              ? `Add the family ${heroName} comes home to: a child, a grown-up or another pet.`
              : FAMILY_EXTRAS_LIVE
              ? "Add a parent, grandparent, sibling or pet."
              : "Add a parent, grandparent or sibling."}{" "}
          <Link href={addPeople} className="ss-link">
            {FAMILY_EXTRAS_LIVE ? "Add family members" : "Add a grown-up"}
          </Link>
        </p>
      </div>
      {people.length === 0 ? typed.length === 0 && (
        <p className="ss-card ss-card--sunk text-sm">
          {heroGrandparent
            ? `No one else yet. Add the grandkids (and their parents if you like) to make a story about them and ${heroName} together.`
            : FAMILY_EXTRAS_LIVE
            ? `No one else yet. Add a grown-up (like Mom or Grandpa) or a pet to make a story about them and ${heroName} together.`
            : `No one else yet. Add a grown-up (like Mom or Grandpa) to make a story about them and ${heroName} together.`}
        </p>
      ) : (
        <>
        {big && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p ref={countRef} tabIndex={-1} className="body-s text-ink-muted" aria-live="polite" data-testid="cast-count">
              {picked.length} of up to {max} picked
            </p>
            {heroGrandparent && kids.length > 1 && !allKidsPicked && picked.length < max && (
              <button type="button" onClick={pickAllKids} className="ss-link min-h-11 text-sm" data-testid="pick-all-grandkids">
                Pick all the grandkids
              </button>
            )}
          </div>
        )}
        {setAside.length > 0 && (
          <p className="ss-note ss-note--warn" role="status" data-testid="set-aside">
            This story has room for {max} other people, so {listWords(setAside)} {setAside.length === 1 ? "is" : "are"} left out. Untick someone to choose differently.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {visible.map((p) => {
            const on = picked.includes(p.id);
            const missingArt =
              needsCharacter &&
              style &&
              !p.approvedStyles.includes(style) &&
              !p.hasLook;
            return (
              <div
                key={p.id}
                className="ss-option min-w-0 cursor-default flex-col items-stretch gap-2"
              >
                <label className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    autoComplete="off"
                    name="cast"
                    value={p.id}
                    checked={on}
                    disabled={!on && picked.length >= max}
                    onChange={(e) =>
                      pick(
                        e.target.checked
                          ? [...picked, p.id]
                          : picked.filter((x) => x !== p.id),
                      )
                    }
                    className="ss-check shrink-0"
                    data-testid={`cast-${p.name}`}
                  />
                  <PersonPicture name={p.name} picture={p.picture} index={colorOf(p.id)} className="size-11 text-lg ring-1 ring-line" />
                  {/* With no room for both on one line, the pill goes under the name instead of squeezing it. */}
                  <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="max-w-full break-words">
                      <span className="font-semibold">{p.name}</span>{" "}
                      <span className="text-sm text-ink-muted">
                        {p.label}
                      </span>
                    </span>
                    {p.kind === "grownup" && !heroGrandparent && <span className="ss-pill shrink-0">Recommended</span>}
                  </span>
                </label>
                {on && (() => {
                  const box = (
                    <label className="block text-sm">
                      Their part in this story{" "}
                      <span className="text-ink-muted">
                        (optional)
                      </span>
                      <textarea
                        name={`part_${p.id}`}
                        value={parts[p.id] ?? ""}
                        onChange={(e) => setParts({ ...parts, [p.id]: e.target.value })}
                        maxLength={300}
                        rows={storyPartFor(p) ? 4 : 2}
                        className={input}
                        placeholder={storyPartFor(p) ? `Leave blank for the story's part: ${storyPartFor(p)}` : examplePart(p, sorted.indexOf(p), heroName, heroNewborn, heroPet, heroGrandparent)}
                      />
                    </label>
                  );
                  // With the whole family in the book, a grandkid's part box stays folded until asked for.
                  return big && p.kind !== "grownup" ? (
                    <details className="text-sm">
                      <summary className="ss-link min-h-11 cursor-pointer py-2">Give {p.name} a part</summary>
                      {box}
                    </details>
                  ) : (
                    box
                  );
                })()}
                {on && missingArt && (
                  <p className="ss-note ss-note--warn">
                    {p.name} needs a character in this art style, or a short
                    description of how they look.{" "}
                    <Link
                      href={`/children/${p.id}/character`}
                      className="ss-link"
                    >
                      Create one
                    </Link>
                  </p>
                )}
              </div>
            );
          })}
        </div>
        </>
      )}
      {!showAll && sorted.length > visible.length && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="ss-link min-h-11 text-sm"
        >
          Show all {sorted.length} people
        </button>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {typed.map((t, i) => (
          <div key={t.field} className="ss-option min-w-0 cursor-default">
            <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                autoComplete="off"
                name={t.field}
                checked={typedPicked.includes(t.field)}
                onChange={(e) => pick(picked, e.target.checked ? [...typedPicked, t.field] : typedPicked.filter((x) => x !== t.field))}
                className="ss-check shrink-0"
                data-testid={t.field}
              />
              <PersonPicture name={t.name!} index={sorted.length + i} className="size-11 text-lg ring-1 ring-line" />
              <span className="min-w-0 break-words">
                <span className="font-semibold">{t.name}</span> <span className="text-sm text-ink-muted">{t.label}</span>
              </span>
            </label>
          </div>
        ))}
        {!needsGrownUp && (
          <div className="ss-option min-w-0 cursor-default">
            <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                autoComplete="off"
                checked={nobody}
                onChange={(e) => setNobody(e.target.checked)}
                className="ss-check shrink-0"
                data-testid="no-additional-characters"
              />
              <span className="min-w-0 font-semibold">No additional characters</span>
            </label>
          </div>
        )}
      </div>
      {/* A pet's own book is always about the pet, a grandparent's about the grandparents, and a story that needs a grown-up about its star. */}
      {chosen.length > 0 && !heroPet && !heroGrandparent && !needsGrownUp && (
        <fieldset className="min-w-0 space-y-2">
          <legend className="font-semibold">
            Who is the story mostly about?
          </legend>
          <div className="flex flex-wrap gap-3">
            {[{ id: heroId, name: heroName, picture: heroPicture }, ...chosen].map((p) => (
              <label
                key={p.id}
                className="ss-option min-h-11 items-center gap-2 rounded-full py-1.5 font-semibold"
              >
                <input
                  type="radio"
                  name="spotlightId"
                  value={p.id}
                  checked={p.id === (chosen.some((c) => c.id === spotlight) ? spotlight : heroId)}
                  onChange={() => setSpotlight(p.id)}
                  className="ss-check"
                />
                <PersonPicture name={p.name} picture={p.picture} index={colorOf(p.id)} className="size-8 text-sm ring-1 ring-line" />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {showAbout && (
        <>
          <label className="block">
            <span className="font-semibold">
              What should the story be about?
            </span>{" "}
            <span className="text-sm text-ink-muted">
              optional; otherwise the theme decides
            </span>
            <textarea
              name="storyAbout"
              maxLength={400}
              rows={2}
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              className={input}
              placeholder="A parent's job, a family secret, a big change coming up..."
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {IDEAS.map((idea) => (
              <button
                type="button"
                key={idea}
                className="ss-chip h-auto min-h-11 whitespace-normal py-2 text-left"
                onClick={() => setAbout(idea)}
              >
                {idea}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
