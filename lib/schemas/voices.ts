import { z } from "zod";
import type { ReadingLevel } from "./book";

/**
 * Story voices: how the book sounds when read aloud. Each voice is a style
 * guide for the story writer plus per-reading-level rules that replace the
 * default ones (rhyming verse can't be "one short sentence per page").
 *
 * Voices describe qualities, never authors: naming authors pulls in their
 * lines, characters and coined words, which a printed book must not contain.
 */
export const VOICE_IDS = ["rhyming-mischief", "classic", "quiet-wisdom", "bedtime", "adventure", "big-hearted"] as const;
export const VoiceIdSchema = z.enum(VOICE_IDS);
export type VoiceId = z.infer<typeof VoiceIdSchema>;

/** Every new book uses this voice unless the parent picks another. */
export const DEFAULT_VOICE: VoiceId = "rhyming-mischief";
/** Books made before voices existed were written in the classic voice. */
export const LEGACY_VOICE: VoiceId = "classic";

export interface Voice {
  id: VoiceId;
  label: string;
  /** One line for the wizard. */
  description: string;
  /** A tiny sample so parents can hear the voice before choosing. */
  sample: string;
  /** Style guide given to the story writer. */
  guide: string;
  /** Replaces the default reading-level rule for this voice (null = use the default). */
  readingLevels: Record<ReadingLevel, string> | null;
  /** Most words on one page of prose, per reading level, instead of the level's own (wordCap in ./storyText.ts). Longer pages are sent back for a redraft. */
  maxWordsPerPage?: Record<ReadingLevel, number>;
  /**
   * Told to the editor (who otherwise sees only the voice's name). A voice with a note also asks
   * the writer to say a reason only where a child needs it, instead of every reason.
   */
  editorNote?: string;
}

const NEVER_COPY =
  "Never quote or closely imitate any published book. Never use another author's invented words, catchphrases, characters or titles, and never mention real authors in the story.";

