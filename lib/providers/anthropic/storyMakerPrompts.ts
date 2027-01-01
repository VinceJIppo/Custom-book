/**
 * The admin story maker's prompts: three ideas from a few words, a first outline of 20 pages, and rounds of
 * changes to it. The rules are what the owner, a children's writer, corrected again and again while the
 * house stories were made by hand (workshop/small-and-brave, workshop/story-maker). Code checks what it
 * can (lib/books/storyMerge.ts); the rest is asked for here.
 */
import type { StoryIdeasRequest, StoryPlanRequest } from "../story/types";
import { STAND_IN, STORY_FEEL_LABELS, STORY_MAKER_PAGES, type StoryFeel, type StoryVoice } from "../../schemas/storyMaker";
import { WHIMSY_LABELS, type ThemeConfig } from "../../schemas/theme";
import { VOICES } from "../../schemas/voices";
import { retryNote } from "./client";
import { INPUT_TOKENS } from "./limits";

const LAST = STORY_MAKER_PAGES;

/** The most characters the prompts ask for in each field: a little under what the app accepts, so an answer that runs over a bit still fits. */
export const ASK = {
  card: { title: 45, summary: 170, trait: 20, fun: 130, plot: 650 },
  line: 165,
  sample: 300,
  note: 140,
  idea: 500,
  pitch: 300,
  setting: 340,
  powerIdeas: 230,
  beat: 70,
  rule: 130,
  part: 180,
  role: 65,
  look: 200,
  mood: 160,
  genre: 30,
} as const;

/** The words a gentle story might reach for that no book may have (ALWAYS_BLOCKED): the checks send back all of them. */
export const NEVER = ["knife", "stab", "gun", "kill", "rifle", "drunk"];

/** What holds for every idea and every page. */
const BASE = `You plan picture books for children aged 3 to 8, side by side with a children's writer. The writer reads every line and asks two things: would a child love this, and does it make sense? Later each book is written fresh for one real child, with only the family members a parent adds, so a plan never names the child and never invents a family.

What holds for every idea and every page:
- Original. Never use or imitate a published book: not its premise, its characters, its best joke or its made-up words. The same goes for films, brands and famous people. No lookalikes, and never name a real author.
- No family for the child, in any word: no mother, father, parent, brother, sister, grandparent, aunt, uncle or cousin. Say "a grown-up", "a younger child" or "an older child". Characters you make up are never relatives of the child. An animal in the story may have its own mother or father, said so that nobody can mix them up ("the mother duck", "the foal's father"), and never "Mama".
- The child causes the solution, with good sense or a good heart: never a grown-up, never luck, never magic that turns up at the end, never by being stronger.
- Safe and clean. Check each moment with food, water, animals, heat, roads, heights, the dark or a child alone, and ask whether a careful parent would be glad to see a child copy it. Only grown-up hands touch what is hot or sharp. No child is alone outdoors, near water or near a road. Wild animals get plenty of room, and nobody feeds an animal what is bad for it. Nothing from the bath, the floor or an animal's bowl goes near food until it is washed, and nobody eats in the bath. The dark can be funny or cozy, never frightening.
- Never sarcastic about anyone's feelings, an animal's included. When someone is sad, lonely or left out, say it with tenderness and no joke. Nobody is laughed at.
- Not every story is about being brave. The strength in the story is the one that fits it: noticing, sharing, patience, owning up, being a good sport and many more.
- Plain everyday words and short sentences, with no long dashes.
- No book can have the words ${NEVER.join(", ")}, whatever they mean there, so they are in nothing you write, not even a safety rule. Say it another way ("anything sharp").`;

export const STORY_IDEAS_SYSTEM_PROMPT = `${BASE}

Now you suggest story ideas. A good idea has one clear problem, one small thing seen early that turns out to solve it, something to laugh at, and an ending a child would ask for again. Tame and sweet is not enough: a child has to want to know what happens next.`;

