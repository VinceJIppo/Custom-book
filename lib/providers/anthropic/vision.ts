import { z } from "zod";
import type { PageCheck, PageCheckInput, PhotoCheck, PhotoSubject, VisionProvider } from "../vision/types";
import type { ImageData, WithUsage } from "../types";
import { list, note } from "../../schemas/story";
import { ClaudeJson, imageBlock, retryNote, type ClaudeOptions } from "./client";
import { MAX_TOKENS } from "./limits";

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

const WirePage = z.object({
  likenessScore: z.number(),
  likenessIssues: z.array(z.string()),
  storyScore: z.number(),
  missing: z.array(z.string()),
});
const PageSchema = z.object({
  likenessScore: z.number().min(0).max(1),
  likenessIssues: list(note(200), 6),
  storyScore: z.number().min(0).max(1),
  missing: list(note(240), 8),
});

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
          text: `${subject === "grownup" ? "A parent uploaded this photo of a grown-up (for example a parent or grandparent) so an illustrator can draw them as a cartoon character in a child's book." : "A parent uploaded this photo of their child so an illustrator can draw the child as a cartoon character."} Count the human faces. Say whether one face is clearly visible (not blurry, not tiny, not covered by hands, hats, sunglasses or heavy shadow). List up to 3 short, friendly problems a parent could fix by choosing a different photo; return an empty list if the photo is good.
mainFace: the face of the main subject (the largest, sharpest, most central face; with several people, the one the photo is mostly about) as a box in fractions of the image: left and top of the box's top-left corner, then width and height, each from 0 to 1. Null if there is no face.${retryNote(p)}`,
        },
      ],
      wire: WirePhoto,
      schema: PhotoSchema,
      maxTokens: CHECK_MAX_TOKENS,
      lowerEffortOnCutOff: false,
    });
    const v = res.value;
    const problems = [...v.problems];
    if (v.faces === 0) problems.unshift("We couldn't find a face in this photo.");
    if (v.faces > 1) problems.unshift(`We found ${v.faces} faces. Crop the photo to just ${subject === "grownup" ? "this person" : "your child"}, or use a photo with only them in it.`);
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
          text: `A parent uploaded this photo of their family pet so an illustrator can draw it as a cartoon character in a child's book. Count the animals. Count the people (any human face or body, even partly in view, such as a hand or an arm). Say whether one animal is clearly visible (not blurry, not tiny, not mostly hidden, its face and coat markings visible). List up to 3 short, friendly problems a parent could fix by choosing a different photo; return an empty list if the photo is good.
mainAnimal: the whole main animal (the largest, sharpest, most central one; with several animals, the one the photo is mostly about) as a box in fractions of the image: left and top of the box's top-left corner, then width and height, each from 0 to 1. Null if there is no animal.${retryNote(p)}`,
        },
      ],
      wire: WirePetPhoto,
      schema: PetPhotoSchema,
      maxTokens: CHECK_MAX_TOKENS,
      lowerEffortOnCutOff: false,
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
    return { value: { faces: v.animals, ok, problems: problems.slice(0, 4), mainFace: box, cropWouldHelp }, usage: res.usage };
  }

  async checkPage(input: PageCheckInput): Promise<WithUsage<PageCheck>> {
    // A set picture has nobody in it, so likeness is never checked.
    const withSheet = !!input.sheet && input.subject !== "set";
    const bible = input.bible
      ? `Expected traits: hair ${input.bible.hair}; eyes ${input.bible.eyes}; skin tone ${input.bible.skinTone}; face ${input.bible.faceShape}; glasses ${input.bible.glasses}; freckles ${input.bible.freckles}; outfit ${input.bible.signatureOutfit}.`
      : "";
    const res = await this.claude.generate({
      label: "checkPage",
      system: VISION_SYSTEM,
      build: (p) => [
        ...(withSheet && input.sheet ? [imageBlock(input.sheet)] : []),
        imageBlock(input.page),
        {
          type: "text" as const,
          text: `${input.subject === "set" ? "The image is a set picture: one place from the story, drawn with nobody in it, that every page in that place will copy." : withSheet ? `Image 1 is the approved character sheet for the hero, ${input.childName}. Image 2 is a page illustration.` : `The image is a page illustration. The hero is ${input.childName}.`}

The words printed on this page: ${JSON.stringify(input.pageText)}
The picture must show: ${input.mustShow.length ? input.mustShow.map((m) => `"${m}"`).join("; ") : "(see the words)"}
It must also stay consistent with: ${input.continuity || "(nothing special)"}${input.parentNote ? `\nThe parent asked for this on this picture, so it is not a mistake: ${input.parentNote}` : ""}

1. ${withSheet ? `likenessScore (0 to 1): is ${input.childName} drawn as the same character as in the sheet? 1 = clearly the same; below 0.7 = drift a parent would notice (different hair color or style, skin tone, glasses, face or age). Outfit changes the scene calls for are fine. If the hero is missing, score 0. ${input.heroNewborn ? `${input.childName} is a newborn baby: drawn older (a toddler, standing, walking, crawling or sitting up alone) is drift. ` : ""}${bible} likenessIssues: the drifts, as short phrases.` : "likenessScore: return 1 and no likenessIssues (no sheet to compare)."}
2. storyScore (0 to 1): does the picture show what the words say? 1 = a reader would see everything the words describe; below 0.7 = something the words describe is missing, contradicted (for example the words say a hat is on his head but the picture shows it on his toes) or the lasting world state is not visible, or a recurring character is drawn differently from how it is described above (a different kind of animal, different colors, or glasses, a hat or clothes it should not have, or missing ones it should; clothes or gear that the words or the details above call for, such as pajamas or a helmet, are fine, but added glasses never are), or the land, a place or an object described above is drawn differently (a different ground color, plants or season; an object of a different color or clearly different size, or in the wrong position, such as a small rock beside an open trail where it must fill the trail; things on the wrong side of the path). missing: each thing that is missing or contradicted, as a short phrase saying what the picture should show instead.
Ignore art style and any blank space left for text.${retryNote(p)}`,
        },
      ],
      wire: WirePage,
      schema: PageSchema,
      maxTokens: CHECK_MAX_TOKENS,
      lowerEffortOnCutOff: false,
    });
    const v = res.value;
    const likeness = withSheet ? { score: v.likenessScore, issues: v.likenessIssues } : null;
    const ok = (!likeness || likeness.score >= CONSISTENCY_THRESHOLD) && v.storyScore >= STORY_MATCH_THRESHOLD;
    return { value: { likeness, story: { score: v.storyScore, missing: v.missing }, ok }, usage: res.usage };
  }
}
