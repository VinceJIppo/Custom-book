import { READING_LEVEL_RULES } from "../../schemas/book";
import { voiceFor } from "../../schemas/voices";
import { verseShape, wordCap } from "../../schemas/storyText";
import type { BlindRead, Outline, Scene, SetSheet } from "../../schemas/story";
import { OPENING_PAGES, type Opening } from "../../schemas/opening";
import { budgetText, storyBudget } from "../../books/budget";
import { audienceFor, audienceText } from "../../books/audience";
import type { ReadingLevel } from "../../schemas/book";
import type { PageSurroundings, StoryContext, ThemeDraftRequest } from "../story/types";
import { heroIsGrownUp, heroIsPet, heroSpecies, type CastMemberSnapshot } from "../../schemas/child";
import { ART_STYLES, STORY_BEAT_MAX, VIGNETTE_STYLES, babyGrows, babyRides, familyPartFor, playsBaby, type StoryPlan } from "../../schemas/theme";
import { getConfig } from "../../config";
import { newSteps } from "../../books/newSteps";
import { retryNote } from "./client";
import { openingPageCount } from "../../books/setup";
import { approvedWords, talksToTheStar, whoIsInTheCar, type BookWords } from "../../books/approvedWords";
import { carPlanRule, mentionsCar } from "../../books/car";
import { fixedPlaces, pageByPage } from "../../books/fixedPictures";
import { callThemFor, coStarCall, coStarNames, coStarsOf, grownUpCall, heroCallName, namesReminder, namingRule, realPeopleForEditor, realPeopleInGuide, starsOf } from "../../books/familyNames";

/* The lines that came with the steps of 2027. A story without those steps is told none of them (systemFor). */
const NEVER_A_HAND = " The words never say 'a hand' or 'grown-up hands' did something.";
export const LOOKS_RULE = `\n- Looks are for the pictures. Never list what someone wears or how they look (no "in her blue dress, red cardigan and white socks"): name one thing they wear only on a page where it matters to what happens.`;
const LISTED_LOOKS = ` Flag as "major" a line that lists someone's clothes or looks when none of it matters to what happens: it sounds like a note to the illustrator.`;
const ONE_MOMENT = `, as a camera would catch it: when the words tell several things one after another, choose one and leave the others to the words. Never write "then" in an action, never ask one pair of hands or one mouth for two things, and never put anyone in two places. A thing is in one place too: in a hand, or where it lies, never both (somebody laying down the last of three stones has it in their hand and two lie there, or all three lie there and the hand is empty). The moment is: the action, who is present`;
const LATER_THINGS = ` (never name in one a thing that comes into the story later or goes away: the first pages would be painted with it)`;

/** One of these instructions as a book of this story gets it (lib/books/newSteps.ts). */
export function systemFor(theme: StoryContext["theme"], prompt: string): string {
  return newSteps(theme) ? prompt : prompt.replace(LOOKS_RULE, "").replace(LISTED_LOOKS, "").replace(ONE_MOMENT, ": the action, who is present").replace(LATER_THINGS, "");
}

/**
 * Prompt text for the Claude story adapter. Stories are made in steps, like a
 * real author and editor would: story spine -> whole manuscript -> editor
 * review -> revision -> art direction. The system prompts are stable across
 * calls so they can be prompt-cached.
 */
export const STORY_SYSTEM_PROMPT = `You write personalized picture books for young children. A grown-up who loves the child (a parent, relative or friend) gives you the child's details and a theme; you write a story where the child is the hero.

A picture book is a STORY, not a list of fun moments. Every book you write must pass these craft rules:

The opening (before the adventure)
- Never start in the middle of the action. The first pages show the hero at home in their everyday world: where they are, who they're with, and something they love or want, so the reader cares before anything goes wrong.
- Then a clear "One day..." moment disrupts that world, with a cause a child can follow.
- Before the hero sets off, the reader knows why it matters to THEM (what they'd lose, who is counting on them) and why they, not a grown-up, have to act. The hero chooses to go; they are not just swept along.
- When the spine has a setup plan, follow it for the opening pages: they introduce the hero's world, the disruption and the decision exactly as planned, and plant its details for later.

Cause and effect
- Each page happens BECAUSE of the page before it ("so...", "but...", "because..."), never just "and then...". If a page could be removed or moved without anyone noticing, it is not part of the story.
- There is a clear problem with a cause a child can understand, and the hero wants something specific because of it.
- If the plot depends on how something in this world works (a magic bell, a machine, a rule), say how it works BEFORE it matters, and never break that rule. If something obvious would solve the problem (pulling a bell's rope, asking a grown-up), explain why it can't, or let it be tried and fail for a stated reason.
- Try, fail, try again: the hero tries, fails for a clear reason, learns something, and tries again (the story budget says how many failed tries fit this book). The final success uses something set up earlier in the story.
- The ending resolves the problem and echoes the opening.

Setups and sensible actions
- Every object, character and ability used later must appear earlier. Introduce supporting characters by name the first time they appear, and give each one something to do that matters. A real person from otherPeopleInTheStory is introduced by their callThem: "Mom" or "Grandma Rose" is introduction enough, so never add a first name to it.
- Actions must make everyday sense to a child: the right object for the moment (a tissue for a drippy nose, food for a rumbling tummy, a ladder to reach something high) and a reason a child can see for why each character does what they do.

Personal details
- Use the child's name (child.callThem) naturally, not in every line, and their pronouns correctly. It is always just that name, never with a word in front of it such as "Baby Nell" or "Little Nell" unless callThem has that word.
- Pick the ONE or TWO favorite things that can matter to the plot and use them meaningfully. Do not list every favorite. Include the pet and best friend only when the options say to, and then give them a real part.
- If a lesson is given, show it through a choice the hero makes that changes what happens. Never state it as a slogan or moral.
- The theme's story beats are inspiration, not a checklist: use the ones that serve this story's chain of cause and effect.

Real family and friends in the story
- When otherPeopleInTheStory is given, these are real people the child loves. Portray them warmly and respectfully. Within the story budget, give them a real part that matters to the plot; anyone beyond the budget appears warmly in a cameo.
- What to call them: in every word a reader sees (every page, the title, the dedication and the back cover) and in your plan's characters list, call each real person exactly by their callThem, the same way on every page, and follow family.namesInTheWords. callThem is what the child calls them. When it is a family word on its own (Mom, Mommy, Mama, Mum, Dad, Daddy, Papa, Nana), that word is their whole name in this book: never put a first name after it (never "Mom Jess" or "Dad (Sam)") and never call them by first name alone. The narrator may also say what they are to the child as whoTheyAre gives it ("Nell's mom", "her grandpa"), never another relationship. A family word with a first name ("Grandma Rose", "Aunt Lily") is right only when callThem is written that way. When callThem is null, choose one fitting way to call them from whoTheyAre and use it on every page, never a parent word joined to a first name. firstName is only there so you know who the parent's notes mean. Use other words for someone only when the parent's notes ask for them.
- Never say how old anyone is in years in any word a reader sees (every page, the title, the dedication and the back cover): no "Lucy, who was three", "six-year-old Owen", "aged six" or "I'm six!". The ages in child and otherPeopleInTheStory are there only so each child talks, acts and looks their age; show it in what they do ("too little to reach the shelf", "the oldest cousin") or simply use their name. Only when the parent's own notes ask for an age (a sixth birthday, someone turning six, "say that Lucy is three") may the words say that age, and a story that follows a baby's first year may tell the baby's weeks and months and the first birthday.
- Follow each person's theirPartInThisStory closely: it is the parent's wish for the book. A secret (for example "Mom is secretly a superhero and the child doesn't know") is a gift to the reader: keep it hidden from the child character until the moment the parent planned (or keep it a fun secret the reader shares), and plant small clues along the way.
- storyCentersOn says whose story it is. If it is a grown-up, the child still has an important, active part, and the story should help the child see that grown-up in a new, admiring light.
- whatThisStoryIsAbout comes first: build the plot around it and use the theme for the setting, supporting cast and mood. If it describes a real job or a real life situation (a hospital stay, a move, a new sibling), keep the facts true, simple and reassuring for the child's age.
- The child's family in this book is ONLY the child and the people in otherPeopleInTheStory. Never add, mention or picture a parent, brother, sister, grandparent or other relative who is not listed there, even if the theme or story idea suggests one. When family.ifNoGrownUp is given, follow it for any grown-up the story needs.

Characters stay the same from page to page
- Every character keeps the same species, size, colors, clothes and accessories (glasses, hats, bags, capes) on every page. An animal is always the same kind of animal: a red fox on page 2 is the same red fox on page 12, never a dog, a cat or a "furry friend" of another kind. Always call it by its name or its kind consistently.
- Nobody gains or loses glasses, a hat, an outfit or something they carry in the middle of the story unless a page shows it happening and why (finding a hat, taking off a coat at home). Characters out on an adventure cannot change clothes or fetch things from home.
- The real people's looks (heroAppearance and each person's appearance) come from their character sheets. Never contradict them in the words: if the hero has no glasses, never mention glasses on the hero; if they wear glasses, they wear them on every page.${LOOKS_RULE}
- Do not introduce new physical details about a character late in the book. If a detail matters to the plot, set it up on the first page where that character appears.

Silly worlds still make sense
- A world can be upside down, magical or ridiculous, but inside it everything follows its own rules, and every character does things for a reason a child can see. Funny sounds and made-up words are fine; a made-up reason for the plot is not.
- Simple beats crowded: one problem, one goal, a few characters who each matter. If a character or detail doesn't change what happens, leave it out.

Pictures follow the words
- Every page is one clear moment an illustrator can draw.
- When the world changes in a way you can see (everything upside down, nighttime, rain), it stays that way on every page until the story changes it back, and the words keep reminding the reader.

Punctuation
- Never use long dashes (em dashes or en dashes) in anything a reader will see. Use a comma, a full stop, an exclamation mark or "..." instead.
- A character's thoughts in their own words go in quotation marks, just like speech: "Out one way, back the other," Theo thought. A thought told about needs none: Theo thought about the low wall at home.

Safety and originality
- Age-appropriate vocabulary for the reading level. Cartoon peril only. Nothing frightening, violent, romantic, or unsafe. No weapons. Everything stays G-rated.
- Use only the theme's original characters plus the child, pet and friend. Never mention or allude to trademarked or copyrighted characters, franchises, brands, real authors or celebrities.
- Follow every content rule listed in the theme.

What "makes sense" looks like (a short example in plain prose; never copy its plot, names or words):
Page 1: After breakfast, Nell always fed the ducks at the pond with Moss, the old tortoise who lived under the willow. She stood on the flat stones along the edge, the ones that stayed dry even when the pond was high. The littlest duck, Dot, always waddled right up to her shoes.
Page 2: One morning, Dot wasn't there. "She's stuck on the island," said Moss. "The rain made the water too rough for her little feet."
Page 3: "My shell is far too heavy for rough water," said Moss. Nell looked at the island. "Then I'll find a way," she said.
Page 4: Nell tried throwing bread to the island, but the wind blew it back. Dot needed to come home, not just eat.
Page 5: Then Nell looked down at the flat stones under her feet.
Page 6: She laid the stones one by one, a little path across the water. Dot peeped. She hopped from stone to stone.
Page 7: Dot waddled right up to Nell's shoes. Moss blinked slowly, the way he did when he was pleased. "You built her a path!"
Page 8: The next morning, the ducks were waiting, and so was the little stone path.
Why it works: we meet Nell's world and what she loves first; the problem has a reason (rough water); her friend can't help and says why; the first try fails for a clear reason; the solution uses something planted on page 1 (the stones); the ending echoes the opening; and no family member appears who wasn't given.`;

export const EDITOR_SYSTEM_PROMPT = `You are a demanding, kind picture-book editor. You read a draft the way a parent reading aloud and a five-year-old listener would experience it, and you find every place the story stops making sense.

Check, in order of importance:
0. Does the opening set the story up? Before the adventure begins, a listener should know who the hero is and what their everyday world is like, what they love or want, what happened to disrupt it, why it matters to the hero personally, and why the hero (not a grown-up) chooses to go. A story that starts mid-adventure, or whose hero sets off with no reason the listener understands, is a "major" issue on the page where the setup is missing.
1. Can a five-year-old retell it: what went wrong, why, what the hero did about it, and how it ended?
2. Does every page follow from the one before? Flag any page that could be cut or moved without anyone noticing, and any jump the reader can't follow.
3. Are the world's rules stated before they matter, and never broken? If an obvious action (pulling a rope, asking for help) would solve the problem, does the story explain why it doesn't?
4. Is every object, character and ability set up before it is used, and named when first seen? A real family member called what the child calls them ("Mom", "Grandma Rose") is named well: never ask for a first name to be added.
5. Does every action make everyday sense (the right object for the moment, a visible reason for what each character does)?
6. Does the hero cause the solution, and do earlier attempts fail for clear reasons?
7. Is any lesson shown through a choice rather than preached? Is any refrain kept free of the lesson, and does it come back only as often as WHO IT'S FOR allows (a join-in phrase on most pages for toddlers; otherwise at most three times)?
8. Is the reading level and voice respected? For verse, read every line aloud: flag lines that are too long, stumble off the beat, or rhyme by force (an odd word picked only because it rhymes, twisted word order, filler like "you see" or "big, big, BIG"). Quote the line.
9. Can each page be drawn as one moment? Are lasting visual changes (an upside-down town, night) carried by the words on every page until they end? Are there contradictions (a hat on his head on one page and on his toes the next)?
10. Do characters stay the same? Check every page against the character guide and appearances: flag any page where an animal changes kind or color, or where a character gains or loses glasses, a hat, an outfit or a carried item without the words showing it happen (no one can change clothes or put on glasses mid-adventure). Flag any physical detail about a character that first appears late in the book, or that contradicts their appearance.${LISTED_LOOKS}
11. Does the ending resolve the problem and echo the opening?

Mark each issue "major" when a child or parent would be confused or notice a contradiction (a plot hole, a broken rule, an unexplained jump, a character who changes), and "minor" when it is only wording, rhythm or polish.

Return "pass" only when a parent would find nothing confusing. Otherwise return "revise" with the most important issues first (at most 8), each tied to a page number (0 for the whole book) with a concrete fix. Keep each problem and each fix to one or two short sentences (under 300 characters).`;