/** How a book's pages are planned: for a first outline and for every change to one. */
export const OUTLINE_SYSTEM_PROMPT = `${BASE}

Now you plan a book page by page. The plan is followed closely by whoever writes the book, so what is not in it will be missing, and what should not be told must be marked.

How the pages work:
- A page line says what happens on that page and nothing else, in one to three short sentences, in the present tense: something to see, do or say. It never says what the page means or how it is meant to work.
- Do not give a reason for everything. Say what happens. Leave some things for the pictures, and for a sharp-eyed child to spot first. The one reason the solution depends on is said once, on the page where the child finds it.
- The opening is slow. Page 1 is the child's everyday world. Each opening page brings one new thing (a person, a habit, a place, an object), said plainly, so nobody listening has to guess what it is.
- Every object, habit or place that matters later is seen early, plainly, on its own page, with no hint that it will matter. Nothing useful turns up just when it is needed.
- The trouble comes before the child decides to do something about it, on an earlier page. The child decides by page 8, for a reason of their own: what they miss, what they want, who is waiting.
- Every page of looking or trying has its own small joke or turn. If two of these pages could swap places and nobody would notice, one of them is not finished.
- A failed try fails for a reason a child can see. For children of 4 to 6, one failed try may be several small looks. The notes say how the tries count and which small one can go for little ones.
- Give the answer room. Just before it, a quiet page is welcome. Then the child sees it, looks closer and works it out alone, over two or three pages.
- Whoever does the thing that settles it, an animal too, was seen wanting it or doing it on an earlier page, so nobody listening asks "How did they know?"
- What was set up pays off: a joke, a missing sock, a habit from page 4. When something the child lost turns up, the child sees that it is theirs.
- Someone the child helps is glad where a child can see it, in a thing they say or do, on the page where it comes right.
- End warm, on something particular that a child can picture: a thing, a sound, a few words someone says. Never end on a vague "it" with nothing to point to. The last page echoes the first: the same place, habit or words, a little changed.

Keeping the secret:
- When there is something to find out, the first note says what must not be told early and on which page it is learned. No page line, sample, summary or beat before that page tells it or hints at it, not even in passing.

Who is in it:
- Page lines say "the child" and "a grown-up": never a name, a family word, "he" or "she" for either.
- A page that needs a younger or older child also says, in the same line, what happens without one ("With no younger child, the child checks the shelf alone.").
- A relative belongs in familyParts, never in a page line.
- Outdoors, a grown-up stays close the whole time. Show it in something the grown-up does ("A grown-up waters the pots beside the path"), never as a note to parents ("only ever a few steps behind"). On a journey, one of the story's own characters (a guide, a ranger) may be that grown-up, who never solves the problem.

Samples are pages in the finished voice, as they will sound when read aloud, in the past tense:
- They use {child} and {grownup}, and no other names or braces for the family.
- The star may be a girl, a boy or neither, so avoid "he", "she", "his" and "her" for the child: say {child} again, or turn the sentence around.
- A sample holds what its page line says and nothing more. It never names the story's strength and never gives a moral.

What goes where: the page lines hold the plot. The notes hold the secret, how the tries count, and any words to keep. The contentRules hold safety and tone only: never an event, a page number or the secret.

This is the size and sound of good page lines. They are from another story, about a moon that seems to be missing, so use none of it:
Page 5: After the telling, the child draws the moon just the way it looks that night and tapes the drawing to the bedroom wall. The dark blue crayon always stays in the box.
Page 11: The bathroom window has something round and white and shining. It is the streetlight. The child checks twice.
Page 13: A grown-up takes the flashlight out to the back step, where the sky is biggest. It finds the other sock. It does not find the moon.
Page 14: Back in the bedroom, the child sits on the bed. The favorite part is still not told. Nobody says anything for a while.
And two of its notes:
Secret until page 16: never say or hint that the moon or the drawings are getting thinner. The pictures may show it.
Pages 9 to 13 are one search made of small looks, and count as one failed try. For little ones, the fridge and the streetlight can be very short.`;

/** The voice's own guide, and the one line of it that doesn't hold here. */
function voiceLines(voice: StoryVoice, creature: string): string[] {
  const v = VOICES[voice];
  return [
    `THE VOICE it will be told in, ${v.label}:`,
    v.guide,
    `The rules above come before this guide. The names and lines in its examples belong to other books: use none of them.${voice === "big-hearted" ? ` The guide says most stories have one big creature. That does not hold here: ${creature}` : ""}`,
  ];
}

