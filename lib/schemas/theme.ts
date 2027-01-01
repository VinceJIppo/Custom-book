import { z } from "zod";
import { VOICE_IDS } from "./voices";
import { heroIsGrownUp, heroIsPet, isGrandparent } from "./child";

export const ART_STYLES = [
  "watercolor-storybook",
  "bold-comic",
  "soft-3d",
  "paper-cutout",
  "crayon",
  "whimsical-ink",
  "gentle-ink-wash",
  "painted-whimsy",
] as const;
export const ArtStyleSchema = z.enum(ART_STYLES);
export type ArtStyle = z.infer<typeof ArtStyleSchema>;

export const ART_STYLE_LABELS: Record<ArtStyle, string> = {
  "watercolor-storybook": "Watercolor storybook",
  "bold-comic": "Bold comic",
  "soft-3d": "Soft 3D animated",
  "paper-cutout": "Paper cutout",
  crayon: "Crayon",
  "whimsical-ink": "Whimsical ink",
  "gentle-ink-wash": "Gentle ink & wash",
  "painted-whimsy": "Hand-painted whimsy",
};

/**
 * Every new book and character uses the house art style, so a person's character is drawn
 * once and used in every book. Parents pick one of the base stories; each base story is a
 * built-in theme with its own world and characters (a theme with a houseOrder), so stories
 * never share characters. Books made earlier keep their theme and style.
 */
/** The first base story's world (The Wishing Garden, home of "Luma's Lost Glow"), now listed among the last four. */
export const HOUSE_THEME_ID = "wishing-garden";
export const HOUSE_STYLE: ArtStyle = "painted-whimsy";

/** Styles whose pages use the quiet "vignette" look: serif text on white, small pictures that fade into the page. */
export const VIGNETTE_STYLES: ReadonlySet<string> = new Set(["gentle-ink-wash", "painted-whimsy"]);

/** Vignette styles printed on warm cream paper instead of white (pictures fade into this color). */
export const PAPER_COLORS: Readonly<Record<string, string>> = { "painted-whimsy": "#fbf6ee" };

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a 6-digit hex color like #1E88E5");

export const CastMemberSchema = z.object({
  name: z.string().min(1).max(60),
  role: z.string().min(1).max(80),
  look: z.string().min(1).max(240),
});

/** The most supporting characters and palette colors a theme may have. The theme editor has a box for each. */
export const THEME_CAST_MAX = 6;
export const THEME_PALETTE_MIN = 2;
export const THEME_PALETTE_MAX = 6;

/** The most characters one story beat may have. */
export const STORY_BEAT_MAX = 80;

/**
 * An approved page plan for a story: one line for each page, a few sample pages that set the tone, and
 * short notes (what must not be told early, which failed try can go for little ones, any line to keep
 * word for word). The writer follows it page by page (approvedPlan in storyPrompts.ts). Lines say "the
 * child" and "a grown-up", and samples use {child} and {grownup}, filled in with the real family.
 * Optional: a story without one is planned from its idea alone, and books made before it still open.
 */
export const StoryPlanSchema = z.object({
  pages: z.array(z.string().min(2).max(200)).min(12).max(24),
  samples: z.array(z.object({ page: z.number().int().min(1).max(24), text: z.string().min(2).max(400) })).max(3).default([]),
  notes: z.array(z.string().min(2).max(160)).max(4).default([]),
  /**
   * Words the finished book can't do without, checked for free once it is written (lib/books/planKept.ts):
   * one of `any` is said on that page ("on"), or there or earlier ("by": what solves the problem is named in
   * time). A word also counts with an ending on it ("draw" finds "drawing").
   */
  mustSay: z.array(z.object({ page: z.number().int().min(1).max(24), any: z.array(z.string().min(2).max(60)).min(1).max(8), when: z.enum(["by", "on"]) })).max(8).optional(),
});
export type StoryPlan = z.infer<typeof StoryPlanSchema>;

/**
 * A page whose picture is hard to get right, with the yes or no questions its picture must pass: every one
 * must be "yes", and "cannot tell" is no. Page 0 is the cover. The planner and the painter are told them too.
 * show: one way to draw it that makes every answer a yes, for when the questions alone leave the painter guessing.
 */
