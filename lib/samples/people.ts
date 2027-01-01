/**
 * The made-up people in the sample books, by story. None of them exists: they are drawn from these words,
 * never from a photo. A story gets its "Make sample" button (/admin/samples) once it is listed here.
 *
 * Keep each cast small: the story brings its own characters too (supportingCast in themes/*.json), and
 * some come only when nobody in the family takes their place.
 */
import { babyLookText, type BabyLook } from "../schemas/child";

export interface SamplePerson {
  kind: "child" | "grownup" | "pet";
  name: string;
  /** What the words call them, when that isn't their name. */
  nickname?: string;
  /** Grown-ups: who they are to the star. */
  relationship?: string;
  /** Children only. A newborn is 0. */
  age?: number;
  /** A newborn's choices, as a parent picks them. Only stories for a newborn star one. */
  baby?: BabyLook;
  /** Pets only: "dog", "tabby cat". */
  species?: string;
  pronouns: "she" | "he" | "they";
  /** How they look, in at most 240 characters. They are drawn from this once, and every page follows that drawing. */
  look: string;
  /** A few words for the story writer. */
  about?: string;
}

export interface SamplePeople {
  /** A child, or in the stories made for them a newborn, a pet or a grandparent. */
  star: SamplePerson;
  /** The rest of the family in the book. */
  family?: SamplePerson[];
  dedication: string;
}

/** Everyone drawn for a sample, the star first. */
export const peopleIn = (p: SamplePeople): SamplePerson[] => [p.star, ...(p.family ?? [])];

const IVY: BabyLook = { hairAmount: "some", hairColor: "dark-brown", hairTexture: "straight", eyeColor: "dark-brown", skinTone: "light-olive", details: "round cheeks and a tiny button nose" };
const POPPY: BabyLook = { hairAmount: "fuzz", hairColor: "red", eyeColor: "blue", skinTone: "very-fair", details: "chubby pink cheeks" };
const ROSIE: BabyLook = { hairAmount: "some", hairColor: "black", hairTexture: "curly", eyeColor: "dark-brown", skinTone: "brown", details: "round cheeks and a tiny dimple in the chin" };