const IDEA_FEEL: Record<StoryFeel, string> = {
  cozy: "Everyday life, close to home: a kitchen, a garden, a street, a classroom, a rainy afternoon. A small wish or a small puzzle is plenty. No mission, no clock, no race, no danger and nobody lost, in any of the three. The fun is in the details and the pull is wanting to know. Make-believe stays at 1 to 3.",
  adventure:
    "All three have a mission the child chooses, a clock (before dark, before the tide, before the gates close), a journey through more than one place, and one tense moment that ends in relief on the very next page. Children find tame ideas dull, so think big: speed, weather, great distances, something enormous. The danger is a story's danger, never one a parent would worry about.",
  surprise: "Mix them: one cozy story from everyday life with no mission and no danger, one adventure with a mission, a clock and one tense moment that ends in relief, and one that is neither of those (a muddle, a mystery, a make-believe place).",
};

/** The stakes of the pages, for every feel: the card decides them, and after that the story as it stands. */
const STAKES = `If it has no mission and no clock, add neither. If it has them, the clock is said plainly before the child decides, and there is exactly one tense page, with relief on the very next one. The danger is a story's danger, never one a parent would worry about.`;

/** How a first outline is told: tone only, never what happens. */
const PLAN_TONE: Record<StoryFeel, string> = {
  cozy: "Close and warm, with the fun in the details.",
  adventure: "Lively, with big places and big weather wherever the card has them.",
  surprise: "Whatever suits the card.",
};

/**
 * The prompt, and for a new try what was wrong with the last answer: the answer itself goes along, to be
 * mended and not written again, as long as it fits in the input the call is priced for (about 4 characters
 * to a token). One that ran away doesn't, and is written again.
 */
function withLastAnswer(prompt: string, call: "suggestStories" | "planStory", system: string, problems?: string[], last?: unknown): string {
  if (!problems?.length) return prompt;
  const mend = `\n\nYOUR LAST ANSWER: ${JSON.stringify(last)}\n\nMend this in it, and nothing else:\n- ${problems.join("\n- ")}\nThen send the whole answer again. Every other word stays as it is, unless something you mend makes it untrue.`;
  return last && (system.length + prompt.length + mend.length) / 4 <= INPUT_TOKENS[call] ? prompt + mend : `${prompt}\n${retryNote(problems)}`;
}

const listOf = (items: string[]) => (items.length ? items.join("; ") : "none yet");

/** The cards shown so far, set by set, so that a note about "the second one" can be followed. */
function shownCards(req: StoryIdeasRequest): string[] {
  if (!req.shown.length) return [];
  const sets = Math.ceil(req.shown.length / 3);
  return [
    "",
    "ALREADY SHOWN to this writer. None of these may come back: not reworded, not under a new title, and not the same problem or the same solution in another place.",
    ...(req.note ? [`The one exception: when the note asks for more of one of them ("like the second one, but at school"), one of your three builds on it, with a new title and everything the note changes. It may keep that card's trait. "The second one" is card 2 of set ${sets}, the last three they read, unless the note says otherwise.`] : []),
    ...req.shown.map((s, i) => `Set ${Math.floor(i / 3) + 1}, card ${(i % 3) + 1}: ${s.title} (${s.trait}). ${s.summary} ${s.plot}`),
  ];
}

