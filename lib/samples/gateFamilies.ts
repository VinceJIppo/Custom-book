/**
 * Two more made-up families for each new story, so the story gate writes its words for three (lib/storyGate.ts).
 * The first is the story's own in people.ts, and the rules there hold here too: made up, drawn only from these
 * words, and nobody named like a character in the story. Make the three differ: another age, one with no grown-up
 * (unless the story needs one), and a younger child in one.
 */
import { SAMPLE_PEOPLE, type SamplePeople } from "./people";

/** By the ready-made story's id, as in people.ts. */
export const MORE_FAMILIES: Record<string, SamplePeople[]> = {
  "the-mitten-line": [
    {
      star: {
        kind: "child",
        name: "Anselm",
        age: 3,
        pronouns: "he",
        look: "a three-year-old boy with fair skin, gray eyes and straight blond hair in a bowl cut, wearing an orange padded coat, dark blue trousers and small green boots",
      },
      dedication: "For Anselm",
    },
    {
      star: {
        kind: "child",
        name: "Yuna",
        age: 7,
        pronouns: "she",
        look: "a seven-year-old girl with light skin, dark brown eyes and straight black hair to her shoulders, wearing a lilac padded coat, a gray skirt, thick tights and black boots",
      },
      family: [
        {
          kind: "child",
          name: "Joon",
          age: 2,
          pronouns: "he",
          look: "a two-year-old boy with light skin, dark brown eyes and short black hair, wearing a pale green snowsuit",
        },
      ],
      dedication: "For Yuna and Joon",
    },
  ],
};

/** Every family a story is tested with, its own first. */
export const gateFamilies = (storyId: string): SamplePeople[] => [...(SAMPLE_PEOPLE[storyId] ? [SAMPLE_PEOPLE[storyId]] : []), ...(MORE_FAMILIES[storyId] ?? [])];