export const SAMPLE_PEOPLE: Record<string, SamplePeople> = {
  "lumas-glow": {
    star: {
      kind: "child",
      name: "Nia",
      age: 5,
      pronouns: "she",
      look: "a five-year-old girl with warm brown skin, brown eyes, a gap-toothed smile, springy dark brown curls in two puffs, wearing a mustard yellow corduroy pinafore over a cream striped long-sleeved shirt, cream tights and small green ankle boots",
    },
    dedication: "For Nia who finds the light in everyone she meets",
  },
  "monster-of-pinecone-pond": {
    star: {
      kind: "child",
      name: "Felix",
      age: 6,
      pronouns: "he",
      look: "a six-year-old boy with fair freckled skin, green eyes and messy copper-red hair, wearing a forest green knitted sweater, brown corduroy trousers and tan hiking boots",
    },
    family: [
      {
        kind: "grownup",
        name: "Walt",
        nickname: "Grandpa Walt",
        relationship: "Grandpa",
        pronouns: "he",
        look: "a tall grandfather with fair skin, a short white beard, round glasses and a flat tweed cap, wearing a red plaid shirt, brown suspenders, dark gray trousers and brown boots",
        about: "Felix's grandpa. Patient and playful, and happiest beside a tent.",
      },
      // With another child in the book, the story leaves out the two camping friends it adds for an only child.
      {
        kind: "child",
        name: "Tilly",
        age: 4,
        pronouns: "she",
        look: "a four-year-old girl with fair freckled skin, green eyes and copper-red hair in two short pigtails, wearing a sky blue fleece jacket, purple leggings and red canvas shoes",
        about: "Felix's little sister. Her whispers are louder than her talking.",
      },
    ],
    dedication: "For Felix and every camper who stays to listen a little longer",
  },
  "giant-who-flipped-the-board": {
    star: {
      kind: "child",
      name: "Mei",
      age: 7,
      pronouns: "she",
      look: "a seven-year-old girl with light skin, dark brown eyes and a straight black bob with a short fringe, wearing a coral red cardigan over a white collared shirt, a navy pleated skirt, gray socks and red shoes",
    },
    family: [
      {
        kind: "child",
        name: "Kai",
        age: 4,
        pronouns: "he",
        look: "a four-year-old boy with light skin, dark brown eyes and short tousled black hair, wearing a sky blue striped T-shirt, denim dungarees and white sneakers",
        about: "Mei's little brother. He wants to do everything she does.",
      },
    ],
    dedication: "For Mei and Kai who always play one more game",
  },
  "before-the-tide": {
    star: {
      kind: "child",
      name: "Mateo",
      age: 5,
      pronouns: "he",
      look: "a five-year-old boy with olive skin, dark brown eyes and wavy dark brown hair, wearing a white and blue striped T-shirt and rolled-up sand-colored shorts, with bare feet",
    },
    family: [
      {
        kind: "grownup",
        name: "Rosa",
        nickname: "Nana Rosa",
        relationship: "Nana",
        pronouns: "she",
        look: "a grandmother with olive skin, silver hair in a loose bun and a wide straw sun hat, wearing a long sea-green linen dress, a cream shawl and flat tan sandals",
        about: "Mateo's nana. Calm and curious, and never in a hurry.",
      },
    ],
    dedication: "For Mateo who knows that wonderful things take their time",
  },
  "one-treasure": {
    star: {
      kind: "child",
      name: "Hugo",
      age: 3,
      pronouns: "he",
      look: "a three-year-old boy with fair skin, blue eyes and shaggy light blond hair, wearing a bright yellow raincoat over a navy striped shirt, gray trousers and red rain boots",
    },
    family: [
      {
        kind: "grownup",
        name: "Ingrid",
        nickname: "Mom",
        relationship: "Mom",
        pronouns: "she",
        look: "a grown-up woman with fair skin, blue eyes and light blond hair in a loose side braid, wearing a plum purple rain jacket, a rust orange scarf, blue jeans and brown boots",
        about: "Hugo's mom. Calm, curious and honest when she doesn't know the way.",
      },
    ],
    dedication: "For Hugo who keeps the whole wood in one pocket",
  },
  "every-beat": {
    star: {
      kind: "child",
      name: "Otis",
      age: 4,
      pronouns: "he",
      look: "a four-year-old boy with deep brown skin, dark brown eyes and short tight black curls, wearing a mustard yellow knitted sweater, navy blue trousers and red socks",
    },
    family: [
      {
        kind: "grownup",
        name: "Denise",
        nickname: "Mama",
        relationship: "Mom",
        pronouns: "she",
        look: "a grown-up woman with deep brown skin, dark brown eyes and shoulder-length black twists, wearing a soft teal sweater, dark blue jeans and cream slippers",
        about: "Otis's mama. Her voice goes soft and slow at bedtime.",
      },
    ],
    dedication: "For Otis whose heart is big enough for two",
  },
  "eyes-on-the-twisty-tree": {
    star: {
      kind: "child",
      name: "Noor",
      age: 6,
      pronouns: "she",
      look: "a six-year-old girl with light olive skin, dark brown eyes and long wavy black hair in a low ponytail, wearing a turquoise T-shirt, gray leggings, yellow knee socks and white sneakers",
    },
    family: [
      {
        kind: "grownup",
        name: "Sami",
        nickname: "Uncle Sami",
        relationship: "Uncle",
        pronouns: "he",
        look: "a grown-up man with light olive skin, dark brown eyes, short black hair and a trimmed black beard, wearing a cream sun shirt, olive green shorts, a wide canvas hat and brown trail shoes",
        about: "Noor's uncle. Patient, and proud of every try.",
      },
    ],
    dedication: "For Noor who looks where she wants to go",
  },
  "rescue-at-the-red-door": {
    star: {
      kind: "child",
      name: "Ezra",
      age: 5,
      pronouns: "he",
      look: "a five-year-old boy with light tan skin, hazel eyes, curly brown hair and round blue glasses, wearing a homemade sky blue cape tied at the neck, a red and white striped shirt, gray trousers and green sneakers",
    },
    dedication: "For Ezra who is always ready for a rescue",
  },
  "puddle-full-of-sky": {
    star: {
      kind: "child",
      name: "Elsie",
      age: 6,
      pronouns: "she",
      look: "a six-year-old girl with fair freckled skin, gray eyes and a short strawberry blonde bob, wearing a cornflower blue shirt, cream riding trousers and short brown riding boots with a small heel",
    },
    family: [
      {
        kind: "grownup",
        name: "June",
        nickname: "Grandma June",
        relationship: "Grandma",
        pronouns: "she",
        look: "a grandmother with fair freckled skin, gray eyes and short curly silver hair, wearing a mustard yellow work shirt with rolled sleeves, blue dungarees and brown boots",
        about: "Elsie's grandma. Steady hands and never in a rush.",
      },
    ],
    dedication: "For Elsie who goes first and shows the way",
  },
  "telling-the-moon": {
    star: {
      kind: "child",
      name: "Amara",
      age: 7,
      pronouns: "she",
      look: "a seven-year-old girl with rich dark brown skin, dark brown eyes and long black braids with small gold beads, wearing lilac pajamas with a white collar and fuzzy cream socks",
    },
    family: [
      {
        kind: "grownup",
        name: "Emeka",
        nickname: "Papa",
        relationship: "Dad",
        pronouns: "he",
        look: "a grown-up man with rich dark brown skin, a shaved head, a short black beard and black-rimmed glasses, wearing a forest green cardigan over a white T-shirt, gray lounge trousers and brown slippers",
        about: "Amara's papa. He loves the small quiet parts of a day.",
      },
      {
        kind: "child",
        name: "Zeke",
        age: 3,
        pronouns: "he",
        look: "a three-year-old boy with rich dark brown skin, dark brown eyes and short curly black hair, wearing bright orange striped pajamas, with bare feet",
        about: "Amara's little brother. Always thinking about snacks.",
      },
    ],
    dedication: "For Amara and Zeke who always find something good to tell the moon",
  },
  "welcome-little-one": {
    star: {
      kind: "child",
      name: "Ivy",
      age: 0,
      pronouns: "she",
      baby: IVY,
      look: babyLookText(IVY),
    },
    family: [
      {
        kind: "grownup",
        name: "Marisol",
        nickname: "Mama",
        relationship: "Mom",
        pronouns: "she",
        look: "a grown-up woman with light olive skin, dark brown eyes and long straight dark brown hair, wearing a dusty blue long-sleeved top, gray lounge trousers and cream slippers",
        about: "Ivy's mama. Gentle, a little tired and very happy.",
      },
      {
        kind: "child",
        name: "Cal",
        age: 5,
        pronouns: "he",
        look: "a five-year-old boy with light olive skin, dark brown eyes and straight dark brown hair, wearing a rust orange sweater, tan corduroy trousers and green socks",
        about: "Ivy's big brother. He takes his new job very seriously.",
      },
    ],
    dedication: "For Ivy who was loved long before her first evening home",
  },
  "littlest-hat": {
    star: {
      kind: "child",
      name: "Rosie",
      age: 0,
      pronouns: "she",
      baby: ROSIE,
      look: babyLookText(ROSIE),
    },
    family: [
      {
        kind: "grownup",
        name: "Hannah",
        nickname: "Mama",
        relationship: "Mom",
        pronouns: "she",
        look: "a grown-up woman with warm brown skin, dark brown eyes and shoulder-length black curls, wearing a soft plum coat over a cream sweater, dark trousers and brown ankle boots",
        about: "Rosie's mama. She laughs easily and hardly takes her eyes off Rosie.",
      },
      {
        kind: "grownup",
        name: "Desmond",
        nickname: "Daddy",
        relationship: "Dad",
        pronouns: "he",
        look: "a tall grown-up man with deep brown skin, dark brown eyes, short black hair and a neat beard, wearing a mustard yellow jacket over a gray shirt, dark jeans and tan boots",
        about: "Rosie's daddy. A very careful driver.",
      },
    ],
    dedication: "For Rosie who is already somebody",
  },
  "best-seat-in-the-house": {
    star: {
      kind: "child",
      name: "Poppy",
      age: 0,
      pronouns: "she",
      baby: POPPY,
      look: babyLookText(POPPY),
    },
    family: [
      {
        kind: "pet",
        name: "Biscuit",
        species: "dog",
        pronouns: "he",
        look: "a medium-sized dog with a shaggy golden tan coat, a white chest, one ear that stands up and one that flops over, dark brown eyes, a fluffy tail and a blue collar",
        about: "He keeps a red ball by the front door and sleeps on the couch.",
      },
      {
        kind: "grownup",
        name: "Patrick",
        nickname: "Dad",
        relationship: "Dad",
        pronouns: "he",
        look: "a grown-up man with very fair skin, blue eyes, short copper red hair and a short red beard, wearing a slate blue shirt, dark jeans and gray socks",
        about: "Poppy's dad. He is very good at whispering.",
      },
    ],
    dedication: "For Poppy and Biscuit who share the best seat",
  },
  "where-is-big-cup": {
    star: {
      kind: "child",
      name: "Lucia",
      age: 5,
      pronouns: "she",
      look: "a five-year-old girl with golden brown skin, dark brown eyes and thick dark brown hair in two short pigtails, wearing a sunflower yellow apron over a white T-shirt, blue jeans and green sneakers",
    },
    family: [
      {
        kind: "grownup",
        name: "Carmen",
        nickname: "Abuela",
        relationship: "Grandma",
        pronouns: "she",
        look: "a grandmother with golden brown skin, dark brown eyes, silver-streaked dark hair in a bun and gold-rimmed glasses, wearing a turquoise blouse, a cream apron, a long navy skirt and black flat shoes",
        about: "Lucia's grandma. A patient baker who asks good questions.",
      },
    ],
    dedication: "For Lucia who knows that two halves make a whole",
  },
  "princess-in-the-plum-tree": {
    star: {
      kind: "child",
      name: "Priya",
      age: 6,
      pronouns: "she",
      look: "a six-year-old girl with warm brown skin, dark brown eyes and long wavy black hair, wearing a small gold crown, a knee-length marigold yellow dress with a green sash, white leggings and brown ankle boots",
    },
    dedication: "For Priya who has the biggest laugh in any kingdom",
  },
  "little-plant-big-school": {
    star: {
      kind: "child",
      name: "Minh",
      age: 5,
      pronouns: "he",
      look: "a five-year-old boy with light tan skin, dark brown eyes and short straight black hair, wearing a red hooded sweatshirt, navy trousers and white sneakers",
    },
    family: [
      {
        kind: "grownup",
        name: "Lan",
        nickname: "Mom",
        relationship: "Mom",
        pronouns: "she",
        look: "a grown-up woman with light tan skin, dark brown eyes and a chin-length black bob, wearing a peach blouse, gray trousers and white flat shoes",
        about: "Minh's mom. She always comes back when she says she will.",
      },
    ],
    dedication: "For Minh who found the place that fits",
  },
  "last-hen-home": {
    star: {
      kind: "child",
      name: "Silas",
      age: 5,
      pronouns: "he",
      look: "a five-year-old boy with medium brown skin, dark brown eyes and loose dark brown curls, wearing a chunky red knitted sweater, brown corduroy dungarees and yellow rubber boots",
    },
    dedication: "For Silas who never leaves anyone out in the dark",
  },
  "snow-house": {
    star: {
      kind: "child",
      name: "Clara",
      age: 6,
      pronouns: "she",
      look: "a six-year-old girl with fair skin, blue eyes and light brown hair in one messy braid, wearing a teal knitted sweater, dark gray trousers and thick red woolen socks",
    },
    family: [
      {
        kind: "child",
        name: "Gus",
        age: 3,
        pronouns: "he",
        look: "a three-year-old boy with fair skin, blue eyes and light brown curls, wearing an orange knitted sweater, denim dungarees and green woolen socks",
        about: "Clara's little brother. He pats everything flat.",
      },
    ],
    dedication: "For Clara and Gus and every snow house still to come",
  },
  "long-way-home": {
    star: {
      kind: "pet",
      name: "Maple",
      species: "dog",
      pronouns: "she",
      look: "a medium-sized dog with a shaggy russet and white coat, a white blaze down her face, four white paws, soft folded ears, amber eyes, a plumed tail with a white tip and a green collar",
      about: "She sleeps by the front door and is always the first to hear someone come home.",
    },
    family: [
      {
        kind: "child",
        name: "Pia",
        age: 7,
        pronouns: "she",
        look: "a seven-year-old girl with light brown skin, dark brown eyes and a short black bob, wearing a long cream nightgown, a burgundy knitted cardigan and gray woolen socks",
        about: "Maple's best friend at home.",
      },
    ],
    dedication: "For Maple who always finds the way home",
  },
  "superpower-called-helping": {
    star: {
      kind: "grownup",
      name: "Dorothy",
      nickname: "Nana Dot",
      relationship: "Grandma",
      pronouns: "she",
      look: "a grandmother with light brown skin, short fluffy white hair, big round glasses and rosy cheeks, wearing a long red knitted cardigan, a white blouse with small blue dots, gray trousers and white sneakers",
      about: "Always has a spare button, a warm pot of soup and a tool that fits.",
    },
    family: [
      {
        kind: "grownup",
        name: "Grace",
        nickname: "Mom",
        relationship: "Mom",
        pronouns: "she",
        look: "a grown-up woman with light brown skin, dark brown eyes and curly dark brown hair in a high bun, wearing a navy blazer over a white T-shirt, tan trousers and brown shoes",
        about: "Nana Dot's daughter. Always busy and always losing her keys.",
      },
      {
        kind: "child",
        name: "Eli",
        age: 8,
        pronouns: "he",
        look: "an eight-year-old boy with light brown skin, dark brown eyes and short curly dark brown hair, wearing a green zip-up jacket, a white T-shirt, blue jeans and orange sneakers",
        about: "Loves his bike and a good clue.",
      },
      {
        kind: "child",
        name: "Ruby",
        age: 4,
        pronouns: "she",
        look: "a four-year-old girl with light brown skin, dark brown eyes and curly dark brown hair in two puffs, wearing a sunny yellow dress, white tights and pink rubber boots",
        about: "Takes her toy rabbit everywhere.",
      },
    ],
    dedication: "For Nana Dot who thinks nobody noticed",
  },
  // A hidden story, written to rehearse the story gate.
  "the-mitten-line": {
    star: {
      kind: "child",
      name: "Odile",
      age: 5,
      pronouns: "she",
      look: "a five-year-old girl with dark brown skin, brown eyes and short black twists with two small silver clips, wearing a teal padded coat, gray trousers and brown lace-up boots",
    },
    family: [
      {
        kind: "grownup",
        name: "Bertil",
        nickname: "Grandpa",
        relationship: "Grandpa",
        pronouns: "he",
        look: "an older man with dark brown skin, a short white beard and round glasses, wearing a navy wool coat, a mustard cap and gray trousers",
      },
    ],
    dedication: "For Odile who always stops to look",
  },
};
