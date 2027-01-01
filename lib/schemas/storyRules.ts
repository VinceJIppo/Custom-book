/**
 * The house rules for a story parents can pick, as plain sentences about what still breaks them (empty
 * when nothing does). Used by the base-story tests, the story maker (before an outline is shown) and the
 * "Before parents see it" checklist. A theme can break these and still be saved and tested by an admin, so
 * they are never part of ThemeConfigSchema.
 * Pure: no database and no provider imports.
 */
import { HOUSE_STYLE, type ThemeConfig } from "./theme";

/** Words that would write a parent or sibling into the story itself: family members come only from the parent. */
export const FAMILY_WORDS = /\b(mom|mommy|mum|mama|dad|daddy|papa|brother|sister|sibling|grandma|grandpa|grandmother|grandfather|granny|aunt|uncle)s?\b/i;

/** The family words an animal in a story may have too ("the mother duck", "the foal's father", "its parents"): see familyProblem. */
export const RELATIVE_WORDS = /\b(?:(?:step|grand)?(?:mother|father|parent)|cousin)s?\b/i;

/** The two voices the parents' stories are told in. */
export const HOUSE_VOICES = ["quiet-wisdom", "big-hearted"] as const;
export type HouseVoice = (typeof HOUSE_VOICES)[number];

/** What a story card never calls the child (BRAND.md: your star, or the child's name). */
const CUTE_NAMES = /your little one|kiddo|mini me/i;

/** Every line of the story itself that must not name a family member (their own parts may). */
export function storyLines(config: ThemeConfig): string[] {
  const s = config.starters?.[0];
  return [
    config.pitch,
    config.setting,
    ...config.storyBeats,
    config.powerIdeas ?? "",
    ...config.contentRules,
    ...(s ? [s.title, s.summary ?? "", s.idea, ...(s.plan ? [...s.plan.pages, ...s.plan.samples.map((x) => x.text), ...s.plan.notes] : []), ...(s.hardPages ?? []).flatMap((h) => [...h.ask, h.show ?? ""])] : []),
  ].filter(Boolean);
}

/** A line as a problem names it: cut when it is long, and always with the words that are the trouble in it. */
export function quoteLine(line: string, trouble = ""): string {
  if (line.length <= 90) return `"${line}"`;
  const at = Math.max(0, line.toLowerCase().indexOf(trouble.toLowerCase()));
  const from = at + trouble.length <= 87 ? 0 : line.indexOf(" ", at - 40) + 1;
  return `"${from ? "..." : ""}${line.slice(from, from + 87).trimEnd()}${from + 87 < line.length ? "..." : ""}"`;
}

/* ---------- No family but the parent's own ---------- */

const ANIMAL =
  "animal|creature|dinosaur|triceratops|dragon|monster|unicorn|ducks?|duckling|hen|chick|chicken|rooster|goose|geese|gosling|swan|cygnet|bird|robin|sparrow|wren|crow|raven|magpie|owl|owlet|eagle|hawk|falcon|heron|stork|crane|gull|seagull|pigeon|dove|parrot|penguin|puffin|flamingo|peacock|turkey|horse|foal|mare|stallion|colt|filly|pony|ponies|donkey|mule|cow|calf|calves|bull|ox|oxen|sheep|lamb|ewe|goat|pig|piglet|dog|puppy|puppies|pup|cat|kitten|rabbit|bunny|bunnies|hare|mouse|mice|rat|hamster|hedgehog|squirrel|chipmunk|beaver|otter|badger|mole|skunk|raccoon|possum|opossum|fox|foxes|wolf|wolves|cub|bear|panda|lion|lioness|tiger|leopard|cheetah|elephant|giraffe|zebra|hippo|hippopotamus|rhino|rhinoceros|monkey|ape|gorilla|chimpanzee|orangutan|sloth|kangaroo|wallaby|joey|koala|wombat|platypus|camel|llama|alpaca|deer|fawn|stag|moose|elk|reindeer|caribou|bison|buffalo|whale|dolphin|porpoise|seal|walrus|manatee|narwhal|shark|fish|salmon|octopus|crab|turtle|tortoise|frog|tadpole|toad|newt|lizard|gecko|snake|crocodile|alligator|spider|bee|ant|beetle|butterfly|butterflies|caterpillar|moth|ladybug|snail|bat|hummingbird|woodpecker|porcupine|ostrich|ostriches|swallow|dragonfly|dragonflies|seahorse|jellyfish|starfish|lobster|emu|pelican|toucan|kingfisher|finch|finches|nightingale|blackbird|cuckoo|quail|pheasant|partridge|ferret|weasel|stoat|lemur|meerkat|jaguar|lynx|bobcat|coyote|antelope|gazelle|yak|firefly|fireflies|grasshopper|cricket|worm|chameleon|hatchling|nestling|fledgling|nest|herd|flock";