export const HardPageSchema = z.object({
  page: z.number().int().min(0).max(24),
  ask: z.array(z.string().min(8).max(200).regex(/\?$/, "A question ends in a question mark")).min(1).max(3),
  show: z.string().min(8).max(300).optional(),
});
export type HardPage = z.infer<typeof HardPageSchema>;

/**
 * A picture that ships with the story, in public/story-pictures: a place with nobody in it, or a character the
 * story made up. Every book copies it instead of painting its own from words (lib/books/fixedPictures.ts).
 * look: the place from left to right, or the character, in the words the painter gets beside it. pages: for a
 * place, the pages that happen in it (0 is the cover); for a character, left out. spots: where people stand in a
 * place they move through, left to right, like the planner's own places.
 */
export const FixedPictureSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/).min(2).max(40),
  kind: z.enum(["place", "character"]),
  name: z.string().min(2).max(60),
  file: z.string().regex(/^[a-z0-9-]+\.(jpg|png)$/, "A JPEG or PNG in public/story-pictures"),
  look: z.string().min(10).max(900),
  indoor: z.boolean().optional(),
  pages: z.array(z.number().int().min(0).max(24)).max(25).optional(),
  spots: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]+$/).min(2).max(40), at: z.string().min(3).max(120) })).max(6).optional(),
});
export type FixedPicture = z.infer<typeof FixedPictureSchema>;

const approvedPages = z.array(z.string().min(2).max(400)).min(12).max(24);
/** Lines added to the end of a page, for people who may or may not be in the book. */
const addedLines = z.array(z.object({ page: z.number().int().min(1).max(24), text: z.string().min(2).max(120) })).max(6);

/**
 * The finished words of a story its maker approved as they are: every book keeps them, with the family's names
 * filled in (lib/books/approvedWords.ts), instead of being written fresh from an idea or a plan. The story talks
 * to its star as "you", so {child} is needed only where the name is said. {beside} is the grown-up beside the
 * star and {driver} the other one; with one grown-up, everything is {grownup}. {driver.he}, {driver.his},
 * {driver.theirs} and {driver.was} follow that person's pronouns (the same for the others).
 */
export const ApprovedWordsSchema = z
  .object({
    title: z.string().min(2).max(60),
    dedication: z.string().min(2).max(200),
    blurb: z.string().min(10).max(400),
    /** Most words on a page the writer writes new. */
    maxWords: z.number().int().min(10).max(80),
    /** With two grown-ups or more, and with one: each with the lines {kids} add. */
    two: z.object({ pages: approvedPages, child: addedLines }),
    one: z.object({ pages: approvedPages, child: addedLines }),
    /** What {pets} add: a pet that sniffs (a dog, a cat), and any other. */
    pet: z.object({ sniffs: addedLines, watches: addedLines }),
    /** What {others} add: the grown-ups who are not in the car, one or several. */
    others: z.object({ one: addedLines, many: addedLines }),
    /**
     * The pages a parent can fill with dreams of their own, and the page that names them all. A dream one of the
     * `same` words tells is already that page's; one of the `near` words takes that page over first.
     */
    dreams: z
      .object({
        question: z.string().min(10).max(120),
        ideas: z.array(z.string().min(2).max(40)).min(3).max(12),
        pages: z.array(z.object({ page: z.number().int().min(1).max(24), same: z.array(z.string().min(2)), near: z.array(z.string().min(2)) })).min(1).max(6),
        listPage: z.number().int().min(1).max(24),
      })
      .optional(),
  })
  .refine((w) => w.two.pages.length === w.one.pages.length, { message: "Both versions need the same number of pages", path: ["one", "pages"] });
export type ApprovedWords = z.infer<typeof ApprovedWordsSchema>;

