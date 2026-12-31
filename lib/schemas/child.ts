import { z } from "zod";

export const PRONOUNS = ["he", "she", "they"] as const;
export const PronounsSchema = z.enum(PRONOUNS);
export type Pronouns = z.infer<typeof PronounsSchema>;

export const LESSONS = [
  "bravery",
  "sharing",
  "first day of school",
  "new sibling",
  "bedtime",
  "trying new foods",
] as const;

const shortList = z.array(z.string().trim().min(1).max(40)).max(8);

export const FavoritesSchema = z.object({
  colors: shortList.default([]),
  animals: shortList.default([]),
  foods: shortList.default([]),
  activities: shortList.default([]),
});
export type Favorites = z.infer<typeof FavoritesSchema>;

const nameField = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{M}' .-]+$/u, "Letters, spaces, apostrophes and dashes only");

export const PERSON_KINDS = ["child", "grownup", "pet"] as const;
export type PersonKind = (typeof PERSON_KINDS)[number];

/** What a profile is, for every "is this a child, a baby, a grown-up or a pet?" branch. */
export type ProfileSubject = "child" | "newborn" | "grownup" | "pet";

/** "child" | "newborn" | "grownup" | "pet" from a profile row or snapshot (older rows have no newborn flag). */
export function profileSubject(p: { kind?: string | null; newborn?: boolean | null }): ProfileSubject {
  if (p.kind === "grownup") return "grownup";
  if (p.kind === "pet") return "pet";
  return p.newborn ? "newborn" : "child";
}
export const isPet = (p: { kind?: string | null }) => p.kind === "pet";
export const isGrownUp = (p: { kind?: string | null }) => p.kind === "grownup";

const shortText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined);

/** Hair length choices for grown-up women (labels for the form, words for the artist). */
export const HAIR_LENGTHS = {
  short: { label: "Short", hint: "above the shoulders", prompt: "short hair that ends above the shoulders" },
  shoulder: { label: "Shoulder length", hint: "touches the shoulders", prompt: "shoulder-length hair that just touches the shoulders" },
  long: { label: "Long", hint: "past the shoulders", prompt: "long hair that falls well past the shoulders" },
} as const;
export type HairLength = keyof typeof HAIR_LENGTHS;
export const HairLengthSchema = z.enum(Object.keys(HAIR_LENGTHS) as [HairLength, ...HairLength[]]);

/** "hair length: long hair that falls well past the shoulders", or "" when not set. */
export function hairLengthText(v: string | null | undefined): string {
  return v && v in HAIR_LENGTHS ? `hair length: ${HAIR_LENGTHS[v as HairLength].prompt}` : "";
}

// ---------------------------------------------------------------- Newborn babies
// A newborn is drawn from these choices instead of a photo: a label for the form, words for the artist.

/** How much hair the baby has. */
export const BABY_HAIR = {
  none: { label: "No hair yet", prompt: "no hair yet (a smooth little bald head)" },
  fuzz: { label: "A little fuzz", prompt: "a soft fuzz of fine" },
  some: { label: "Some hair", prompt: "some short soft" },
  lots: { label: "Lots of hair", prompt: "lots of thick soft" },
} as const;
export const BABY_HAIR_COLORS = {
  black: { label: "Black", prompt: "black" },
  "dark-brown": { label: "Dark brown", prompt: "dark brown" },
  brown: { label: "Brown", prompt: "brown" },
  "light-brown": { label: "Light brown", prompt: "light brown" },
  blonde: { label: "Blonde", prompt: "pale blonde" },
  "strawberry-blonde": { label: "Strawberry blonde", prompt: "strawberry blonde" },
  red: { label: "Red", prompt: "coppery red" },
} as const;
/** Optional. */
export const BABY_HAIR_TEXTURES = {
  straight: { label: "Straight", prompt: "straight" },
  wavy: { label: "Wavy", prompt: "wavy" },
  curly: { label: "Curly", prompt: "curly" },
} as const;
export const BABY_EYE_COLORS = {
  "dark-brown": { label: "Dark brown", prompt: "dark brown" },
  brown: { label: "Brown", prompt: "brown" },
  hazel: { label: "Hazel", prompt: "hazel" },
  green: { label: "Green", prompt: "green" },
  blue: { label: "Blue", prompt: "blue" },
  gray: { label: "Gray", prompt: "gray" },
  "blue-gray": { label: "Newborn blue-gray", prompt: "newborn blue-gray" },
} as const;
/**
 * From lightest to deepest, in even steps. `sample` is the color shown on the form to choose by
 * (components/BabyLookFields.tsx): about how the tone looks in our drawings, whose artist is given the words.
 */
