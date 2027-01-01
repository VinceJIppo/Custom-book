/**
 * Provider-neutral prompt text for illustrations. Every image adapter builds
 * its request from these strings so behavior stays consistent across providers.
 */
import { VIGNETTE_STYLES, type ArtStyle } from "../../schemas/theme";
import { petBibleText, type CharacterBible, type TextZone } from "../../schemas/story";
import type { CharacterSheetRequest, IllustrationRequest, SceneSet } from "./types";
import { HAIR_LENGTHS, type HairLength } from "../../schemas/child";
import { carPaintRule, mentionsCar, showsTheCar } from "../../books/car";

export const STYLE_DESCRIPTIONS: Record<ArtStyle, string> = {
  "watercolor-storybook":
    "classic children's picture book watercolor illustration: soft washes, visible paper texture, gentle ink outlines, warm natural light",
  "bold-comic":
    "bold, bright children's comic book illustration: clean thick outlines, flat saturated colors, simple cel shading, dynamic but friendly poses",
  "soft-3d":
    "soft 3D animated film look for young children: rounded shapes, smooth matte materials, gentle global illumination, expressive big eyes",
  "paper-cutout":
    "layered paper cutout collage illustration: cut construction paper shapes, subtle drop shadows between layers, visible paper grain",
  crayon:
    "hand-drawn crayon and colored pencil illustration as a talented child might draw: waxy strokes, textured fills, cheerful and loose",
  "gentle-ink-wash":
    "gentle classic picture-book illustration: fine, slightly sketchy pencil-and-ink outlines drawn with few lines, soft muted watercolor washes in honey, sage green, dusty rose and soft grey, delicate leafy branches and simple tufts of grass, tender understated expressions, quiet and calm; a small vignette scene on plain white paper whose edges fade softly into the white with no border, frame or background fill",
  "painted-whimsy":
    "delicate hand-painted children's book illustration in gouache and soft watercolor with fine colored-pencil linework, a nostalgic vintage-storybook feeling of childlike wonder: a soft, dreamy pastel palette of blush pink, butter yellow, powder blue, mint and cream with small touches of rose red; soft rosy cheeks; dainty florals, ribbons, bows, gingham and polka dots; small, charming details to discover that belong in this story's world; gentle glowing light and visible brush and paper texture; sweet and tender; the scene floats on warm cream paper with soft painterly edges that fade into the paper, no border or frame",
  "whimsical-ink":
    "whimsical, surreal and energetic hand-drawn picture-book illustration: loose, lively pen-and-ink linework with a slightly shaky, scratchy hand-drawn quality and visible pencil-like texture, filled with flat watercolor-style colors from a small bright palette and plenty of white paper; almost no straight lines or right angles anywhere: buildings lean, bulge and droop, towers corkscrew and wobble, roads loop and stairs curl, hills swell like waves, everything has a bouncy, slightly unstable, off-kilter energy; characters are exaggerated and rubbery with rounded or droopy bodies, long bendy limbs, floppy shapes and big expressive faces, including friendly made-up creatures with hybrid, humanlike traits; surreal, absurd settings and impossible contraptions full of pipes, gears, springs, balloons and odd gadgets; playful tilted perspective and lots of motion",
};

/**
 * How a style is painted, without its scene dressing or page layout. Character sheets (one
 * figure on a plain background) and edits (change only what was asked) use this, so a sheet's
 * outfit never picks up the house style's bows and gingham. Pages keep the full style text.
 */
const TECHNIQUE: Partial<Record<ArtStyle, string>> = {
  "painted-whimsy":
    "delicate hand-painted children's book illustration in gouache and soft watercolor with fine colored-pencil linework, a nostalgic vintage-storybook feeling: soft, dreamy pastel colors, soft rosy cheeks, gentle glowing light and visible brush and paper texture",
};
export const techniqueOf = (style: ArtStyle) => TECHNIQUE[style] ?? STYLE_DESCRIPTIONS[style];

export const NO_TEXT_RULE =
  "Absolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.";

export const SAFETY_RULE =
  "Wholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters.";

const ZONE_SPACE: Record<TextZone, string> = {
  top: "Keep the top third of the image calm and uncluttered (open sky, a plain wall or soft background) with no faces or important details there, because text will be placed over it.",
  bottom:
    "Keep the bottom third of the image calm and uncluttered (open ground, grass, floor or water) with no faces or important details there, because text will be placed over it.",
  left: "Keep the left third of the image calm and uncluttered with no faces or important details there, because text will be placed over it. Put the main action in the right two thirds.",
  right:
    "Keep the right third of the image calm and uncluttered with no faces or important details there, because text will be placed over it. Put the main action in the left two thirds.",
};

/** A spread crosses the fold between two pages, so the words' space also says where the faces go. */
const SPREAD_ZONE_SPACE: Partial<Record<TextZone, string>> = {
  left: "Keep the left third of the image calm and uncluttered with no faces or important details there, because text will be placed over it. Put the faces and main action in the right half of the picture, well away from the middle.",
  right:
    "Keep the right third of the image calm and uncluttered with no faces or important details there, because text will be placed over it. Put the faces and main action in the left half of the picture, well away from the middle.",
};

const SPREAD_FOLD = "This picture spans two facing pages that fold down the middle: keep every face and the main action well to one side of the center line, never on it.";

/** The line that keeps room for the words (and, on a spread, keeps faces off the fold). */
function spaceLine(req: IllustrationRequest): string {
  if (req.layout === "spread") return [req.textZone ? (SPREAD_ZONE_SPACE[req.textZone] ?? ZONE_SPACE[req.textZone]) : "", SPREAD_FOLD].filter(Boolean).join(" ");
  if (VIGNETTE_STYLES.has(req.style))
    return "Draw the scene as a small, airy vignette in the middle of a plain white page: generous empty white space all around, edges fading softly into the white paper, no background color filling the frame.";
  return req.textZone ? ZONE_SPACE[req.textZone] : "";
}