export function storyIdeasPrompt(req: StoryIdeasRequest, problems?: string[], last?: unknown): string {
  const c = ASK.card;
  const prompt = [
    `THE WRITER'S IDEA: ${JSON.stringify(req.idea)}`,
    `THE FEEL they chose, ${STORY_FEEL_LABELS[req.feel]}: ${IDEA_FEEL[req.feel]}`,
    req.note ? `THEIR NOTE after reading the last three: ${JSON.stringify(req.note)}\nIt says what these three should be like, and it wins over the feel where the two disagree. It is not text to paste.` : "",
    "",
    ...voiceLines(req.voice, "see bigFriend below."),
    "",
    "Suggest exactly three stories.",
    "- The writer's idea is in every one of them, plainly enough that the writer would recognize it. Each takes it a different way: one stays close to what they wrote, one turns it around (someone else has the problem, or the thing they wanted is already there), and one takes it somewhere they would not expect.",
    "- They differ in kind, not only in detail: another problem, another place or time, another sort of fun, another ending. If two could be the same book with new names, write one of them again.",
    "- At most one of the three has a big creature or an animal friend that the writer did not ask for. An animal from the writer's own idea is fine in all three.",
    "- At most one of the three is about being brave, and none has to be.",
    "- The child causes the solution, with something planted early.",
    "",
    "For each card:",
    "- angle: in one sentence, how this story takes the writer's idea, and why it is another kind of story than the other two. Only for you: nobody else reads it.",
    `- title: short and particular, starting with a capital, with no commas and no dashes, under ${c.title} characters. It gives nothing away.`,
    `- summary: one or two sentences for a parent, under ${c.summary} characters. It says "your child" (never "the child", a name or "your little one"), sets up the problem and stops there. No spoiler: never how it is solved or how it ends.`,
    `- trait: the strength the child shows in this story, in one or two words, under ${c.trait} characters. Every card has its own, and none is already used or shown below.`,
    `- whimsy: how much make-believe it holds: ${Object.entries(WHIMSY_LABELS).map(([n, label]) => `${n} ${label}`).join(", ")}.`,
    `- fun: one line for the writer on what makes it fun: the best joke, picture or turn, under ${c.fun} characters.`,
    `- plot: the hidden plot, for whoever plans the pages, in two or three sentences, 200 to ${c.plot} characters in all. It says the problem, the one thing planted early that solves it and how, and the ending. It calls the hero "the child".`,
    "- bigFriend: true when a big creature or an animal friend that the writer did not ask for has a main part.",
    "- buildsOn: empty, or the title of the card already shown that this one builds on, when the note asks for that.",
    "",
    "ALREADY USED by other stories, so not again, in any of the three:",
    `Titles: ${listOf(req.used.titles)}`,
    `Traits: ${listOf(req.used.traits)}`,
    `Characters: ${listOf(req.used.characters)}`,
    ...shownCards(req),
  ]
    .filter((x, i, all) => x !== "" || all[i - 1] !== "")
    .join("\n");
  return withLastAnswer(prompt, "suggestStories", STORY_IDEAS_SYSTEM_PROMPT, problems, last);
}

/** How long a sample may be, in the voice's own terms for ages 4 to 6. */
function sampleLength(voice: StoryVoice): string {
  const v = VOICES[voice];
  const most = v.maxWordsPerPage?.["4-6"];
  return `Each is under ${ASK.sample} characters. ${most ? `At most ${most} words, and ${most - 10} is better.` : (v.readingLevels?.["4-6"] ?? "A few short sentences.")}`;
}

const CHARACTER = `a short name of its own, a role (under ${ASK.role} characters) and a look an illustrator can draw (under ${ASK.look} characters)`;

/** The parts of the story file besides the pages and its lists, for a first outline and for a change. */
const FIELDS = [
  `- idea: the whole story in a few short sentences, with the answer and the ending, under ${ASK.idea} characters.`,
  `- pitch: one or two sentences on the child's world and the trouble, without the answer, under ${ASK.pitch} characters.`,
  `- setting: the places and the things in them that the pictures need, under ${ASK.setting} characters.`,
  `- powerIdeas: how a real child's own favorite color, food or thing to do could join in without changing what happens, under ${ASK.powerIdeas} characters.`,
  `- familyParts: what each would do if a parent adds them to the book: grownUp, youngerChild, olderChild, each under ${ASK.part} characters. A small, warm or funny part of their own that fits the pages and never solves the problem. withoutGrownUp: who the grown-up in the plan is when nobody from the family is in the book: indoors, a voice from a doorway or a pair of hands; outdoors, a grown-up a few steps behind or close by, seen from the back. Never named, and never a parent.`,
  `- mood: the light and the feeling of the pictures, under ${ASK.mood} characters. palette: four colors that suit it, as 6-digit hex like #2F3B5C.`,
];