export const BABY_SKIN_TONES = {
  "very-fair": { label: "Very fair", prompt: "very fair rosy", sample: "#fbe3d8" },
  fair: { label: "Fair", prompt: "fair", sample: "#f6d5bf" },
  light: { label: "Light", prompt: "light peachy", sample: "#efc6a4" },
  "light-olive": { label: "Light olive", prompt: "light olive", sample: "#dfb98c" },
  olive: { label: "Olive", prompt: "olive", sample: "#c8a06f" },
  tan: { label: "Tan", prompt: "warm tan", sample: "#c68d5a" },
  "golden-brown": { label: "Golden brown", prompt: "golden brown", sample: "#b0763f" },
  "medium-brown": { label: "Medium brown", prompt: "medium brown", sample: "#946039" },
  brown: { label: "Brown", prompt: "brown", sample: "#784a2d" },
  "dark-brown": { label: "Dark brown", prompt: "dark brown", sample: "#5a3523" },
  "deep-brown": { label: "Deep brown", prompt: "deep brown", sample: "#3e251a" },
} as const;

type Preset = Record<string, { label: string; prompt: string }>;
const blankToUndefined = (v: unknown) => (v === "" || v == null ? undefined : v);
/** One of a preset map's keys; a blank form value counts as not chosen. */
const presetOf = <M extends Preset>(map: M, error: string) => z.enum(Object.keys(map) as [keyof M & string, ...(keyof M & string)[]], { error });
/** Run a cross-field rule even when another field failed, so the form shows every problem at once. */
const alwaysCheck = { when: (p: { value: unknown }) => typeof p.value === "object" && p.value !== null };

export const BabyLookSchema = z
  .object({
    hairAmount: z.preprocess(blankToUndefined, presetOf(BABY_HAIR, "Pick how much hair the baby has.")),
    hairColor: z.preprocess(blankToUndefined, presetOf(BABY_HAIR_COLORS, "Pick a hair color.").optional()),
    hairTexture: z.preprocess(blankToUndefined, presetOf(BABY_HAIR_TEXTURES, "Pick straight, wavy or curly, or leave it blank.").optional()),
    eyeColor: z.preprocess(blankToUndefined, presetOf(BABY_EYE_COLORS, "Pick an eye color.")),
    skinTone: z.preprocess(blankToUndefined, presetOf(BABY_SKIN_TONES, "Pick a skin tone.")),
    /** "Anything else": chubby cheeks, a dimple, a little birthmark. */
    details: shortText(160),
  })
  .superRefine((b, ctx) => {
    if (b.hairAmount !== "none" && !b.hairColor) ctx.addIssue({ code: "custom", path: ["hairColor"], message: "Pick a hair color, or choose No hair yet." });
  }, alwaysCheck)
  // No hair means no hair color or texture, whatever the form sent.
  .transform((b) => (b.hairAmount === "none" ? { ...b, hairColor: undefined, hairTexture: undefined } : b));
export type BabyLook = z.infer<typeof BabyLookSchema>;

/**
 * The baby in one sentence for the artist and the story writer, e.g. "a newborn baby with a soft fuzz
 * of fine light brown hair, dark brown eyes and light olive skin; chubby cheeks and a dimple".
 */
