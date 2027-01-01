/**
 * Two more made-up families for each new story, so the story gate writes its words for three (lib/storyGate.ts).
 * The first is the story's own in people.ts, and the rules there hold here too: made up, drawn only from these
 * words, and nobody named like a character in the story. Make the three differ: another age, one with no grown-up
 * (unless the story needs one), and a younger child in one.
 */
import { SAMPLE_PEOPLE, type SamplePeople } from "./people";

/** By the ready-made story's id, as in people.ts. */
export const MORE_FAMILIES: Record<string, SamplePeople[]> = {};

/** Every family a story is tested with, its own first. */
export const gateFamilies = (storyId: string): SamplePeople[] => [...(SAMPLE_PEOPLE[storyId] ? [SAMPLE_PEOPLE[storyId]] : []), ...(MORE_FAMILIES[storyId] ?? [])];