export const ThemeConfigSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, numbers and dashes only").min(2).max(60),
    name: z.string().min(2).max(60),
    ageRange: z.tuple([z.number().int().min(1).max(12), z.number().int().min(1).max(12)]),
    pitch: z.string().min(10).max(400),
    setting: z.string().min(10).max(400),
    /** Characters this world brings; a real-world story may have none. */
    supportingCast: z.array(CastMemberSchema).max(THEME_CAST_MAX),
    storyBeats: z.array(z.string().min(2).max(STORY_BEAT_MAX)).min(4).max(12),
    powerIdeas: z.string().max(300).optional(),
    artDirection: z.object({
      defaultStyle: ArtStyleSchema,
      palette: z.array(hexColor).min(THEME_PALETTE_MIN).max(THEME_PALETTE_MAX),
      mood: z.string().min(2).max(200),
    }),
    contentRules: z.array(z.string().min(2).max(160)).max(12),
    genre: z.string().min(2).max(40).optional(),
    /**
     * Ready-made story ideas (problem, failed tries, the child's solution). Starting
     * from one makes the story plan quicker and more dependable; the story is still
     * written fresh around the child and everyone in it.
     */
    starters: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z0-9-]+$/),
          title: z.string().min(2).max(60),
          idea: z.string().min(20).max(600),
          /** One or two sentences for the parent's story card (no spoilers). */
          summary: z.string().min(10).max(200).optional(),
          /** The voice this story is told in (the parent doesn't choose one). */
          voice: z.enum(VOICE_IDS).optional(),
          /** The one main trait the story builds, shown on the parent's story card ("Courage"). */
          trait: z.string().min(2).max(24).optional(),
          /** How much make-believe the story holds, 1 (real life) to 5 (full make-believe), shown as a meter on the card. */
          whimsy: z.number().int().min(1).max(5).optional(),
          /** Story pages for this base story (12, 16, 20 or 24); the parent's form uses it instead of 16. */
          length: z
            .number()
            .int()
            .refine((n) => [12, 16, 20, 24].includes(n), "Story length must be 12, 16, 20 or 24 pages")
            .optional(),
          /**
           * Pages for a slow opening, before the adventure starts (the default is about a quarter of
           * the book). For stories that bring in one new thing per page before anything goes wrong.
           */
          openingPages: z.number().int().min(2).max(8).optional(),
          /** The approved page plan the book follows, when the story has one. */
          plan: StoryPlanSchema.optional(),
          /** How many things are tried and fail before the one that works, when this story needs its own number (else by pages and age). */
          tries: z.number().int().min(1).max(3).optional(),
          /** The pages whose pictures are hard, with their questions. */
          hardPages: z.array(HardPageSchema).max(8).optional(),
          /** The finished words every book keeps, when the maker approved the story as it is written. */
          words: ApprovedWordsSchema.optional(),
        }),
      )
      .max(8)
      .optional(),
    /**
     * The parts family members can play, used only for the people the parent actually adds to a
     * book (see familyPartFor). The story itself never needs them, and never invents them.
     */
    familyParts: z
      .object({
        /** A grown-up from the family: a calm supporting part that never solves the problem. */
        grownUp: z.string().min(10).max(220).optional(),
        /** A story made for grandparents: the other grandparent, who stars beside the hero. */
        partner: z.string().min(10).max(220).optional(),
        /** A child younger than the hero (a little brother, sister or cousin). */
        youngerChild: z.string().min(10).max(220).optional(),
        /** A child older than the hero. */
        olderChild: z.string().min(10).max(220).optional(),
        /** How the story reads when no grown-up is added: never an invented parent. */
        withoutGrownUp: z.string().min(10).max(220).optional(),
      })
      .optional(),
    /** Pictures that ship with the story, for what must look right on every page. */
    fixedPictures: z.array(FixedPictureSchema).max(6).optional(),
    /** Hidden themes aren't offered for new books (books already made with them keep working). */
    hidden: z.boolean().optional(),
    /** Set on the base stories parents pick from: their position in the list (1 first). */
    houseOrder: z.number().int().min(1).max(20).optional(),
    /** A base story made for a newborn hero: offered only for a newborn, and never for anyone else. */
    forNewborns: z.boolean().optional(),
    /**
     * A story that follows a baby through the first year (First Year at Home): offered to newborns as
     * well as older children, and a newborn hero grows over the book, from held close to sitting up and
     * crawling, never walking or talking (babyGrows).
     */
    newbornGrows: z.boolean().optional(),
    /** The family's own dog leads the story, by name when the parent adds it to the book. */
    familyDog: z.boolean().optional(),
    /** The story happens between the star and whoever looks after them, so a book needs at least one grown-up from the family. */
    needsGrownUp: z.boolean().optional(),
    /** A newborn's story with a drive in it: the baby may also be buckled in a car seat, beside being held or lying down. */
    carRide: z.boolean().optional(),
    /**
     * A base story made for the family's pet as its star (a dog, or another pet the parent picks):
     * offered only when the book stars a pet, and a pet stars only in these. The family's people can
     * still join in.
     */
    forPets: z.boolean().optional(),
    /**
     * A story that travels far from home (a long journey there and back): the home's set picture is
     * used only for pages at home, and the faraway places are drawn from their own descriptions.
     */
    journey: z.boolean().optional(),
    /**
     * A base story made for a grandparent as its star (a grandma or grandpa, with the other grandparent,
     * their grown-up kids and the grandkids in the cast): offered only when the book stars a grandparent.
     */
    forGrandparents: z.boolean().optional(),
    /** How many other people this story has room for (DEFAULT_MAX_CAST unless it says, up to MAX_CAST_CEILING). */
    maxCast: z.number().int().min(1).max(14).optional(),
    licensed: z.boolean().default(false),
  })
  .refine((t) => t.ageRange[0] <= t.ageRange[1], { message: "ageRange must be [min, max]", path: ["ageRange"] });