export function babyLookText(b: BabyLook): string {
  const hair =
    b.hairAmount === "none"
      ? BABY_HAIR.none.prompt
      : [BABY_HAIR[b.hairAmount].prompt, b.hairTexture && BABY_HAIR_TEXTURES[b.hairTexture].prompt, b.hairColor && BABY_HAIR_COLORS[b.hairColor].prompt, "hair"].filter(Boolean).join(" ");
  const text = `a newborn baby with ${hair}, ${BABY_EYE_COLORS[b.eyeColor].prompt} eyes and ${BABY_SKIN_TONES[b.skinTone].prompt} skin`;
  return b.details ? `${text}; ${b.details}` : text;
}

/** The baby's look as label and value pairs for profile pages (only what was chosen). */
export function babyLookFacts(b: BabyLook): Array<[string, string]> {
  const hair =
    b.hairAmount === "none"
      ? BABY_HAIR.none.label
      : [BABY_HAIR[b.hairAmount].label, b.hairColor && BABY_HAIR_COLORS[b.hairColor].label.toLowerCase(), b.hairTexture && BABY_HAIR_TEXTURES[b.hairTexture].label.toLowerCase()].filter(Boolean).join(", ");
  const facts: Array<[string, string]> = [
    ["Hair", hair],
    ["Eyes", BABY_EYE_COLORS[b.eyeColor].label],
    ["Skin tone", BABY_SKIN_TONES[b.skinTone].label],
  ];
  if (b.details) facts.push(["Anything else", b.details]);
  return facts;
}

/** A stored babyLook (JSON column), or null when it is missing or no longer valid. */
export function parseBabyLook(v: unknown): BabyLook | null {
  const r = BabyLookSchema.safeParse(v);
  return r.success ? r.data : null;
}

// ---------------------------------------------------------------- Dogs described instead of photographed
// A dog can be drawn from these choices when there's no photo (and with photos they fill in what the
// photos don't show): a label for the form, words for the artist. Only dogs for now (isDogSpecies).

export const DOG_SIZES = {
  tiny: { label: "Tiny", hint: "like a Chihuahua", prompt: "a tiny dog, small enough to carry in one arm" },
  small: { label: "Small", hint: "like a Jack Russell", prompt: "a small dog that comes up to a grown-up's shin" },
  medium: { label: "Medium", hint: "like a Border Collie", prompt: "a medium-sized dog that comes up to a grown-up's knee" },
  large: { label: "Large", hint: "like a Labrador", prompt: "a large dog that comes up to a grown-up's thigh" },
  giant: { label: "Very large", hint: "like a Great Dane", prompt: "a very large, tall dog that comes up to a grown-up's hip" },
} as const;
export const DOG_COATS = {
  "short-smooth": { label: "Short and smooth", prompt: "a short, smooth coat" },
  "short-wiry": { label: "Short and wiry", prompt: "a short, wiry, scruffy coat" },
  medium: { label: "Medium and shaggy", prompt: "a medium-length shaggy coat" },
  "long-silky": { label: "Long and silky", prompt: "a long, silky, flowing coat" },
  curly: { label: "Curly", prompt: "a tightly curly coat" },
  fluffy: { label: "Thick and fluffy", prompt: "a thick, fluffy double coat" },
} as const;
export const DOG_EARS = {
  floppy: { label: "Floppy", prompt: "soft floppy ears that hang down" },
  upright: { label: "Pointy and upright", prompt: "pointy ears that stand straight up" },
  "folded-tips": { label: "Folded at the tips", prompt: "ears that stand up and fold over at the tips" },
  long: { label: "Long and droopy", prompt: "long droopy ears that hang below the jaw" },
  mixed: { label: "One up, one down", prompt: "one ear standing up and one ear flopped down" },
} as const;
/** Optional. */
export const DOG_TAILS = {
  long: { label: "Long", prompt: "a long tail" },
  curled: { label: "Curled over the back", prompt: "a tail that curls up over the back" },
  plume: { label: "Fluffy plume", prompt: "a big fluffy plume of a tail" },
  short: { label: "Short or docked", prompt: "a short stubby tail" },
  thin: { label: "Long and thin", prompt: "a long, thin, whip-like tail" },
} as const;
/** Optional: most dogs have dark brown eyes. */
export const DOG_EYES = {
  "dark-brown": { label: "Dark brown", prompt: "dark brown" },
  amber: { label: "Light brown or amber", prompt: "light amber-brown" },
  blue: { label: "Blue", prompt: "pale blue" },
  odd: { label: "One blue, one brown", prompt: "one pale blue and one brown" },
} as const;