const ANIMALS = new RegExp(`\\b(?:${ANIMAL})s?\\b`, "gi");
/** "the mother duck", "the father sea lion". */
const ANIMAL_NEXT = new RegExp(`^[ -](?:(?:sea|polar|brown|baby) )?(?:${ANIMAL})s?\\b`, "i");
/** The few mothers and fathers that are nobody's. */
const NOBODYS_NEXT = /^[ -](?:nature|earth|christmas|time)\b/i;
/** Whoever makes the book or reads it aloud: "the parent added", "a careful parent would be glad". They are in no story. */
const READER_NEXT = /^ (?:adds?|added|chose|chooses|picks?|picked|types?|typed|would|reading|who reads)\b/i;
const READER_BEFORE = /\b(?:careful|any|every) $/i;
/** One of them, or a few in a row: "mother and father", "a cousin, the parents". */
const RELATIVES = new RegExp(`${RELATIVE_WORDS.source}(?:(?:,? (?:and|or) |, )(?:(?:the|an?) )?${RELATIVE_WORDS.source})*`, "gi");
/** The child, another child or a grown-up: a relative of any of these is family. */
const CHILD = "\\{child\\}|\\{grownup\\}|child|children|kids?|boys?|girls?|hero|grown-ups?|Theo|Mama";
const CHILDREN = new RegExp(`(?<![\\p{L}])(?:${CHILD})(?!\\p{L})`, "giu");
const IS_CHILD = new RegExp(`^(?:${CHILD})$`, "iu");
/** Up to two plain words between an owner and the relative ("the child's dear old mother"), at the end of what comes before it. */
const BETWEEN = "(?:(?!(?:the|an?|and|or|with|to|of|at|in|on|by|is|has|its|his|her|their|my|our|your) )[\\p{L}-]+ ){0,2}$";
const OWNER = new RegExp(`(?<![\\p{L}{])(?!(?:it|he|she|that|there|here|what|who|where|let)['\\u2019])([\\p{L}{}-]+?)(?:['\\u2019]s|(?<=s)['\\u2019]) ${BETWEEN}`, "iu");
const OWNER_AFTER = /^ of (?:(?:the|an?) )?([\p{L}{}-]+)/iu;
const ITS = new RegExp(`\\b(?:its|whose) ${BETWEEN}`, "iu");
const PRONOUN = new RegExp(`\\b(?:his|her|their) ${BETWEEN}`, "iu");
const THE = new RegExp(`\\bthe ${BETWEEN}`, "iu");
/** A line that says there is none: "never an invented parent". */
const NONE = /\b(?:never|no|not|nor|without|nobody|nothing)\b[^.!?]*$/i;

interface Cast {
  /** Every character the story makes up: any of them may have relatives of their own. */
  names: string[];
  /** The ones that are animals. */
  animals: string[];
  /** Somebody else's mother or father is in the story, said plainly ("the foal's mother"), so "the mother" is that one. */
  introduced: boolean;
  /** The star is a grandparent (forGrandparents), so the word names the star. */
  grandparent: boolean;
}
const NOBODY: Cast = { names: [], animals: [], introduced: false, grandparent: false };

