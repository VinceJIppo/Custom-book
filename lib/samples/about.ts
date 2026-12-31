/** Who stars in a sample, in the words its readers see: a made-up child, baby, pet or grandparent, and who takes their place in a copy of their own. */
import { SAMPLE_PEOPLE } from "./people";

export function sampleStar(storyId: string): { madeUp: string; yours: string } {
  const star = SAMPLE_PEOPLE[storyId]?.star;
  if (star?.kind === "pet") return { madeUp: `a made-up ${star.species ?? "pet"}`, yours: "the pet you love" };
  if (star?.kind === "grownup") return { madeUp: "a made-up grandparent", yours: "the grandparent you love" };
  return star?.baby ? { madeUp: "a made-up baby", yours: "the baby you love" } : { madeUp: "a made-up child", yours: "the child you love" };
}