/** Words that make a typed species a dog: "dog", "puppy", or a breed ("golden retriever", "cockapoo", "westies"). */
const DOG_WORDS =
  /\b(dogs?|doggy|doggie|doggo|pooch|puppy|puppies|pups?|pupper|hounds?|mutts?|retrievers?|labradors?|labs?|poodles?|terriers?|beagles?|bulldogs?|shepherds?|spaniels?|cockers?|collies?|shelties?|dachshunds?|huskies|husky|corgis?|pugs?|chihuahuas?|schnauzers?|boxers?|rottweilers?|rotties?|pomeranians?|poms?|maltese|yorkies?|greyhounds?|whippets?|dalmatians?|sheepdogs?|mastiffs?|setters?|pointers?|weimaraners?|vizslas?|akitas?|shibas?|samoyeds?|malamutes?|bichons?|havanese|cavaliers?|papillons?|pitbulls?|staffies|staffie|staffy|dobermanns?|dobermans?|danes?|newfoundlands?|newfies?|berners?|bernese|bernards?|bassets?|bloodhounds?|lurchers?|westies?|frenchies?|frenchy|heelers?|kelpies?|lhasa|chows?|sharpei|shar pei|jack russells?|jack russels?|shih tzus?|pit bulls?|great pyrenees)\b|doodles?\b|poos?\b/i;
/** Animals whose names contain a dog word but aren't dogs ("prairie dog", "lab rat", "seal pup", "Maltese cat"). */
const NOT_DOG_WORDS =
  /\b(prairie dogs?|sea dogs?|hot dogs?|dogfish|rats?|mice|mouse|cats?|kittens?|kitty|seals?|fox|foxes|otters?|wolf|wolves|rabbits?|bunny|bunnies|hamsters?|guinea pigs?|ferrets?|birds?|fish|turtles?|tortoises?|lizards?|snakes?|horses?|ponies|pony|goats?|sheep|pigs?|cows?|chickens?|ducks?|parrots?|budgies?|gerbils?|chinchillas?)\b/i;

/** A typed species that names a dog, so the dog's description fields apply. */
export function isDogSpecies(species: string | null | undefined): boolean {
  return !!species && DOG_WORDS.test(species) && !NOT_DOG_WORDS.test(species);
}

/** Furry four-legged pets besides dogs: they walk on four paws or hooves, as a story made for pets asks. */
const FOUR_LEGGED_PETS =
  /\b(cats?|kittens?|kitty|kitties|rabbits?|bunny|bunnies|guinea pigs?|hamsters?|gerbils?|ferrets?|chinchillas?|hedgehogs?|rats?|mice|mouse|horses?|ponies|pony|donkeys?|goats?|sheep|lambs?|pigs?|piglets?|cows?|calf|calves|llamas?|alpacas?|foxes|fox)\b/i;

/**
 * True when this pet can star in a story made for pets: those stories have the star walk on four paws,
 * carry things in its mouth and dig, so the star is a dog, a cat or another four-legged pet (never a
 * bird, a fish, a snake or a turtle, which can still join a child's book).
 */
export function canStarInPetStory(species: string | null | undefined): boolean {
  if (!species?.trim()) return false;
  if (/\b(birds?|fish|turtles?|tortoises?|lizards?|snakes?|frogs?|parrots?|budgies?|chickens?|ducks?|geckos?|axolotls?|crabs?|spiders?|insects?)\b/i.test(species)) return false;
  return isDogSpecies(species) || FOUR_LEGGED_PETS.test(species);
}