export function describeBible(name: string, b: CharacterBible, who = "the hero, a young child"): string {
  const parts = [
    `hair: ${b.hair}`,
    `eyes: ${b.eyes}`,
    `skin tone: ${b.skinTone}`,
    `face: ${b.faceShape}`,
    `glasses: ${b.glasses || "none"}`,
    `freckles: ${b.freckles || "none"}`,
    `usual outfit: ${b.signatureOutfit}`,
  ];
  if (b.otherDetails) parts.push(b.otherDetails);
  return `${name} (${who}) must look exactly like the character in the reference image: ${parts.join("; ")}.`;
}

/** How a newborn baby (the hero or someone in the cast) is drawn on every page. */
const newbornRule = (name: string, rides = false) =>
  `${name} is a tiny newborn baby on every page: held in someone's arms, carried in a sling, lying in a pram, crib or on a blanket${rides ? `, or, only in a car, lying back in a rear-facing baby car seat on the back seat with the straps flat and snug over the shoulders, no coat, blanket, cushion or toy around ${name}` : ""}; never standing, walking, crawling, sitting up alone or holding things; always dressed; the same small size next to everyone.`;

/** A newborn hero in a story that follows the first year: the same baby, growing only as this page's scene says. */
const growingBabyRule = (name: string) =>
  `${name} is a baby in the first year, drawn from the character sheet as a newborn and growing as this page's scene says: a tiny baby held close or lying down unless the scene has ${name} sitting up (propped or in a high chair) or crawling; never standing or walking; always dressed; the same face, hair, eye and skin color as on the sheet.`;

/** The same for a star who is older now, and on the sheet, than in the story (playsBaby). */
const olderNowRule = (name: string) =>
  `${name} is a baby in the first year all through this story, though the character sheet shows ${name} older: a tiny baby held close or lying down unless this page's scene has ${name} sitting up (propped or in a high chair) or crawling; never standing or walking, never as old or as big as on the sheet; always dressed, in simple baby clothes; the hair color, eye color and skin tone of the sheet, with a baby's round face and short soft hair, and no glasses.`;

/** What the picture check is told of them: the sheet is for their colors, not their age. */
export const olderSheetCheck = (name: string) =>
  `The character sheet shows ${name} as old as ${name} is now, but in this story ${name} is a baby in the first year. Looking younger and smaller than the sheet, with a rounder face, shorter hair, baby clothes and no glasses, is right and never a difference: compare only hair color, eye color and skin tone. ${name} drawn as old as on the sheet is a real mistake.`;

/** A pet star on every page: the real animal of its sheet, never a person in an animal suit. */
const heroPetRule = (name: string, species: string) =>
  `${name} is always a real ${species} with natural animal anatomy on every page: on four legs, never standing upright like a person, never holding things in paws like hands, the same size next to everyone as on the sheet; no clothes unless this page's scene says so.`;

/** A grandparent star on every page: the grown-up of their sheet, never drawn younger. */
const heroGrownUpRule = (name: string) =>
  `${name} is a grown-up grandparent on every page: adult height and build, taller than every child, with the same age, face and hair as on the sheet; never drawn as a child or a teenager.`;

/** The hero's baby rule (or a pet star's real-animal rule, or a grandparent star's grown-up rule), or "". */
const heroBabyRule = (req: { childName: string; heroNewborn?: boolean; heroGrows?: boolean; heroOlderNow?: boolean; heroRides?: boolean; heroSpecies?: string; heroGrownUp?: boolean }) =>
  req.heroOlderNow
    ? olderNowRule(req.childName)
    : req.heroNewborn
      ? (req.heroGrows ? growingBabyRule(req.childName) : newbornRule(req.childName, req.heroRides))
      : req.heroSpecies
        ? heroPetRule(req.childName, req.heroSpecies)
        : req.heroGrownUp
          ? heroGrownUpRule(req.childName)
          : "";

/** The babies in a picture: the hero, and any baby in the cast. */
const babiesIn = (req: { childName: string; cast?: Array<{ name: string; newborn?: boolean }> }) => [req.childName, ...(req.cast ?? []).filter((c) => c.newborn).map((c) => c.name)];

/** The place picture this page copies exactly, which may be one of the car (theme.fixedPictures). */
const carCopied = (req: IllustrationRequest) => (req.set?.plate?.same ? req.set.place?.name : undefined);

/** True when this page has plan lines (lib/books/state.ts). Pages without them keep today's prompt word for word. */
const hasPlan = (req: IllustrationRequest) => !!req.scene.plan?.lines.length;

/**
 * Someone drawn again since the book was made: what their earlier drawing had (pregnant, long red
 * curls) is left out, even where the scene, plan, story or words, all written from that drawing, say it.
 */
export function retiredLine(name: string, retired: string | undefined): string {
  return retired ? `${name} was drawn differently when this book was made, with ${retired}. That is no longer how ${name} looks: draw ${name} only as the current character sheet shows, and leave all of that out, even where this page's scene, plan, story or words mention it.` : "";
}

/** The family lineup's place among the attached images: after the hero's sheet and the cast's own sheets. */
const lineupIndex = (req: IllustrationRequest) => (req.characterRef ? 1 : 0) + (req.cast ?? []).filter((c) => c.image).length;
const ordinal = (i: number) => ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][i] ?? `#${i + 1}`;

/**
 * With a note from the parent, everyone drawn in this page's clothes is also sent in their usual ones, and the image
 * service, which reads the whole note, takes whichever it asks for. Nothing here decides what the note means: "no
 * raincoat on him, please add it" and "no raincoat, please" are one word apart. first: how many images come before them.
 * A change to a finished picture ("edit") goes by what they have on in it, which an earlier change may have altered.
 */
