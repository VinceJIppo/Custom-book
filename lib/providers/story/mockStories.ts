/**
 * The offline story maker: three cards and an outline made from templates, with no AI call. Used with no
 * key and in every test. The idea's words and the admin's note come back in what it writes, so a test can
 * see that they arrived.
 */
import type { PlannedStory, StoryIdeasRequest, StoryPlanRequest } from "./types";
import type { StoryCard } from "../../schemas/storyMaker";
import { HOUSE_STYLE, type StoryPlan, type ThemeConfig } from "../../schemas/theme";
import { cleanHeading } from "../../schemas/storyText";
import { FAMILY_WORDS, RELATIVE_WORDS } from "../../schemas/storyRules";

/** The first words of what the admin typed, with any family word left out (a story never names one). */
const words = (s: string, n: number) => s.replace(new RegExp(`${FAMILY_WORDS.source}|${RELATIVE_WORDS.source}`, "gi"), "").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, n).join(" ");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "story";

const CARDS: Array<Omit<StoryCard, "plot">> = [
  { title: "The Lantern on the Hill", summary: "Every evening a little lantern shines on the hill. One night it is dark, and your child wants to know why.", trait: "Noticing", whimsy: 2, fun: "The lantern turns out to be somebody's reading light." },
  { title: "The Very Late Parade", summary: "The whole town is waiting for the parade. Your child is the only one who knows where it went.", trait: "Cheerfulness", whimsy: 3, fun: "The parade has stopped to help a duck cross the road." },
  { title: "A Boat Made of Boxes", summary: "Your child builds a boat out of boxes and finds out that it is missing one important thing.", trait: "Inventiveness", whimsy: 2, fun: "The missing thing has been a hat all day." },
  { title: "The Upside Down Umbrella", summary: "On the windiest day of the year your child's umbrella blows inside out and becomes something better.", trait: "Quick thinking", whimsy: 3, fun: "It makes an excellent boat for a snail." },
  { title: "Somebody Ate the Pie", summary: "A pie goes missing from the window sill, and your child follows a trail of very small crumbs.", trait: "Fairness", whimsy: 2, fun: "The crumbs lead all the way back to the kitchen." },
  { title: "The Slowest Train", summary: "Your child rides the slowest train in the world, which stops for absolutely everything.", trait: "Steadiness", whimsy: 4, fun: "It stops for a snail, and the snail gets on." },
  { title: "The Whispering Well", summary: "A well at the end of the lane gives back every word it is told, except for one.", trait: "Truthfulness", whimsy: 4, fun: "The well has the giggles." },
  { title: "Twelve Lost Buttons", summary: "Twelve buttons roll down the hill, and your child has until supper to find them all.", trait: "Thoroughness", whimsy: 2, fun: "A magpie is wearing one of them." },
  { title: "The Cloud in the Garden", summary: "A small cloud comes down in the garden and will not go home.", trait: "Tenderness", whimsy: 5, fun: "It rains only on the washing." },
];

/** Cards nobody has used yet. When they run out (a developer's own database keeps every story), the same ones come round again, numbered. */
function* unusedCards(req: StoryIdeasRequest) {
  const lower = (list: string[]) => new Set(list.map((t) => t.toLowerCase()));
  const titles = lower([...req.shown.map((c) => c.title), ...req.used.titles]);
  const traits = lower([...req.shown.map((c) => c.trait), ...req.used.traits]);
  yield* CARDS.filter((c) => !titles.has(c.title.toLowerCase()) && !traits.has(c.trait.toLowerCase()));
  for (let round = 2; ; round++) yield* CARDS.map((c) => ({ ...c, title: `${c.title} ${round}` })).filter((c) => !titles.has(c.title.toLowerCase()));
}

export function mockStoryCards(req: StoryIdeasRequest): { cards: StoryCard[] } {
  const about = words(req.idea, 12);
  const next = unusedCards(req);
  const three = Array.from({ length: 3 }, () => next.next().value!);
  return {
    cards: three.map((c) => ({
      ...c,
      fun: req.note ? `${c.fun} (${words(req.note, 8)})`.slice(0, 160) : c.fun,
      plot: `The child starts from this idea: ${about}. Something small goes wrong, one try fails, and the child puts it right with something from page five.`,
    })),
  };
}