export type ThemeConfig = z.infer<typeof ThemeConfigSchema>;

export type FamilyParts = NonNullable<ThemeConfig["familyParts"]>;
export type StoryStarter = NonNullable<ThemeConfig["starters"]>[number];

/** What each place on a story card's real life to make-believe line means (1 to 5), for screen readers (components/WhimsyMeter.tsx). */
export const WHIMSY_LABELS: Record<number, string> = {
  1: "Real life",
  2: "A touch of wonder",
  3: "Pretend play",
  4: "Magical",
  5: "Full make-believe",
};

/** The part a newborn baby plays in any story: carried along, never doing anything a baby can't. */
export const NEWBORN_PART =
  "Comes along snuggled in a sling or a pram. Watches with big eyes, coos and smiles, and is the one everyone whispers goodnight to.";

/**
 * The part a family member plays in this base story, from who they are: a grown-up, or a child
 * younger or older than the hero. A newborn baby always gets NEWBORN_PART, and a pet gets none
 * (it joins in as a real animal). A part the parent typed for them always wins (the caller checks).
 */
export function familyPartFor(
  parts: FamilyParts | undefined,
  person: { kind: string; age?: number | null; newborn?: boolean | null; relationship?: string | null; nickname?: string | null },
  heroAge: number,
  { heroGrandparent = false }: { heroGrandparent?: boolean } = {},
): string | undefined {
  if (person.kind === "pet") return undefined;
  if (person.kind === "child" && person.newborn) return NEWBORN_PART;
  if (!parts) return undefined;
  // A grandparent star: the other grandparent is the partner, other grown-ups the grown-up kids, and the
  // grandkids are little (under five) or big by their own age.
  if (heroGrandparent) {
    if (person.kind === "grownup") return isGrandparent(person) ? (parts.partner ?? parts.grownUp) : parts.grownUp;
    return person.age != null && person.age < 5 ? (parts.youngerChild ?? parts.olderChild) : (parts.olderChild ?? parts.youngerChild);
  }
  if (person.kind === "grownup") return parts.grownUp;
  if (person.age == null) return parts.youngerChild ?? parts.olderChild;
  return person.age < heroAge ? (parts.youngerChild ?? parts.olderChild) : (parts.olderChild ?? parts.youngerChild);
}

/**
 * What the family parts ask for, for the parent's cast step ("a grown-up" and "a younger child").
 * Nobody is younger than a newborn hero, so their book never asks for a younger child.
 */
export function familyPartLabels(parts: FamilyParts | undefined, { heroNewborn = false, heroPet = false, heroGrandparent = false }: { heroNewborn?: boolean; heroPet?: boolean; heroGrandparent?: boolean } = {}): string[] {
  if (!parts) return [];
  if (heroGrandparent) return [parts.partner && "the other grandparent", parts.grownUp && "their grown-up kids", (parts.youngerChild || parts.olderChild) && "the grandkids"].filter((x): x is string => !!x);
  // A pet star's children are just "a child": their age next to the pet's means nothing.
  if (heroPet) return [parts.grownUp && "a grown-up", (parts.youngerChild || parts.olderChild) && "a child"].filter((x): x is string => !!x);
  return [parts.grownUp && "a grown-up", !heroNewborn && parts.youngerChild && "a younger child", parts.olderChild && "an older child"].filter((x): x is string => !!x);
}