function usualLines(req: { childName: string; heroUsual?: unknown; cast?: Array<{ name: string; image?: unknown; usual?: unknown; usualOutfit?: string }> }, first: number, kind: "picture" | "edit"): string[] {
  const drawn = [...(req.heroUsual ? [req.childName] : []), ...(req.cast ?? []).filter((c) => c.image && c.usual).map((c) => c.name)];
  const rule = (name: string, these: "these" | "the clothes in this one") =>
    kind === "edit"
      ? `If the requested change says nothing about ${name}'s clothes, ${name} keeps on exactly what ${name} is wearing in the first attached image, whatever the drawings show. Use ${these} only if the requested change asks for ${name} to be in the usual clothes, or for what ${name} wears over them to come off.${these !== "these" ? ` Use the clothes of ${name}'s other drawing only if it asks for those, or adds ${name} to the picture without a word about clothes.` : ""} If something ${name} wears is marked or wrong, put just that right.`
      : `In this part of the story ${name} wears what ${name}'s other drawing shows. Use ${these} only if the parent's note asks for ${name} to be in the usual clothes, or for what ${name} wears over them to come off; if it says something ${name} wears is missing, marked or wrong, keep the clothes of the other drawing and put that right, and if it says nothing about ${name}'s clothes, keep them as they are in the other drawing.`;
  return [
    ...drawn.map((name, i) => `The ${ordinal(first + i)} attached image shows ${name} in ${name}'s usual clothes. ${rule(name, "the clothes in this one")}`),
    ...(req.cast ?? []).flatMap((c) => (!c.image && c.usualOutfit ? [`${c.name}'s usual clothes: ${noEndDot(c.usualOutfit)}. ${rule(c.name, "these")}`] : [])),
  ];
}

/** What the family lineup picture is and how to read it (lib/images/lineup.ts). */
export function lineupLine(req: IllustrationRequest): string {
  const l = req.lineup;
  if (!l?.names.length) return "";
  const grid = l.rows > 1 ? `in ${l.rows} rows of up to ${l.columns}, numbered left to right and then top to bottom` : "in one row, numbered left to right";
  const pets = (req.cast ?? []).filter((c) => c.lineupSlot && c.kind === "pet").map((c) => c.name);
  const who = pets.length ? `${l.names.length} family members (people and ${pets.length === 1 ? "a pet" : "pets"})` : `${l.names.length} ${l.names.length === 1 ? "person" : "people"}`;
  const petRule = pets.length ? ` ${pets.join(" and ")} ${pets.length === 1 ? "is a real animal" : "are real animals"}: match the coat, markings, size and eyes, never people's hair, skin, clothes or glasses.` : "";
  return `The ${ordinal(lineupIndex(req))} attached image is the family lineup: the approved character drawings of ${who} in this picture, ${grid}, each with their name printed under it: ${l.names.map((n, i) => `${i + 1} ${n}`).join(", ")}. Each drawing shows the whole body from the front and a close-up of the face. Everyone in the lineup is in this scene: before you finish, check that each one appears exactly once, nobody left out and nobody drawn twice. Draw every one of them exactly like their own drawing in the lineup: for a person the same face, hair color and style, skin tone, eye color, glasses and age, in this book's art style, with clothes only as this page's plan or scene says.${petRule} The names are labels for you only: never write any name, number or label in the picture, and never copy the lineup's white background, rows or standing poses.`;
}

/** One line per other real person (or the family's pet): which attached sheet is theirs, or how they look. */
function castLines(req: IllustrationRequest): string[] {
  let n = req.characterRef ? 1 : 0;
  const lineupAt = lineupIndex(req);
  const lines = (req.cast ?? []).map((c) => {
    // A pet's sheet notes are read as an animal's (coat, nose, markings, collar), never as hair, glasses or freckles.
    const base = c.bible ? (c.kind === "pet" ? petBibleText(c.bible) : describeBible(c.name, c.bible).replace(/^.*?: /, "").replace(/\.$/, "")) : (c.look ?? "");
    const all = [base, c.hairLength].filter(Boolean).join("; ");
    const traits = all ? (c.bible ? ` (${all})` : `: ${all}`) : "";
    const species = c.species || "pet";
    // Babies stay babies and pets stay real animals, whatever the scene says they do.
    const rule = c.newborn
      ? ` ${newbornRule(c.name, req.heroRides)}`
      : c.kind === "pet"
        ? ` ${c.name} is always a real ${species} with natural animal anatomy, the same size next to ${req.childName}, no clothes unless the scene says so.`
        : "";
    const was = c.retiredLook ? ` ${retiredLine(c.name, c.retiredLook)}` : "";
    if (c.image) {
      const line = `The ${ordinal(n)} attached image is the approved character sheet for ${c.name}, ${c.label}. Draw ${c.name} exactly like that sheet${traits}, in the same art style, changing clothes only when this page's ${hasPlan(req) ? "plan or scene" : "scene"} says so.${rule}${was}`;
      n++;
      return line;
    }
    if (c.lineupSlot && req.lineup) {
      return `${c.name}, ${c.label}, is number ${c.lineupSlot} in the family lineup (the ${ordinal(lineupAt)} attached image). Draw ${c.name} exactly like that drawing${traits}, in the same art style, changing clothes only when this page's ${hasPlan(req) ? "plan or scene" : "scene"} says so.${rule}${was}`;
    }
    // A grandkid with no sheet notes is a child (other books keep their words as they were).
    const fallback = c.newborn ? ": a tiny newborn baby" : c.kind === "pet" ? `: a friendly ${species}` : c.kind === "child" && req.heroGrownUp ? ": a friendly child" : ": a friendly grown-up";
    return `${c.name}, ${c.label}, looks like this${traits || fallback}. Keep them looking the same on every page.${rule}${was}`;
  });
  return [...lines, lineupLine(req), rosterLine(req)].filter(Boolean);
}

const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * A crowded page (one with a family lineup): exactly who is in the picture, the grown-ups and the
 * children apart, so the model counts them, leaves nobody out and never blends two people into one.
 */
export function rosterLine(req: IllustrationRequest): string {
  if (!req.lineup?.names.length) return "";
  const here = [
    ...(req.heroInPicture === false ? [] : [{ name: req.childName, kind: req.heroSpecies ? "pet" : req.heroGrownUp ? "grownup" : "child" }]),
    ...(req.cast ?? []).filter((c) => !c.away).map((c) => ({ name: c.name, kind: c.kind ?? "child" })),
  ];
  const of = (k: string) => here.filter((p) => p.kind === k).map((p) => p.name);
  const grown = of("grownup");
  const kids = of("child");
  const pets = of("pet");
  const groups = [
    grown.length ? `${grown.length} ${grown.length === 1 ? "grown-up" : "grown-ups"} (${andList(grown)})` : "",
    kids.length ? `${kids.length} ${kids.length === 1 ? "child" : "children"} (${andList(kids)})` : "",
    pets.length ? `${pets.length === 1 ? "the pet" : `${pets.length} pets`} ${andList(pets)}` : "",
  ].filter(Boolean);
  const people = grown.length + kids.length;
  return `Exactly ${people} ${people === 1 ? "person is" : "people are"} in this picture${pets.length ? `, with ${pets.length === 1 ? "a pet" : "pets"}` : ""}: ${andList(groups)}. Count them before you finish: each one appears exactly once as their own person, nobody is left out and nobody extra is added. Never mix two people's looks into one: every person keeps their own face, hair, skin tone, age and clothes, even cousins or siblings who look alike, and two grown-ups with the same role (two dads or two moms) are two different people.`;
}