const anyOf = (names: string[]) => (names.length ? new RegExp(`\\b(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "gi") : /(?!)/g);
/** Where a pattern is last seen in a text, or -1. */
const lastAt = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].at(-1)?.index ?? -1;

/** Every mother, father, parent, grandparent and cousin in a line, and whose each one is (nobody: not a person in the story). */
function relativesIn(line: string, cast: Cast): Array<{ word: string; whose: "child" | "other" | "nobody" }> {
  const animalNear = line.search(ANIMALS) >= 0 || line.search(anyOf(cast.animals)) >= 0;
  return [...line.matchAll(RELATIVES)].map((m) => {
    const [word] = m[0].split(/,| /);
    const [before, after] = [line.slice(0, m.index), line.slice(m.index + m[0].length)];
    const whose = () => {
      if (ANIMAL_NEXT.test(after) || ITS.test(before)) return "other";
      if (NOBODYS_NEXT.test(after) || (cast.grandparent && /^grandparent/i.test(word))) return "nobody";
      const owner = OWNER.exec(before)?.[1] ?? OWNER_AFTER.exec(after)?.[1];
      if (owner) return IS_CHILD.test(owner) ? "child" : "other";
      if (PRONOUN.test(before)) {
        // He, she or they: whoever was named last.
        const [child, other] = [lastAt(before, CHILDREN), Math.max(lastAt(before, ANIMALS), lastAt(before, anyOf(cast.names)))];
        return (child === other ? !animalNear : child > other) ? "child" : "other";
      }
      if (/^parent/i.test(word) && (READER_NEXT.test(after) || READER_BEFORE.test(before))) return "nobody";
      if (NONE.test(before)) return "nobody";
      if (cast.introduced && THE.test(before)) return "other";
      // Nobody is said to own them. "Mother waves" is a name for the child's own, whoever else is in the line.
      return !animalNear || /^(?:Mother|Father)\b/.test(m[0]) ? "child" : "nobody";
    };
    return { word, whose: whose() };
  });
}

/** What the family check needs to know of a story, once for all its lines. */
function castOf(config: ThemeConfig, lines: string[]): Cast {
  const cast = {
    names: config.supportingCast.map((c) => c.name),
    animals: config.supportingCast.filter((c) => `${c.role} ${c.look}`.search(ANIMALS) >= 0).map((c) => c.name),
    introduced: false,
    grandparent: !!config.forGrandparents,
  };
  return { ...cast, introduced: lines.some((l) => !NONE.test(l) && relativesIn(l, cast).some((r) => r.whose === "other")) };
}

/**
 * What is wrong with a line that gives the child a family of the story's own, or null: any of FAMILY_WORDS,
 * or a mother, father, parent, grandparent or cousin that is the child's ("{child}'s mother", "the parents
 * laugh"). An animal in the story may have its own ("the mother duck", "the foal's father").
 */
export function familyProblem(line: string, cast: Cast = NOBODY): string | null {
  const named = FAMILY_WORDS.exec(line)?.[0];
  const word = named ?? relativesIn(line, cast).find((r) => r.whose === "child")?.word;
  if (!word) return null;
  return `"${word}" names a family member in ${quoteLine(line, word)}. Say "a grown-up" or "a younger child", and use the family parts.${named ? "" : ` An animal may have its own, said plainly: "the foal's mother".`}`;
}

/* ---------- Words that only belong on the outline page ---------- */

/** The names the outline page shows (STAND_IN in storyMaker.ts, which imports this file) and what the story says instead. */
const STAND_INS = [
  { name: "Theo", say: '"the child", or {child} in a sample page' },
  { name: "Mama", say: '"a grown-up", or {grownup} in a sample page' },
];

/** The outline page's stand-in names, and braces no book can fill in. `real`: names that are not stand-ins here (a character truly called Theo). */
export function standInProblems(lines: string[], real: string[] = []): string[] {
  const has = (text: string, name: string) => new RegExp(`\\b${name}\\b`).test(text);
  const names = STAND_INS.filter(({ name }) => !real.some((r) => has(r, name)));
  return lines.flatMap((line) => [
    ...names.filter(({ name }) => has(line, name)).map(({ name, say }) => `${name} is only a stand-in on the outline page, never a name in the story: ${quoteLine(line, name)} Say ${say}.`),
    ...(/[{}]/.test(line.replace(/\{(child|grownup)\}/g, "")) ? [`Only {child} and {grownup} can be filled in, so take out the other braces: ${quoteLine(line, "{")}`] : []),
  ]);
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * What still breaks a house rule in this story. `others` are the other stories it is compared with
 * (the built-in ones, and an admin's own); the story itself is skipped if it is among them (same id).
 */
export function storyProblems(config: ThemeConfig, others: ThemeConfig[] = []): string[] {
  const out: string[] = [];
  const starters = config.starters ?? [];
  if (starters.length !== 1) out.push(starters.length ? `A story for parents has one ready-made story. This one has ${starters.length}.` : "There is no ready-made story yet.");
  if (config.artDirection.defaultStyle !== HOUSE_STYLE) out.push("The art style is not the one every StoryStar book uses.");
  if (/[,\u2013\u2014]/.test(config.name) || !/^\p{Lu}/u.test(config.name)) out.push("The name needs a capital first letter, and no comma or dash.");
  if (/\(my version\)?\s*$/i.test(config.name)) out.push('The name still ends in "(my version)". Give the story a name of its own.');
  const s = starters[0];
  if (s) {
    if (/[,\u2013\u2014]/.test(s.title) || !/^\p{Lu}/u.test(s.title)) out.push("The title needs a capital first letter, and no comma or dash.");
    if (!s.summary) out.push("There is no summary for the story card.");
    if (!s.trait) out.push("There is no trait for the story card.");
    if (!s.whimsy) out.push("There is no make-believe level for the story card.");
    if (!s.voice || !(HOUSE_VOICES as readonly string[]).includes(s.voice)) out.push("The voice is not Quiet wisdom or Big-hearted adventures.");
  }
  for (const line of [config.name, s?.title ?? "", s?.summary ?? ""]) if (CUTE_NAMES.test(line)) out.push(`Say "your star" or "your child" instead in ${quoteLine(line)}.`);
  const lines = storyLines(config);
  const cast = castOf(config, lines);
  // Nobody the story makes up is the child's own family, and neither is the grown-up of a book with none added.
  const madeUp = [...config.supportingCast.flatMap((c) => [c.name, c.role, c.look]), config.familyParts?.withoutGrownUp ?? ""];
  out.push(...[...lines, ...madeUp].flatMap((line) => familyProblem(line, cast) ?? []));
  // The theme's name is printed on the title page of every book.
  out.push(...standInProblems([config.name], cast.names));
  // Mama in the story's own lines is a family word, so it is in the list already.
  out.push(...standInProblems(lines, [...cast.names, "Mama"]));
  const rest = [...config.supportingCast.flatMap((c) => [c.role, c.look]), ...Object.values(config.familyParts ?? {})];
  out.push(...standInProblems(rest.filter(Boolean), cast.names));
  const parts: Array<[string, string | undefined]> = [
    ["a grown-up", config.familyParts?.grownUp],
    ["a younger child", config.familyParts?.youngerChild],
    ["an older child", config.familyParts?.olderChild],
    ["a book with no grown-up", config.familyParts?.withoutGrownUp],
  ];
  for (const [who, part] of parts) if (!part) out.push(`There is no family part for ${who}.`);
  for (const o of others) {
    if (o.id === config.id) continue;
    const t = o.starters?.[0];
    if (s?.trait && t?.trait && same(s.trait, t.trait)) out.push(`${s.trait} is already used by ${t.title}.`);
    if (s && t && same(s.title, t.title)) out.push(`Another story is already called ${t.title}.`);
    if (s && o.starters?.some((x) => x.id === s.id)) out.push(`${o.name} already uses this story's short name (${s.id}).`);
    for (const c of config.supportingCast) if (o.supportingCast.some((x) => same(x.name, c.name))) out.push(`${o.name} already has a character called ${c.name}.`);
  }
  return out;
}