export function storyPlanPrompt(req: StoryPlanRequest, problems?: string[], last?: unknown): string {
  const { card } = req;
  const prompt = [
    `THE WRITER'S IDEA, in their own words: ${JSON.stringify(req.idea)}`,
    "THE CARD THEY CHOSE:",
    `Title: ${card.title}`,
    `Trait, the strength the child shows: ${card.trait}`,
    `Make-believe: ${card.whimsy} of 5 (${WHIMSY_LABELS[card.whimsy]})`,
    `Summary: ${card.summary}`,
    `What makes it fun: ${card.fun}`,
    `The hidden plot: ${card.plot}`,
    `THE STAKES: keep the ones the card has. ${STAKES}`,
    `THE FEEL they chose, ${STORY_FEEL_LABELS[req.feel]}, is only the tone of the telling. ${PLAN_TONE[req.feel]}`,
    ...(req.cardNote ? [`THE NOTE that asked for this card: ${JSON.stringify(req.cardNote)}\nWhere it disagrees with the feel, follow the note.`] : []),
    "",
    ...voiceLines(req.voice, "give this story one only if the card's plot has one."),
    "",
    `Plan this story in exactly ${LAST} pages. Keep the card's problem, its planted thing and its ending. Where the plot is thin or something in it would not be safe or would not make sense to a child, mend it and say so in check.`,
    `- pages: ${LAST} lines, numbered 1 to ${LAST} in order, each under ${ASK.line} characters.`,
    "- troublePage: the page where something goes wrong or goes missing. decidingPage: the later page, from 2 to 8, where the child decides to do something about it.",
    `- samples: exactly three. Page 1, the funniest or most tender page in between, and page ${LAST}. ${sampleLength(req.voice)}`,
    `- notes: up to four, each under ${ASK.note} characters. First the secret: what must not be told early and the page where it is learned (with nothing to find out, say in check: "There is no secret in this story."). Then how the tries count, and which can go for little ones. Then any words to keep, together with the sentence that gives them their meaning.`,
    ...FIELDS,
    `- supportingCast: the story's own characters, never a family member. None is fine, one is good, two is the most: books for little ones have room for only one. Each has ${CHARACTER}.`,
    `- storyBeats: 6 to 10 of the story's moments in order, each a short phrase under ${ASK.beat} characters.`,
    `- contentRules: 4 to 6 rules on safety and tone, each under ${ASK.rule} characters: what keeps this story safe, true and gentle.`,
    `- genre: two or three words, under ${ASK.genre} characters. ageRange: the youngest and oldest age it suits, as two numbers.`,
    "- check: up to six things for the writer to look at, one plain sentence each: a choice of taste, a fact you are not sure of, a moment whose safety depends on how it is drawn, the page you think is weakest. No praise, and nothing about these instructions or how you followed them: the writer has not read them.",
    "",
    `CHARACTERS ALREADY USED in other stories, so none of these names: ${listOf(req.used.characters)}`,
    "",
    `Before you answer, read the ${LAST} lines in order as a child would hear them. Mend anything used before it was introduced, any page that could swap with its neighbor, any moment a careful parent would stop, and an ending that could belong to any book.`,
  ].join("\n");
  return withLastAnswer(prompt, "planStory", OUTLINE_SYSTEM_PROMPT, problems, last);
}

/** Earlier notes sent with a new one, the latest ones: a story saved many times has many, and the outline already holds them all. */
const EARLIER_NOTES = 6;

const numbered = (items: string[]) => (items.length ? items.map((x, i) => `${i + 1}. ${x}`) : ["(none)"]);

/** The story as it stands, with every part numbered or named the way the answer names it. */
function currentStory(theme: ThemeConfig): string[] {
  const s = theme.starters![0];
  const plan = s.plan!;
  const parts = theme.familyParts ?? {};
  return [
    "pages:",
    ...numbered(plan.pages),
    `decidingPage: ${s.openingPages ?? "not set"}`,
    "samples:",
    ...(plan.samples.length ? plan.samples.map((x) => `Page ${x.page}: ${x.text}`) : ["(none)"]),
    "notes:",
    ...numbered(plan.notes),
    `title: ${s.title}`,
    `summary: ${s.summary ?? "(none)"}`,
    `idea: ${s.idea}`,
    `pitch: ${theme.pitch}`,
    `setting: ${theme.setting}`,
    "supportingCast:",
    ...numbered(theme.supportingCast.map((c) => `${c.name}. Role: ${c.role}. Look: ${c.look}`)),
    "storyBeats:",
    ...numbered(theme.storyBeats),
    "contentRules:",
    ...numbered(theme.contentRules),
    `powerIdeas: ${theme.powerIdeas || "(none)"}`,
    "familyParts:",
    ...(["grownUp", "youngerChild", "olderChild", "withoutGrownUp"] as const).map((k) => `${k}: ${parts[k] ?? "(none)"}`),
    `mood: ${theme.artDirection.mood}`,
    `palette: ${theme.artDirection.palette.join(", ")}`,
  ];
}