/** A name at the start of a sentence ("the narrow bend" reads "The narrow bend"). */
const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const noEndDot = (s: string) => s.trim().replace(/\.+$/, "");

/** The land line: every outdoor picture keeps the book's land, whatever the art style's palette says. */
function worldLine(set: SceneSet | undefined): string {
  return set && !set.indoor && set.world ? `The land in this book, the same on every page (keep these colors even where the art style's own palette would differ): ${set.world}` : "";
}

/** The set picture (attached last), this page's place and the props that belong here. withPlan: the page has plan lines. */
function setLines(set: SceneSet | undefined, withPlan: boolean): string[] {
  if (!set) return [];
  const plate = set.plate
    ? set.plate.same
      ? withPlan
        ? `The last attached image is this book's set picture of ${set.plate.placeName}, drawn with nobody in it. Use it as the map of this place, not as this page's picture: the ground, rocks, plants and objects stay exactly where it puts them, at the same size, shape and color, and nothing in the place moves, grows, shrinks or changes color. Keep its viewpoint whatever this page's camera line says: the camera may come closer, pull back or slide sideways to follow the people, but it never turns round, so everything keeps the same left and right as in the set picture. People, animals, bikes and everything they carry are not part of the place: draw each one at the spot this page's plan gives them, left or right of the things in the place exactly as the plan says. Do not copy its empty look: add this page's people and action, drawn only from their character sheets and descriptions. Take the light and sky from this page's plan. If this page's scene says something in the place has changed, show that change and keep everything else.`
        : `The last attached image is this book's set picture of ${set.plate.placeName}, drawn with nobody in it. This page happens in exactly that place: copy its ground color and texture, its rocks, trees and plants and where each one stands, its light, and every object in it at the same size, shape and color. The camera may come closer, pull back or turn a little as this page's camera line asks, but nothing in the place moves, grows, shrinks or changes color. Do not copy its empty look: add this page's people and action, drawn only from their character sheets and descriptions. If this page's scene says something in the place has changed, show that change and keep everything else.`
      : `The last attached image is this book's set picture of ${set.plate.placeName}, drawn with nobody in it. This page happens somewhere else in the same land, so do not copy that place's layout or the objects in it; match only the land: the same ground color and texture, the same kinds and colors of rock and plants, the same sky and light${withPlan ? ", unless this page's plan gives a different time of day or weather" : ""}.`
    : "";
  return [
    plate,
    set.place ? `${capFirst(set.place.name)} always looks like this, whatever the camera angle: ${set.place.layout}` : "",
    ...set.props.map((p) =>
      p.here
        ? `${capFirst(p.name)} looks exactly like this wherever it appears: ${p.look}`
        : `${capFirst(p.name)} is not here on this page: leave its spot clear. Everything else in the place stays as described.`,
    ),
  ];
}

/**
 * This page's plan (lib/books/state.ts), between its words and its scene: where everyone is and how
 * things stand, who is not in the picture, what changed since the page before, and the place's spots
 * from left to right. Empty for pages without plan lines, so their prompt stays exactly as before.
 */
function planLines(req: IllustrationRequest): string[] {
  const plan = req.scene.plan;
  if (!plan?.lines.length) return [];
  const overrides = req.set?.plate ? "the set picture, the camera line or anything else here" : "the camera line or anything else here";
  const spots = req.set?.place?.spots?.length ? `In ${req.set.place.name}, from left to right: ${req.set.place.spots.map(noEndDot).join("; ")}.` : "";
  return [
    `This page's plan, made from the words of the whole book: where everyone is and how things stand on this page. The pages are drawn one at a time, so follow it exactly, even where ${overrides} suggests something different:`,
    ...plan.lines.map((l) => `- ${l}`),
    plan.away.length ? `Not in this picture at all: ${plan.away.join("; ")}.` : "",
    plan.changed.length ? `Since the page before: ${plan.changed.join(" ")}` : "",
    spots,
  ];
}

/** The parent's note: it wins over the set picture, this page's plan and the descriptions above. */
function noteLine(req: IllustrationRequest, withPlan: boolean): string {
  if (!req.note) return "";
  if (withPlan) return `Parent's note for this picture (follow it where it differs from ${req.set ? "the set picture, this page's plan" : "this page's plan"} or the descriptions above): ${req.note}`;
  return req.set ? `Parent's note for this picture (follow it where it differs from the set picture or the descriptions above): ${req.note}` : `Parent's note for this picture: ${req.note}`;
}