function mockPlan(): StoryPlan {
  return {
    pages: [
      "Every evening the child and a grown-up look out at the hill, where one small lantern shines.",
      "The child likes to guess who lights it.",
      "The child's guesses are big ones, like a king or a bear.",
      "A younger child guesses the same thing every night. With no younger child, the child says good night to the lantern.",
      "The child has a small tin whistle that makes one good note.",
      "Every evening the child plays the note, and the lantern winks once.",
      "One evening there is no light on the hill.",
      "The child decides to go and find out, with a grown-up along for the walk.",
      "They look behind the first gate. There is a very surprised hen.",
      "They look behind the second gate. There is a bucket.",
      "The path splits in two, and both ways look the same in the dark.",
      "The child tries the left path. It goes in a circle and comes back to the bucket.",
      "Everybody sits down on the bucket's side of the wall and is quiet.",
      "The child remembers the tin whistle and plays the one good note.",
      "Far up the hill, something small winks once.",
      "They follow the wink up the other path.",
      "An old gardener is sitting in the dark. The lantern has run out of oil, and the story was at the best part.",
      "The child holds a grown-up's flashlight over the page, and the gardener reads the best part aloud.",
      "The next evening the lantern shines again.",
      "The child plays the one good note. The lantern winks twice.",
    ],
    samples: [
      { page: 1, text: "Every evening, {child} and {grownup} looked out at the hill. One small lantern was shining there, all by itself." },
      { page: 9, text: "Behind the first gate, there was a hen. The hen was very surprised. So was {child}." },
      { page: 20, text: "{child} played the one good note. Up on the hill, the lantern winked twice." },
    ],
    notes: ["Never say who lights the lantern before page 17.", "The two gates and the wrong path count as one failed try. For little ones, one gate is enough."],
  };
}

export function mockPlanStory(req: StoryPlanRequest): PlannedStory {
  if (req.change) {
    // A round of changes: page 6 (or the page the note names) says what was asked for, and nothing else moves.
    const { current, note } = req.change;
    const s = current.starters![0];
    const plan = s.plan!;
    const page = Math.min(plan.pages.length, Math.max(1, Number(/\bpage (\d{1,2})\b/i.exec(note)?.[1] ?? 6)));
    const line = `The child does what was asked: ${words(note, 20)}.`.slice(0, 200);
    const pages = plan.pages.map((l, i) => (i === page - 1 ? line : l));
    return {
      theme: { ...current, starters: [{ ...s, plan: { ...plan, pages } }] },
      changed: `Page ${page} now does what you asked.`,
      changedPages: [page],
      changedSamples: [], alsoChanged: [],
      check: [`Read page ${page} again: it is new.`],
    };
  }
  const title = cleanHeading(req.card.title);
  const id = slug(title);
  const theme: ThemeConfig = {
    id,
    name: title,
    genre: "everyday wonder",
    ageRange: [3, 8],
    pitch: `${words(req.card.summary, 40)}.`,
    setting: `A quiet village below a round hill, at the edge of the evening. The idea it came from: ${words(req.idea, 20)}`,
    supportingCast: [{ name: `Old Tansy ${words(title, 9).split(" ").at(-1)}`, role: "the gardener on the hill", look: "a small old gardener in a patched green coat and round spectacles" }],
    storyBeats: ["the light on the hill every evening", "one good note on the whistle", "no light tonight", "two gates and a wrong path", "one small wink", "the best part of the story", "two winks"],
    powerIdeas: "Something the child loves to do can be the one good note.",
    artDirection: { defaultStyle: HOUSE_STYLE, palette: ["#2F3B5C", "#E8E2C8", "#C9A23A", "#6B7F5E"], mood: "soft evening light, a round green hill, gentle comedy" },
    contentRules: ["the dark is cozy, never frightening", "the child never goes out alone in the evening", "nobody laughs at anybody"],
    starters: [
      {
        id,
        title,
        idea: `${words(req.card.plot, 80)}.`,
        summary: req.card.summary,
        trait: req.card.trait,
        whimsy: req.card.whimsy,
        voice: req.voice,
        openingPages: 8,
        plan: mockPlan(),
      },
    ],
    familyParts: {
      grownUp: "Comes along for the walk with a flashlight, and leaves the finding out to the child.",
      youngerChild: "Makes the same guess every night, and is right about the hen.",
      olderChild: "Reads the signs on the gates, and holds the bucket.",
      withoutGrownUp: "A grown-up's voice from the gate says the way is safe, and only grown-up hands hold the flashlight.",
    },
    licensed: false,
  };
  return { theme, changed: null, changedPages: [], changedSamples: [], alsoChanged: [], check: ["Is one failed try enough for this story?", "The hen on page 9 is only a joke. Is it a good one?"] };
}