export function storyChangePrompt(req: StoryPlanRequest & { change: NonNullable<StoryPlanRequest["change"]> }, problems?: string[], last?: unknown): string {
  const { current, note, earlierNotes } = req.change;
  const s = current.starters![0];
  const n = s.plan!.pages.length;
  const prompt = [
    `The writer read this outline and asked for a change, in their own words: ${JSON.stringify(note)}`,
    `On their screen the child is called ${STAND_IN.child} and the grown-up is called ${STAND_IN.grownup}. Those are stand-ins: in the note, ${STAND_IN.child} means the child and ${STAND_IN.grownup} means a grown-up. Never write either name.`,
    ...(earlierNotes.length ? ["They asked for these changes before, and the outline already has them. Undo none of them unless this note says so:", ...earlierNotes.slice(-EARLIER_NOTES).map((x) => `- ${JSON.stringify(x)}`)] : []),
    "",
    "How to make the change:",
    "- The note says what the story must do. It is not text to paste: work it into the page in the story's own way. Only words the writer puts in quotation marks as something to say, or asks to keep word for word, are used exactly. Words to keep word for word go in the notes too.",
    "- Make the smallest change that does it. Everything you leave out of your answer stays exactly as it is, so return only what has to change, and never touch a line just to polish it.",
    "- Check the pages around it. The page before must still lead in and the page after must still follow. If you take away something a later page needs, or bring in something that has to be seen first, change that page too.",
    "- When a page with a sample changes, return its sample too if it no longer fits. When the change makes any other part untrue (title, summary, idea, pitch, setting, characters, beats, rules, family parts or notes), return that part too: a hen that becomes a goat is a goat everywhere. Read each family part against the new pages: nobody can hold a hat that is now stuck under a door.",
    `- "Give it one more page" is a change like any other. The book still has ${n} pages, so join two quieter ones elsewhere into one line, move the lines between along, and return every page that has a new line. The sample in between, decidingPage and the page numbers in the notes move with their lines.`,
    "- Keep the stakes the story has, unless the note asks for others.",
    "- Never drop the note that keeps the secret, or a rule that keeps the story safe. There is room for four notes: when there are four already, join two to make room for a new one.",
    "- When they ask for a relative (\"add a big brother\"), that is a family part, never a line in the plan: change the family part it belongs to, and say in changed that it plays when a parent adds that person. Only if it needs a page of its own does that page say \"an older child\" or \"a younger child\", and what happens without one.",
    `- What never changes here: the voice, the art style, the trait (${s.trait ?? "none"}), the make-believe level and the number of pages in all ("make it 24 pages"). When the note asks for one of those and something else too, do the something else and say in check what stayed. When it asks for nothing but that, set outOfReach to true and return nothing else.`,
    "",
    "THE STORY AS IT STANDS:",
    ...currentStory(current),
    "",
    `The idea it began with: ${JSON.stringify(req.idea)}`,
    "",
    ...voiceLines(req.voice, "bring one in only if the note asks for it."),
    "",
    "Answer with only what changes. Leave every other field empty: \"\" for text, [] for a list, 0 for a page number and false for outOfReach.",
    `- pages: the page lines that change, each with its page number from 1 to ${n}, under ${ASK.line} characters.`,
    "- troublePage and decidingPage: only when the page where the child decides moves. Then both, with the trouble first and the decision on a page from 2 to 8.",
    `- samples: the samples that change, each with its page number. There are at most three: page 1, one in between and page ${n}. To move the one in between, return it with its new page number. ${sampleLength(req.voice)}`,
    `- notes, storyBeats and contentRules: only the items that change, each with its number above. An empty line takes that item out, and a number past the end adds one. A note is under ${ASK.note} characters, a beat under ${ASK.beat} and a rule under ${ASK.rule}.`,
    `- supportingCast works the same way, with the whole character each time: ${CHARACTER}. An empty name takes that character out.`,
    `- title and summary: only when the note asks for a new one, or when the change has made the old one untrue. A title has no commas and no dashes, and is under ${ASK.card.title} characters. A summary says "your child", has no spoiler and is under ${ASK.card.summary} characters.`,
    "The other fields, when they change:",
    ...FIELDS,
    "- changed: one plain sentence for the writer on what changed, under 200 characters.",
    "- check: up to six things to look at after this change, one plain sentence each. None is fine.",
    "",
    `ALREADY USED in other stories, so a new title or character is none of these. Titles: ${listOf(req.used.titles)}`,
    `Characters: ${listOf(req.used.characters)}`,
  ].join("\n");
  return withLastAnswer(prompt, "planStory", OUTLINE_SYSTEM_PROMPT, problems, last);
}