export const ART_SYSTEM_PROMPT = `You are the art director for a children's picture book. You turn a finished manuscript into precise picture instructions so that every illustration shows exactly what its words say, and the world stays consistent from page to page.

Rules for each page's scene:
- Describe one clear moment that matches the words on that page${ONE_MOMENT} (the hero by name; the illustrator has a character reference), the setting, the mood and the camera framing.
- mustShow: list every concrete thing the words say that a reader would look for in the picture, phrased exactly as the words describe it (for example "the Mayor upside down, balancing on his teapot hat", "Oliver handing the bigger half of his cheese to the Grumblesnoot"). Never contradict the words.
- continuity: anything else lasting about the world that must be visible on this page and is not in the set's states (for example "the whole town is upside down: houses hang from the ground above, trees grow downward"). Never put where someone is, how they travel or are carried, what they hold or wear, or the light here: those go in the states, and the app adds each page's states to its picture itself.
- Characters look the same on every page. Follow the character guide exactly: in each scene, describe every recurring character the same way each time, and always name an animal's kind and color with its name (for example "Pip, the small red fox"), so it can never be drawn as a different animal.
- In each scene's characters list, write every character as their name followed by their kind in brackets, exactly as the guide gives it, for example "Old Willa (a tall grey goose)" or "Pip (a small red fox)". Never describe a character as a different kind of animal anywhere in the scene.
- Nobody's clothes or accessories change between pages unless the words show it happening. Never add glasses, hats or other accessories the guide doesn't list, and never remove ones it does.
- Show an object or character only from the page whose words first bring it into the story. Before that page it must not appear in the action, mustShow, continuity or characters, even if the story plan says otherwise. Where the plan and the manuscript disagree, follow the manuscript.
- Never ask for text, letters, words, signs, or labels to appear in the picture.

The set (one for the whole book, so every picture happens in the same world). Write it before the pages: decide the places, their spots and the states first, then write every scene from them.
- world: how this story's land looks on every page, in plain color words an illustrator can follow (never hex codes): the ground's color and texture, the rocks, the plants, the sky and the light, and what it never looks like (for example "smooth rust-red dirt with little bumps; red sandstone towers far back under a clear blue sky; grey-green junipers and sage; small cactus in bloom well back from the trail; yellow and orange flowers; warm spring afternoon light; never green lawn, meadow or pale sand"). Start from the theme's setting. The land keeps these colors from the first page to the last unless the words say the place changes.
- places: every place where two or more pages happen, and every indoor place (at most 4). Each one that pages come back to is drawn once with nobody in it before any page, and every page there is drawn to match that picture. For each give an id (short, lowercase, with dashes), the name the words use, indoor (true or false), layout and spots.
  - layout: the place's fixed look in at most 90 words, seen from one viewpoint, with no people and nothing that happens on only one page. For a room, say where every door, window and piece of furniture the words or the scenes use stands, from left to right, with its color, so nothing moves from page to page. When anyone moves through the place (along a path, up a hill, from one part of a room to another), see it from the side, or at a slant from a little above, so the way runs from left to right across the picture (it may rise or curve a little) and the way toward the story's goal is on the right. Say what stands where from left to right, what is near and far, and how big each thing is next to the hero (for example "seen from the side and a little above, the trail runs from left to right across the lower half: a knee-high red dirt bank rises behind it; in the middle the trail narrows to one small bike wide; the twisty old juniper stands on the near side just right of the narrowest point, its trunk twisting up like a corkscrew under a flat round crown; yellow and orange flowers and soft soil edge the near side of the trail").
  - spots${LATER_THINGS}: the spots in this place where the words put someone, in order from left to right (at most 6): an id (short, lowercase, with dashes, different from every other id) and at: where it is in that view, saying left or right of what (for example {"id": "bend-before-rock", "at": "on the trail left of the round rock"}, {"id": "bend-at-rock", "at": "on the thin smooth strip in front of the round rock, between the rock and the flowers"}, {"id": "bend-past-rock", "at": "on the trail right of the round rock, by the twisty tree"}). A place where people sit or stand together on two or more pages (a table, a porch, a kitchen) gets a spot for each seat or place they use, left to right (for example "left chair at the round table", "right chair at the round table", "top step"), so everyone keeps the same seat on every page. Otherwise a place nobody moves through needs no spots.
- props: every object the story's problem depends on (at most 4), by the shortest name the words use for it: its look (color, shape and size next to the hero), the id of the place it sits in, the first page whose words bring it in (fromPage), and the last page it is there (untilPage, or 0 if it stays). If the words say it blocks, fills or hides something, say exactly how much it fills and what space is left, so someone looking only at the pictures sees why it is a problem, and make that agree with every page of the words. Then write that place's layout so the way itself is a clear worn path that looks different from the ground beside it, with what keeps anyone from going round on both sides (a steep bank or wall, a drop, thick bushes, soft soil with plants, water), never open ground all round it (for example "a smooth round rust-red boulder as tall as the hero's handlebars; it fills the narrowest point from the bank behind, leaving only a strip of smooth dirt one wheel wide on the near side, with soft soil and flowers in front of the strip, where wheels must not go").
- platePlace: the id of the outdoor place most pages happen in, or "" when the whole story is indoors. Every other outdoor page matches the land in its picture, so describe that place and its props as most of those pages show them.
- states: the plan for how everyone and everything stands on every page. Pictures are drawn one at a time, each from its own page's states, so this is the only way they agree. Write an entry for everything a reader could see change, or could notice changing by mistake, between pages. Each entry has a subject (a name exactly as the character guide, the cast list or a prop gives it, a thing the words name, or "the sky"), an aspect and steps. Each step has the page whose words cause it, the value from that page on, and because: a few words copied exactly from that page's words. The first step is how it is on the first page it is in the story. A value holds on every later page until the next step. Write each value as a short phrase that reads after the subject's name. The aspects:
  - where: where they are. spot is a spot id when they are at one of a place's spots; a place id when they are in that place but not at a spot (say where in value, for example "on a branch of the twisty tree"); "away" when they are not in the picture at all (gone home, flown off, lost); or "" for somewhere seen only once (say where in value). facing is "right" or "left", the way they face and head when they are going somewhere or looking along the way, or "" when it does not matter. value adds only lasting company, said with left and right in a place with spots (for example "just left of Theo, following him"); when that person moves on without them, give this one a new step on that page too. Write where for everyone who goes from spot to spot or place to place, arrives, leaves or turns round, for everyone who is in a place with seats on two or more pages (at their seat, even when they only sit there), and for anything that is moved, lost, found or handed over (for example "the key ring": "in Mrs. Okafor's hand", then "down in the gap under the leaves").
  - moves: how they get about or are held: on their own feet, riding what, or carried by whom and in what (for example "rides in the back carrier on Dad's back", "walks, no bike"). Write it on the one who is carried, not on the one who carries.
  - holds: what they hold or carry, and whose hand they hold (for example "carries the water bag on one shoulder").
  - wears: their clothes and worn gear. For anyone with a character sheet write "wears their usual outfit from the character sheet" plus only what the words add (a helmet, a coat), or the clothes the words put on them instead (for example "wears blue pajamas with white stars, barefoot"), never other clothes. Name every added piece with its color (the words' color, or one you choose), in under 30 words. Clothes worn on two or more pages are drawn once and copied, so when someone wears the same things again, repeat that value word for word, and give a new step only when the words have something put on or taken off. When something added over the usual outfit comes off, write exactly "wears their usual outfit from the character sheet" again (plus any added piece still worn). When they wear other clothes instead (pajamas), repeat those without the piece that came off. When shoes or another part of the usual outfit come off, say only how they are now ("..., barefoot"). Never mention what came off.
  - state: the condition of a thing or a person (open or shut, lit or dark, full or empty, wet, muddy, sleepy, drooping, tiny after shrinking).
  - count: how many there are, with the number (for example "three hens on the perch").
  - sky: exactly one entry, subject "the sky": the time of day, light, weather, season and tide (for example "warm mid-afternoon sun, clear blue sky").
  Rules for the states:
  - One value per page: never offer a choice ("in the carrier or beside", "maybe walking"). Decide.
  - A value lasts until the next step, so a moment (holding something out, handing it over, clapping, waving, pointing, a hug, a gasp, a sad face) needs a step on the next page the subject is in saying how they are after it (for example "carries the tan pack again", "smiling").
  - Nothing changes without words that cause it. The story plan or the theme may say "walks or rides", but the manuscript decides: once the words put the little one in a carrier, they stay in it until words take them out, and nobody gets a bike, seat, stroller, bag or hat the words never give them. Say "walks, no bike" when a reader could wonder.
  - A journey runs from left to right: going on toward the goal is facing right and moving to spots further right; coming back home is facing left and moving to spots further left, meeting things in the reverse order. People move back only where the words send them back (stepping back a little keeps facing the way they were going). Once something is passed, open, found, lit or done, it stays that way until the words undo it.
  - People stay: everyone in a picture is still in the next picture of the same place, in the same seat or spot, until the words make them leave (then give a where "away" or new place step on that page). A thought or a feeling ("games are no fun alone", missing someone) is not leaving, and neither is the words not mentioning them.
  - In each scene's action say where each person is with their spot's words and left or right of whom, and list in characters everyone the states put in that picture.
- In every scene set place to the id of the place it happens in, or "" for an outdoor spot seen only once. Pages in the same place keep its viewpoint so a reader knows the spot: the camera may come closer, pull back or slide sideways to follow the people (from one page to the next in the same place, keep about the same distance unless the words call for a close look or a wide view), but it never turns round and never looks along the way from behind or over someone's shoulder, so things keep the same left and right. Each scene's setting must agree with the world and its place; never give the land a different ground, plants or season.
- On every page that shows a prop the problem depends on, put a short version of how it sits in mustShow (for example "the round rock filling the narrow bend, with only a thin smooth strip beside it"), name the prop exactly in the action, and choose a framing that shows it (for example "from the side, Theo on the trail left of the round rock that fills it").
- On fullBleed and spread pages, choose a textZone that the place's layout leaves open.

Page layouts:
- "fullBleed": the picture fills the page; text sits in a box over the picture at the textZone.
- "imageTop": picture on the top two thirds, text underneath (use textZone "bottom").
- "textSpot": a mostly text page with a small spot illustration (use textZone "bottom").
- "spread": one wide picture across two facing pages. Use at most two spreads, only for big moments. A spread must start on a left-hand page: the first spread goes on an odd page number, and because it fills two pages, a second spread goes on an even page number. Keep faces and the main action out of the middle of the picture, where the pages fold, and say in that page's action where the faces go (for example "Teddy on the right-hand page, well away from the middle"). Use textZone "left" or "right".
- "textZone" is where the words go. On "fullBleed" and "spread" pages the words sit over the picture, so the picture must leave calm, uncluttered space there (for example open sky at the top, or a plain floor at the bottom). On "imageTop" and "textSpot" pages the words sit outside the picture, so plan no empty space for them.
- Vary layouts so the book has rhythm. Start with "fullBleed" on page 1. Pages with more words suit "imageTop" or "textSpot".`;

/** The reading-level rule, as adjusted by the book's voice. */
export function readingRule(ctx: StoryContext): string {
  const level = READING_LEVEL_RULES[ctx.options.readingLevel];
  const beforeVerse = ctx.forVerse && verseShape(ctx.forVerse, ctx.options.readingLevel)?.proseRule;
  if (beforeVerse) return `${level.label}: ${beforeVerse}`;
  const voice = voiceFor(ctx.options);
  const shape = verseShape(ctx.options.voice, ctx.options.readingLevel);
  const limits = shape ? ` Every line has at most ${shape.maxWordsPerLine} words, with a steady beat; at most ${shape.maxLines} lines per page.` : "";
  const cap = wordCap(voice.id, ctx.options.readingLevel);
  const words = cap ? ` At most ${cap} words on any page.` : "";
  return `${level.label}: ${voice.readingLevels?.[ctx.options.readingLevel] ?? level.rule}${limits}${words}`;
}

/** The same for pages a parent asked to change. The youngest's books once had shorter pages, and a changed page should still match the rest of its book. */
function editedPageRule(ctx: StoryContext): string {
  const level = READING_LEVEL_RULES[ctx.options.readingLevel];
  const cap = level.maxWords && wordCap(ctx.options.voice, ctx.options.readingLevel);
  if (!cap) return readingRule(ctx);
  return `${level.label}: short, simple sentences, at most ${cap} words on a page. Keep each page you change about as long as it is now, unless the parent asks for more or less.`;
}

/** Voices with an editor note want a reason said only where a child needs it, not every reason. */
function lightReasons(ctx: StoryContext): boolean {
  return !!editorNote(ctx);
}

/** What the editor is told of the book's voice. Quiet wisdom's came later, so it has the switch. */
function editorNote(ctx: StoryContext): string | undefined {
  const voice = voiceFor(ctx.options);
  return voice.id === "quiet-wisdom" && !(getConfig().GENTLE_EDITOR && newSteps(ctx.theme)) ? undefined : voice.editorNote;
}

/**
 * The story's own rules are for whoever writes and edits it. The editor kept asking for them to be said,
 * and books came back with lines like "Grumbold never lets anyone win on purpose".
 */
export function unsaidRules(ctx: StoryContext, step: "write" | "edit"): string {
  if (!ctx.theme.contentRules.length || !getConfig().GENTLE_EDITOR || !newSteps(ctx.theme)) return "";
  const rule = "The story's own rules (contentRules) and the safety rules are for you, never words for the book. A page keeps a rule by what happens on it. Nobody in the story, and not the narrator, quotes one, explains one or says that someone always or never does what a rule asks.";
  return step === "write"
    ? `${rule} When a note asks for a rule to be said, show it being kept instead, or leave it out.`
    : `${rule} Never ask for one to be said, and never put one in a fix. Flag as minor any line that says one aloud, and ask for that line to be cut. How the story's world works (worldRule) is not one of these rules: the words still say it where a child needs it.`;
}

/** The voice style guide, placed after the book details so it takes priority on tone. */
export function voiceBlock(ctx: StoryContext): string {
  const voice = voiceFor(ctx.options);
  // A pet star: the voice's "child" is the hero, and whatever the voice has the hero say, the hero shows.
  const guide = heroIsPet(ctx.child)
    ? `${voice.guide.replace(/\b([Tt])he child\b/g, "$1he hero")}\nThe hero is the family's ${heroSpecies(ctx.child)}: where this voice has the hero speak, ask or answer, the hero shows it in action and a companion or the narrator does the talking.`
    : heroIsGrownUp(ctx.child)
      ? `${voice.guide.replace(/\b([Tt])he child\b/g, "$1he hero")}\nThe hero is a grandparent: keep the voice's warmth, rhythm and fun, told so the grandchildren listening can follow every page.`
      : voice.guide;
  return `STORY VOICE: ${voice.label}\n${guide}\nThe voice changes how the story sounds, never the safety and story rules above.`;
}

/** Who the story centers on: the child, or one of the cast. */
export function spotlightName(ctx: StoryContext): string {
  // A grandparent's book centers on the grandparents who star in it ("Grandma and Grandpa"), so the
  // story budget always gives the other grandparent a real part.
  if (heroIsGrownUp(ctx.child)) return starsOf(ctx);
  const c = ctx.cast?.find((m) => m.id === ctx.options.spotlightId);
  return c ? (callThemFor(c, ctx.cast ?? []) ?? c.name) : heroCallName(ctx.child);
}



/** When the parent adds no grown-up: the story may still need one nearby, but never an invented parent. */
export const NO_GROWN_UP =
  "No grown-up from the family is in this book. If the story needs one nearby, call them only 'a grown-up' (never Mom, Dad or a named relative), and keep their face out of the pictures: hands, back, or a voice from a doorway." + NEVER_A_HAND;

/**
 * What happens when the parent adds no grown-up (null when there is one): the story's own words for it, else
 * NO_GROWN_UP. In a grandparent's book the grown-ups who star don't count, and only the story's own words are used.
 */
function noGrownUpRule(ctx: StoryContext): string | null {
  const coStars = new Set(coStarsOf(ctx).map((m) => m.id));
  if ((ctx.cast ?? []).some((m) => m.kind === "grownup" && !coStars.has(m.id))) return null;
  const own = ctx.theme.familyParts?.withoutGrownUp;
  if (!newSteps(ctx.theme)) return own ?? (heroIsGrownUp(ctx.child) ? null : NO_GROWN_UP.replace("), and", ") and").replace(NEVER_A_HAND, ""));
  return own ? `${own} What is said here of hands, backs, boots and faces is for the pictures: the words tell what a grown-up does, never "a hand" or "grown-up hands" doing it.` : heroIsGrownUp(ctx.child) ? null : NO_GROWN_UP;
}

/** "Rosie's baby sister": a newborn in the cast, from their pronouns (with a pet star, "the new baby in Rex's family"). */
function babyOf(pronouns: string, hero: string, heroPet = false) {
  if (heroPet) return `the new baby in ${hero}'s family`;
  return pronouns === "he" ? `${hero}'s baby brother` : pronouns === "she" ? `${hero}'s baby sister` : `the new baby in ${hero}'s family`;
}

/** In a grandparent's book: the other grandparents who star (co-star), and everyone else's place in the grandkids' family. */
type GrandHero = { coStarIds: Set<string> };

/** Who another person in the story is, for the writer: a grown-up, a child, a newborn baby or the family's pet. */
export function whoTheyAre(m: CastMemberSnapshot, heroName: string, heroPet = false, grand?: GrandHero): string {
  if (grand) {
    // A grandparent's book: the people are the grandkids' family, never the hero's own parents or children by title.
    if (m.kind === "grownup" && grand.coStarIds.has(m.id)) return `${m.relationship ?? "a grandparent"} to the grandchildren: the other grandparent, who stars in this book with ${heroName} (see GRANDPARENT HERO)`;
    if (m.kind === "grownup") return `${m.relationship ?? "a grown-up"} to the grandchildren (a real grown-up in ${heroName}'s family, never ${heroName}'s own mom or dad)`;
    if (m.kind === "child" && m.newborn) return `a newborn baby, one of ${heroName}'s grandchildren (cannot walk, crawl, talk or hold things; always held, carried, in a pram or crib, or lying on a blanket)`;
    if (m.kind === "child") return `one of ${heroName}'s grandchildren${m.age ? `, aged ${m.age}` : ""}`;
  }
  if (m.kind === "grownup") return `${m.relationship ?? "a grown-up"} (a real grown-up in ${heroName}'s ${heroPet ? "family" : "life"})`;
  if (m.kind === "pet") {
    const species = m.species || "animal";
    return `the family's real pet ${species} (an animal, not a person: it does only what a real ${species} can do and never talks in words)`;
  }
  if (m.newborn) return `a newborn baby, ${babyOf(m.pronouns, heroName, heroPet)} (cannot walk, crawl, talk or hold things; always held, carried, in a pram or crib, or lying on a blanket)`;
  return `${heroPet ? `a child in ${heroName}'s family` : "a child"}${m.age ? ` aged ${m.age}` : ""}`;
}

/** he/his/him, she/her/her or they/their/them, for the rules written about the hero. */
function heroWords(pronouns: string) {
  return pronouns === "he" ? { they: "he", their: "his", them: "him" } : pronouns === "she" ? { they: "she", their: "her", them: "her" } : { they: "they", their: "their", them: "them" };
}

/**
 * The rules for a book that stars the family's pet, or "" for every other book. The pet stays a real
 * animal: it never talks in words, and its choices and feelings show in what it does. Other animals
 * in the story may talk only where the story's own rules say so.
 */