export function buildIllustrationPrompt(req: IllustrationRequest): string {
  if (req.kind === "set") return buildSetPicturePrompt(req);
  const withPlan = hasPlan(req);
  const lines = [
    `Illustration for one page of a children's picture book. Art style: ${STYLE_DESCRIPTIONS[req.style]}.`,
    worldLine(req.set),
    req.characterRef
      ? req.heroOlderNow
        ? `The first attached image is the approved character sheet for ${req.childName}, who is older there than in this story. Draw ${req.childName} as the baby this child once was: take only the hair color, eye color and skin tone from that sheet, and its art style, never its age, size, hair length, glasses or clothes.`
        : req.heroSpecies
        ? `The first attached image is the approved character sheet for ${req.childName}, the family's ${req.heroSpecies}. Draw ${req.childName} as exactly the same animal as in that sheet: the same breed look, size and build, coat colors and markings in the same places, ears, tail and eye color, in the same art style. ${req.childName} wears only what the sheet shows (a collar or nothing) unless this page's ${withPlan ? "plan or scene" : "scene"} says otherwise.`
        : `The first attached image is the approved character sheet for ${req.childName}. Draw ${req.childName} with exactly the same face, hair, skin tone and proportions as in that sheet, in the same art style. ${req.childName} wears the sheet's outfit unless this page's ${withPlan ? "plan or scene" : "scene"} says otherwise (for example pajamas, a coat and mittens, or a helmet).`
      : "",
    req.bible
      ? req.heroOlderNow
        ? `${req.childName} (the hero, a baby in this story) has hair of this color: ${req.bible.hair} (only the color, never the length or style); eyes: ${req.bible.eyes}; skin tone: ${req.bible.skinTone}.`
        : req.heroSpecies
        ? `${req.childName} (the hero, a real ${req.heroSpecies}) must look exactly like the animal in the reference image: ${petBibleText(req.bible)}.`
        : req.heroNewborn
          ? describeBible(req.childName, req.bible, "the hero, a newborn baby")
          : req.heroGrownUp
            ? describeBible(req.childName, req.bible, "the hero, a grown-up grandparent")
            : describeBible(req.childName, req.bible)
      : "",
    retiredLine(req.childName, req.heroRetiredLook),
    heroBabyRule(req),
    ...castLines(req),
    req.story?.characters?.length
      ? `Recurring characters, drawn the same on every page of this book (never change their species and never add glasses; keep their hair, colors, size, clothes and accessories the same, and add no hats or anything not listed, unless this page's scene says something changed):\n${req.story.characters.map((c) => `- ${c}`).join("\n")}`
      : "",
    ...setLines(req.set, withPlan),
    req.story?.summary ? `The whole story, for context (draw only this page's moment): ${req.story.summary}` : "",
    req.story?.previousMoment ? `The page before shows: ${req.story.previousMoment}.` : "",
    req.story?.nextMoment ? `The page after shows: ${req.story.nextMoment}.` : "",
    req.story?.pageText ? `The words on this page (for meaning only; never draw any words): ${JSON.stringify(req.story.pageText)}` : "",
    ...planLines(req),
    `Scene: ${req.scene.action}.`,
    req.scene.mustShow?.length ? `The picture MUST clearly show, exactly as described: ${req.scene.mustShow.join("; ")}.` : "",
    req.scene.continuity ? `Keep consistent with the rest of the book: ${req.scene.continuity}.` : "",
    `Characters present: ${req.scene.characters.join(", ") || req.childName}.`,
    `Setting: ${req.scene.setting}.`,
    `Mood: ${req.scene.mood}. Camera: ${req.scene.framing}.`,
    // After the scene, so it wins over a plan that still sees the car from the side.
    req.heroRides && (showsTheCar(req.scene) || mentionsCar(carCopied(req) ?? "")) ? carPaintRule(babiesIn(req), req.scene, carCopied(req)) : "",
    // What the story's maker says goes wrong on this page (starter.hardPages).
    req.ask?.length ? `The hard part of this picture. Someone who has only the picture will be asked ${req.ask.length === 1 ? "this, and the answer" : "these, and every answer"} must be a clear yes, with nothing that decides it hidden or outside the picture: ${req.ask.join(" ")}${req.show ? ` So draw it this way, even where a line above says something else: ${req.show}` : ""}` : "",
    req.palette.length ? `Color palette leaning on ${req.palette.join(", ")}.` : "",
    spaceLine(req),
    // A whole-book check's correction (lib/jobs/handlers/bookCheck.ts), kept apart from the parent's note.
    req.fix ? `Correction for this redraw (a look at the whole book found that this page did not fit the pages around it; the correction agrees with this page's plan): ${req.fix}` : "",
    noteLine(req, withPlan),
    ...usualLines(req, lineupIndex(req) + (req.lineup ? 1 : 0), "picture"),
    "Keep every face and important detail well inside the frame, away from the edges (the page will be trimmed and bound). Show every character's whole head, hair and raised hands, with clear space above the tallest head: the top edge must never cut through a head or face.",
    NO_TEXT_RULE,
    SAFETY_RULE,
  ];
  return lines.filter(Boolean).join("\n");
}

/**
 * The set picture's layout sketch (lib/books/sketch.ts), when a prop blocks the way: what each flat grey
 * shape is, so the picture copies where things are and how big, and nothing else.
 */
function sketchLine(set: SceneSet | undefined): string {
  const k = set?.sketch;
  if (!k) return "";
  return `The attached image is a rough layout sketch made of flat grey shapes, not a picture and not a style. Copy only where things are and how big they are, and paint everything in the art style, land and colors described above, never the sketch's greys, outlines or bumps. The white band with dark edges is the way, a clear path in a lighter shade of this place's own ground, running from the left edge of the picture to the right edge. The dark shape on it is ${k.prop}: it sits on the way itself, as big as the sketch shows, covering the way from its back edge ${k.gap ? "down to the thin strip of way left in front of it, which stays plainly narrow" : "right over its front edge, with no gap"}. The mid-grey area behind the way is what lines its back edge in the description, and the row of grey bumps along its front edge is what lines its front edge (plants, a hedge, a wall), growing right up to the way, so nobody could go round ${k.prop}. The pale area at the top is the land and sky far back.`;
}

/** A page of the book that is painted already, in the set picture's own place. */
function paintedLine(set: SceneSet | undefined): string {
  if (!set?.painted) return "";
  return "The attached image is a finished page of this very book, set in this very place. Paint the same place as it is there: the same ground, plants, buildings and objects in the same colors and shapes, with the same light and brushwork. Leave out everyone and everything they carry, and show the parts of the place that page doesn't reach as they are described above.";
}

/**
 * The book's set picture: one place from the story drawn once with nobody in it, so every page set
 * there can match it. No character sheet, no cast and no page words.
 */
