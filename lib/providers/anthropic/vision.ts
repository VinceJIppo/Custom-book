import { z } from "zod";
import { BREAK_KINDS, type AskedQuestion, type BookCheck, type BookCheckInput, type PageCheck, type PageCheckInput, type PeopleCheckInput, type PhotoCheck, type PhotoSubject, type VisionProvider } from "../vision/types";
import { addCost, sumUsage, type ImageData, type WithUsage } from "../types";
import { list, note, petBibleText } from "../../schemas/story";
import { ClaudeJson, imageBlock, retryNote, type ClaudeOptions } from "./client";
import { MAX_TOKENS } from "./limits";
import { CAR_CHECK } from "../../books/car";

/**
 * Room for a check's answer and its thinking (MAX_TOKENS.check). Only what is used is billed. The
 * checks keep their level of care on a retry (lowerEffortOnCutOff: false): the room is the fix.
 */
const CHECK_MAX_TOKENS = MAX_TOKENS.check;

const VISION_SYSTEM = `You check images for a children's picture book app used by parents. Be accurate and concise. Report only what you can see. Never identify real people; describe visual traits only.`;

const WireBox = z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() });
const WirePhoto = z.object({ faces: z.number().int(), faceClearlyVisible: z.boolean(), problems: z.array(z.string()), mainFace: WireBox.nullable() });
const Frac = z.number().min(0).max(1);
const PhotoSchema = z.object({
  faces: z.number().int().min(0).max(50),
  faceClearlyVisible: z.boolean(),
  problems: list(note(200), 5),
  mainFace: z.object({ left: Frac, top: Frac, width: Frac, height: Frac }).nullable().optional(),
});

/** A pet's photo: one animal, clearly visible, and no people at all. */
const WirePetPhoto = z.object({ animals: z.number().int(), people: z.number().int(), animalClearlyVisible: z.boolean(), problems: z.array(z.string()), mainAnimal: WireBox.nullable() });
const PetPhotoSchema = z.object({
  animals: z.number().int().min(0).max(50),
  people: z.number().int().min(0).max(50),
  animalClearlyVisible: z.boolean(),
  problems: list(note(200), 5),
  mainAnimal: z.object({ left: Frac, top: Frac, width: Frac, height: Frac }).nullable().optional(),
});

const PLAN_ANSWERS = ["yes", "no", "hidden"] as const;
const WirePage = z.object({
  likenessScore: z.number(),
  likenessIssues: z.array(z.string()),
  storyScore: z.number(),
  missing: z.array(z.string()),
  plan: z.array(z.object({ line: z.number().int(), holds: z.enum(PLAN_ANSWERS), seen: z.string() })),
});
const PageSchema = z.object({
  likenessScore: z.number().min(0).max(1),
  likenessIssues: list(note(200), 6),
  storyScore: z.number().min(0).max(1),
  missing: list(note(240), 8),
  plan: list(z.object({ line: z.number().int().min(1), holds: z.enum(PLAN_ANSWERS), seen: note(160) }), 16).default([]),
});
// A crowded page is also asked about everyone in it (only then, so other pages' checks are as before).
const PERSON_ANSWERS = ["here", "missing", "unlike", "twice"] as const;
const WirePagePeople = WirePage.extend({
  grownUps: z.number().int(),
  children: z.number().int(),
  people: z.array(z.object({ name: z.string(), status: z.enum(PERSON_ANSWERS), seen: z.string() })),
});
const PagePeopleSchema = PageSchema.extend({
  grownUps: z.number().int().min(0),
  children: z.number().int().min(0),
  people: list(z.object({ name: note(80), status: z.enum(PERSON_ANSWERS), seen: note(200) }), 24).default([]),
});

// A page with questions of its own (starter.hardPages) is looked at once more for those alone: mixed in with everything
// the page check asks, 14 of 15 right car seats were called wrong. "seen" and "how" come before the answer, so they are looked at first.
const ASK_ANSWERS = ["yes", "no", "cannot tell"] as const;
const WireAsked = z.object({ seen: z.string(), asked: z.array(z.object({ question: z.number().int(), how: z.string(), answer: z.enum(ASK_ANSWERS) })) });
const AskedSchema = z.object({ seen: note(1200), asked: list(z.object({ question: z.number().int().min(1), how: note(500), answer: z.enum(ASK_ANSWERS) }), 6) });