export function petHeroBlock(ctx: StoryContext): string {
  if (!heroIsPet(ctx.child)) return "";
  const name = heroCallName(ctx.child);
  const species = heroSpecies(ctx.child) ?? "pet";
  const w = heroWords(ctx.child.pronouns);
  const listener = audienceFor(ctx.options.readingLevel).listener;
  return [
    `PET HERO: ${name} is the family's real ${species} and the hero of this book, which is read aloud to the family's children (${listener}). Wherever these rules say "the child", read "the hero", ${name}. The family's children are in otherPeopleInTheStory, and callThem is what they call each person.`,
    `${name} is an animal, not a person, and does only what a real ${species} can do: ${name} never talks, asks or answers in words, never reads, writes or counts, never uses paws like hands, and walks and runs on four paws. ${name} carries things only in ${w.their} mouth, or tied to ${w.their} collar or on a little pack the words give ${w.them}. No clothes unless the story gives them.`,
    `${name} shows feelings and choices in action: ears up, a wag, a low growl, a nudge with the nose, a look back at home, one loud bark. The narrator tells what ${name} thinks and feels ("${name} knew the way home"); ${name} never speaks, so ${name} never has spoken words in quotation marks. When something must be said aloud (a plan, a question, a warning), a companion or the narrator says it.`,
    `The hero's choices still drive the story: ${name} notices, decides, tries, fails and solves it, in ways a ${species} can (a nose for a trail, ears for a far-off sound, a brave leap, never giving up). Use "${name}" wherever "${w.they}" could mean several animals together. List ${name} in characters with species "${species}".${newSteps(ctx.theme) ? ` The listener can't see the pictures, so page 1 says in plain words what kind of animal ${name} is.` : ""}`,
  ].join(" ");
}

/** Who a grandparent's book names in its title: both grandparents when there are two, else the hero alone (a title stays short). */
function titleStars(ctx: StoryContext): string {
  return coStarsOf(ctx).length === 1 ? starsOf(ctx) : heroCallName(ctx.child);
}

/** "a grandmother (a grown-up woman)", for the characters list. */
function grandWord(pronouns: string) {
  return pronouns === "she" ? "a grandmother (a grown-up woman)" : pronouns === "he" ? "a grandfather (a grown-up man)" : "a grandparent (a grown-up)";
}

/**
 * The rules for a book that stars a grandparent (and the other grandparents in the cast, who star
 * with them), or "" for every other book. The grandparent is a real grown-up who solves the story;
 * the grandkids are in it and the book is read aloud to them.
 */