export function buildSetPicturePrompt(req: IllustrationRequest): string {
  const set = req.set;
  const props = (set?.props ?? []).map((p) => `${p.name}: ${noEndDot(p.look)}`);
  const edges = VIGNETTE_STYLES.has(req.style) ? "; let only the outer edges fade softly into the paper" : "";
  return [
    `A set picture for a children's picture book: one place from the story, drawn once with nobody in it, so every page set there can match it. Art style: ${STYLE_DESCRIPTIONS[req.style]}.`,
    set?.world ? `The land in this book (keep these colors even where the art style's own palette would differ): ${set.world}` : "",
    set?.place ? `The place: ${set.place.name}. ${set.place.layout}` : "",
    // A place people move through is drawn side-on, so every page can put them left or right of its landmarks.
    set?.place?.spots?.length
      ? `${set.indoor ? "" : "Draw it from the side, or at a slant from a little above, so the way runs from left to right across the picture. "}From left to right, these spots must be open and easy to see: ${set.place.spots.map(noEndDot).join("; ")}.`
      : "",
    props.length ? `Show these exactly as described, in their places: ${props.join("; ")}.` : "",
    sketchLine(set),
    paintedLine(set),
    `Nobody is in the picture: no people, no animals, ${set?.indoor ? "and nothing lying about that the description does not name" : "no bikes, toys or bags"}. Show the whole place large and clear from the viewpoint its description gives, filling most of the picture, ${set?.sky ? `in this light: ${noEndDot(set.sky)}` : "in the story's usual light"}${edges}.`,
    // The automatic redraw after a failed check ("Important corrections: ..."): without it the redraw is a blind re-roll.
    req.note ?? "",
    NO_TEXT_RULE,
    SAFETY_RULE,
  ]
    .filter(Boolean)
    .join("\n");
}

/** What a character sheet prompt is built from: the request (photos and count aside) plus this try's variant. */
/** hasPhotos: false for a sheet drawn from words alone (a described dog, the made-up people in a sample book); a newborn never has photos. */
/** fromDrawing: no photos are left, so the chosen character drawing (the first attached image) stands in for them. */
export type CharacterSheetPromptOptions = Pick<CharacterSheetRequest, "style" | "outfit" | "subject" | "hairLength" | "pronouns" | "description" | "species" | "note"> & {
  variant: number;
  hasPrevious?: boolean;
  hasPhotos?: boolean;
  fromDrawing?: boolean;
  /** A page already painted with them in it is attached last, to match. */
  hasPainted?: boolean;
};

/** Drawing the chosen character again without photos: the same character, changed only where asked. */
const SAME_AS_DRAWING = "Change only what is asked below; everything else stays exactly as it is in the drawing.";
/** The outfit when drawing from the chosen character and the parent named no new one. */
const DRAWING_OUTFIT = "the same outfit as in the attached character drawing, unless the changes below say otherwise";

/**
 * Drawing again with the parent's changes: the last attached image is the earlier drawing, and only
 * what the parent asked for changes. Placed after the rules above, so the photos still set the likeness.
 */