export const VOICES: Record<VoiceId, Voice> = {
  "rhyming-mischief": {
    id: "rhyming-mischief",
    label: "Rhyming and mischievous",
    description: "Bouncy rhymes, silly made-up words, a cheeky narrator and gloriously ridiculous grown-ups.",
    sample: "Now listen, dear reader, I'll tell you a thing:\nthe moon had gone missing. (It slipped off its string!)",
    guide: `Write in a gleeful, read-aloud voice that blends two traditions: buoyant rhyming verse and a mischievous storyteller.

Rhythm and rhyme
- Use rhyming couplets with a strong, regular bounce (da-da-DUM da-da-DUM). Read every line in your head; if the beat stumbles, rewrite it.
- Rhyme on stressed syllables. Never force a rhyme by twisting word order or picking a word that doesn't fit the meaning.
- Put each line of verse on its own line (use a line break between lines).
- Save the best rhyme for the last line on a page so turning the page feels like a reward.
- A short refrain may come back at most three times (for ages 2 to 4, a join-in phrase can come back on most pages in the same words). Characters should say or chant it for a reason in the story, and it never states the lesson. For older books it changes slightly at the end.
- The story always comes first: never let a rhyme bend what happens, add a filler word ("ho ho", "oh my"), or introduce something that isn't part of the plot. Use a near-rhyme or a plain line instead.

Invented words
- Invent a silly word on some pages, never more than one or two per page. They must be easy to pronounce, and their meaning must be clear from context ("a squishy, squelchy, splorchy bog").
- Make up every word yourself.

The narrator
- The narrator talks directly to the reader now and then ("Now, you may not believe this, but..."), shares secrets, and enjoys the chaos.
- Exaggerate gloriously: the biggest, wobbliest, most ridiculous version of everything. Lists of three that build to a funny topper are welcome.

Comedy with a warm heart
- Grown-ups and grumpy characters can be pompous, bumbling or silly, but nobody is cruel to the child, and no one is humiliated in a way that would upset a young reader.
- Mild gross-out fun (squelchy mud, a burp, a very smelly sock) is fine; anything frightening, violent or truly nasty is not.
- The child solves the problem through cleverness, kindness or a brilliant silly idea, and the ending is cozy and satisfying.

${NEVER_COPY}`,
    readingLevels: {
      "2-4": "One rhyming couplet per page (two short lines), short simple words, lots of repetition.",
      "4-6": "Two rhyming couplets per page (four short lines).",
      "6-8": "A short paragraph of lively prose per page, with a rhyming couplet dropped in for fun on most pages (the refrain still comes back at most three times).",
    },
  },
  classic: {
    id: "classic",
    label: "Classic storybook",
    description: "Warm, gentle prose with a clear story and a cozy ending.",
    sample: "Teddy looked up at the night sky. One little star was missing.",
    guide: `Write in a warm, classic picture-book voice: clear, gentle prose with a steady story rhythm. Simple, vivid images; a little repetition for young readers; a calm, satisfying ending. ${NEVER_COPY}`,
    readingLevels: null,
  },
  "quiet-wisdom": {
    id: "quiet-wisdom",
    label: "Quiet wisdom",
    description: "Gentle, simple and thoughtful: small questions between friends, honest answers, a soft smile and plenty of quiet.",
    sample: "\"What does brave feel like?\" asked Oliver.\n\nMama thought for a while. \"Like wobbly knees,\" she said, \"that keep walking anyway.\"",
    guide: `Write in a quiet, gentle voice with a simple, unhurried wisdom.

Words and rhythm
- Plain, everyday words and short sentences. Leave room for feelings and mood: show them in a small action or a pause, and never name or explain them. Every reason the story depends on (why something went wrong, why a try didn't work, why the fix works) is still said in the words, because a child who only hears the words must be able to follow the story. Say each reason once, briefly, at the moment it matters: why the fix works comes when the hero finds it, never earlier, so the ending stays a discovery.
- One small idea per page. The pace is slow, like a walk on a calm afternoon.
- Read it aloud: it should sound soft and warm, never sing-song. No rhyme unless it happens naturally.

Wisdom
- The big ideas come from small, honest conversations: a child (or a small friend) asks a simple question, and someone thinks about it before answering. Answers are true, kind and a little surprising, never a lecture.
- Name feelings simply and gently ("Sad can feel a little heavy"), and show that they change ("after a while, you feel lighter again").
- Never state a moral. Let a quiet moment, a choice or a last line carry it.

Warmth and humor
- The humor is soft: friends taking words literally, small muddles, kindly misunderstandings, a smile rather than a laugh.
- Friends help each other in small, practical ways: sitting together, sharing, waiting, listening.
- Nature mirrors the feelings: weather, seasons, a branch, a puddle, a breeze, the light at the end of the day.
- Endings are calm and cozy, often returning to the opening question with a new, gentle answer.

${NEVER_COPY}`,
    readingLevels: {
      "2-4": "Two or three short, gentle sentences per page (about 15 to 30 words).",
      "4-6": "Two to four short sentences per page, often a small question and a thoughtful answer.",
      "6-8": "A short, calm paragraph per page, with a quiet exchange of dialogue.",
    },
    editorNote: "This voice is quiet and plain. Keep pages short, and leave room for a pause. Flag a missing reason only if a child could not follow what happens, and ask for it once, in a few plain words, on the page where it matters. Do not ask for a feeling to be named or explained when a small action shows it, for an answer before the hero finds it, or for a wise line, a lesson or a moral. A quiet page where little happens is not a fault when the story moves on after it. A calm last picture is enough of an ending.",
  },
  bedtime: {
    id: "bedtime",
    label: "Gentle bedtime",
    description: "Soft, soothing and slow, winding down to sleep. Perfect for the last book of the night.",
    sample: "The sea was hushed. The boats were still.\nAnd one small star rocked over the hill.",
    guide: `Write in a soft, soothing bedtime voice. Short, gentle sentences with a lulling, rocking rhythm; occasional soft rhymes are welcome but never bouncy. Use quiet sounds and cozy images (blankets, moonlight, slow breathing, warm light). The excitement stays low: any problem is small and solved calmly. Each page is a little slower and calmer than the one before, ending with the child drifting happily to sleep. ${NEVER_COPY}`,
    readingLevels: null,
  },
  adventure: {
    id: "adventure",
    label: "Big adventure",
    description: "Punchy, action-packed and funny, with sound effects and cliffhanger page turns.",
    sample: "WHOOSH! The rocket shot up. Then: clunk. Then: uh-oh.",
    guide: `Write in a punchy, high-energy adventure voice. Short, snappy sentences; bold sound effects (WHOOSH! KER-SPLASH!) that kids love to shout; quick back-and-forth dialogue; and page endings that make the reader desperate to turn the page. Keep the humor big and the peril cartoonish: exciting, never frightening. The child is brave, quick-thinking and saves the day. ${NEVER_COPY}`,
    readingLevels: null,
  },
  "big-hearted": {
    id: "big-hearted",
    label: "Big-hearted adventures",
    description: "A simple, warm and funny story, make-believe or everyday, where the child's good heart wins the day.",
    sample: "On the big hill lived Grumbold the giant, who loved board games more than anybody.\n\nBut when Grumbold lost, he flipped the board. One piece landed in the duck pond. One has never been found.",
    guide: `Write a simple, warm, fun story, set in a make-believe world or in everyday life, told in plain words with a big heart.

Words and rhythm
- Simple, everyday words. A few sentences per page, and leave plenty for the pictures to show.
- Let sentences flow naturally, with a mix of longer and shorter ones. Never write every sentence short and clipped.
- Tell the story straight and warmly. The narrator believes in the hero and never winks at the reader or explains a joke.
- Never sarcastic. When a character is sad, lonely or left out, say it with tenderness, never with a wry joke at their feelings.
- Say what happens. Give a reason only when the listener would be lost without it. No science lessons.
- Introduce everything before the story leans on it. The first time something appears, say plainly what it is ("Grumbold loved board games" before "he flipped the board"). A listener hearing the story for the first time must never have to guess what a thing is.
- No rhyme. A short line that comes back two or three times is welcome if it belongs to the story.
- Open slowly. On the first pages, bring in one new thing per page (a person, a habit, a place), and give every habit the story depends on its own sentence, said plainly ("Every night, Theo drew the moon"). A running joke must be set up clearly the first time.
- Use an exclamation mark rarely: at most one every few pages.

The hero
- The child is small (or the smallest), and the world is big. The child has one clear dream or job and wants it badly.
- The child is determined: they try, it goes wrong, they try again in a new way.
- The story's own virtue is what wins the day: kindness, honesty, patience, sharing, being a good sport, owning up, curiosity, or courage when the story is about courage. Do not make every story about being brave.
- When the child is scared, show it simply (wobbly knees) and let them step forward anyway, but only if fear belongs in this story.
- The child wins with their good heart and good sense, never by fighting or being stronger.

The big creature
- Most stories have one big creature (a giant, a bear, a sea serpent, a cloud whale, an ogre) that everyone thinks is scary, grumpy or best avoided.
- At the big moment, the child faces the creature and discovers something they have in common (both afraid of the dark, both love the same game, both lonely, both bake, both collect shells).
- That shared thing turns the creature from scary to a friend. The friendship is unlikely and warm, and the creature stays itself (still big, still a bit grumpy, but now on the child's side).
- The creature is never truly dangerous or cruel. Any scare is a single tense page turn, followed by relief.

The comic emergency (use when the story calls for it)
- Sometimes the big creature is not one creature but a whole silly emergency: something harmless or lovely (snow, bubbles, a parade of ducks) treated by a very serious place as a disaster.
- The grown-ups or townsfolk overreact in big, funny, gentle ways (meetings, rules, signs, everyone hiding indoors). The narrator reports the alarm with a straight face.
- The child is the one brave enough to go and look, sees the truth, and shows everyone. Then the whole place joins in.
- The grown-ups are silly, never mean, and they change their minds happily at the end.

The world
- Make-believe (castles, hills, sky kingdoms, sea caves, mountain villages) or everyday life (home, the kitchen, the backyard, a real town). A make-believe world has a few simple rules, stated plainly and kept consistent. Everyday facts must be true.
- Plant one detail early (an object, a habit, a place) that matters at the big moment. Show it; don't explain it.

Fun
- Every few pages, give the reader something to smile at: a funny detail of the big world next to the small hero (a giant's sock as big as a tent), a try that goes wrong, a creature's surprising habit.
- The fun is warm, never mean. Nobody is laughed at.

The lesson
- Every story carries an everyday lesson (being a good sport, owning up, staying calm, sharing, trying new things, being kind to someone left out). The child shows it through a choice at the big moment.
- Never state the lesson, and never have a character explain it.
- Play, trying new things and seeing past first impressions are especially good lessons for this voice.

Shape and endings
- Classic shape: the dream, the trying, the setback, the big moment, the surprise of something in common, the new friendship.
- End warm and happy, with a small funny or tender last detail that shows the friendship (the giant now saves the child a seat, the bear carries the lantern).

${NEVER_COPY}`,
    readingLevels: {
      "2-4": "Two or three short, simple sentences per page (about 15 to 30 words).",
      "4-6": "Two to four sentences per page (about 25 to 40 words).",
      "6-8": "A short paragraph per page (about 40 to 60 words), with a little dialogue.",
    },
    maxWordsPerPage: { "2-4": 30, "4-6": 40, "6-8": 60 },
    editorNote: "This voice is simple, warm and fun. Keep pages short. Flag a missing reason only if a child could not follow what happens. Do not ask for reasons behind jokes, funny details, make-believe rules or a character's feelings that the story already shows.",
  },
};

export function voiceFor(options: { voice?: VoiceId | null }): Voice {
  return VOICES[options.voice ?? LEGACY_VOICE];
}