/** Said when a pet that isn't four-legged is asked to star in a story made for pets. */
export const notFourLegged = (name: string, species: string | null | undefined) =>
  `${name} is ${/^[aeiou]/i.test(species?.trim() ?? "") ? "an" : "a"} ${species?.trim() || "pet"}. The stories made for pets star a four-legged pet like a dog or a cat, so ${name} can join a child's book instead.`;

const lookText = (max: number, error: string) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.string().max(max, error).optional().transform((v) => v || undefined));

export const DogLookSchema = z.object({
  /** "Golden retriever", "terrier mix". Optional: the species line may already say. */
  breed: lookText(60, "Keep the breed under 60 characters."),
  size: z.preprocess(blankToUndefined, presetOf(DOG_SIZES, "Pick how big the dog is.")),
  /** The coat's colors, in the parent's words: "golden tan with a white chest". */
  colors: z.preprocess(
    (v) => (typeof v === "string" ? v.trim() : v),
    z.string({ error: "Say what color the coat is, for example golden tan with a white chest." }).min(3, "Say what color the coat is, for example golden tan with a white chest.").max(100, "Keep the colors under 100 characters."),
  ),
  coat: z.preprocess(blankToUndefined, presetOf(DOG_COATS, "Pick what the coat is like.")),
  /** Patches, spots and where they are: "a white stripe down the nose, a brown patch over the left eye". */
  markings: lookText(160, "Keep the markings under 160 characters."),
  ears: z.preprocess(blankToUndefined, presetOf(DOG_EARS, "Pick what the ears are like.")),
  tail: z.preprocess(blankToUndefined, presetOf(DOG_TAILS, "Pick a tail, or leave it blank.").optional()),
  eyes: z.preprocess(blankToUndefined, presetOf(DOG_EYES, "Pick an eye color, or leave it blank.").optional()),
  /** "A red collar with a bone-shaped tag". Blank means no collar. */
  collar: lookText(80, "Keep the collar under 80 characters."),
  /** "Anything else": a grey muzzle, one ear that flips inside out. */
  details: lookText(200, "Keep this under 200 characters."),
});
export type DogLook = z.infer<typeof DogLookSchema>;

/**
 * The dog in one sentence for the artist and the story writer, e.g. "a small dog that comes up to a
 * grown-up's shin (terrier mix) with a short, wiry, scruffy coat in golden tan with a white chest;
 * a white stripe down the nose; soft floppy ears that hang down; a long tail; wearing a red collar
 * with a bone-shaped tag; dark brown eyes; a grey muzzle". What matters most for drawing the dog
 * the same on every page comes first, so a shortened copy keeps it. A blank collar isn't mentioned
 * (it means "not said", so a collar chosen when drawing never contradicts it).
 */