/** The questions the story's maker wrote for this page, as somebody who knows nothing of the story is asked them. */
const askText = (ask: string[], parentNote?: string) =>
  `The image is one picture from a children's picture book. Nobody has told you what should be in it.
1. seen: look at the whole picture first and write down what is really there: who, where, what they hold, what faces which way.
2. asked: answer each question below from the picture alone, never from what would be likely. For each give question, its number; how, the steps that settle it; then answer: "yes" when the picture clearly shows it, "no" when it shows something else, "cannot tell" when it is hidden, outside the picture or too muddled to be sure.
For a direction, a side or a position, first name two fixed things in the picture that settle it (for a car: the steering wheel, the hood, the windscreen, the backs of the front seats), then work the answer out from them step by step. A baby car seat faces backward when the baby's head is nearer to the front of the car (hood, dashboard, steering wheel) than the baby's feet. Seen from inside, from the rear window looking forward, that means the baby faces us.
For a number, count one by one and name each.${parentNote ? `\nThe child's parent asked for this change to the picture: "${parentNote}". A question about something it changes is "yes".` : ""}
${ask.map((q, i) => `Question ${i + 1}: ${q}`).join("\n")}`;

/** The crowded-page question: who is here, missing, or drawn like someone else. */
function peopleItem(roster: PeopleCheckInput["roster"]): string {
  const grown = roster.filter((p) => p.group === "grown-up").length;
  const kids = roster.filter((p) => p.group === "child").length;
  const undrawn = roster.filter((p) => p.drawn === false).map((p) => p.name);
  return `4. people: this picture must show exactly ${grown} grown-ups and ${kids} children${roster.some((p) => p.group === "pet") ? " (and the pets)" : ""}: ${roster.map((p) => `${p.name} (${p.group})`).join(", ")}. First count the grown-ups and the children you can see: grownUps and children. Then, using their drawings above (match each person by face, hair color and style, skin tone, age and glasses; clothes only help), give one answer for every name, written exactly as in that list without the bracket: "here" when someone in the picture is clearly them; "missing" when nobody in the picture is them (look hardest when you counted fewer people than listed, or when two children look like copies of one drawing); "unlike" when the person who must be them looks like a different person: a different hair color or style, skin tone, age or glasses, or a mix of two people's looks; "twice" when they are drawn more than once. A different pose, expression, or clothes the scene gives are fine, and so is someone partly hidden behind another. Someone the parent's request above takes out of the picture is "here".${undrawn.length ? ` There is no drawing of ${undrawn.join(", ")}: answer only "here" or "missing" for ${undrawn.length === 1 ? "them" : "each of them"}.` : ""} seen: for "missing", where they should be or who seems to be drawn in their place; for "unlike", who in the picture it is and what is wrong (for example "the curly-haired girl at the stove has Ava's black bob"); for "twice", where the copies are; "" for "here".`;
}

/** The whole-book check's answer: where the book breaks, and what the plans don't cover. */
const WireBook = z.object({
  breaks: z.array(
    z.object({
      page: z.number().int(),
      subject: z.string(),
      kind: z.enum(BREAK_KINDS),
      seen: z.string(),
      expected: z.string(),
      basis: z.enum(["plan", "drift"]),
      fix: z.string(),
      sure: z.number(),
    }),
  ),
  planGaps: z.array(z.string()),
});
const BookSchema = z.object({
  breaks: list(
    z.object({
      page: z.number().int().min(1),
      subject: note(60, 1),
      kind: z.enum(BREAK_KINDS),
      seen: note(200, 2),
      expected: note(200, 2),
      basis: z.enum(["plan", "drift"]),
      fix: note(300, 3),
      sure: z.number().min(0).max(1),
    }),
    12,
  ),
  planGaps: list(note(200), 5).default([]),
});

/** The plan's numbered lines and what changed, for the page check ("" with no plan, so older pages read as before). */
function planBlock(input: Pick<PageCheckInput, "plan" | "changed" | "spotOrder">): string {
  if (!input.plan?.length) return "";
  return [
    "\nThis page's plan (made from the words of the whole book; left and right as seen in the picture):",
    ...input.plan.map((l, i) => `${i + 1}. ${l}`),
    input.changed?.length ? `Since the page before: ${input.changed.join(" ")}` : "",
    input.spotOrder ?? "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The page check's plan question, asked only when the page has plan lines. */
const PLAN_ITEM = `3. plan: one answer for each numbered plan line (none here: return an empty list). holds: "yes" when the picture shows it; "no" only when the picture clearly shows something different, for example a person on the other side of a landmark from the plan, facing or heading the other way while travelling, travelling, carried or held differently (on a bike instead of walking, a child on the ground instead of in a carrier), holding, wearing or counting different things, someone there who should not be, or different light or weather; "hidden" when the framing leaves it out or you can't tell from what you have (for example an outfit on a character sheet you were not shown). Someone a little off their exact spot, but on the right side of every landmark and facing the right way, is "yes". A line the parent's request changes counts as "yes". seen: what the picture shows for that line, in a few words.`;

/** What the whole-book check looks for, after every page. */
const BOOK_INSTRUCTIONS = `Look at every page in order. Then go through every person, animal and thing in the plans, and anything else that shows up on more than one page, one at a time across all the pages, and find where the book breaks:
- a page that differs from its plan: where someone is, which way they face, how they travel or are carried, what they hold or wear, how many there are, who is there, the state of a thing, the light or the weather;
- someone on the wrong side of a landmark: the other side from the plan, or with something in front of them again after the plan says they have passed it;
- someone who keeps travelling but faces or rides the other way from their plan or from the pages around it, so they seem to turn back;
- something the plan does not mention that changes between pages: a bike, seat, carrier, bag, hat or other thing that is there on some pages and not others, or that changes kind, color or size, and a second copy of something there should be only one of;
- a fixed thing that changes size next to the people (a rock that shrinks, a wall that grows).
Do not report art style, how close the camera is, something the framing leaves out when that page's words don't need it, a head turned to look back, or a change the plan puts on that page.
For each break give: page, the page that is wrong (when the plan says what is right, the page that differs from it; when the plan says nothing, the page that differs from most pages); subject; kind; seen, what that page shows; expected, what it should show; basis, "plan" or "drift" (the plan says nothing and the page differs from most pages); fix, one or two sentences an illustrator can follow to redraw that page so it fits, saying where each person goes (left or right of what), which way they face, and what to add or remove; sure, from 0 to 1. At most 12 breaks, the ones a reader would notice first. planGaps: things that differ between pages that the plans don't cover, a few words each (at most 5).`;

