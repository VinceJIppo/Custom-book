/**
 * The made-up people in the sample books, by story. None of them exists: they are drawn from these words,
 * never from a photo. A story gets its "Make sample" button (/admin/samples) once it is listed here.
 */
export interface SamplePerson {
  kind: "child" | "grownup" | "pet";
  name: string;
  /** What the words call them, when that isn't their name. */
  nickname?: string;
  /** Grown-ups: who they are to the star. */
  relationship?: string;
  /** Children only. */
  age?: number;
  /** Pets only: "dog", "tabby cat". */
  species?: string;
  pronouns: "she" | "he" | "they";
  /** How they look, in at most 240 characters. They are drawn from this once, and every page follows that drawing. */
  look: string;
  /** A few words for the story writer. */
  about?: string;
}

export interface SamplePeople {
  star: SamplePerson;
  /** The rest of the family in the book. */
  family?: SamplePerson[];
  dedication: string;
}

/** Everyone drawn for a sample, the star first. */
export const peopleIn = (p: SamplePeople): SamplePerson[] => [p.star, ...(p.family ?? [])];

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
};