export function dogLookText(d: DogLook): string {
  const breed = d.breed && !/^(not sure|unknown|no idea|don'?t know|mixed?)$/i.test(d.breed) ? ` (${d.breed})` : "";
  return [
    `${DOG_SIZES[d.size].prompt}${breed} with ${DOG_COATS[d.coat].prompt} in ${d.colors}`,
    d.markings,
    DOG_EARS[d.ears].prompt,
    d.tail && DOG_TAILS[d.tail].prompt,
    d.collar && `wearing ${d.collar}`,
    `${DOG_EYES[d.eyes ?? "dark-brown"].prompt} eyes`,
    d.details,
  ]
    .filter(Boolean)
    .join("; ");
}

/** The dog's look as label and value pairs for profile pages (only what was given). */
export function dogLookFacts(d: DogLook): Array<[string, string]> {
  const facts: Array<[string, string]> = [];
  if (d.breed) facts.push(["Breed or mix", d.breed]);
  facts.push(["Size", DOG_SIZES[d.size].label]);
  facts.push(["Coat colors", d.colors]);
  facts.push(["Coat", DOG_COATS[d.coat].label]);
  if (d.markings) facts.push(["Markings", d.markings]);
  facts.push(["Ears", DOG_EARS[d.ears].label]);
  if (d.tail) facts.push(["Tail", DOG_TAILS[d.tail].label]);
  if (d.eyes) facts.push(["Eyes", DOG_EYES[d.eyes].label]);
  if (d.collar) facts.push(["Collar", d.collar]);
  if (d.details) facts.push(["Anything else", d.details]);
  return facts;
}

/** A stored petLook (JSON column), or null when it is missing or no longer valid. */
export function parseDogLook(v: unknown): DogLook | null {
  const r = DogLookSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** A pet's description the drawing can use: only a dog's (by its species), and only when it is still valid. */
export function petDescription(p: { kind?: string | null; species?: string | null; petLook?: unknown }): DogLook | null {
  return p.kind === "pet" && isDogSpecies(p.species) ? parseDogLook(p.petLook) : null;
}

// ---------------------------------------------------------------- Grown-ups and pets

/** Who a grown-up is to the children, and what the story writer should know about them. */
export const GrownUpInputSchema = z.object({
  kind: z.literal("grownup"),
  firstName: nameField,
  nickname: nameField.optional(),
  relationship: z.string().trim().min(2, "Who are they to the children? For example Mom, Dad or Grandma.").max(40),
  pronouns: PronounsSchema,
  about: shortText(300),
  look: shortText(240),
  /** Only for women; ignored otherwise. */
  hairLength: z.preprocess((v) => (v === "" || v == null ? undefined : v), HairLengthSchema.optional()),
});
export type GrownUpInput = z.infer<typeof GrownUpInputSchema>;

const SPECIES_HINT = "What kind of animal? For example dog or cat.";

/**
 * The family's pet: drawn from photos (or, for a dog, from a detailed description), and can join a
 * child's book. `describe` asks for the dog's description (petLook); it is only kept for a dog, and
 * then the one-line `look` is written from it.
 */
export const PetInputSchema = z
  .object({
    kind: z.literal("pet"),
    firstName: nameField,
    nickname: nameField.optional(),
    species: z.string({ error: SPECIES_HINT }).trim().min(2, SPECIES_HINT).max(40, SPECIES_HINT),
    /** "Boy or girl" is optional: not sure means "they". */
    pronouns: z.preprocess(blankToUndefined, PronounsSchema.default("they")),
    look: shortText(240),
    about: shortText(300),
    /** Describe the dog in detail (instead of, or as well as, photos). Optional (never a default) so older callers still type-check. */
    describe: z.boolean().optional(),
    petLook: DogLookSchema.optional(),
  })
  .superRefine((p, ctx) => {
    if (p.describe && isDogSpecies(p.species) && !p.petLook) ctx.addIssue({ code: "custom", path: ["petLook"], message: "Tell us how the dog looks." });
  }, alwaysCheck)
  // Only a dog that is described keeps a description, whatever the form sent.
  .transform((p) => (p.describe && isDogSpecies(p.species) && p.petLook ? { ...p, describe: true, look: dogLookText(p.petLook) } : { ...p, describe: undefined, petLook: undefined }));
export type PetInput = z.infer<typeof PetInputSchema>;

/** A child profile's fields (the form and the book's frozen copy share them). */
const childFields = {
  firstName: nameField,
  nickname: nameField.optional(),
  /** 1 to 12, or 0 for a newborn. */
  age: z.coerce.number().int().min(0, "Age must be 1 to 12").max(12, "Age must be 1 to 12"),
  pronouns: PronounsSchema,
  favorites: FavoritesSchema,
  petName: nameField.optional(),
  petType: z.string().trim().min(1).max(40).optional(),
  friends: z.array(nameField).max(4).default([]),
  lesson: z.string().trim().min(2).max(120).optional(),
  /** A newborn baby: no age and no photo; drawn from babyLook. Optional (never a default) so older snapshots still type-check. */
  newborn: z.boolean().optional(),
  babyLook: BabyLookSchema.optional(),
};

/** A newborn needs how they look; anyone else an age of 1 to 12. */
function checkChildAge(c: { newborn?: boolean; babyLook?: unknown; age: number }, ctx: z.RefinementCtx) {
  if (c.newborn) {
    if (!c.babyLook) ctx.addIssue({ code: "custom", path: ["babyLook"], message: "Tell us how the baby looks." });
  } else if (c.age < 1) {
    ctx.addIssue({ code: "custom", path: ["age"], message: "Age must be 1 to 12" });
  }
}

export const ChildProfileInputSchema = z.object(childFields).superRefine(checkChildAge, alwaysCheck);
export type ChildProfileInput = z.infer<typeof ChildProfileInputSchema>;

/**
 * Who a book stars, frozen into Book.childSnapshot: a child, or the family's pet in a story made for
 * pets. Older snapshots have no kind and read as a child. A pet has no age (0), and carries what kind
 * of animal it is and the family's notes on it.
 */
export const ChildSnapshotSchema = z
  .object({
    ...childFields,
    id: z.string(),
    kind: z.enum(["child", "pet", "grownup"]).optional(),
    /** A grandparent star: who they are to the grandchildren ("Grandma", "Nana"). */
    relationship: z.string().optional(),
    /** A grandparent star: her chosen hair length (key of HAIR_LENGTHS). */
    hairLength: HairLengthSchema.optional(),
    /** A pet star: what kind of animal ("dog", "golden retriever"). */
    species: z.string().optional(),
    /** A pet star: the family's notes on its habits and quirks. */
    about: z.string().optional(),
    /** A pet star: how it looks, in words (a described dog's one-line look). */
    look: z.string().optional(),
  })
  .superRefine((c, ctx) => {
    if (c.kind !== "pet" && c.kind !== "grownup") checkChildAge(c, ctx);
  }, alwaysCheck);
export type ChildSnapshot = z.infer<typeof ChildSnapshotSchema>;

/** True when the book's star is the family's pet (a story made for pets). */
export const heroIsPet = (child: { kind?: string | null } | null | undefined) => child?.kind === "pet";

/** True when the book's star is a grandparent (a story made for grandparents). */
export const heroIsGrownUp = (child: { kind?: string | null } | null | undefined) => child?.kind === "grownup";

/** The words for a grandparent ("Grandad", "Nana", "Abuela"), each a whole word at the start. */
const GRAND_WORD =
  /^(?:grand(?:ma|mama|mother|mom|mommy|mum|mummy|pa|papa|father|dad|ad|daddy|pop|parent)s?|gran|granny|grannie|gramma|grammy|gram|gramps|grampa|grandy|nana|nanna|nan|nonna|nonno|oma|opa|abuela|abuelo|abuelita|abuelito|lola|lolo|bubbe|bubby|zayde|zaide|yiayia|papou|pop|pops|poppy|pawpaw|meemaw|mimi|gigi|baba|dziadek|babcia|vovo|vovó|avo|avó|halmoni|harabeoji|lao lao|ye ye|nai nai)(?![\p{L}'’-])/u;
/** A grandparent written as a parent's parent: "Mom's mom", "Papa (Dad's dad)". */
const PARENTS_PARENT = /\b(?:mom|mommy|mum|mother|mama|dad|daddy|father|papa)['’]s\s+(?:mom|mum|mother|mama|dad|father|papa|parents?)\b/;
/** Words that say someone is not a grandparent: a parent, an aunt or uncle, a sibling, a friend. */
const NOT_GRAND = /\b(?:mom|mommy|mum|mummy|mama|mother|ma|dad|daddy|dada|papa|pa|father|aunt|auntie|aunty|uncle|step-?(?:mom|dad|mother|father|parent)|godmother|godfather|godparent|sister|brother|cousin|friend|neighbou?r|nanny|babysitter|teacher|coach)\b/;
/** Grandparent words that are also everyday names for a dad or an aunt ("Baba", "Pop", "Mimi"): never enough as a nickname alone. */
const SHARED_GRAND_WORD = /^(?:pop|pops|poppy|baba|mimi|gigi|nan|lola|lolo)$/;

/**
 * True when a relationship (or a name the grandchildren use) is a grandparent's: Grandma, Grandad,
 * Granny, Nana, Nonna, Oma, Abuela, Pop, Gramps and the like, with great- and step- forms, or a
 * parent's parent ("Mom's mom"). Never a possessive ("Nana's sister"), a bare "Grand" ("Grand aunt")
 * or a word whose note says otherwise ("Pop (step-dad)").
 */
export function isGrandparentWord(rel: string | null | undefined): boolean {
  const w = (rel ?? "").trim().toLowerCase().replace(/^(?:(?:great|step)[\s-]+)+/, "");
  if (!w) return false;
  if (PARENTS_PARENT.test(w)) return true;
  if (!GRAND_WORD.test(w)) return false;
  // A note in brackets may say who they really are: "Papa (Mom's dad)" is a grandparent, "Pop (step-dad)" is not.
  const note = w.match(/\(([^)]*)\)/)?.[1] ?? "";
  return !note || PARENTS_PARENT.test(note) || GRAND_WORD.test(note.trim()) || !NOT_GRAND.test(note);
}

/**
 * True when this person is a grandparent: their relationship says so, or (when the relationship is
 * not a parent, aunt, uncle or other word that says otherwise) a nickname only a grandparent goes by.
 * "Baba" or "Pop" as a nickname alone never counts: it is often what children call their dad.
 */
export function isGrandparent(p: { relationship?: string | null; nickname?: string | null }): boolean {
  if (isGrandparentWord(p.relationship)) return true;
  if (NOT_GRAND.test((p.relationship ?? "").toLowerCase())) return false;
  const nick = (p.nickname ?? "").trim().toLowerCase();
  return isGrandparentWord(nick) && !SHARED_GRAND_WORD.test(nick.split(/[\s(]/)[0]);
}

/** True when this grown-up can star in a story made for grandparents: they are a grandparent. */
export function canStarInGrandparentStory(p: { kind?: string | null; relationship?: string | null; nickname?: string | null }): boolean {
  return p.kind === "grownup" && isGrandparent(p);
}

/** Said when a grown-up who isn't a grandparent is asked to star in a story made for grandparents. */
export const notAGrandparent = (name: string) =>
  `The stories made for grandparents star a grandma or grandpa. ${name} can join a child's book instead, or say on ${name}'s page that they are a grandparent.`;

/** A pet star's kind of animal ("dog"), or undefined when the star is a child. */
export const heroSpecies = (child: { kind?: string | null; species?: string | null } | null | undefined) => (child?.kind === "pet" ? child.species?.trim() || "pet" : undefined);

/** Another person in a book (a grown-up, another child or the family pet), frozen onto the book. */
export const CastMemberSnapshotSchema = z.object({
  id: z.string(),
  kind: z.enum(PERSON_KINDS),
  name: z.string(),
  nickname: z.string().optional(),
  relationship: z.string().optional(),
  pronouns: PronounsSchema,
  age: z.number().int().optional(),
  /** A newborn baby (kind "child"). */
  newborn: z.boolean().optional(),
  /** Pets: what kind of animal. */
  species: z.string().optional(),
  about: z.string().optional(),
  look: z.string().optional(),
  hairLength: HairLengthSchema.optional(),
  /** What the parent wants their part in this story to be. */
  part: z.string().optional(),
  /** Approved character sheet in the book's style, if they have one. */
  characterSheetId: z.string().nullable().optional(),
});
export type CastMemberSnapshot = z.infer<typeof CastMemberSnapshotSchema>;