/**
 * A checker sometimes lists things that are fine ("green helmet, as the scene calls for, so no drift",
 * "Mama is touching the bike? no, she is not"). Those are dropped so a parent only sees real problems.
 */
const NOT_A_PROBLEM = [
  /\bno (other )?drift\b/i,
  /\b(so|is|are|looks|which is|that is|this is)\s+(fine|acceptable|correct|ok|okay)\b/i,
  /[(,;]\s*(fine|acceptable|ok|okay)\s*\)?\.?\s*$/i,
  /\((matches|matching) (the )?sheet[^)]*\)/i,
  /\?\s*no\b/i,
];
export function realProblems(items: string[]): string[] {
  return items.filter((i) => i.trim() && !NOT_A_PROBLEM.some((re) => re.test(i)));
}

/** Pages scoring below this (on either check) are redrawn once, then flagged for the parent. */
export const CONSISTENCY_THRESHOLD = 0.7;
export const STORY_MATCH_THRESHOLD = 0.7;

function clampBox(b: { left: number; top: number; width: number; height: number }) {
  const left = Math.min(Math.max(b.left, 0), 1);
  const top = Math.min(Math.max(b.top, 0), 1);
  const width = Math.min(Math.max(b.width, 0.01), 1 - left);
  const height = Math.min(Math.max(b.height, 0.01), 1 - top);
  return { left, top, width, height };
}

export class AnthropicVisionProvider implements VisionProvider {
  readonly name = "anthropic";
  private readonly claude: ClaudeJson;

  constructor(opts: ClaudeOptions) {
    this.claude = new ClaudeJson(opts);
  }

  get model() {
    return this.claude.model;
  }