function sheetChanges(opts: CharacterSheetPromptOptions): string {
  const note = opts.note?.trim();
  if (!note && !opts.hasPrevious && !opts.hasPainted) return "";
  return [
    // A page painted before the book was bought (lib/books/preview.ts) already shows them: the rest of the book matches it.
    opts.hasPainted
      ? opts.subject === "character"
        ? "The attached image is a finished page of this very book with this character in it. Draw exactly the character that is there: the same kind of being, size, colors, markings, face and clothes. Leave out everyone else on that page and its place."
        : "The last attached image is a finished page of this very book where they wear this outfit. Copy the outfit from it: the same pieces in the same colors and shapes. Copy nothing else from that page."
      : "",
    opts.hasPrevious ? "The last attached image is an earlier drawing of this same character: keep what is right in it (the same character, likeness and art style)." : "",
    note ? `The person making the book asked for these changes on this try, so make them clearly while keeping everything else as described above: ${note.replace(/\.+$/, "")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Someone made up for a sample book (lib/samples/people.ts): no photo or drawing exists, only these words, which name the clothes too. */
const madeUp = (opts: CharacterSheetPromptOptions) => (opts.hasPhotos === false && !opts.fromDrawing ? opts.description?.trim().replace(/\.+$/, "") : undefined);
const fromWords = (who: string, look: string) =>
  `There are no photos. Draw an original illustrated ${who} who is made up, exactly as described: ${look}. Follow every detail of that description in all three views: the age and build, the face, the skin tone, the eye color, the hair's color, length and style, and every piece of clothing with its color.`;

const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

/**
 * A grown-up woman's outfit when the parent names none: slim-cut jeans and a t-shirt, with the
 * t-shirt, the wash of the jeans and the shoes different on each try so each try looks different.
 * Only the t-shirt is on top (the image service otherwise adds a knit sweater or a cardigan).
 */
export const WOMAN_OUTFITS = [
  "slim-cut blue jeans and a plain crew-neck t-shirt in a warm, cheerful color such as coral, mustard or teal, with clean white sneakers; just the t-shirt on top (no sweater, cardigan or jacket)",
  "slim-cut dark-wash jeans and a soft striped t-shirt, with comfortable flat shoes; just the t-shirt on top (no sweater, cardigan or jacket)",
  "slim-cut light-wash jeans and a soft sage green t-shirt, with simple sneakers; just the t-shirt on top (no sweater, cardigan or jacket)",
] as const;

export function buildCharacterSheetPrompt(opts: CharacterSheetPromptOptions): string {
  // Each try draws one picture without seeing the earlier ones, so every try names its own pose,
  // and the third try names its own outfit color (only when the parent typed no outfit).
  const tryNumber = opts.variant % 3;
  // Drawn again from the chosen character, the outfit stays as it was unless the parent changes it.
  const color = tryNumber === 2 && !opts.outfit && !opts.fromDrawing ? " in soft sage green" : "";
  if (opts.subject === "newborn") {
    // No photos: the baby is drawn from the parent's words. Always dressed and on their own (which keeps
    // the image service's safety filter happy), never a toddler, and the close-up on the right, where the
    // bookshelf's round preview looks for the face (lib/images/findFace.ts). Eyes open so their color shows.
    const pose = ["", "This time: a tiny content smile and little fists up by the cheeks.", "This time: wide curious eyes and one tiny foot kicking."][tryNumber];
    return [
      `Create a character turnaround sheet for a children's picture book, in this art style: ${techniqueOf(opts.style)}.`,
      `There are no photos. Draw an original illustrated newborn baby, a few weeks old${opts.description ? `, exactly as described: ${opts.description}` : ""}.`,
      "Keep them a tiny newborn in every view: a big round head for the small body, soft round cheeks, short arms and legs curled in, tiny hands. Never a toddler: never standing, sitting up alone, crawling or holding anything.",
      "Show the same baby three times side by side on a plain light background: on the left a front view of the whole baby lying on their back, seen from above with the head at the top and the face toward us; in the middle a three-quarter view lying on a soft plain blanket; on the right a close-up portrait of the face with the eyes open so their color shows. Peaceful, content expression.",
      `Outfit: ${opts.outfit || `a soft plain long-sleeved sleepsuit${color}`}. Always fully dressed. No grown-ups, hands, toys or bottles in the picture.`,
      sheetChanges(opts),
      pose,
      NO_TEXT_RULE,
      SAFETY_RULE,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (opts.subject === "pet") {
    const kind = opts.species?.trim() || "animal";
    const pose = ["", "This time: a bright, curious look with the head tilted a little in the front view.", "This time: a calm, relaxed look, resting comfortably in the front view."][tryNumber];
    const described = opts.description?.trim().replace(/\.+$/, "");
    // With photos, the photos set the likeness and the family's words fill in what they don't show.
    // With none (a dog the family described), the words are all there is, so every detail is followed.
    const fromPhotos = opts.hasPhotos !== false;
    return [
      `Create a character turnaround sheet for a children's picture book, in this art style: ${techniqueOf(opts.style)}.`,
      opts.fromDrawing
        ? `There are no photos. The first attached image is the chosen character drawing of a real family pet, ${article(kind)} ${kind}. Draw this exact same pet again, clearly the same animal: the same breed look, size and build, coat colors, length and texture, every marking in the same place, eye color, ears and tail, in the same art style. Keep it a real ${kind} with natural animal anatomy: it stands and moves like a real ${kind}, never like a person. Draw only the pet. ${SAME_AS_DRAWING}`
        : fromPhotos
          ? `The attached photos show a real family pet, ${article(kind)} ${kind}. Turn it into a friendly illustrated animal character that is clearly recognizable as this exact pet: same breed look, size and build, coat colors, length and texture, every marking in the same place, eye color, ears and tail. Keep it a real ${kind} with natural animal anatomy: it stands and moves like a real ${kind}, never like a person. Draw only the pet: leave out every person, other animal and the photo's background.`
          : `There are no photos. Draw an original illustrated family pet, ${article(kind)} ${kind}, exactly as the family describes it: ${described}. Follow every detail of that description in all three views: the size and build, the coat's length, texture and colors, every marking in the same place on the body, the ears, the tail and the eye color. Keep it a real ${kind} with natural animal anatomy: it stands and moves like a real ${kind}, never like a person. Draw only the pet.`,
      // A described dog's photos pass a gentler check (blurry, far away or next to another animal), so
      // the photos give the likeness where they are clear and the family's words settle the rest.
      fromPhotos && described
        ? `The family also describes this pet: ${described}. The photos may be blurry, far away, partly hidden or show other animals: draw only the pet that matches this description. Where a photo is clear, it sets the likeness; where a photo is unclear, or it and the description disagree, follow the description.`
        : "",
      "Show the same pet three times side by side on a plain light background: on the left a front view of the whole animal with the face toward us and the head at the top, in the middle a side view nose to tail, on the right a close-up of the face. Happy, gentle expression.",
      opts.outfit
        ? `It wears: ${opts.outfit}.`
        : opts.fromDrawing
          ? "Keep whatever it wears in the drawing (a collar, a bandana or anything else) exactly as shown, or nothing if it wears nothing, unless the changes below say otherwise."
          : fromPhotos
            ? described
              ? "No clothes. Keep a collar only if the photos or the description show one."
              : "No clothes. Keep a collar only if the photos show one."
            : "No clothes. A collar only if the description gives one, drawn exactly as described.",
      sheetChanges(opts),
      pose,
      NO_TEXT_RULE,
      SAFETY_RULE,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (opts.subject === "character") {
    // Someone the story made up: a person, an animal, a creature or a thing with a face. Every page copies this drawing.
    return [
      `Create a character turnaround sheet for a children's picture book, in this art style: ${techniqueOf(opts.style)}.`,
      `Draw an original character who is made up, exactly as described: ${noEndDot(opts.description ?? "")}. Follow every detail of that description in all three views: what kind of being it is, its age, size and build, its colors and markings, its face, and every piece of clothing and accessory with its color. A real kind of animal has natural animal anatomy and wears nothing unless the description says otherwise. Where the description leaves something open, choose one simple, clear look. Leave out any place, scenery or other character the description mentions.`,
      "Show the same character three times side by side on a plain light background: a front view of the whole body, a three-quarter view, and a close-up of the face (or of the thing itself, if the description gives it no face). A friendly expression if it has a face; never give a face, arms or legs to something described without them. If the description is of a pair or a group, draw all of them together in each view. Nobody and nothing else is in the picture.",
      sheetChanges(opts),
      NO_TEXT_RULE,
      SAFETY_RULE,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (opts.subject === "grownup") {
    const pose = ["", "This time: a warm open laugh and a relaxed mid-step pose in the front view.", "This time: a calm, gentle smile with hands clasped in front in the front view."][tryNumber];
    return [
      `Create a character turnaround sheet for a children's picture book, in this art style: ${techniqueOf(opts.style)}.`,
      opts.fromDrawing
        ? `There are no photos. The first attached image is the chosen character drawing of a real grown-up (a parent or family member). Draw this exact same character again, clearly the same person: the same face shape, hair color and style, eye color, skin tone, glasses, beard or freckles if present, and the same approximate age, in the same art style. ${SAME_AS_DRAWING}`
        : madeUp(opts)
          ? fromWords("grown-up", madeUp(opts)!)
          : "The attached photos show a real grown-up (a parent or family member). Turn them into a warm, friendly illustrated character who is clearly recognizable as this person: same hair color and style, eye color, skin tone, face shape, glasses, beard or freckles if present, and the same approximate age.",
      opts.hairLength && opts.hairLength in HAIR_LENGTHS
        ? `Her hair must be drawn as ${HAIR_LENGTHS[opts.hairLength as HairLength].prompt}, worn down, in all three views, even if ${opts.fromDrawing ? "the drawing" : "a photo"} shows it a different length or tied up.`
        : "",
      "Show the same character three times side by side on a plain light background: a front view (head to toe), a three-quarter view, and a close-up portrait of the face. Kind, happy expression.",
      `Outfit: ${opts.outfit || (opts.fromDrawing ? DRAWING_OUTFIT : madeUp(opts) ? "the clothes in the description" : opts.pronouns === "she" ? WOMAN_OUTFITS[tryNumber] : `a simple, neutral everyday outfit${color}`)}.`,
      sheetChanges(opts),
      pose,
      NO_TEXT_RULE,
      SAFETY_RULE,
    ]
      .filter(Boolean)
      .join("\n");
  }
  const pose = ["", "This time: a big open-mouthed laugh and a playful mid-step pose in the front view.", "This time: a calm, shy smile with hands clasped in front in the front view."][tryNumber];
  return [
    `Create a character turnaround sheet for a children's picture book, in this art style: ${techniqueOf(opts.style)}.`,
    opts.fromDrawing
      ? `There are no photos. The first attached image is the chosen character drawing of a real child. Draw this exact same character again, clearly the same child: the same face shape, hair color and style, eye color, skin tone, glasses or freckles if present, in the same art style. Keep the child's age; do not make them look older. ${SAME_AS_DRAWING}`
      : madeUp(opts)
        ? `${fromWords("child", madeUp(opts)!)} Keep them exactly that age; do not make them look older.`
        : "The attached photos show the real child. Turn them into an illustrated character who is clearly recognizable as this child: same hair color and style, eye color, skin tone, face shape, glasses or freckles if present. Keep the child's age; do not make them look older.",
    "Show the same character three times side by side on a plain light background: a front view (head to toe), a three-quarter view, and a close-up portrait of the face. Friendly, happy expression.",
    `Outfit: ${opts.outfit || (opts.fromDrawing ? DRAWING_OUTFIT : madeUp(opts) ? "the clothes in the description" : `a simple, neutral everyday outfit${color} (plain t-shirt, comfortable pants or shorts, sneakers)`)}.`,
    sheetChanges(opts),
    pose,
    NO_TEXT_RULE,
    SAFETY_RULE,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildEditPrompt(opts: { instruction: string; style: ArtStyle; childName: string; hasCharacterRef: boolean; textZone: TextZone | null; heroNewborn?: boolean; heroGrows?: boolean; heroOlderNow?: boolean; heroRides?: boolean; heroSpecies?: string; heroGrownUp?: boolean; keep?: string; heroUsual?: unknown; cast?: Array<{ name: string; label: string; kind?: "child" | "grownup" | "pet"; newborn?: boolean; species?: string; image?: unknown; usual?: unknown }>; others?: Array<{ name: string; usualOutfit: string }> }): string {
  // Other people's drawings come after the picture and the hero's sheet.
  const first = opts.hasCharacterRef ? 2 : 1;
  const cast = opts.cast ?? [];
  return [
    "Edit the first attached image (a children's picture book illustration) as requested, keeping everything else the same: composition, art style, colors and characters.",
    opts.hasCharacterRef && opts.heroOlderNow ? `The second attached image is the character sheet for ${opts.childName}, who is older there than in this story: take only the hair color, eye color and skin tone from it.` : opts.hasCharacterRef ? `The second attached image is the character sheet for ${opts.childName}; keep ${opts.childName} looking exactly like it${opts.heroUsual ? " (the same face, hair, skin tone, eye color, glasses and age; the clothes go by what is said below)" : ""}.` : "",
    ...cast.map((c, i) => {
      const at = `The ${ordinal(first + i)} attached image is the approved character drawing of ${c.name}, ${c.label}. Wherever the requested change adds ${c.name} or changes how ${c.name} looks, draw ${c.name} exactly like that drawing`;
      // Pets stay real animals and babies stay babies, as in a new picture (castLines).
      if (c.kind === "pet") return `${at}: the same coat colors, markings, size and eyes, as a real ${c.species || "animal"} with natural animal anatomy, never standing upright like a person or dressed unless asked.`;
      return `${at}: the same face, hair color and style, skin tone, eye color, glasses and age, in this picture's art style.${c.newborn ? ` ${newbornRule(c.name, opts.heroRides)}` : ""}`;
    }),
    cast.length ? `${cast.length === 1 ? "That drawing is" : "Those drawings are"} for likeness only: never copy ${cast.length === 1 ? "its" : "their"} white background or standing pose.` : "",
    // An earlier change may have taken someone out, whatever this page's plan says.
    cast.length ? "Anyone who is not in the first attached image stays out of it unless the requested change adds them." : "",
    `Requested change: ${opts.instruction}`,
    ...usualLines({ ...opts, cast: [...cast, ...(opts.others ?? [])] }, first + cast.length, "edit"),
    opts.keep ? `Keep the place and the land exactly as they are in the first image unless the requested change is about them: ${noEndDot(opts.keep)}.` : "",
    // Whatever the change asks for, a newborn hero stays a newborn.
    heroBabyRule(opts),
    opts.heroRides && mentionsCar(opts.instruction) ? carPaintRule(babiesIn(opts)) : "",
    `Art style: ${techniqueOf(opts.style)}.`,
    // Same choice as the first drawing: vignette pages print the words above the picture, never on it.
    VIGNETTE_STYLES.has(opts.style)
      ? "Keep the picture's soft edges fading into the plain paper around it."
      : opts.textZone
        ? ZONE_SPACE[opts.textZone]
        : "",
    NO_TEXT_RULE,
    SAFETY_RULE,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Pick the closest supported aspect ratio (by log distance). */
export function nearestAspect(target: number, supported: string[]): string {
  let best = supported[0];
  let bestD = Infinity;
  for (const s of supported) {
    const [w, h] = s.split(":").map(Number);
    const d = Math.abs(Math.log(w / h) - Math.log(target));
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}