/** Most stories have room for 3 other people; a story made for grandparents says more (up to MAX_CAST_CEILING). */
export const DEFAULT_MAX_CAST = 3;
export const MAX_CAST_CEILING = 14;
/** How many other people this story has room for. */
export const maxCastFor = (t: Pick<ThemeConfig, "maxCast">) => t.maxCast ?? DEFAULT_MAX_CAST;

/** A base story: one ready-made story and the world (theme) it belongs to. */
export interface HouseStory<T = ThemeConfig> {
  theme: T;
  starter: NonNullable<ThemeConfig["starters"]>[number];
}

/**
 * The base stories parents pick from, in order: every starter of every visible built-in theme with a
 * houseOrder. Works on theme configs or on DB listings (anything with a `config`). A custom theme
 * (a listing with isBuiltIn false: an admin's draft or copy) is never one of them, whatever its
 * config says, so a copy saved before copies dropped houseOrder stays out too. A newborn
 * hero gets only the stories made for newborns; everyone else never sees those. A pet star gets
 * only the stories made for pets, and a child never sees those. `hidden` adds the hidden stories: only
 * for the scripts that test a story before parents may see it, never for a page.
 */
export function houseStories<T extends ThemeConfig | { config: ThemeConfig; isBuiltIn?: boolean }>(
  themes: T[],
  { newborn = false, pet = false, grandparent = false, hidden = false }: { newborn?: boolean; pet?: boolean; grandparent?: boolean; hidden?: boolean } = {},
): Array<HouseStory<T>> {
  const cfg = (t: T): ThemeConfig => ("config" in t ? t.config : t) as ThemeConfig;
  const custom = (t: T) => "config" in t && t.isBuiltIn === false;
  const forHero = (c: ThemeConfig) =>
    grandparent ? !!c.forGrandparents : pet ? !!c.forPets : !c.forPets && !c.forGrandparents && (newborn ? !!c.forNewborns || !!c.newbornGrows : !c.forNewborns);
  return themes
    .filter((t) => !custom(t) && (cfg(t).hidden ? hidden : cfg(t).houseOrder !== undefined) && forHero(cfg(t)))
    .sort((a, b) => (cfg(a).houseOrder ?? 0) - (cfg(b).houseOrder ?? 0))
    .flatMap((t) => (cfg(t).starters ?? []).map((starter) => ({ theme: t, starter })));
}

/**
 * Why the story scripts (scorecard, judge, sample stories, Story Lab) can't write this story, or null
 * when they can. Their hero is a walking, talking child, so a story made for newborns is left out: the
 * app never pairs the two, and a newborn's book skips the opening planner those scripts always run.
 */
/** A newborn hero in a story that follows the first year: they grow over the book instead of staying a newborn. */
export function babyGrows(ctx: { child: { newborn?: boolean | null }; theme: Pick<ThemeConfig, "newbornGrows"> }): boolean {
  return !!ctx.child.newborn && !!ctx.theme.newbornGrows;
}

/**
 * An older child who stars in a story that follows the first year: they are the baby in it, whatever age they
 * are now. Their character sheet shows them as they are today, so the pictures take only their colors from it.
 */
export function playsBaby(ctx: { child: { newborn?: boolean | null; kind?: string | null }; theme: Pick<ThemeConfig, "newbornGrows" | "starters"> }): boolean {
  return !!ctx.theme.newbornGrows && !!ctx.theme.starters?.some((s) => s.hardPages?.length) && !ctx.child.newborn && !heroIsPet(ctx.child) && !heroIsGrownUp(ctx.child);
}

/** True when the hero is a newborn whose story has a drive in it (carRide): the baby may be buckled in a car seat too. */
export function babyRides(ctx: { child: { newborn?: boolean | null }; theme: Pick<ThemeConfig, "carRide"> }): boolean {
  return !!ctx.child.newborn && !!ctx.theme.carRide;
}

export function scriptHeroProblem(t: Pick<ThemeConfig, "id" | "forNewborns" | "forPets"> & Partial<Pick<ThemeConfig, "forGrandparents">>): string | null {
  if (t.forPets) return `${t.id} is a story made for a pet star, and this script's hero is a child, so it is left out.`;
  if (t.forGrandparents) return `${t.id} is a story made for a grandparent star, and this script's hero is a child, so it is left out.`;
  return t.forNewborns ? `${t.id} is a story made for a newborn baby, and this script's hero is an older child, so it is left out.` : null;
}