  async checkPhoto(photo: ImageData, subject: PhotoSubject = "child"): Promise<WithUsage<PhotoCheck>> {
    if (subject === "pet") return this.checkPetPhoto(photo);
    const res = await this.claude.generate({
      label: "checkPhoto",
      system: VISION_SYSTEM,
      build: (p) => [
        imageBlock(photo),
        {
          type: "text",
          text: `${subject === "grownup" ? "Someone making a picture book uploaded this photo of a grown-up (for example a parent or grandparent) so an illustrator can draw them as a cartoon character in a child's book." : "Someone making a picture book uploaded this photo of a child so an illustrator can draw the child as a cartoon character."} Count the human faces. Say whether one face is clearly visible (not blurry, not tiny, not covered by hands, hats, sunglasses or heavy shadow). List up to 3 short, friendly problems the uploader could fix by choosing a different photo (call whoever is in the photo \"the child\", \"this person\" or \"the pet\", never \"your child\"); return an empty list if the photo is good.
mainFace: the face of the main subject (the largest, sharpest, most central face; with several people, the one the photo is mostly about) as a box in fractions of the image: left and top of the box's top-left corner, then width and height, each from 0 to 1. Null if there is no face.${retryNote(p)}`,
        },
      ],
      wire: WirePhoto,
      schema: PhotoSchema,
      maxTokens: CHECK_MAX_TOKENS,
      lowerEffortOnCutOff: false,
      // A photo check is refused for good when the AI service won't look at it: never re-run on a fallback model.
      fallbacks: false,
    });
    const v = res.value;
    const problems = [...v.problems];
    if (v.faces === 0) problems.unshift("We couldn't find a face in this photo.");
    if (v.faces > 1) problems.unshift(`We found ${v.faces} faces. Crop the photo to just ${subject === "grownup" ? "this person" : "the child"}, or use a photo with only them in it.`);
    const box = v.mainFace ? clampBox(v.mainFace) : null;
    // Cropping helps when there are other faces, or when the main face is small in a big scene.
    const cropWouldHelp = !!box && (v.faces > 1 || box.width * box.height < 0.02);
    return { value: { faces: v.faces, ok: v.faces === 1 && v.faceClearlyVisible, problems: problems.slice(0, 4), mainFace: box, cropWouldHelp }, usage: res.usage };
  }

  /** A pet's photo: exactly one clearly visible animal and nobody else (a person's hand or face included). faces holds the animals found. */
  private async checkPetPhoto(photo: ImageData): Promise<WithUsage<PhotoCheck>> {
    const res = await this.claude.generate({
      label: "checkPhoto",
      system: VISION_SYSTEM,
      build: (p) => [
        imageBlock(photo),
        {
          type: "text",
          text: `Someone making a picture book uploaded this photo of a family pet so an illustrator can draw it as a cartoon character in a child's book. Count the animals. Count the people (any human face or body, even partly in view, such as a hand or an arm). Say whether one animal is clearly visible (not blurry, not tiny, not mostly hidden, its face and coat markings visible). List up to 3 short, friendly problems the uploader could fix by choosing a different photo (call whoever is in the photo \"the child\", \"this person\" or \"the pet\", never \"your child\"); return an empty list if the photo is good.
mainAnimal: the whole main animal (the largest, sharpest, most central one; with several animals, the one the photo is mostly about) as a box in fractions of the image: left and top of the box's top-left corner, then width and height, each from 0 to 1. Null if there is no animal.${retryNote(p)}`,
        },
      ],
      wire: WirePetPhoto,
      schema: PetPhotoSchema,
      maxTokens: CHECK_MAX_TOKENS,
      lowerEffortOnCutOff: false,
      fallbacks: false,
    });
    const v = res.value;
    const problems = [...v.problems];
    if (v.people > 0) problems.unshift("We found a person in this photo. Crop the photo to just your pet, or use a photo with no people in it.");
    if (v.animals > 1) problems.unshift(`We found ${v.animals} animals. Crop the photo to just your pet, or use a photo with only them in it.`);
    if (v.animals === 0) problems.unshift("We couldn't find an animal in this photo.");
    const box = v.mainAnimal ? clampBox(v.mainAnimal) : null;
    // Cropping helps when there are other animals or people, or when the pet is small in a big scene.
    const cropWouldHelp = !!box && (v.animals > 1 || v.people > 0 || box.width * box.height < 0.05);
    const ok = v.animals === 1 && v.animalClearlyVisible && v.people === 0;
    // With a description too (a described dog), any photo with an animal in it and nobody else helps.
    const relaxedOk = v.animals >= 1 && v.people === 0;
    return { value: { faces: v.animals, ok, problems: problems.slice(0, 4), mainFace: box, cropWouldHelp, relaxedOk }, usage: res.usage };
  }