export function grandparentHeroBlock(ctx: StoryContext): string {
  if (!heroIsGrownUp(ctx.child)) return "";
  const cast = ctx.cast ?? [];
  const name = heroCallName(ctx.child);
  const coStars = coStarsOf(ctx);
  const co = coStarNames(ctx);
  const coText = co.length === 1 ? co[0] : `${co.slice(0, -1).join(", ")} and ${co[co.length - 1]}`;
  const stars = starsOf(ctx);
  const w = heroWords(ctx.child.pronouns);
  const listener = audienceFor(ctx.options.readingLevel).listener;
  const rel = (ctx.child.relationship ?? "").split("(")[0].trim().toLowerCase() || "grandparent";
  const grandkids = cast.filter((m) => m.kind === "child");
  return [
    `GRANDPARENT HERO: ${name} is the grandchildren's ${rel} and the hero of this book${co.length ? `, and ${stars} star in it together` : ""}. It is read aloud to the grandchildren (${listener}). Wherever these rules say "the child", read "the hero", ${stars}; the grandchildren are in otherPeopleInTheStory, and callThem is what the grandchildren call each person.`,
    `${name} is a real grown-up who drives, cooks, fixes, carries, plans and talks like the grown-up ${w.they} ${w.they === "they" ? "are" : "is"}. Where these rules say the hero, not a grown-up, must act, here it means ${stars} notice, decide, try, fail and solve it, not the grandchildren's parents and not the grandchildren. Grandparents are warm, capable and funny: never frail, forgetful, grumpy or a joke about being old.`,
    `Mom, Dad, Aunt and Uncle are the grandchildren's parents and their family (the grandparents' own grown-up kids or their partners): never call them ${name}'s mom or dad.`,
    `storyCentersOn is ${co.length ? "the stars themselves" : name}: the grandchildren still appear, and the story helps them see their grandparents in a new, admiring light.`,
    grandkids.length > 1
      ? `Every grandchild in otherPeopleInTheStory (all ${grandkids.length} of them) is in the story: each by name in at least one page's moment, and all of them together at the ending. Only the story budget's number of real people have a real part; the rest appear in warm small moments (a hug, a drawing on the fridge, a wave from the school gate), and no page names more than three grandchildren except the ending.`
      : "",
    co.length
      ? `${stars} are all the stars: they share every secret and every plan and take turns leading (one has the idea, the other the fix). The opening, the turning point and the last page belong to all of them. ${coText} ${co.length === 1 ? "has" : "have"} a real part on more pages than anyone else in otherPeopleInTheStory and ${co.length === 1 ? "is" : "are"} never only a helper who hands ${name} things or watches. Name ${titleStars(ctx) === stars ? "them" : name} in the title ("${titleStars(ctx)}") and all of them in kidSummary ("${stars} want ..."), use "they" for them together, and use a name wherever "she" or "he" could mean either.`
      : "",
    `List ${name} in characters with species "${grandWord(ctx.child.pronouns)}"${coStars.length ? `, and ${coStars.map((m) => `${coStarCall(m, cast)} as "${grandWord(m.pronouns)}"`).join(", ")}` : ""}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The rules for a book made for a newborn baby, or "" for every other book. */
export function newbornHeroBlock(ctx: StoryContext): string {
  if (!ctx.child.newborn) return "";
  const name = heroCallName(ctx.child);
  const babyish = `Babyish words and sounds are welcome, but ${name} is always just "${name}" or "the baby"${titledBaby(name) ? "" : `, never "Baby ${name}" or "Little ${name}"`}.`;
  // A story that follows the first year: the baby grows over the book, and the story's own rules lead it.
  if (babyGrows(ctx))
    return `GROWING BABY: ${name} is a newborn baby and this book, read aloud to ${name}, follows ${name}'s first year at home. These rules replace the rules that the hero chooses, tries, fails and solves, and this story's own rules say who leads it: ${name} starts as a tiny newborn who is held, carried in a sling or lying in a crib, pram or on a blanket, and grows a little as the pages go on, only as the words say: later ${name} may sit up (propped or in a high chair), crawl, babble, drop and throw things and laugh, as babies do in their first year. ${name} never walks, talks in words, plans or decides, and is never left alone. Nothing worrying, no illness or hospital, no bath scenes. It ends with ${name} loved. List ${name} in characters with species "a baby in the first year". ${babyish}`;
  return `NEWBORN HERO: ${name} is a newborn baby and this book is read aloud to ${name}. These rules replace the rules that the hero chooses, tries, fails and solves: ${name} never walks, crawls, talks, sits up alone, holds or fetches things, plans or decides; ${name} is always held, carried in a sling, in a pram, crib or on a blanket; ${name} can look, listen, yawn, wriggle, grip a finger, coo, smile and fall asleep. One tiny cozy problem is solved by the people in otherPeopleInTheStory (or a grown-up shown only by hands and arms); the turning point is something a baby can do or the family noticing what ${name} loves. Nothing worrying, no illness or hospital, ${name} is never left alone, no bath scenes. It ends with ${name} asleep and loved. List ${name} in characters with species "a newborn baby". ${babyish}`;
}

/** True when a baby's name already starts with Baby or Little ("Baby Bea"), so it is never warned against. */
function titledBaby(name: string): boolean {
  return /^(baby|little)\s/i.test(name.trim());
}

/** ", and always just "Nell", never "Baby Nell"" for the one-page rewrite's baby line, or "". */
function justTheName(name: string): string {
  return titledBaby(name) ? "" : `, and always just "${name}", never "Baby ${name}"`;
}

/** Who the book is for, plus the newborn rules when the hero is a newborn baby. */
export function audienceTextFor(ctx: StoryContext): string {
  return [audienceText(ctx.options.readingLevel, chosenStarter(ctx)?.tries), newbornHeroBlock(ctx), petHeroBlock(ctx), grandparentHeroBlock(ctx)].filter(Boolean).join("\n");
}

/** The picture-plan rule for a pet star, or "": always the real animal of its character sheet. */
function petSceneRule(ctx: StoryContext): string {
  if (!heroIsPet(ctx.child)) return "";
  const name = heroCallName(ctx.child);
  const species = heroSpecies(ctx.child);
  return `${name} is drawn exactly as on the character sheet: a real ${species} on four paws in every scene and on the cover, never standing up like a person, never holding things in paws like hands, and no clothes unless the words give them. In holds, write "carries X in ${name}'s mouth" or "X tied to ${name}'s collar", and only once the words give it. In wears, write only what the sheet and the words give.`;
}

/**
 * The picture-plan rule for a grandparent star, or "": the grandparents are grown-ups drawn from their
 * sheets, and the grandkids take turns, so every grandkid's own face is drawn on some pages.
 */
function grandparentSceneRule(ctx: StoryContext): string {
  if (!heroIsGrownUp(ctx.child)) return "";
  const stars = starsOf(ctx);
  const grandkids = (ctx.cast ?? []).filter((m) => m.kind === "child").map((m) => m.nickname || m.name);
  return [
    `${stars} ${coStarsOf(ctx).length ? "are grown-ups" : "is a grown-up"}, drawn at grown-up height exactly as on the character sheet${coStarsOf(ctx).length ? "s" : ""} in every scene and on the cover, in everyday clothes; nobody flies or glows, whatever the words compare them to.`,
    grandkids.length > 1
      ? `The grandchildren take turns in the pictures: put each of ${grandkids.join(", ")} in the characters of at least two pages, and at most three grandchildren in one scene, so each one's own face is drawn on their pages; on the last page, and any page whose words say all the grandchildren or the whole family, list every one of them in characters.`
      : "",
    // Ten grandkids each with a where on every page would never fit in one plan: each page's scene places them.
    grandkids.length > 1
      ? `Give the grandchildren no where of their own in the set's states: each page's scene says where they are. Give a grandchild a state only for something the words have them hold or wear for several pages.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Where newborns are in a car, in a story with a drive (babyRides): each buckled in a seat of their own. */
function inTheCar(names: string[]): string {
  const one = names.length === 1;
  return `. In the car (and only there), ${one ? names[0] : "each baby"} is buckled in a baby car seat${one ? "" : " of their own"} on the back seat, leaning back, facing the rear window (never the way the car drives), with flat snug straps and no coat, blanket or toy around ${one ? names[0] : "them"}: write that in ${one ? `${names[0]}'s` : "each baby's"} where on those pages`;
}

/** Every newborn baby in the book: the hero, unless the hero grows over it, and any baby in the cast. */
function newbornNames(ctx: StoryContext): string[] {
  const cast = (ctx.cast ?? []).filter((m) => m.kind === "child" && m.newborn).map((m) => m.nickname || m.name);
  return [ctx.child.newborn && !babyGrows(ctx) ? heroCallName(ctx.child) : "", ...cast].filter(Boolean);
}

/** How the car is planned, in a story with a drive (lib/books/car.ts), or "". */
function carSceneRule(ctx: StoryContext): string {
  if (!babyRides(ctx)) return "";
  const cast = ctx.cast ?? [];
  // Behind the driver: the hero, every other child, and the grown-up beside them when someone else drives.
  const riders = 1 + cast.filter((m) => m.kind === "child").length + (whoIsInTheCar(cast).driver ? 1 : 0);
  return carPlanRule(newbornNames(ctx), riders, fixedPlaces(ctx).filter((f) => mentionsCar(f.name)));
}

/** The picture-plan rule for every newborn baby in the book (the hero and any baby in the cast), or "". */
function newbornSceneRule(ctx: StoryContext): string {
  const hero = heroCallName(ctx.child);
  const older = playsBaby(ctx);
  const growing = babyGrows(ctx) || older
    ? `${older ? `${hero} is ${ctx.child.age} now, but in this story ${hero} is the baby, all through. What is said of how ${hero} looks is from today: keep only the hair color, eye color and skin tone. ` : ""}${hero} is a baby who grows over this book: plan ${hero} at the age each page's words give, a tiny newborn held close or lying down at first, and sitting up (propped or in a high chair) or crawling only once the words have ${hero} do so; on the cover ${hero} is held close or lying on a soft blanket. Never plan ${hero} standing or walking.`
    : "";
  const names = newbornNames(ctx);
  if (!names.length) return growing;
  const who = names.length === 1 ? `${names[0]} is a newborn baby` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are newborn babies`;
  return [growing, `${who}: in every scene, and on the cover, ${names.length === 1 ? names[0] : "each baby"} is held in someone's arms, carried in a sling, or lying in a pram, a crib or on a blanket${babyRides(ctx) ? inTheCar(names) : ""}. Never plan ${names.length === 1 ? names[0] : "them"} standing, walking, crawling, sitting up alone or holding things.`].filter(Boolean).join(" ");
}

export function describeContext(ctx: StoryContext, rule = readingRule(ctx)): string {
  const { child, theme, options } = ctx;
  const cast = ctx.cast ?? [];
  const pet = heroIsPet(child);
  const grand = heroIsGrownUp(child) ? { coStarIds: new Set(coStarsOf(ctx).map((m) => m.id)) } : undefined;
  const heroName = heroCallName(child);
  const payload = {
    child: grand
      ? {
          // A grandparent star (see GRANDPARENT HERO): a grown-up, with the family's own words about them in place of favorites.
          name: child.firstName,
          nickname: child.nickname ?? null,
          callThem: heroName,
          age: `not a child: a grown-up, the grandchildren's ${(child.relationship ?? "grandparent").split("(")[0].trim().toLowerCase()} (see GRANDPARENT HERO)`,
          pronouns: child.pronouns,
          aboutThem: child.about ?? null,
          appearance: ctx.appearance?.hero ?? child.look ?? null,
          starsWith: coStarNames(ctx),
          pet: null,
          bestFriend: null,
        }
      : pet
      ? {
          // A pet star (see PET HERO): an animal, with the family's own words about it in place of favorites.
          name: child.firstName,
          nickname: child.nickname ?? null,
          callThem: heroCallName(child),
          age: `not a child: the family's pet ${heroSpecies(child)}, a real animal (see PET HERO)`,
          species: heroSpecies(child),
          pronouns: child.pronouns,
          aboutThem: child.about ?? null,
          appearance: ctx.appearance?.hero ?? child.look ?? null,
          pet: null,
          bestFriend: null,
        }
      : {
          name: child.firstName,
          nickname: child.nickname ?? null,
          callThem: heroCallName(child),
          age: child.newborn ? "a newborn baby, a few weeks old" : child.age,
          pronouns: child.pronouns,
          favorites: child.favorites,
          appearance: ctx.appearance?.hero ?? null,
          pet: options.includePet && child.petName ? { name: child.petName, type: child.petType ?? "pet" } : null,
          bestFriend: options.includeFriend ? (child.friends[0] ?? null) : null,
        },
    theme: {
      name: theme.name,
      pitch: theme.pitch,
      setting: theme.setting,
      supportingCast: theme.supportingCast,
      storyBeats: theme.storyBeats,
      powerIdeas: theme.powerIdeas ?? null,
      mood: theme.artDirection.mood,
      contentRules: theme.contentRules,
    },
    otherPeopleInTheStory: cast.length
      ? cast.map((m) => ({
          // What every printed word calls them; firstName only says who the parent's notes mean.
          callThem: grand?.coStarIds.has(m.id) ? coStarCall(m, cast) : callThemFor(m, cast),
          firstName: m.name,
          whoTheyAre: whoTheyAre(m, heroName, pet, grand),
          pronouns: m.pronouns,
          about: m.about ?? null,
          appearance: ctx.appearance?.people?.[m.nickname || m.name] ?? m.look ?? null,
          // The parent's own words win; otherwise the base story's part for a grown-up, a younger or an older child,
          // a newborn's part, and none for a pet (it is simply a real animal).
          theirPartInThisStory: [m.part || familyPartFor(theme.familyParts, m, child.age, { heroGrandparent: !!grand }), m.newborn && babyRides(ctx) ? "In the car, buckled in a baby car seat of their own." : ""].filter(Boolean).join(" ") || null,
        }))
      : null,
    family: {
      onlyThesePeople: grand
        ? `The hero (${heroName}) and otherPeopleInTheStory are the whole family in this book. Never invent a grandparent, parent, grandchild or other relative.`
        : pet
        ? `The hero (${heroName}) and otherPeopleInTheStory are the whole family in this book. Never invent a parent, child, sibling or other relative.`
        : "The child and otherPeopleInTheStory are the whole family in this book. Never invent a parent, sibling or other relative.",
      // A grandparent star is a grown-up, and so are the grandparents who star with them: the story's own
      // words say what happens when none of the grown-up kids are added.
      ifNoGrownUp: noGrownUpRule(ctx),
      namesInTheWords: namingRule(ctx),
    },
    storyCentersOn: spotlightName(ctx),
    whatThisStoryIsAbout: options.storyAbout || null,
    // Only a story with pages for them has any (ApprovedWordsSchema), so every other book's details are unchanged.
    dreamsTheFamilyAskedFor: options.dreams?.length ? options.dreams : undefined,
    // A rewrite: the parent read a previous draft and asked for these changes. Follow them closely.
    parentFeedbackOnPreviousDraft: options.storyFeedback
      ? { whatToChange: options.storyFeedback.note, previousTitle: options.storyFeedback.previousTitle ?? null, previousDraftSummary: options.storyFeedback.previousSummary ?? null }
      : null,
    options: {
      storyPages: options.length,
      readingLevel: rule,
      // With no lesson from the parent, a base story builds the trait shown on its card.
      lesson: options.lesson || child.lesson || chosenStarter(ctx)?.trait || null,
      extraInstructionsFromParent: options.instructions || null,
    },
    // Only for a book whose start the family saw before buying it: every other book's details stay as they are.
    ...(ctx.opening ? { startOfTheBookAlreadyMade: openingForWriter(ctx.opening) } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

/** The part of the book that is finished already, as every writing step reads it. */
function openingForWriter(opening: Opening) {
  return {
    rule: `The title and pages 1 to ${opening.pages.length} are finished: the family has read them, seen their pictures and bought this book because of them. The title and those pages stay word for word as they are here. Plan and write everything else so it follows on from them: the same problem, people, place, time of day, objects and voice. Never start the story again on page ${opening.pages.length + 1}, never explain again what those pages already say, and never contradict them.`,
    title: opening.title,
    pages: opening.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })),
    settled: opening.promises,
    howTheRestWasMeantToGo: opening.plan,
  };
}

/** The theme's ready-made story idea the parent picked, if any. */
export function chosenStarter(ctx: StoryContext) {
  return ctx.options.starterId ? ctx.theme.starters?.find((s) => s.id === ctx.options.starterId) : undefined;
}

/** Pages for this book's opening: the chosen story's slow opening if it sets one. */
export function openingPagesFor(ctx: StoryContext): number {
  return openingPageCount(ctx.options.length, chosenStarter(ctx)?.openingPages);
}

/** Words that tell who is speaking: after "Is it there?" they carry on the same sentence. */
const SPEAKING = /^\s+(?:softly\s+|quietly\s+)?(?:said|says|asked|asks|called|calls|whispered|whispers|answered|answers|laughed|laughs|shouted|shouts|cried|cries)\b/;

/** True when a name put between these two pieces of text starts a sentence. */
function startsSentence(before: string, after: string): boolean {
  if (!before.trim() || /["\u201c]$/.test(before) || /[.!?]\s+$/.test(before) || /\.["\u201d]\s+$/.test(before)) return true;
  return /[!?]["\u201d]\s+$/.test(before) && !SPEAKING.test(after);
}

/** The names a plan's sample pages stand in for: the hero, and the first grown-up in the book (or "a grown-up"). */
export function fillPlanNames(text: string, ctx: StoryContext): string {
  const cast = ctx.cast ?? [];
  const grownup = cast.find((m) => m.kind === "grownup");
  const names: Record<string, string> = { child: heroCallName(ctx.child), grownup: grownup ? grownUpCall(grownup, cast) : "a grown-up" };
  return text.replace(/\{(child|grownup)\}/g, (tag: string, who: string, at: number) => {
    const name = names[who];
    return startsSentence(text.slice(0, at), text.slice(at + tag.length)) ? name.charAt(0).toUpperCase() + name.slice(1) : name;
  });
}

/**
 * The chosen story's hard pages with their yes or no questions, names filled in (page 0 is the cover). None for
 * a book whose pages hold other moments than the story's own (pageByPage).
 */
export function hardPagesOf(ctx: StoryContext): Array<{ page: number; ask: string[]; show?: string }> {
  return (pageByPage(ctx)?.hardPages ?? []).map((h) => ({ page: h.page, ask: h.ask.map((q) => fillPlanNames(q, ctx)), ...(h.show ? { show: fillPlanNames(h.show, ctx) } : {}) }));
}

/** The places that ship with the story, for whoever plans the pictures of these pages (all when left out), or "". */
function fixedPlacesRule(ctx: StoryContext, pages?: number[]): string {
  const fixed = fixedPlaces(ctx, pages);
  if (!fixed.length) return "";
  const on = (f: (typeof fixed)[number]) => f.pages!.filter((n) => !pages || pages.includes(n)).map((n) => (n === 0 ? "the cover" : `page ${n}`)).join(", ");
  return [
    "PLACES THAT ARE PAINTED ALREADY. These pictures come with the story, and the illustrator gets them to copy. The app adds them to the places itself, so never list them in places, never describe them in other words and never invent another place for the same spot. Every picture named with one happens in it: its scene's place is that id, its framing keeps the viewpoint the description gives, and its action puts everyone where that view has room for them. No other picture happens in it.",
    ...fixed.map((f) => `- id ${JSON.stringify(f.id)}, ${f.name} (${f.indoor ? "indoors" : "outdoors"}), on ${on(f)}: ${f.look}${f.spots?.length ? ` Its spots, left to right: ${f.spots.map((s) => `${JSON.stringify(s.id)} (${s.at})`).join(", ")}.` : ""}`),
    ...(pages ? [] : ["In the set's states, whoever is in one of them has a where step on its first page with that id as spot (or, where spots are listed, the id of the spot they are at) and their seat or side in value, and a new where step on the page they are somewhere else."]),
  ].join("\n");
}

/** What the picture planner is told of them, for these pages (all when left out). */
function hardPagesRule(ctx: StoryContext, pages?: number[]): string {
  const hard = hardPagesOf(ctx).filter((h) => !pages || pages.includes(h.page));
  if (!hard.length) return "";
  return `THE HARD PICTURES. After painting, someone who sees only the picture answers these questions, and every answer must be a clear yes. Choose each scene's action, framing and mustShow so that the answer can be seen without the words, with nothing that decides it hidden or outside the picture, and plan nothing that makes an answer "no":\n${hard.map((h) => `${h.page === 0 ? "The cover" : `Page ${h.page}`}: ${h.ask.join(" ")}${h.show ? ` Plan it this way: ${h.show}` : ""}`).join("\n")}`;
}

/**
 * The general rules ask for a reason and a link on every page. On a planned story that put a motive in front
 * of events the plan simply states ("It was too pretty to leave behind, so...") and an explanation behind
 * its jokes, which the owner dislikes.
 */
const NO_ADDED_MOTIVES =
  "The planned lines already follow from one another: wherever these instructions ask for a reason, or for a link between pages, what the plan says is enough. Never put a motive in front of an event. When the plan says a child puts the lid back on, write that the child put the lid back on, never that it looked untidy, so the child put it back on. Never add a line after an event or a joke to say what it meant. When a planned line has a joke or a turn, keep it whole and end the page on it. Keep the words that say where someone stands when it keeps them safe (\"from the path\", \"a few steps back\"). The story's rules are for you, so nobody in the story says one aloud. What the solution depends on gets a plain sentence of its own the first time, with the name of whoever has it and no hint that it matters.";

/** What each step does with the approved plan, after the rules every step shares. */
const PLAN_STEP = {
  plan: "Plan each page to hold its planned event, in this order. Only the names, details and family parts change for this child.",
  setup: "The opening is already planned too: your opening pages keep these events on these pages, and so does the rest of the book. Add no new event, conversation or reason to a planned page.",
  opening: `Only pages 1 and 2 are made now. Each holds its planned event, with nothing important left out and nothing added that changes the story, and nothing a later page brings in is said, shown or hinted at. ${NO_ADDED_MOTIVES}`,
  write: `Write each page to hold its planned event, in this order, with nothing important left out, nothing added that changes the story, and no reason explained that the plan leaves out. ${NO_ADDED_MOTIVES}`,
  edit: "Flag as major any planned event that is missing or on the wrong page, unless the rules just above change or merge it. Never ask for a change that adds an event to a planned page, or moves, removes or contradicts one, and never ask for a reason or an answer to be told before the notes allow it. Flag as minor any motive or explanation the words put on a planned event that the plan does not have (\"It looked untidy, so...\"), and ask for it to be cut.",
  rewrite: `Fix the problems without adding an event to a planned page, or moving, removing or contradicting one. If a fix would break the plan, leave the plan's page as it is and fix the words around it. If a fix asks for a reason, a guess or a hint the plan does not have, make the page clearer without it. ${NO_ADDED_MOTIVES}`,
  parent: "The parent's change wins over the plan on the pages they asked about. Every other page keeps its planned event.",
} as const;

/**
 * The editor's last word on a planned story, after the first-time listener's questions: without it, the
 * editor turned those questions into reasons and hints the approved plan leaves out on purpose.
 */
const PLAN_AND_LISTENER =
  "This story's pages were approved one by one, so hold each of the listener's questions against the approved page plan before it becomes an issue. A question the plan answers on a later page, or leaves open, is not an issue. Never ask for a reason, a guess, a hint or an explanation the plan does not have. When a page is confusing, ask for plainer words for what already happens on it. Check that each fix agrees with every other page, and keeps each sample's joke and the whole ending.";

/** Who the plan's lines may be about in this book, and what happens to a line about anyone else. */
function planPeople(ctx: StoryContext): string[] {
  const { child, options } = ctx;
  const cast = ctx.cast ?? [];
  const starIsChild = !heroIsPet(child) && !heroIsGrownUp(child);
  const own = [starIsChild && options.includeFriend ? child.friends[0] : null, starIsChild && options.includePet ? child.petName : null, ...cast.filter((m) => m.kind === "pet").map((m) => m.nickname || m.name)].filter((x): x is string => !!x);
  const kids = cast.filter((m) => m.kind === "child" && !m.newborn).map((m) => m.nickname || m.name);
  const noGrownUp = noGrownUpRule(ctx);
  return [
    `A planned line about a relative, or about the hero's own friend or pet, who is not in this book goes to the hero, or happens without them. The story's own characters keep their planned part${own.length ? `, and so ${own.length > 1 ? "do" : "does"} ${own.join(" and ")}` : ""}. If that is more characters than the story budget allows, the extra ones do less on their page, and that is not a missing event.`,
    ...(kids.length ? [`${kids.join(" and ")} ${kids.length > 1 ? "are real children" : "is a real child"} in this book: the name, and what they do, is introduction enough. Never state or ask for an age or how they are related, unless the parent's own words say it.`] : []),
    ...(cast.some((m) => m.kind !== "pet") ? ["What the book's details give a relative to do is a direction for you, never words to copy. Show them doing it in plain words, only where they could really do it or see it from where they are, and before the page's own joke or turn, not after it. When a part is funny, let the listener hear it or see it (the wrong numbers, counted out loud), never just say that it happened. What they pick up or hold for someone, they give back. When the pages leave no room for a part, or make it untrue, leave it out."] : []),
    ...(noGrownUp ? [`No grown-up from the family is in this book. Wherever the plan, a sample or a note has a grown-up, do this instead, and it is not a missing event: ${noGrownUp}`] : []),
  ];
}

/**
 * What the parent asked for, for the editor: the other steps read it in the book's details, and the editor
 * would otherwise mark a page changed to follow it as a page missing from the plan.
 */
function parentAsked(ctx: StoryContext): string[] {
  const { options } = ctx;
  const asked = [
    options.instructions,
    options.storyAbout && `What this story is about: ${options.storyAbout}`,
    options.storyFeedback && `After reading an earlier draft: ${options.storyFeedback.note}`,
    ...(ctx.cast ?? []).map((m) => m.part && `The part for ${m.nickname || m.name}: ${m.part}`),
  ].filter((x): x is string => !!x);
  return asked.length ? ["The parent asked for this. A page changed to follow it is correct, never a missing event:", ...asked.map((x) => `- ${x}`)] : [];
}

/** The chosen story's page plan, when it has one for this many pages. */
function planOf(ctx: StoryContext): StoryPlan | undefined {
  const plan = chosenStarter(ctx)?.plan;
  return plan?.pages.length === ctx.options.length ? plan : undefined;
}

/** Every sentence of the sample pages the story's maker approved as they sound, with the family's names in. */
export function approvedLines(ctx: StoryContext): string[] {
  return (planOf(ctx)?.samples ?? []).flatMap((s) => fillPlanNames(s.text, ctx).match(/[^.!?]+[.!?]+["']?/g) ?? []).map((x) => x.trim());
}

/** The words this book's plan can't do without, with the family's names in (lib/books/planKept.ts). */
export function planWords(ctx: StoryContext): StoryPlan["mustSay"] {
  const grownup = (ctx.cast ?? []).some((m) => m.kind === "grownup");
  return planOf(ctx)?.mustSay?.flatMap((m) => {
    // With no grown-up in the book, nobody can be asked to name one.
    const any = m.any.filter((w) => grownup || !w.includes("{grownup}")).map((w) => fillPlanNames(w, ctx));
    return any.length ? [{ ...m, any }] : [];
  });
}

/**
 * The story maker's approved page plan, for every step that plans, writes or edits this book ("" when
 * the story has none, or when the book has another number of pages than the plan). The first-time
 * listener never sees it (blindReadPrompt): that reader must not know the plan.
 */
export function approvedPlan(ctx: StoryContext, step: keyof typeof PLAN_STEP): string {
  const words = approvedWords(ctx);
  if (words) return approvedWordsBlock(ctx, words, step);
  const plan = planOf(ctx);
  if (!plan) return "";
  const { attempts } = storyBudget(ctx.options.length, ctx.options.readingLevel, chosenStarter(ctx)?.tries);
  return [
    "APPROVED PAGE PLAN (the story's maker approved it page by page, and this book follows it):",
    ...plan.pages.map((line, i) => `Page ${i + 1}: ${fillPlanNames(line, ctx)}`),
    ...(plan.samples.length
      ? [
          "Sample pages, approved as they sound here:",
          ...plan.samples.map((s) => `Page ${s.page}: ${fillPlanNames(s.text, ctx)}`),
          "On a sample's own page, keep its joke or turn whole, and its last line; tell the rest fresh. Elsewhere, match its sound. This book's reading level comes first, so when a page must be shorter, cut the description and keep the joke, the turn and the last line. The book's own child's name and pronouns always win.",
        ]
      : []),
    ...(plan.notes.length ? ["Notes from the story's maker:", ...plan.notes.map((x) => `- ${fillPlanNames(x, ctx)}`)] : []),
    "The last page keeps every part of its planned event. Words the notes keep need the sentence that gives them their meaning: never cut that one to save space.",
    "When rules disagree: the parent's own notes come first, then this plan, then the story idea and the story beats. The reading level and who the book is for decide how a planned page is told (its words, its length, how much is on it), never whether it happens. Where they say no mystery or nothing to work out, keep the planned pages and tell each one so plainly that it makes sense on its own.",
    `The story budget still counts the failed tries: ${attempts[0] === attempts[1] ? `exactly ${attempts[0]}` : `${attempts[0]} or ${attempts[1]}`}. If this plan holds more, shorten or merge the one the notes say can go, and keep the page order. If it holds fewer, count its own smaller failures as separate tries, whatever the notes count them as. Never add an event to reach the number.`,
    ...planPeople(ctx),
    ...(step === "edit" ? parentAsked(ctx) : []),
    PLAN_STEP[step],
  ].join("\n");
}

/** Each page of a story whose words are approved, with the dreams still to be written marked. */
function approvedPagesText(words: BookWords): string {
  const dream = new Map(words.dreams.map((d) => [d.page, d.dream]));
  return words.pages
    .map((p) =>
      dream.has(p.pageNumber)
        ? `Page ${p.pageNumber} (this family's own dream, ${JSON.stringify(dream.get(p.pageNumber))}, takes the place of the guess on this page): ${p.text}`
        : `Page ${p.pageNumber}: ${p.text}`,
    )
    .join("\n");
}

/** What each step does with approved words: the plan is made from them, and a parent's change is the only thing that alters them. */
const WORDS_STEP: Record<keyof typeof PLAN_STEP, string> = {
  plan: "These words are the book. Plan the spine from them: each page's event is what its words already say, in this order. Add no event, reason, object or person. The one small problem is the crying, and the family trying one thing that does not work is the try that fails.",
  setup: "These words are the book: the opening pages keep exactly these events.",
  opening: "These words are the book. Pages 1 and 2 are exactly the words above, and so is the title: give them back as they are, and make only what else you are asked for (their summaries, pictures and people).",
  write: "These words are the book: write them exactly as they are.",
  edit: "These words are approved: flag nothing about how they are told, only a name, a fact or a person that is wrong for this family.",
  rewrite: "These words are approved: keep every one that has nothing to do with the problems you were given.",
  parent: "The parent's change wins on the pages they asked about. Every other page keeps these words.",
};

/** What every step is told of a story whose words are approved as they are (lib/books/approvedWords.ts). */
function approvedWordsBlock(ctx: StoryContext, words: BookWords, step: keyof typeof PLAN_STEP): string {
  const name = heroCallName(ctx.child);
  return [
    "APPROVED WORDS (the story's maker approved these words as they are, and this book keeps them):",
    approvedPagesText(words),
    `The narrator talks straight to ${name} as "you" on every page, and says the name ${name} only once, near the end. The title is exactly ${JSON.stringify(words.title)}.`,
    "Where the story budget, the story idea or any other rule here disagrees with these words, the words win.",
    WORDS_STEP[step],
    ...(step === "opening" && words.requests.length ? ["This family needs something the approved words don't have. Change page 1 or 2 only where that can't be done on a later page, as little as it takes, and keep every other word:", ...words.requests.map((r) => `- ${r}`)] : []),
  ].join("\n");
}

/** The pages of an approved story that must be written new for this family, and nothing else (withWritten puts them in). */
export function approvedWordsPrompt(ctx: StoryContext, words: BookWords, problems?: string[]): string {
  const name = heroCallName(ctx.child);
  const { list } = words;
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    voiceBlock(ctx),
    "",
    "This story's words were approved by its maker, line by line, and every book keeps them. This is the whole book for this family:",
    approvedPagesText(words),
    "",
    `The narrator talks straight to ${name} as "you", and says the name only where the approved words do.`,
    words.dreams.length
      ? [
          `The family asked for dreams of their own for ${name}. Write these pages new:`,
          ...words.dreams.map((d) => `- Page ${d.page}: ${JSON.stringify(d.dream)}. In place of: ${d.model}`),
          "How a dream's page goes, in this order:",
          "- Where they are, kept from the page it replaces (\"At the second red light\", \"On the bridge\"), then one small thing a newborn really does: a yawn, a sneeze, a squeak, a hiccup, a stretch, a kick, a sigh, a frown, a long look, a loud squawk, a tiny hand that opens or waves. It is what sets off the guess, so choose one that fits the dream, and never one another page already uses.",
          ...(words.alone ? ["- Nobody sits beside the baby in this family: the only grown-up is driving and watching the road. So the small thing is one that can be heard from the front seat (a squeak, a sneeze, a squawk, a sigh, a hiccup, a hum), never a look, a wave or a kick."] : []),
          "- The guess, said by the same person as on the page it replaces, always with \"Maybe\": \"Maybe you'll be ...\" for a job, \"Maybe you'll be the one who ...\" or \"Maybe you'll ...\" for a quality, a place or a thing to love.",
          "- One funny or tender detail that belongs to that dream and nothing else, that a child can picture. The page ends on it: explain nothing after it.",
          `- One to three sentences, about 20 to 35 words. It is a guess, never a promise or a plan. Nothing about money, fame, winning, looks, or what a girl or a boy can be. Real people, brands and teams are never named.${!Object.keys(words.added).length ? "" : words.requests.length ? " Keep the line another child or a pet has at the end of that page, unless what the family asked for below changes it." : " Leave out the line another child or a pet has on that page: it is added afterwards."}`,
          "These show the size and sound (from other books, so use none of their details):",
          "\"At the stop sign, you made a noise like a very small goat. 'Maybe you'll be a vet,' said Daddy, 'and know what every animal is trying to say.'\"",
          "\"The light turned green, and you let out one loud squawk. 'Maybe you'll be a firefighter,' said Daddy. 'You already have the siren.'\"",
          "\"You held on to the end of Mama's sleeve. 'Maybe you'll be the one who saves a seat for the new kid,' said Mama.\"",
          "Write speech in double quotation marks.",
        ].join("\n")
      : "",
    list
      ? `Page ${list.page}: rewrite only its first sentence, so it names every guess in this book in page order, as the approved one does ("There was no singer under it, and no baker, ..."). A dream that is not a job is named in the same playful way ("and nobody saving a seat"). After that sentence, the page ends with exactly these words${words.requests.length ? ", except where what the family asked for below changes them" : ""}: ${list.rest}`
      : "",
    words.requests.length
      ? [
          "This family needs something the approved words don't have:",
          ...words.requests.map((r) => `- ${r}`),
          "Change as little as that takes, on as few pages as it takes, and keep every other word exactly as it is. A change never makes the drive, the crying or the baby less safe: the baby stays buckled in the car, the car is parked while anyone comforts the baby, and the hat comes off indoors.",
        ].join("\n")
      : "",
    `At most ${words.maxWords} words on a page${list ? ` (page ${list.page} may run a little over, for its list)` : ""}. No long dashes.`,
    "Return only the pages you write or change, each with its complete text. Leave dedication and backCoverBlurb empty unless the family's request is about them.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The ready-made story idea the parent picked, as the planner reads it, or "". */
function starterText(ctx: StoryContext): string {
  const starter = chosenStarter(ctx);
  return starter
    ? `The parent chose this story idea. Build the spine on it: keep its problem, the detail it plants at the start, its failed tries (as many as the story budget allows) and the clever idea that solves it, but tell it with ${heroIsPet(ctx.child) ? `the family's ${heroSpecies(ctx.child)} as the hero (see PET HERO)` : heroIsGrownUp(ctx.child) ? `${starsOf(ctx)} as the hero${coStarsOf(ctx).length ? "es" : ""} (see GRANDPARENT HERO)` : "this child as the hero"} and give the people in otherPeopleInTheStory parts within the story budget. The STORY BUDGET and WHO IT'S FOR below come first: if the idea has more failed tries or more named characters than they allow, keep the ones the solution needs and drop or merge the rest (for a three-year-old, keep one failed try). Adapt names, details and the number of pages to this book.\nStory idea "${starter.title}": ${starter.idea}\n`
    : "";
}

/** What each later step does with the story idea, when that is all the story has. */
const IDEA_STEP = {
  setup: "Your opening shows what the idea opens with, and sets up the same problem for the same reason. Never give away the answer early. The pages you plan again keep the idea's tries, its solution and its ending.",
  write: "Write this story and no other: the detail it plants is shown plainly early on, the same things are tried, the same thing solves it, and it ends the same way.",
  edit: "Compare the draft with it. Flag as major a draft that has become another story: another problem, a detail the solution needs that is never planted, another solution, or another ending. Another hero, name, detail, family part or number of pages is right, and so is a try that was merged or left out to fit the story budget. Never ask for a change that leads away from the idea.",
  rewrite: "Fix the problems without leaving this story. If a fix would change its problem, what solves it or how it ends, find a fix that keeps them.",
  verse: "The verse tells this same story: the same problem, tries, solution and ending.",
} as const;

/**
 * The story idea for the steps after the plan, or "": without it nobody later could notice the story
 * drifting away. A story with a page plan or approved words has those instead (approvedPlan).
 */
export function ideaText(ctx: StoryContext, step: keyof typeof IDEA_STEP): string {
  const starter = chosenStarter(ctx);
  if (!starter || !getConfig().HOLD_TO_IDEA || !newSteps(ctx.theme) || approvedPlan(ctx, step === "verse" ? "write" : step)) return "";
  return [
    `THE STORY IDEA this book was chosen for, "${starter.title}": ${starter.idea}`,
    `Hold to this idea. What the parent asked for comes first, then the idea. ${IDEA_STEP[step]}`,
    ...(step === "edit" ? parentAsked(ctx) : []),
  ].join("\n");
}

/** What a book's title may be. */
function titleRule(ctx: StoryContext): string {
  // A child's book keeps its wording exactly; a pet's book names its own star.
  if (heroIsGrownUp(ctx.child)) return `short, includes ${JSON.stringify(titleStars(ctx))} exactly, suits the voice, and has no commas or dashes. A real person in the title goes by their callThem only.`;
  return heroIsPet(ctx.child)
    ? "short, includes the hero's name or nickname (child.callThem), suits the voice, and has no commas or dashes. A real person in the title goes by their callThem only (\"Mom\", never \"Mom Jess\")."
    : "short, includes the child's name or nickname, suits the voice, and has no commas or dashes. A real person in the title goes by their callThem only (\"Mom\", never \"Mom Jess\").";
}

/** What each entry of the character guide says. */
const GUIDE_RULE =
  "For each: name (for a real person, exactly their callThem, for example \"Mom\" or \"Aunt Lily\", never \"Mom Jess\" or \"Mom (Jess)\"; when callThem is null, the one name the words will use); species (exactly what kind of being, with color and size for animals, for example \"a small red fox\" or \"a fluffy white rabbit\", never just \"an animal\"); look (the colors, clothes and accessories they keep for the whole book, and what they do NOT wear, for example \"blue scarf, no glasses, no hat\"; for any person or person-like being, also their hair color and style or \"bald\", beard or none, skin and eye color, and their size next to the hero, so no page has to guess). Use the real people's appearance exactly as given. These never change during the story.";

/** The cover's scene, for each kind of hero. */
function coverSceneRule(ctx: StoryContext): string {
  if (ctx.child.newborn || playsBaby(ctx)) return `${heroCallName(ctx.child)}${playsBaby(ctx) ? ", a baby," : ""} snug and content, held close or lying on a soft blanket, in the setting that hints at the story without spoiling it, with every character's whole head and body in view. The title is printed in its own band above the picture, so the picture needs no empty space for it.`;
  if (heroIsGrownUp(ctx.child)) return `${starsOf(ctx)} in a joyful, proud pose${(ctx.cast ?? []).some((m) => m.kind === "child") ? " with a few of the grandchildren" : ""} in the setting that hints at the story without spoiling it, with every character's whole head and body in view. The title is printed in its own band above the picture, so the picture needs no empty space for it.`;
  if (heroIsPet(ctx.child)) return `${heroCallName(ctx.child)} in a brave, joyful pose on four paws in the setting that hints at the story without spoiling it, with every character's whole head and body in view. The title is printed in its own band above the picture, so the picture needs no empty space for it.`;
  return "the hero in a joyful pose in the setting that hints at the story without spoiling it, with every character's whole head and body in view. The title is printed in its own band above the picture, so the picture needs no empty space for it.";
}

/** Everyone real and the theme's own characters, with how each must look, for the picture plans. */
function castLooks(ctx: StoryContext): string {
  const grandStars = new Set(coStarsOf(ctx).map((m) => m.id));
  return [
    // Same source as the story writer: the look from their character sheet (with any chosen hair length), then the typed look.
    ...(ctx.cast ?? []).map((m) => {
      const name = m.nickname || m.name;
      const look = ctx.appearance?.people?.[name] ?? m.look ?? "drawn from their character reference sheet";
      if (m.kind === "pet") return `${name} (the family ${m.species || "pet"}, a real pet): ${look}`;
      if (m.newborn) return `${name} (newborn baby, a real person): ${look}`;
      if (grandStars.has(m.id)) return `${name} (${m.relationship ?? "grandparent"}, who stars with the hero, a real person): ${look}`;
      if (heroIsGrownUp(ctx.child)) return `${name} (${m.kind === "grownup" ? `${m.relationship ?? "grown-up"} to the grandchildren` : `grandchild${m.age ? `, age ${m.age}` : ""}`}, a real person): ${look}`;
      return `${name} (${m.kind === "grownup" ? (m.relationship ?? "grown-up") : "child"}, a real person): ${look}`;
    }),
    ...ctx.theme.supportingCast.map((c) => `${c.name} (${c.role}): ${c.look}`),
  ].join("\n");
}

/**
 * The start of a book, for a parent who hasn't bought it yet: its title, cover and first pages with
 * their picture plans, in one go. The rest is written later around what comes back (openingForWriter).
 */
export function openingPrompt(ctx: StoryContext, problems?: string[]): string {
  const n = ctx.options.length;
  const vignette = VIGNETTE_STYLES.has(ctx.options.style);
  const slow = openingPagesFor(ctx) > OPENING_PAGES;
  // A story with a plan or words of its own says what these two pages hold.
  const approved = approvedPlan(ctx, "opening");
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    voiceBlock(ctx),
    "",
    starterText(ctx),
    approved,
    budgetText(n, ctx.options.readingLevel, chosenStarter(ctx)?.tries),
    audienceTextFor(ctx),
    "",
    `Make the start of this book: its title, its cover and its first ${OPENING_PAGES} story pages, with the picture plans for them. The family sees exactly this, painted, before they choose the book. The other ${n - OPENING_PAGES} pages are written later around it, so these pages must be finished work, and a whole story must be able to follow from them.`,
    `- plan: first, the whole story in four to six short, plain sentences: how it opens, what goes wrong and why, the try that fails and why, the clever idea that works, and how the end echoes the start. Keep it simple enough for this listener. Nobody but the next writer reads it.`,
    `- title: ${titleRule(ctx)}`,
    `- pages: exactly ${OPENING_PAGES}, numbered 1 to ${OPENING_PAGES}. For each: text, summary, scene, layout and textZone.`,
    ...(approved
      ? ["  - Pages 1 and 2 hold what is approved for them above, told so that a child wants the page turned."]
      : chosenStarter(ctx)?.openingPages
      ? [
          "  - This story opens slowly on purpose. Pages 1 and 2 bring in the first two things its idea and rules open with, in their order, one new thing per page (a person, a habit, a place), led by whoever the rules say leads the start. Page 1 has a first line worth reading aloud, and page 2 follows because of page 1. Nothing has gone wrong yet, and nothing the rules keep for later is said, shown or hinted at.",
        ]
      : [
          `  - Page 1 opens on ${heroCallName(ctx.child)}'s everyday world and what ${heroCallName(ctx.child)} loves or wants, with a first line worth reading aloud. Nothing has gone wrong yet.`,
          slow
            ? "  - Page 2 follows because of page 1 and brings the first small sign of what is coming, so a child wants the page turned. It doesn't explain the problem, solve anything or set off yet: that belongs to the pages after it."
            : "  - Page 2 follows because of page 1 and brings the moment that changes the day, so a child wants the page turned. It doesn't solve anything.",
        ]),
    `  - text is only the words read aloud, finished and in the story's voice. Respect the reading level exactly: ${readingRule(ctx)}`,
    "  - Say who someone is the first time they appear. Not everyone has to be on these pages: bring in only the people this start needs, and leave the others for later pages.",
    "  - summary: what happens on the page, in one sentence.",
    namesReminder(ctx),
    "- promises: up to 8 short facts these words and pictures settle that the rest of the book must keep (an object and its color, the season, where they are, what someone said they would do).",
    `- characters: EVERY character in the cover or in these pages. ${GUIDE_RULE}`,
    "- world: how this story's land looks on every page, in plain color words an illustrator can follow (never hex codes): the ground, the plants, the sky and the light, and what it never looks like. Start from the theme's setting.",
    "- places: the place these pages happen in (two only if the words move from one to another). For each: an id (short, lowercase, with dashes), the name the words use, indoor (true or false), and layout: how it looks from one viewpoint, seen from the side, in at most 60 words, with what stands left, middle and right, near and far, and no people. Leave spots empty.",
    "- Each scene is one clear moment that shows exactly what its page's words say: action (who does what, and where each person is), characters, setting, mood, framing, mustShow (every concrete thing the words say a reader would look for, at least 1 and at most 6), continuity (anything else lasting about the world that must be visible) and place (the id of its place).",
    `  - At most ${OPENING_PEOPLE} people and animals in any one picture, all of them named in that scene's characters with their kind in brackets, exactly as your characters list gives it. Name real people exactly as they are written below, so the illustrator can match their drawings.`,
    "  - Everyone looks the same on the cover and on both pages. Never add glasses, hats or other accessories the characters list doesn't have, and never give an animal another kind.",
    "  - Nothing appears in a picture before the words bring it in. Never ask for text, letters, words, signs or labels in a picture.",
    vignette
      ? '  - Layout: use "fullBleed" and textZone "top" on both pages. The words sit above one small picture that floats on the page, so frame each scene as a small, airy moment with space around it, and never plan open sky or empty ground for words.'
      : '  - Layout: page 1 is "fullBleed" (the picture fills the page and the words sit over it at the textZone, so leave calm, uncluttered space there: "top" or "bottom"). Page 2 is "fullBleed", or "imageTop" with textZone "bottom" (the picture above, the words under it) when it has more words. Never a spread.',
    `- coverScene: ${coverSceneRule(ctx)}`,
    fixedPlacesRule(ctx, [0, 1, 2]),
    hardPagesRule(ctx, [0, 1, 2]),
    "",
    `Theme mood for the pictures: ${ctx.theme.artDirection.mood}.`,
    newbornSceneRule(ctx),
    petSceneRule(ctx),
    "Characters as they must look:",
    castLooks(ctx),
    "Only the people listed here are real family. Never add a parent, brother, sister or other relative to a scene. A grown-up who is not listed above (the words say only \"a grown-up\") is shown only partly: hands, back or from behind, never a clear face.",
    ctx.appearance?.hero ? `${heroCallName(ctx.child)} (the hero): ${ctx.appearance.hero}` : "",
    "",
    "Before answering, read the two pages aloud in your head as if you had never seen the plan, and fix anything a child would not follow.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The most people and animals in one picture of a book's opening: they are painted once, without the checks a bought book gets. */
const OPENING_PEOPLE = 4;

export function outlinePrompt(ctx: StoryContext, problems?: string[]): string {
  const n = ctx.options.length;
  const aud = audienceFor(ctx.options.readingLevel);
  // The failed tries come from the same budget the plan is checked against, so the two never disagree.
  const b = storyBudget(n, ctx.options.readingLevel, chosenStarter(ctx)?.tries);
  const fails = b.attempts[0] === b.attempts[1] ? `exactly ${b.attempts[0]}` : `${b.attempts[0]} or ${b.attempts[1]}`;
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    voiceBlock(ctx),
    "",
    starterText(ctx),
    approvedPlan(ctx, "plan"),
    budgetText(n, ctx.options.readingLevel, chosenStarter(ctx)?.tries),
    audienceTextFor(ctx),
    "",
    `Plan the story spine before any words are written. The book has exactly ${n} story pages.`,
    `- kidSummary: first, the whole story in ${aud.summary} ${aud.listener} could say back,` +
      " in order, using \"wants\", \"but\", \"because\" and \"so\". The shape, not the words: \"[Hero] loves [something]. But one day [problem], because [reason], so [hero] wants [goal]. [Hero] tries [a try], but [why it fails]. So [hero] [uses the thing set up earlier], and [ending].\" Write one \"tries ..., but ...\" sentence for each failed try in attempts. If you can't say it this simply, the story is too complicated: simplify it before planning the pages.",
    `- title: ${titleRule(ctx)} premise: one line.`,
    "- worldRule: how the magic or situation in this world works, in one or two plain sentences, including why the obvious quick fix will not work.",
    "- problem: what goes wrong and WHY, in kid logic. goal: what the hero wants because of it.",
    `- attempts: ${fails} ${b.attempts[1] === 1 ? "try that fails" : "tries that fail"} (the story budget's number), each with the clear reason it fails. Do not list the try that works. turningPoint: the idea or choice that changes things (it must use something set up earlier). resolution: how the problem is solved by the hero.`,
    "- lessonShown: the choice that shows the lesson (empty if there is no lesson). endingEcho: how the last page echoes the first.",
    "- setups: every object, character or ability the plot relies on, with the page where it is set up and the page where it pays off (set up first).",
    "- continuity: lasting visual facts the illustrator must keep (world changes, recurring props, who travels with the hero) with the page range they apply to. One short sentence per fact.",
    `- characters: EVERY character who appears on more than one page, including the hero, the pet, friends, the real people and the theme's characters. ${GUIDE_RULE}`,
    `- pages: exactly ${n} pages numbered 1 to ${n}. For each: the beat (a short label), a one or two sentence summary, causeFromPrevious (how it follows from the page before; empty only for page 1), the characters present, and visualState (what the world looks like on that page).`,
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The setup agent: plans how the story begins so the journey has a reason. */
export const SETUP_SYSTEM_PROMPT = `You are a picture-book story consultant who specializes in openings. Parents have told us our stories jump into the adventure too fast: the reader doesn't know the hero yet, or why the hero sets off. Your job is to plan the opening pages so the journey has a clear, personal reason.

How great picture books begin:
- Meet the hero in their everyday world first: a specific place, a routine, the people or animals around them, and something they love or want. Concrete and visual, never a list of facts ("Every morning, Ava raced her paper boats down the garden stream" beats "Ava was five and liked boats").
- Then "One day..." something disrupts that world. Show its cause in kid logic.
- Make it personal: the problem touches what the hero loves or someone the hero cares about. Say why it matters to them.
- Give the hero, not a grown-up, the reason to act: the grown-ups can't, aren't there, or the hero has the one thing that helps. Rule out the easy fix in a sentence.
- The hero decides to go. A short line of dialogue or a brave choice is better than being swept along.
- Plant one or two small details in the opening (a skill, an object, a promise) that pay off later.
- Keep it brisk: each opening page is one clear moment an illustrator can draw. The opening sets up the story; it never stalls it.
- Keep the real people warm and true to what the parent wrote, the theme's world and characters, and the reading level. Call each real person only by their callThem, never a family word joined to a first name. Characters keep the species and looks in the spine's character list.`;

export function setupPrompt(ctx: StoryContext, outline: Outline, problems?: string[]): string {
  const n = ctx.options.length;
  const k = openingPagesFor(ctx);
  const slow = !!chosenStarter(ctx)?.openingPages;
  const { setup: _old, ...spine } = outline;
  void _old;
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    "Here is the story spine the writer will follow:",
    JSON.stringify(spine, null, 2),
    "",
    approvedPlan(ctx, "setup"),
    ideaText(ctx, "setup"),
    budgetText(n, ctx.options.readingLevel, chosenStarter(ctx)?.tries),
    audienceTextFor(ctx),
    "",
    `The book has ${n} story pages. Plan the opening: pages 1 to ${k}. The adventure itself starts on page ${k + 1}, so your page ${k} must lead straight into the adventure's first beat.`,
    `If the spine's first pages already jump into the adventure, give the reader the setup first and move that action to page ${k + 1} or later. If those first pages hold an event the later pages rely on, keep it in your opening.`,
    slow ? "This story opens slowly on purpose: bring in one new thing per opening page (a person, a habit, a place), in the order the story idea and this story's rules give, before anything goes wrong." : "",
    "- homeWorld: the hero's everyday world before anything goes wrong (place, routine, who is around).",
    "- heroWant: what the hero loves or wants, shown in the opening. innerNeed: what they grow in (tie it to the lesson if there is one; empty if none).",
    "- incitingIncident: the \"One day...\" event and its cause. whyItMatters: why it matters to this hero personally. whyTheHero: why the hero (not a grown-up) acts, and why the easy fix won't work.",
    "- decision: the moment the hero chooses to go.",
    `- journeyStartsOnPage: ${k + 1}.`,
    "- plants: one to three opening details that pay off later in the spine (name the later page if you can).",
    `- openingPages: exactly pages 1 to ${k}, with beat, summary, causeFromPrevious (empty for page 1), characters and visualState. Page 1 is the hero's everyday world (never the disruption).${k >= 4 ? " Spend the first two pages on the everyday world and the want." : ""} The disruption comes on page ${Math.max(2, k - 1)} at the latest, and page ${k} ends with the hero's decision.`,
    `- pages: EVERY page, 1 to ${n}, as the writer should follow them: pages 1 to ${k} exactly as in openingPages, then the rest of the spine's pages adjusted so they follow naturally from your opening (keep their events and order, fix any link that no longer fits, and drop anything the opening already covered). Each page needs causeFromPrevious except page 1.`,
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

export function manuscriptPrompt(ctx: StoryContext, outline: Outline, problems?: string[]): string {
  const n = ctx.options.length;
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    "Here is the story spine to follow:",
    JSON.stringify(outline, null, 2),
    "",
    voiceBlock(ctx),
    "",
    approvedPlan(ctx, "write"),
    ideaText(ctx, "write"),
    `Write the whole story now, as one continuous manuscript split into exactly ${n} pages. Write only the words a reader will read aloud; no picture instructions.`,
    `- Respect the reading level exactly: ${readingRule(ctx)}`,
    outline.kidSummary.length
      ? "- Every sentence of kidSummary must happen clearly in the words, on a page a listener can point to: a child who only hears the story (never sees the plan or the pictures) must be able to say it back. " +
        (lightReasons(ctx)
          ? "Say a reason only where a child needs it to follow the plot, and say it once; don't explain jokes, small details or things the pictures show."
          : "Say the reasons out loud in the words (\"because...\", \"so...\"); never leave them only in the plan.")
      : "",
    budgetText(n, ctx.options.readingLevel, chosenStarter(ctx)?.tries),
    audienceTextFor(ctx),
    "- The story comes first and the voice second: if a rhyme would force nonsense or a filler word, choose a near-rhyme or a plain line instead.",
    "- Make every page follow from the one before, state the world's rule before it matters, and set up everything before it is used, exactly as the spine plans.",
    outline.setup
      ? `- Pages 1 to ${outline.setup.journeyStartsOnPage - 1} are the opening, planned in setup: show the hero's everyday world and what they love, then the disruption, why it matters to them and their decision to go, before the adventure starts on page ${outline.setup.journeyStartsOnPage}. Plant setup.plants on those pages.`
      : ctx.child.newborn
        ? `- Open on ${heroCallName(ctx.child)}'s cozy everyday world and what ${heroCallName(ctx.child)} loves before anything goes wrong.`
        : "- Open on the hero's everyday world and what they love before anything goes wrong; make clear why they set off before the adventure begins.",
    "- Keep lasting visual changes in the words on every page until they end, so the pictures can show them.",
    "- Keep every character exactly as the spine's characters list describes them: same kind of animal, same colors, same clothes and accessories on every page. Never mention a feature (like glasses or a hat) a character doesn't have.",
    namesReminder(ctx),
    ctx.options.dedication
      ? `- dedication: use exactly ${JSON.stringify(ctx.options.dedication)}`
      : heroIsGrownUp(ctx.child)
        ? `- dedication: a short, warm thank-you to ${starsOf(ctx)} from the family who made the book (one or two lines, in the voice). It may be signed from all the grandkids together, never as Mom, Dad or one relative.`
        : heroIsPet(ctx.child)
        ? `- dedication: a short, warm dedication to ${heroCallName(ctx.child)}, the family's ${heroSpecies(ctx.child)}, from the family who made the book (one or two lines, in the voice). Never sign it as Mom, Dad or another relative.`
        : "- dedication: a short, warm dedication to the child from the grown-up who made the book (one or two lines, in the voice). Never sign it as Mom, Dad or another relative, and never call the child \"my\" or \"our\" child.",
    "- backCoverBlurb: two or three sentences or a short verse, in the voice, no spoilers.",
    "Before answering, read the whole story aloud in your head from page 1 to the end and fix anything a child would not follow.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The editor, judging for the book's own listener (a three-, five- or seven-year-old). */
export function editorSystemPrompt(level: ReadingLevel, theme?: StoryContext["theme"]): string {
  return (theme ? systemFor(theme, EDITOR_SYSTEM_PROMPT) : EDITOR_SYSTEM_PROMPT).replaceAll("a five-year-old", audienceFor(level).listener);
}

/** The blind reader, listening as the grown-up of the book's own listener. */
export function blindReaderSystemPrompt(level: ReadingLevel): string {
  const who = audienceFor(level).listener.replace(/^a /, "");
  return BLIND_READER_SYSTEM_PROMPT.replace("a bright five-year-old's grown-up", `a bright ${who}'s grown-up`);
}

/**
 * Names the wording of the two judges that scoreStory reuses (the first-time listener and the
 * editor). Change it whenever their prompts change: the story scorecard saves it, and a
 * comparison with a run scored by other wording says the ruler moved too. To compare stories
 * written before and after a change, score both with one checkout's judges (scripts/story-judge.ts).
 */
export const STORY_JUDGE_VERSION = "2027-01-01: the editor holds a story without a page plan to its idea, never asks for a content rule to be said, and has a note for quiet wisdom; before that, 2026-12-30: ages 2 to 4 judged at 15 to 30 words a page; major only for plot gaps, the listener not pushed to find confusion; the editor sees the story's own rules; family go by what the child calls them; a family title with its name (Aunt Lily) is never flagged";

/** The blind reader: hears only the words, never the plan, and retells the story. */
export const BLIND_READER_SYSTEM_PROMPT = `You are a bright five-year-old's grown-up, listening to a picture book read aloud for the very first time. You have NOT seen any plan, pictures or notes: only the words below. Retell the story honestly, exactly as you understood it from the words, then list every moment where a child listening would be lost.

Be strict and literal:
- If a reason is never said in the words, you don't know it. Write "not said" rather than guessing.
- If a character appears without being introduced, or does something for no reason you can see, that is confusing. Mom, Dad, Grandma and other family words need no introduction.
- If something is used (an object, an ability, a rule) that was never mentioned before, that is confusing.
- If a page doesn't follow from the one before, ask what you'd ask out loud ("Wait, where did the boat come from?").
Keep each answer short and plain.`;

/** "a 5-year-old", or "a newborn baby" (never "a 0-year-old"). A pet's book is for its listener ("a seven-year-old"). */
function heroAgeWords(ctx: StoryContext) {
  if (heroIsPet(ctx.child) || heroIsGrownUp(ctx.child)) return audienceFor(ctx.options.readingLevel).listener;
  return ctx.child.newborn ? "a newborn baby" : `a ${ctx.child.age}-year-old`;
}

export function blindReadPrompt(ctx: StoryContext, pages: Array<{ pageNumber: number; text: string }>): string {
  return [
    `A picture book for ${heroAgeWords(ctx)}, read aloud. The words, page by page:`,
    "",
    manuscriptText(pages),
    "",
    "Retell it: whatTheHeroWanted, whatWentWrong, whyItWentWrong, the tries that didn't work and why, howItWasSolved and howItEnded, each in one short sentence (\"not said\" when the words never say). Then confusing: every moment a listening child would be lost, with the page (0 for the whole book) and the question they'd ask. Leave the list empty when nothing is unclear.",
  ].join("\n");
}

/**
 * The last read of the finished words (LAST_READ), in two steps: two readers who have heard nothing of the plan find
 * the sentences that would make a listener stop, then a writer who knows the plan puts right those sentences and no
 * others (lib/books/lastRead.ts puts them in). No reader suggests anything: asked to improve a story, they cut its
 * jokes. One minds who, which and where, and writes down each small word and what it means. The other minds how each
 * sentence sounds and whether it is true, and writes down every one. Asked only for the trouble, both saw half of it.
 */
export function whoReadSystemPrompt(level: ReadingLevel): string {
  return `You check the small words of a picture book before it is read aloud to ${audienceFor(level).listener}. You have only the words: no plan and no pictures. A listener can't look back, so each word has to be clear the moment it is heard.

Go through the book page by page and write down, in order:
- each person, animal or creature the first time it is named, except the one the book is about
- each "she", "he", "her", "his", "him", "it", "its", "they", "them", "their", "there", "here", "one", "the other", "the top", "the end" and the like in the story's own sentences (not inside what someone says), when it points at something outside its own sentence, or when two people or things it could mean have just been spoken of
- each time of day or day a page opens with

For each:
- page, and sentence: the whole sentence it is in, copied exactly letter for letter.
- word: the word or name.
- means: who, what, where or when it is, in a few words. For a name: who that is to the others, and only if the words have said so by then.
- clear: false when the last person or thing spoken of is not the one it means, or a listener would have to think back or wait to know, or it could be another day. For a name: false when the words up to there don't tell who it is. Mom, Dad, Grandma and other family words are always clear, and so is a name that comes with its kind ("Toffee, a small brown pony"). False for a grown-up, a hand or a voice that is suddenly there and nobody's.

"Nell's aunt poured the tea. She put a hand on her arm." Whose arm? clear is false. "The cat got there first. It sat on the very top." The top of what? clear is false unless the sentence before names it. Be strict, and be fair: most are clear.`;
}

export function whatReadSystemPrompt(level: ReadingLevel): string {
  return `You are a kind, tired grown-up who will read a picture book aloud at bedtime to ${audienceFor(level).listener}. You have only the words: no plan, no pictures and nobody to ask. Go through the book in order and put down every sentence of the story, one by one, leaving none out. Say each one in your head the way you would say it aloud, remembering which page told you about each person, place and thing.

For each sentence:
- page, and sentence: copied exactly letter for letter.
- kind, one of:
  - "fine": most are. Also fine: a joke nobody explains, something left for the picture, a question a later page answers, a quiet or very short sentence, make-believe, and anything you would only have put differently.
  - "explains": it gives the reason for something the story shows just before or just after, tells why something works before or after it works, or names a lesson or a feeling the page already shows. ("His loud feet had scared them." "Magnets find iron, and the keys were iron.")
  - "stumbles": you would trip over it, or have to say it again: the opening words belong to the wrong thing ("On her steps, the breeze flipped her hat": the breeze is not on the steps), a word is doubled ("flat with the flat edge"), it slips into another tense, it runs two things together that don't join ("No bird had come, so Swoop!"), it says the same thing twice, it lists clothes, or it sounds like a note to the illustrator ("a hand waved").
  - "untrue": another page says otherwise, somebody knows what nobody told them, a thing or a person is somewhere they can't be, or something that matters turns up that no page mentioned.
  - "stray": it cuts into what is going on, or singles out a person or a thing that nothing before or after picks up.
- why: for "fine", leave it empty. For the others, the question or the trouble in one short line.

Be fair, and don't be kind: a book has a few that aren't fine.`;
}

export function lastReadPrompt(ctx: StoryContext, pages: Array<{ pageNumber: number; text: string }>): string {
  return ["The words, page by page:", "", manuscriptText(pages)].join("\n") + (heroIsPet(ctx.child) || !ctx.child.age ? "" : `\n\nThe child in it is about ${ctx.child.age}.`);
}

export const LAST_MEND_SYSTEM_PROMPT = `You put the last touches to a picture book that is finished and approved: what happens, on which page and in what voice is settled. Someone who had never heard it read it aloud and stopped at a few sentences. You answer each of their questions inside the sentence where they stopped, and you change nothing else.

For each one:
- sentence: copied exactly as they gave it.
- better: the same sentence with the answer in it. Add or change as few words as you can, and keep its event, its joke, its rhythm and its place on the page. It may become two short sentences.
- Say who someone is from what you are told about them. When you are not told how they are related, don't guess a relation and never say an age: show it ("Sam, who was smaller than Nell and did everything she did, squeezed in").
- When "she", "it" or "there" was the trouble, say the name or the thing. When it was the day, say when ("The very next morning").
- When the question is why the sentence is there at all, or whose hand or voice it is, and no other page needs it, cut it. Never answer it with "a grown-up" or anyone else no earlier page has: that only brings in a stranger. When the trouble is that a sentence explains, cut it, unless the plan below has that very fact on that page: then give the fact to someone to say, or say it without its "so" or "because".
- Keep it short and easy to say. Never answer with "because" or "for": put the fact in plainly, or change the line so the question doesn't come up.
- Use only facts from the words, the people and the plan below. Bring in nothing new that a later page would need to know. Give no secret away before its page. Explain no joke and name no lesson. Never use a long dash.
- Set cut to true only for a sentence that singles out someone or something no other page needs, or only explains, when the page reads whole and every "she", "he" and "it" is still clear without it.
- Leave better empty and cut false when the sentence can't be put right this way, or is right as it is because the plan needs it: then it stays as it was.`;

/**
 * The pages the last read changed, heard once more: a mend looks at its own sentence, and what it changed can leave
 * the next one saying the same thing twice ("Mom was waving. It was Mom."), or pointing at a line that is gone.
 */
export function seamSystemPrompt(level: ReadingLevel): string {
  return `You read a picture book aloud to ${audienceFor(level).listener}. A few of its pages were just touched up, one sentence at a time, by somebody who did not read the page again. You are the one who does. You see each of those pages as it was and as it is now, after the whole book.

For every page you are given, go through its sentences as they are now, in order, and put down each one:
- page, and sentence: copied exactly, as it is now.
- says: what "she", "it", "then", "so", "both" or any such word in it points at, or what it tells that the sentence before did not, in a few words.
- fits: false when it says again what the sentence before or after says or repeats its words ("Baking needed four red cups. Four red cups lived in the drawer."), answers a question nobody asks any more ("Mom was waving. It was Mom."), points at something that is no longer said ("before then", when no time is left on the page), opens with a "So", "But" or "Then" that nothing leads to, or is stiff to say where the old one was not. Compare with the page as it was: what the old words gave a listener and the new ones don't is missing.
- better: only when fits is false, the sentence put right in as few words as you can, which may be the old sentence again, or give back in a few words what was lost. Bring in nothing that neither page has. Never use a long dash.
- cut: true only when fits is false and the page is whole and clear without it.

Be exact. Most sentences fit.`;
}

export function seamPrompt(before: Array<{ pageNumber: number; text: string }>, now: Array<{ pageNumber: number; text: string }>, changed: number[]): string {
  const at = (pages: typeof now, n: number) => pages.find((p) => p.pageNumber === n)?.text ?? "";
  return ["The whole book as it is now:", "", manuscriptText(now), "", "The pages that were touched up:", ...changed.flatMap((n) => ["", `Page ${n} as it was: ${at(before, n)}`, `Page ${n} now: ${at(now, n)}`])].join("\n");
}

export function lastMendPrompt(ctx: StoryContext, outline: Outline, pages: Array<{ pageNumber: number; text: string }>, stops: Array<{ page: number; sentence: string; question: string }>): string {
  const cast = ctx.cast ?? [];
  const hero = heroCallName(ctx.child);
  const pet = heroIsPet(ctx.child);
  const grand = heroIsGrownUp(ctx.child) ? { coStarIds: new Set(coStarsOf(ctx).map((m) => m.id)) } : undefined;
  const plan = planOf(ctx);
  return [
    `Who is in it. ${hero} is the hero${pet ? ` and the family's real ${heroSpecies(ctx.child) ?? "pet"}` : ""}.`,
    ...cast.map((m) => `- ${callThemFor(m, cast) ?? m.name}: ${whoTheyAre(m, hero, pet, grand)}`),
    ...outline.characters.filter((c) => !cast.some((m) => c.name === (callThemFor(m, cast) ?? m.name) || c.name === m.name) && c.name !== hero).map((c) => `- ${c.name}: ${c.species}`),
    noGrownUpRule(ctx) ? `About grown-ups: ${noGrownUpRule(ctx)}` : "",
    ctx.theme.contentRules.length ? `What this story never breaks (for you, never words for the book): ${ctx.theme.contentRules.join("; ")}` : "",
    ...(plan ? ["", "The approved plan:", ...plan.pages.map((line, i) => `Page ${i + 1}: ${fillPlanNames(line, ctx)}`), ...plan.notes.map((x) => `- ${fillPlanNames(x, ctx)}`)] : []),
    "",
    `Reading level: ${readingRule(ctx)}`,
    "",
    "The finished words:",
    manuscriptText(pages),
    "",
    "Where the reader stopped:",
    ...stops.map((s) => `- Page ${s.page}: ${JSON.stringify(s.sentence)} They asked: ${s.question}`),
  ].join("\n");
}

/** The retelling as plain text, for the editor and the story lab. */
export function retellingText(r: BlindRead): string {
  const tries = r.tries.map((t) => `${t.what} (failed: ${t.whyItFailed || "not said"})`).join("; ");
  return [
    `Wanted: ${r.whatTheHeroWanted}`,
    `What went wrong: ${r.whatWentWrong} Why: ${r.whyItWentWrong}`,
    tries ? `Tries: ${tries}` : "Tries: none",
    `Solved: ${r.howItWasSolved}`,
    `Ending: ${r.howItEnded}`,
    r.confusing.length ? `Confusing: ${r.confusing.map((c) => `${c.page ? `page ${c.page}` : "book"}: ${c.question}`).join(" | ")}` : "Confusing: nothing",
  ].join("\n");
}

/** Writes the whole manuscript again after serious problems, so fixes don't leave seams between pages. */
export function fullRewritePrompt(
  ctx: StoryContext,
  outline: Outline,
  pages: Array<{ pageNumber: number; text: string }>,
  issues: Array<{ page: number; problem: string; fix: string }>,
  problems?: string[],
): string {
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    "The story spine:",
    JSON.stringify(outline, null, 2),
    "",
    voiceBlock(ctx),
    "",
    "Your draft:",
    manuscriptText(pages),
    "",
    "The editor and a first-time listener found these problems:",
    issues.map((i) => `- ${i.page ? `Page ${i.page}` : "Whole book"}: ${i.problem} Fix: ${i.fix}`).join("\n"),
    "",
    approvedPlan(ctx, "rewrite"),
    ideaText(ctx, "rewrite"),
    unsaidRules(ctx, "write"),
    `Write the whole story again, all ${ctx.options.length} pages, fixing every problem. Keep what already works (good lines, the voice, the ending), but make the story flow as one piece from page 1 to the end: every page follows from the one before, ${lightReasons(ctx) ? "every reason a child needs to follow the plot is said once in the words" : "every reason is said in the words"}, and every sentence of kidSummary happens on a page.`,
    `- Respect the reading level exactly: ${readingRule(ctx)}`,
    budgetText(ctx.options.length, ctx.options.readingLevel, chosenStarter(ctx)?.tries),
    audienceTextFor(ctx),
    namesReminder(ctx),
    ctx.options.dedication ? `- dedication: use exactly ${JSON.stringify(ctx.options.dedication)}` : "- dedication: keep the current one unless it no longer fits.",
    "- backCoverBlurb: keep the current one unless the story changed.",
    "Before answering, read it aloud in your head as if you had never seen the plan, and fix anything a child would not follow.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Turns a finished prose story into verse in the book's voice, keeping every plot fact. */
export function versifyPrompt(ctx: StoryContext, outline: Outline, pages: Array<{ pageNumber: number; text: string }>, problems?: string[]): string {
  return [
    "Here are the details for this book:",
    describeContext(ctx),
    "",
    voiceBlock(ctx),
    petHeroBlock(ctx),
    grandparentHeroBlock(ctx),
    "",
    "Here is the finished story in plain prose. Its logic has been checked: a child can follow it.",
    manuscriptText(pages),
    "",
    "The story in a few sentences (every one must still come through):",
    outline.kidSummary.map((s) => `- ${s}`).join("\n") || "(see the story above)",
    "",
    ideaText(ctx, "verse"),
    `Now turn it into verse in the voice above, page for page (exactly ${ctx.options.length} pages, same page breaks).`,
    "- Keep every event, every reason (\"because\", \"so\", \"but\") and every character introduction. The rhyme serves the story: if a rhyme would change what happens, drop a fact or add a reason that isn't there, use a near-rhyme or a plain line instead.",
    "- No filler words picked for the sound, no twisted word order, no new characters, objects or events.",
    namesReminder(ctx),
    `- Respect the reading level: ${readingRule(ctx)}`,
    "- Return an empty dedication and backCoverBlurb to keep the current ones, or a short verse version of the blurb.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

function manuscriptText(pages: Array<{ pageNumber: number; text: string }>): string {
  return pages.map((p) => `Page ${p.pageNumber}:\n${p.text}`).join("\n\n");
}

export function editorPrompt(ctx: StoryContext, outline: Outline, pages: Array<{ pageNumber: number; text: string }>, blind?: BlindRead): string {
  return [
    `This is a draft picture book for ${heroAgeWords(ctx)} (${readingRule(ctx)}), in the "${voiceFor(ctx.options).label}" voice.`,
    editorNote(ctx) ? `About this voice: ${editorNote(ctx)}` : "",
    ctx.theme.contentRules.length ? `This story's own rules (the draft must keep them; never ask for a change that breaks one): ${ctx.theme.contentRules.join("; ")}` : "",
    unsaidRules(ctx, "edit"),
    approvedPlan(ctx, "edit"),
    ideaText(ctx, "edit"),
    audienceTextFor(ctx),
    // A newborn's book is meant to be babyish: it is judged by the NEWBORN HERO rules above instead.
    babyGrows(ctx)
      ? `Judge this book by the GROWING BABY rules above and this story's own rules: ${heroCallName(ctx.child)} never chooses, sets off, tries or solves anything, so never ask for that. Flag as an issue any page where ${heroCallName(ctx.child)} walks, talks in words or does something a baby in the first year can't, or sits up or crawls before the words have ${heroCallName(ctx.child)} grow, and anything too complicated, too long or worrying.`
      : ctx.child.newborn
      ? `Judge this book by the NEWBORN HERO rules above: ${heroCallName(ctx.child)} never chooses, sets off, tries or solves anything, so never ask for that; the people around ${heroCallName(ctx.child)} solve the problem. Flag as an issue any page where ${heroCallName(ctx.child)} does something a newborn baby can't (walks, crawls, talks, sits up alone or holds something), and anything too complicated, too long or worrying.`
      : heroIsGrownUp(ctx.child)
        ? `Judge this book by the GRANDPARENT HERO rules above and this story's own rules. Here the hero is a grown-up: never flag that a grown-up acts, decides or solves the problem when it is ${starsOf(ctx)}, and never ask for a grandchild to solve it instead. Flag as major any page where a grandparent is frail, forgetful, grumpy or the joke is about being old${coStarsOf(ctx).length ? `, and as major (page 0) a story where ${coStarNames(ctx).join(" or ")} vanishes for pages or only watches and hands things over` : ""}. Flag as minor any grandchild in otherPeopleInTheStory the words never mention. Also flag any page or plot choice that doesn't fit that listener (too complicated, too babyish, too long or too scary for this age).`
      : heroIsPet(ctx.child)
        ? `Judge this book by the PET HERO rules above and this story's own rules. Flag as major any page where ${heroCallName(ctx.child)} talks, asks or answers in words, reads, uses paws like hands, stands up like a person, or wears something the character sheet lacks and the words never give${newSteps(ctx.theme) ? `, and as major (page 1) words that never say what kind of animal ${heroCallName(ctx.child)} is` : ""}. Never ask for ${heroCallName(ctx.child)} to say a plan aloud: a companion or the narrator says it. Also flag any page or plot choice that doesn't fit that listener (too complicated, too babyish, too long or too scary for this age).`
        : "Flag as an issue any page or plot choice that doesn't fit that listener (too complicated, too babyish, too long or too scary for this age).",
    "The author's plan:",
    JSON.stringify({ kidSummary: outline.kidSummary, setup: outline.setup ? { homeWorld: outline.setup.homeWorld, heroWant: outline.setup.heroWant, incitingIncident: outline.setup.incitingIncident, whyItMatters: outline.setup.whyItMatters, whyTheHero: outline.setup.whyTheHero, decision: outline.setup.decision } : undefined, worldRule: outline.worldRule, problem: outline.problem, goal: outline.goal, attempts: outline.attempts, turningPoint: outline.turningPoint, resolution: outline.resolution, lessonShown: outline.lessonShown, setups: outline.setups, continuity: outline.continuity, characters: outline.characters }, null, 2),
    ctx.appearance?.hero ? `How ${heroCallName(ctx.child)} looks (from the character sheet; the words must never contradict it): ${ctx.appearance.hero}` : "",
    ctx.opening
      ? `The title (${JSON.stringify(ctx.opening.title)}) and pages 1 to ${ctx.opening.pages.length} are finished and can't be changed: the family has read them and bought this book because of them. Never give an issue for those pages. When something in them needs more, give the issue on the first later page whose words can say it, and flag any later page that contradicts them, repeats them or starts the story again.`
      : "",
    realPeopleLine(ctx),
    "",
    "The draft:",
    manuscriptText(pages),
    "",
    blind
      ? [
          "",
          "A reader who has NEVER seen the plan heard the draft read aloud and retold it like this:",
          retellingText(blind),
          "",
          lightReasons(ctx)
            ? "You know the plan, so you will fill gaps the listener can't: trust the listener. Compare their retelling with kidSummary and the plan. Every part of kidSummary they missed or got wrong, and every moment where they could not follow what happens, is a \"major\" issue on the page where the words need to say more. A reason they call \"not said\" is major only if the plot can't be followed without it; leave jokes, small details and make-believe rules unexplained."
            : "You know the plan, so you will fill gaps the listener can't: trust the listener. Compare their retelling with kidSummary and the plan. Any part of kidSummary they missed or got wrong is a \"major\" issue on the page where the words need to say more, and so is any reason they call \"not said\" or any confusing moment that touches the problem, the tries or the solution. A \"not said\" for a reason the plan doesn't have either (a toddler story's simple problem), or a question that doesn't change what happens, is \"minor\". Skip any question the words already answer plainly.",
          "retellingMatch: 0 to 1, how much of kidSummary came through in their retelling (1 = all of it, clearly).",
        ].join("\n")
      : "retellingMatch: 1 if a child would retell kidSummary from the words alone, lower if not.",
    approvedPlan(ctx, "edit") ? PLAN_AND_LISTENER : "",
    "Review the draft against your checklist and return your verdict, a one or two sentence overall read, retellingMatch, and the issues.",
  ].filter(Boolean).join("\n");
}

/** The real grown-ups by the only names the words may use, for the editor ("" with no grown-up). */
function realPeopleLine(ctx: StoryContext): string {
  const people = realPeopleForEditor(ctx);
  return people.length
    ? `The real people and the only names the words may use for them: ${people.join(", ")}. A family word like Mom, Dad or Grandma already introduces them: never ask for a first name to be added, and flag as minor any page that puts a first name right after a family word, unless this list names them that way (a name in this list is always right).`
    : "";
}

/** A parent's change to a range of pages while they review the story. */
export interface ParentEdit {
  from: number;
  to: number;
  note: string;
}

/** The parent's note, said once for the whole range, with the pages around it held fixed. */
function parentEditLines(edit: ParentEdit, n: number): string[] {
  const { from, to, note } = edit;
  const range = from === to ? `page ${from}` : `pages ${from} to ${to}`;
  const joins = [
    from > 1 ? `page ${from} must still follow from page ${from - 1}` : "",
    to < n ? `page ${to} must lead into page ${to + 1}` : "",
  ].filter(Boolean);
  return [
    `The parent read the story and asked for this change to ${range}: ${JSON.stringify(note)}`,
    "",
    `Rewrite only ${range} to make that change, in the book's voice and reading level. Apply the note to the range as a whole, not to every page. Every other page stays exactly as it is${joins.length ? `, so ${joins.join(" and ")}` : ""}. Keep every character's kind and look. If the request can't be met without breaking a story rule (for example adding a relative who isn't in otherPeopleInTheStory), meet the spirit of it within the rules.`,
    `Return ONLY the pages you change from ${range}, each with its complete new text (pages you leave out stay as they are). The book keeps exactly ${n} pages.`,
    "Return an empty dedication and backCoverBlurb.",
  ];
}

/**
 * Asks for only the pages that need to change. "rewrite" answers the first
 * editor review (may touch many pages); "polish" answers the last review and
 * changes as little as possible; "parent" makes a parent's change to a range of
 * pages (pass `edit`; `issues` is ignored).
 */
export function rewritePrompt(
  ctx: StoryContext,
  outline: Outline,
  pages: Array<{ pageNumber: number; text: string }>,
  issues: Array<{ page: number; problem: string; fix: string }>,
  problems?: string[],
  mode: "rewrite" | "polish" | "parent" = "rewrite",
  edit?: ParentEdit,
): string {
  const n = ctx.options.length;
  const head = [
    "Here are the details for this book:",
    describeContext(ctx, mode === "parent" ? editedPageRule(ctx) : undefined),
    "",
    "The story spine:",
    // An older plan may list a real person as "Mom Jess": the spine shows them by what they are called.
    JSON.stringify({ ...outline, characters: realPeopleInGuide(outline.characters, ctx) }, null, 2),
    "",
    voiceBlock(ctx),
    // A rewrite keeps a newborn hero a newborn, whatever the notes ask for.
    newbornHeroBlock(ctx),
    petHeroBlock(ctx),
    grandparentHeroBlock(ctx),
    "",
    "Your current manuscript:",
    manuscriptText(pages),
    "",
  ];
  if (mode === "parent") {
    if (!edit) throw new Error("rewritePrompt: parent mode needs the parent's edit.");
    return [...head, approvedPlan(ctx, "parent"), ...parentEditLines(edit, n), namesReminder(ctx), `Reading level: ${editedPageRule(ctx)}`, retryNote(problems)].filter(Boolean).join("\n");
  }
  const planned = approvedPlan(ctx, "rewrite");
  return [
    ...head,
    mode === "polish" ? "The editor's final notes:" : "The editor found these problems:",
    issues.map((i) => `- ${i.page ? `Page ${i.page}` : "Whole book"}: ${i.problem} Fix: ${i.fix}`).join("\n"),
    "",
    planned,
    ideaText(ctx, "rewrite"),
    unsaidRules(ctx, "write"),
    mode === "polish"
      ? "This is the final polish. Fix every note while changing as little as possible: keep every page that works exactly as it is."
      : planned
        ? "Fix every problem while keeping what already works, and keep the story's cause and effect intact from start to finish."
        : "Fix every problem while keeping what already works. Change the plan where the editor's fixes need it, but keep the story's cause and effect intact from start to finish.",
    namesReminder(ctx),
    `Return ONLY the pages you change, each with its complete new text (pages you leave out stay as they are). The book keeps exactly ${n} pages and the reading level (${readingRule(ctx)}).`,
    "Make sure the pages you change still fit the pages around them.",
    ctx.options.dedication
      ? "Return an empty dedication (the parent wrote it), and an empty backCoverBlurb unless the fixes need a new one."
      : "Return an empty dedication and backCoverBlurb to keep the current ones, or new text if the fixes need it.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The pictures this book has already, which the plans for the rest must match, or "". */
function paintedText(ctx: StoryContext): string {
  const { opening, painted } = ctx;
  if (!opening || !painted || (!painted.cover && !painted.pages.length)) return "";
  const plan = (scene: Scene) => JSON.stringify({ action: scene.action, characters: scene.characters, setting: scene.setting, framing: scene.framing, mustShow: scene.mustShow, continuity: scene.continuity });
  return [
    "Already painted: these pictures are finished and stay as they are, so the set and every other page must agree with them (the same land, places, colors, clothes, objects and time of day). Return their scenes as they are here, and write the set's world and places to match them.",
    `- The land: ${opening.world}`,
    ...opening.places.filter((p) => !fixedPlaces(ctx).some((f) => f.id === p.id)).map((p) => `- ${p.name} (place id ${JSON.stringify(p.id)}): ${p.layout}`),
    ...(painted.cover ? [`- The cover: ${plan(opening.coverScene)}`] : []),
    ...opening.pages.filter((p) => painted.pages.includes(p.pageNumber)).map((p) => `- Page ${p.pageNumber}: ${plan(p.scene)}`),
  ].join("\n");
}

export function artDirectionPrompt(ctx: StoryContext, outline: Outline, pages: Array<{ pageNumber: number; text: string }>, problems?: string[], fixedLayouts: Array<{ pageNumber: number; layout: string; textZone: string }> = []): string {
  const grandStars = new Set(coStarsOf(ctx).map((m) => m.id));
  const cast = castLooks(ctx);
  return [
    `Theme: ${ctx.theme.name}. Setting: ${ctx.theme.setting}. Mood: ${ctx.theme.artDirection.mood}.`,
    ctx.theme.contentRules.length
      ? `This story's rules (the pictures must follow them too: put any rule a reader could see into the set's states when it is about a person or a thing (a helmet goes in wears, a grown-up nearby goes in where), or into continuity when it is about the world, on every page it applies to; use mustShow for it only when that page's words are about it, and keep mustShow to at most 6 items): ${ctx.theme.contentRules.join("; ")}`
      : "",
    VIGNETTE_STYLES.has(ctx.options.style)
      ? 'This book uses the vignette look, so the page layout rules in your instructions do not apply: on every page the words sit above one small picture that floats on the page. Use layout "fullBleed" and textZone "top" for every page and no spreads. Frame each scene as a small, airy moment with space around it, and never plan open sky or empty ground for words.'
      : "",
    heroIsGrownUp(ctx.child)
      ? `The hero: ${heroCallName(ctx.child)}, the grandchildren's ${(ctx.child.relationship ?? "grandparent").split("(")[0].trim().toLowerCase()}, a grown-up (never a child)${grandStars.size ? `, who stars with ${coStarNames(ctx).join(" and ")}` : ""}.`
      : heroIsPet(ctx.child)
      ? `The hero: ${heroCallName(ctx.child)}, the family's ${heroSpecies(ctx.child)}, a real animal (never a child).`
      : ctx.child.newborn
        ? `The hero: ${heroCallName(ctx.child)}, a newborn baby.`
        : playsBaby(ctx)
          ? `The hero: ${heroCallName(ctx.child)}, a baby in this story.`
          : `The hero: ${heroCallName(ctx.child)}, age ${ctx.child.age}.`,
    newbornSceneRule(ctx),
    carSceneRule(ctx),
    petSceneRule(ctx),
    grandparentSceneRule(ctx),
    "Characters as they must look (name real people in each scene's characters exactly as written here, so the illustrator can match their reference sheets):",
    cast,
    "Only the people listed here are real family. Never add a parent, brother, sister or other relative to a scene. A grown-up who is not listed above (the words say only \"a grown-up\") is shown only partly: hands, back or from behind, never a clear face.",
    ctx.appearance?.hero ? `${heroCallName(ctx.child)} (the hero): ${ctx.appearance.hero}` : "",
    "",
    "Character guide for the whole book (species and fixed look; use it in every scene):",
    JSON.stringify(outline.characters, null, 2),
    "",
    "Lasting visual facts from the story plan (a starting point only: where the manuscript differs, follow the manuscript):",
    JSON.stringify(outline.continuity, null, 2),
    "",
    "The finished manuscript:",
    manuscriptText(pages),
    fixedLayouts.length
      ? `These pages' layouts and text positions are already chosen and stay exactly as they are, so frame each scene for its own (and return these same layouts and text positions): ${fixedLayouts.map((f) => `page ${f.pageNumber}: ${f.layout}, text at the ${f.textZone}`).join("; ")}.`
      : "",
    paintedText(ctx),
    "",
    `For each of the ${ctx.options.length} pages, give the scene (action, characters, setting, mood, framing, mustShow, continuity, place), the layout and the textZone, following your rules.`,
    "Also list props: every recurring object and supporting character in the story, each by the shortest name the words use for it (for example \"Gizmo\", \"Boing-barrow\", \"Grumblesnoot\"). The app checks that none of them appears in a picture before the words introduce it.",
    "First write the set (world, places with their spots, props, platePlace and states) as your rules describe, starting from the theme's setting above and the manuscript; then the pages. Someone looking only at the pictures must see why the story's problem is a problem (for example, why the hero cannot simply go around something that blocks the way). The app copies each page's states into its picture word for word and checks every picture against them, so a state that is wrong, vague or offers a choice is wrong on every page.",
    "Also write storySummary: the whole story in four to six plain sentences (beginning, problem, attempts, solution, ending) for the illustrator to read before every page.",
    `And a coverScene: ${coverSceneRule(ctx)}`,
    fixedPlacesRule(ctx),
    hardPagesRule(ctx),
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}

export const PLAN_READ_SYSTEM_PROMPT = `You read the picture plan of a children's picture book against its finished words, before an illustrator paints it. The illustrator paints exactly what the plan says, so a mistake in the plan is a mistake in the printed book. You are careful and sparing: you name only what a family turning the pages would notice, and you never change the words or the art style.`;

/** One picture's plan as the reader of the plans gets it. */
const sceneText = (scene: Scene) => JSON.stringify({ action: scene.action, characters: scene.characters, setting: scene.setting, framing: scene.framing, mustShow: scene.mustShow, continuity: scene.continuity, place: scene.place });
type PlanToRead = { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene; set?: SetSheet };

/** The whole plan beside the words, and what the story and its people ask of every picture. */
function planText(ctx: StoryContext, plan: PlanToRead, pages: Array<{ pageNumber: number; text: string }>, kept: ReadonlySet<number>, told: ReadonlyMap<number, string[]> = new Map()): string {
  const set = plan.set;
  return [
    `The hero: ${heroCallName(ctx.child)}.`,
    newbornSceneRule(ctx),
    carSceneRule(ctx),
    petSceneRule(ctx),
    fixedPlacesRule(ctx),
    hardPagesRule(ctx),
    "",
    set ? `The set. Places: ${JSON.stringify(set.places.map((p) => ({ id: p.id, name: p.name, indoor: p.indoor, layout: p.layout, spots: p.spots })))}\nProps: ${JSON.stringify(set.props)}` : "",
    set?.states.length ? `The states (who is where, holds and wears what, what is lit, open or counted, each from its step's page until the next step; every picture is told the ones of its page):\n${set.states.map((t) => `- ${JSON.stringify({ subject: t.subject, aspect: t.aspect, steps: t.steps })}`).join("\n")}` : "",
    "",
    kept.has(0) ? "" : `The cover (page 0)\nPlan: ${sceneText(plan.coverScene)}`,
    ...pages.map((p) => {
      const scene = plan.pages.find((x) => x.pageNumber === p.pageNumber)?.scene;
      return `Page ${p.pageNumber}${kept.has(p.pageNumber) ? " (painted already: never name it)" : ""}\nWords: ${JSON.stringify(p.text)}\nPlan: ${scene ? sceneText(scene) : "none"}${told.get(p.pageNumber)?.length ? `\nThe painter is also told: ${told.get(p.pageNumber)!.join(" ")}` : ""}`;
    }),
  ]
    .filter(Boolean)
    .join("\n");
}

/** One read of the whole picture plan against the words (PLAN_READ). */
export function planReadPrompt(ctx: StoryContext, plan: PlanToRead, pages: Array<{ pageNumber: number; text: string }>, kept: ReadonlySet<number>, told: ReadonlyMap<number, string[]>): string {
  return [
    planText(ctx, plan, pages, kept, told),
    "",
    "Go through every picture from the first page to the last, one at a time, and put down an answer for each. Imagine it painted exactly as its plan and its \"also told\" lines say, and ask:",
    "- Is it one single moment of its own page's words, not two moments at once and not a moment of another page? Does anyone do two things with the same hands or mouth, or stand in two places? Is anything both in a hand and already lying or counted somewhere else?",
    "- Is everyone who must be there in it, where the words and the pages around it have them, and is nobody in it who is somewhere else or not yet in the story?",
    "- Does it agree with the words about what is open or shut, lit or dark, held, worn, full or empty, and how many there are (count them)? Does each of those stay as it was until the words change it?",
    "- Does any \"also told\" line say something else than the action (somebody asleep who is awake now, a hand on someone who is far away, a thing that isn't there yet)?",
    "- Does it keep the places that are painted already, and can each question for a hard picture be answered yes from what is planned?",
    "pictures: one entry for each picture, leaving none out: its page (0 is the cover); moment, the one moment it shows, in a few words; fits, false when any answer above is wrong; and, only then, the problem in one plain sentence and the fix in one plain sentence that says what the plan should have instead (leave both empty otherwise). Matters of taste, things the words leave open, and anything already right fit.",
  ].join("\n");
}

/** The one repair of a picture plan: only the pictures with a problem, and the states behind them. */
export function planRepairPrompt(ctx: StoryContext, plan: PlanToRead, pages: Array<{ pageNumber: number; text: string }>, kept: ReadonlySet<number>, problems: Array<{ page: number; problem: string; fix: string }>, told: ReadonlyMap<number, string[]>): string {
  return [
    planText(ctx, plan, pages, kept, told),
    "",
    "These pictures have a problem. Mend only them, and change as little as that takes:",
    ...problems.map((p) => `- ${p.page ? `Page ${p.page}` : "The cover"}: ${p.problem} Fix: ${p.fix}`),
    "",
    "scenes: one entry for each of those pictures and no other, with its page (0 is the cover) and its whole scene: every field, the ones that were right word for word as they were. mustShow has 1 to 6 items.",
    "states: only when a state is part of the problem, each track that changes, whole: its subject and aspect exactly as they were, and all its steps, the right ones as they were. Otherwise an empty list.",
  ].join("\n");
}

export function revisePrompt(text: string, sceneAction: string | null, instruction: string, ctx: StoryContext, around: PageSurroundings = {}): string {
  // An older guide may list a real person as "Mom Jess": they are shown by what the words call them.
  const characters = realPeopleInGuide(around.characters ?? [], ctx);
  const hero = heroCallName(ctx.child);
  const neighbours = !!(around.before || around.after);
  const musts = [around.before ? "follow from the page before" : "", around.after ? "lead into the page after" : "", sceneAction ? "match the picture" : ""].filter(Boolean);
  const mustText = musts.length > 1 ? `${musts.slice(0, -1).join(", ")} and ${musts.at(-1)}` : (musts[0] ?? "");
  const consistency = [
    mustText ? `${neighbours ? "The pages around it stay as they are, so the" : "The"} new text must ${mustText}.` : "",
    neighbours ? "Keep the same names, and any refrain or rhyme the pages around it use." : "Keep the story consistent with the rest of the book.",
    "Return only the new page text.",
  ].filter(Boolean).join(" ");
  return [
    `Revise the text of one page in a picture book about ${heroCallName(ctx.child)} (${ctx.child.pronouns}).`,
    babyGrows(ctx)
      ? `${hero} is a baby in the first year who grows over this book: keep ${hero} at the age this page's words and the pages around it give (held or lying down early on; sitting up or crawling only once the story has ${hero} grow), never walking or talking in words${justTheName(hero)}.`
      : ctx.child.newborn
      ? `${hero} is a newborn baby: keep ${hero} held, carried${babyRides(ctx) ? ", buckled in a car seat" : ""} or lying down, never walking, crawling, talking, sitting up alone or holding things${justTheName(hero)}.`
      : heroIsPet(ctx.child)
        ? `${hero} is the family's ${heroSpecies(ctx.child)}: ${hero} never talks in words or uses paws like hands. Meet the parent's request in the spirit of it within that rule.`
        : heroIsGrownUp(ctx.child)
          ? `${hero} is the grandchildren's ${(ctx.child.relationship ?? "grandparent").split("(")[0].trim().toLowerCase()}, a grown-up and the hero of this book${coStarsOf(ctx).length ? ` with ${coStarNames(ctx).join(" and ")}` : ""}: Mom, Dad, Aunt and Uncle are the grandchildren's parents and family, never ${hero}'s.`
          : "",
    `Reading level: ${editedPageRule(ctx)}`,
    voiceBlock(ctx),
    "Keep the page in this voice unless the parent's request asks for something different.",
    talksToTheStar(ctx) ? `The narrator of this book talks straight to ${hero} as "you": keep it that way.` : "",
    characters.length ? `Characters (keep each one's kind and the same names): ${characters.map((c) => `${c.name}: ${c.species}`).join("; ")}` : "",
    namingRule(ctx) ?? "",
    sceneAction ? `The picture on this page shows: ${sceneAction}` : "",
    around.before ? `The page before: ${JSON.stringify(around.before)}` : "",
    `Current text: ${JSON.stringify(text)}`,
    around.after ? `The page after: ${JSON.stringify(around.after)}` : "",
    `The parent's request: ${JSON.stringify(instruction)}`,
    consistency,
  ]
    .filter(Boolean)
    .join("\n");
}

/** How long each described trait may be: under the cut points in BIBLE_LIMITS (lib/schemas/story.ts), so no description ends in "...". */
const DESCRIBE_LENGTHS = `Keep each field to one short phrase: hair under 160 characters, signatureOutfit under 200, otherDetails under 240, every other field under 80.`;

export const DESCRIBE_CHARACTER_PROMPT = `This image is a character sheet for a character in a children's picture book. Describe the character's fixed visual traits so an illustrator can draw them identically on every page. Be specific and concrete (exact colors, lengths, shapes). Use "none" when a trait is absent. ${DESCRIBE_LENGTHS}`;

/** A family pet's sheet: the same fields as a person's bible, each meaning the animal's trait (PET_BIBLE_LABELS). */
export const DESCRIBE_PET_PROMPT = `This image is a character sheet for a real family pet in a children's picture book. Describe the animal's fixed visual traits so an illustrator can draw it identically on every page. Be specific and concrete (exact colors, lengths, shapes). Fill the fields like this: hair = the coat's colors, length and texture; eyes = eye color; skinTone = nose color; faceShape = head shape, ears and muzzle; glasses = "none"; freckles = markings and where they are, or "none"; signatureOutfit = the collar or anything it wears, or "none"; otherDetails = what kind of animal it is, its breed look, size and tail. ${DESCRIBE_LENGTHS}`;

export const THEME_SYSTEM_PROMPT = `You design themes for a personalized picture book app for children aged 2 to 8. A grown-up describes what the child loves; you design an original world for a story where the child is the hero.

Rules:
- Everything must be original: invent the setting, characters and names. Never use or imitate trademarked or copyrighted characters, franchises, brands, or real celebrities, and never describe a lookalike of one. If the grown-up mentions one, capture the genre (for example "superheroes" or "space adventure") with your own original world.
- Gentle, warm and G-rated: cartoon peril only, no weapons, nothing frightening.
- A supporting cast of 2 to 4 friendly characters, each with a short name, a role, and a vivid one-line visual description an illustrator can follow.
- 6 to 10 story beats that form a clear arc with a cozy ending, each one short phrase of at most ${STORY_BEAT_MAX} characters.
- A palette of 4 hex colors that suit the mood, and a default art style from: ${ART_STYLES.join(", ")}.
- 2 to 5 content rules specific to this theme that keep it gentle.
- The name is a short title that starts with a capital letter and has no commas or dashes.
- The id is a short lowercase slug with dashes.`;

export function themePrompt(req: ThemeDraftRequest, problems?: string[]): string {
  return [
    "The grown-up's description of what the child loves:",
    JSON.stringify(req.description),
    req.childAge ? `The child is ${req.childAge} years old; set ageRange around that age.` : "Set a sensible ageRange between 2 and 8.",
    "Design the theme.",
    retryNote(problems),
  ]
    .filter(Boolean)
    .join("\n");
}