  async checkPage(input: PageCheckInput): Promise<WithUsage<PageCheck>> {
    // A set picture has nobody in it, so likeness is never checked.
    const withSheet = !!input.sheet && input.subject !== "set";
    const plan = input.plan ?? [];
    const hasPlan = plan.length > 0;
    const bible = input.bible
      ? input.heroSpecies
        ? `Expected traits: ${petBibleText(input.bible)}.`
        : `Expected traits: hair ${input.bible.hair}; eyes ${input.bible.eyes}; skin tone ${input.bible.skinTone}; face ${input.bible.faceShape}; glasses ${input.bible.glasses}; freckles ${input.bible.freckles}; outfit ${input.bible.signatureOutfit}.`
      : "";
    // A pet star is checked as the animal it is, never against hair, skin tone or glasses.
    const petDrift = input.heroSpecies
      ? `${input.childName} is a real ${input.heroSpecies}: different coat colors or markings, breed look or size, or drawn standing upright like a person, with hands, or in clothes the scene doesn't call for, is drift. `
      : input.heroGrownUp
        ? `${input.childName} is a grown-up grandparent: drawn as a child or a teenager, or much younger than the sheet, is drift. `
        : "";
    // A crowded page: everyone's drawings come after the hero's sheet, then the page itself.
    const crowd = input.people && input.subject !== "set" ? input.people : null;
    const ask = input.ask ?? [];
    const refs = crowd?.refs ?? [];
    const firstRef = withSheet ? 2 : 1;
    const pageAt = firstRef + refs.length;
    const intro =
      input.subject === "set"
        ? "The image is a set picture: one place from the story, drawn with nobody in it, that every page in that place will copy. Judge the place strictly against its layout and props below: where a prop blocks or fills a way, the way must read as a clear path and the prop must fill it, leaving only the space described, so open ground all round it is a contradiction."
        : input.subject === "sheet"
          ? `${withSheet ? `Image 1 is the approved character sheet for ${input.childName}. Image 2 is a new drawing of ${input.childName} in other clothes` : `The image is a drawing of ${input.childName}, someone from the story`}, shown three times side by side on a plain background (the whole body, a three-quarter view and a close-up), which every page will copy. It is not a page: there are no words, and being shown three times is right. Judge it strictly against the description below: every piece of clothing named there is worn, in its color. Judge only the character: what kind of being it is, its build, colors, markings, hair, face, clothes and the things it always wears or carries. Places, scenery, other characters, habits, sounds and its size next to others are left out on purpose and are never missing.`
        : crowd
          ? [
              withSheet ? `Image 1 is the approved character sheet for the hero, ${input.childName}.` : `The hero is ${input.childName}.`,
              ...refs.map((r, i) => `Image ${firstRef + i} is ${r.caption}.`),
              `Image ${pageAt} is the page illustration to check.`,
            ].join(" ")
          : withSheet
            ? `Image 1 is the approved character sheet for the hero, ${input.childName}. Image 2 is a page illustration.`
            : `The image is a page illustration. The hero is ${input.childName}.`;
    const looks = ask.length ? this.answer(input.page, ask, input.parentNote).catch((err) => ({ err })) : null;
    const res = await this.claude.generate({
      label: "checkPage",
      system: VISION_SYSTEM,
      build: (p) => [
        ...(withSheet && input.sheet ? [imageBlock(input.sheet)] : []),
        ...refs.map((r) => imageBlock(r.image)),
        imageBlock(input.page),
        {
          type: "text" as const,
          text: `${intro}

The words printed on this page: ${JSON.stringify(input.pageText)}
The picture must show: ${input.mustShow.length ? input.mustShow.map((m) => `"${m}"`).join("; ") : "(see the words)"}
It must also stay consistent with: ${input.continuity || "(nothing special)"}${planBlock(input)}${input.parentNote ? `\nThe parent asked for this on this picture, so it is not a mistake: ${input.parentNote}` : ""}

1. ${withSheet ? `likenessScore (0 to 1): is ${input.childName} drawn as the same character as in the sheet? 1 = clearly the same; below 0.7 = drift a parent would notice (${input.heroSpecies ? "different coat colors or markings, breed look, size, ears or tail" : "different hair color or style, skin tone, glasses, face or age"}). Outfit changes the scene calls for are fine. If the hero is missing, score 0. ${petDrift}${input.heroNewborn ? (input.heroGrows ? `${input.childName} is a baby in the first year, growing over this book: drawn as a toddler, standing or walking is drift; sitting up or crawling is fine where this page's words or scene call for it. ` : `${input.childName} is a newborn baby: drawn older (a toddler, standing, walking, crawling or sitting up alone) is drift${input.heroRides ? "; buckled in and leaning back in a baby car seat is fine" : ""}. `) : ""}${bible} likenessIssues: only real drifts, as short phrases (never something that matches or that the scene calls for).` : "likenessScore: return 1 and no likenessIssues (no sheet to compare)."}
2. storyScore (0 to 1): does the picture show what the words say? 1 = a reader would see everything the words describe; below 0.7 = something the words describe is missing, contradicted (for example the words say a hat is on his head but the picture shows it on his toes) or the lasting world state is not visible, or a recurring character is drawn differently from how it is described above (a different kind of animal, different colors, or glasses, a hat or clothes it should not have, or missing ones it should; clothes or gear that the words or the details above call for, such as pajamas or a helmet, are fine, but added glasses never are), or the land, a place or an object described above is drawn differently (a different ground color, plants or season; an object of a different color or clearly different size, or in the wrong position, such as a small rock beside an open trail where it must fill the trail; things on the wrong side of the path). Judge as a parent turning the pages would: small differences nobody would notice from the words (exact heights and distances, a pose, which way a face turns, the order of people standing together, a detail the words don't mention) are not mistakes and don't lower the score.${hasPlan ? " The plan lines are answered in 3, not here." : ""}${input.heroRides && input.subject !== "set" ? CAR_CHECK : ""} missing: each real mistake, as a short phrase saying what the picture should show instead. Never list something that is right, fine or called for by the scene, and never ask a question; an empty list when nothing is wrong.
${hasPlan ? PLAN_ITEM : "3. plan: this page has no plan, so return an empty list."}${crowd ? `\n${peopleItem(crowd.roster)}` : ""}
Ignore art style and any blank space left for text.${retryNote(p)}`,
        },
      ],
      wire: crowd ? WirePagePeople : WirePage,
      schema: crowd ? PagePeopleSchema : PageSchema,
      maxTokens: CHECK_MAX_TOKENS,
      lowerEffortOnCutOff: false,
    }).catch(async (err) => {
      const spent = await looks;
      throw addCost(err, spent && !("err" in spent) ? [spent.usage] : undefined);
    });
    const v = res.value as z.infer<typeof PageSchema> & Partial<Pick<z.infer<typeof PagePeopleSchema>, "people" | "grownUps" | "children">>;
    // Who is missing or drawn like someone else: only names on the roster, never the hero (likeness covers the hero).
    // A name may come back as the list or the lineup wrote it ("Anthony (grown-up)", "3 Anthony (Uncle)").
    const key = (n: string) => n.replace(/\([^)]*\)/g, "").replace(/^\s*\d+[.)]?\s+/, "").trim().toLowerCase();
    const known = new Map((crowd?.roster ?? []).map((r) => [key(r.name), r] as const));
    const people = crowd
      ? (v.people ?? []).flatMap((a) => {
          const r = known.get(key(a.name));
          if (!r || r.name === input.childName || a.status === "here") return [];
          // With no drawing to compare, only "missing" means anything.
          if (r.drawn === false && a.status === "unlike") return [];
          return [{ name: r.name, status: a.status as "missing" | "unlike" | "twice", seen: a.seen.trim() }];
        })
      : undefined;
    const likeness = withSheet ? { score: v.likenessScore, issues: realProblems(v.likenessIssues) } : null;
    // A plan line counts as broken only on a clear "no"; a missing answer counts as yes.
    const broken = plan.flatMap((line, i) => {
      const a = v.plan.find((x) => x.line === i + 1);
      return a?.holds === "no" ? [`${line.replace(/\.$/, "")} (the picture shows: ${a.seen.trim() || "something else"})`] : [];
    });
    const own = await looks;
    if (own && "err" in own) throw addCost(own.err, [res.usage]);
    const asked = own?.value ?? [];
    const ok = asked.every((a) => a.answer === "yes") && (!likeness || likeness.score >= CONSISTENCY_THRESHOLD) && v.storyScore >= STORY_MATCH_THRESHOLD && broken.length === 0 && !people?.length;
    // A page with no plan answers exactly as before.
    return { value: { likeness, story: { score: v.storyScore, missing: realProblems(v.missing) }, ...(hasPlan ? { plan: broken } : {}), ...(people ? { people } : {}), ...(ask.length ? { asked } : {}), ok }, usage: own ? sumUsage(this.name, [res.usage, own.usage]) : res.usage };
  }

  /** A page's own questions, asked about the picture with nothing else to think about. One left unanswered is as good as "cannot tell". */
  private async answer(page: ImageData, ask: string[], parentNote?: string): Promise<WithUsage<AskedQuestion[]>> {
    const res = await this.claude.generate({
      label: "checkPage.asked",
      system: VISION_SYSTEM,
      build: (p) => [imageBlock(page), { type: "text" as const, text: `${askText(ask, parentNote)}${retryNote(p)}` }],
      wire: WireAsked,
      schema: AskedSchema,
      maxTokens: CHECK_MAX_TOKENS,
      effort: "high",
      lowerEffortOnCutOff: false,
    });
    const value = ask.map((question, i) => {
      const a = res.value.asked.find((x) => x.question === i + 1);
      return { question, answer: a?.answer ?? ("cannot tell" as const), how: a?.how.trim() ?? "" };
    });
    return { value, usage: res.usage };
  }

  /**
   * One look at every story page in order (lib/jobs/handlers/bookCheck.ts): plan breaks, and drift the
   * plan never covered. It thinks carefully (effort "high"), and a cut-off retry thinks less and answers.
   */
  async checkBook(input: BookCheckInput): Promise<WithUsage<BookCheck>> {
    const intro = `These are the story pages of one children's picture book, in reading order, each with its words and its plan (where everyone is and how things stand on that page, made from the words before any picture was drawn). Each picture was drawn on its own, so a page can look right alone and still break the story when the pages are read in order. The hero is ${input.childName}.
How the land looks: ${input.world}
The characters, the same on every page: ${input.characters.join(" ") || "(see the pictures)"}
Within one place the viewpoint stays the same, so left and right are fixed: the plan lines say who is left or right of what, and which way each one faces.`;
    const res = await this.claude.generate({
      label: "checkBook",
      system: VISION_SYSTEM,
      build: (p) => [
        { type: "text" as const, text: intro },
        ...input.setPictures.flatMap((s) => [imageBlock(s.image), { type: "text" as const, text: `The image above is the set picture of ${s.placeName}: the map of that place, drawn with nobody in it.` }]),
        ...input.pages.flatMap((pg) => [
          {
            type: "text" as const,
            text: [
              `Page ${pg.page}, at ${pg.place || "a place seen once"}${pg.spotOrder ? ` (${pg.spotOrder})` : ""}. Words: ${JSON.stringify(pg.text)}. Plan: ${pg.plan.length ? pg.plan.map((l, i) => `(${i + 1}) ${l}`).join(" ") : "none."}`,
              pg.flagged.length ? `Its own check noted: ${pg.flagged.join("; ")}` : "",
            ]
              .filter(Boolean)
              .join(" "),
          },
          imageBlock(pg.image),
        ]),
        { type: "text" as const, text: `${BOOK_INSTRUCTIONS}${retryNote(p)}` },
      ],
      wire: WireBook,
      schema: BookSchema,
      maxTokens: MAX_TOKENS.bookCheck,
      effort: "high",
      lowerEffortOnCutOff: true,
    });
    return { value: { breaks: res.value.breaks, planGaps: res.value.planGaps }, usage: res.usage };
  }
}
