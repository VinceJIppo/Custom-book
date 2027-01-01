import type { Scene, SetSheet } from "../schemas/story";
import { placeId } from "./state";

/**
 * How a car is drawn in a story with a drive (lib/schemas/theme.ts babyRides). Planned as a place, a car
 * comes out seen from the side and cut open, with every seat in a row of its own and the baby facing the
 * way it drives. So it is a thing, never a place, and while the baby is in it each picture takes one of two views.
 *
 * Those two come from 17 test pictures (2027-01-01). From outside, the painter turned the baby's seat the wrong
 * way round in 6 of 9 (straight from the side every time, even told left and right outright). From inside and
 * through an open back door it was right in 6 of 8. Words alone are not enough: with a picture of the empty back
 * seat to copy it was right in 6 of 6 (workshop/story-reliability/evidence). So a story can ship those pictures
 * (theme.fixedPictures): only they are places, and any other car a plan lists as one is still taken out.
 */

/** The places that ship with a story (lib/books/fixedPictures.ts): the car may be one of these. */
type Shipped = ReadonlyArray<{ id: string }>;
const isShipped = (fixed: Shipped, p: { id: string }) => fixed.some((f) => f.id === p.id);

/** How the picture check starts a car mistake. */
const CAR_MISTAKE = "The car:";

/** True when a page's picture is in or at the car. Only what the picture shows counts, never the words: a daydream's words may start at a red light. */
export function showsTheCar(scene: Pick<Scene, "action" | "setting" | "framing" | "mustShow">): boolean {
  return mentionsCar([scene.action, scene.setting, scene.framing, ...(scene.mustShow ?? [])].join(" "));
}
export const mentionsCar = (text: string): boolean => /\b(?:cars?|back ?seats?|wind(?:screen|shield)|steering wheel|dashboard)\b/i.test(text);

/** The picture planner's rule for the car. riders: everyone behind the driver, the baby too. fixed: the pictures of the car that ship with the story. */
export function carPlanRule(names: string[], riders: number, fixed: Shipped = []): string {
  const baby = names.length === 1 ? names[0] : "each baby";
  const seat = names.length === 1 ? "the baby's car seat" : "each baby's car seat";
  return [
    fixed.length
      ? `THE CAR: it is painted already (see PLACES THAT ARE PAINTED ALREADY: ${fixed.map((f) => JSON.stringify(f.id)).join(", ")}). A picture on the pages named there has that place id, its framing is the one of the two views below that its description is seen from, and everyone sits where that picture has room for them, the baby in the car seat that is already there. Apart from those, the car is a thing, not a place: never list it, its inside or its back seat in places, and never make it the platePlace. List it in props as "car", with its outside shape and color and its seats' color in look, the same as in the descriptions. Any other scene inside it has place "".`
      : `THE CAR: it is a thing, not a place. Never list it, its inside or its back seat in places, and never make it the platePlace; the rules about a place's viewpoint and about seeing it from the side are not for it. List it in props as "car", with its outside shape and color and its seats' color in look. A scene inside it has place "".`,
    `It is one ordinary small family car: the driver in front, and one back seat behind the driver with ${seat} on it. A grown-up who rides in the back sits on that same back seat, right next to ${seat}, never in a row of their own and never between the baby and the front seats.${riders > 3 ? " Older children who do not fit on it sit in one more row behind it." : " There is no third row."}`,
    `While ${baby} is in the car, its picture takes exactly one of these two views. Write it in the scene's framing in these words:`,
    `(1) "from the rear window, looking forward", on nearly every car page: we are inside the car at its back window. ${capitalize(seat)} is nearest, with ${baby} lying back and facing us, the grown-up right beside it on the same back seat, and past them the backs of the two front seats, the driver and the big windscreen. Whatever else the page is about shows through the windscreen and the side windows: a bus, someone on a bicycle or a duck on the sidewalk up ahead, the whole town below a hill, the front of their home. The camera may come closer for a small moment or sit a little to one side. A driver who has pulled over and parked may turn round to them. When the page's words have the one who drives climb in the back, plan the front seats empty.`,
    `(2) "through the open back door", only while the car is parked and someone buckles the baby in or lifts them out: from the sidewalk, looking in at the side of the back seat through its one open back door. ${capitalize(seat)} is nearest, and the grown-up is beyond it on the far half of the same back seat, leaning over the baby.`,
    `Never show the car from outside with the baby in it, not from the side, not from behind and not through its closed windows, even on a page about the street or a view: drawn like that, the baby's car seat comes out facing the wrong way. An empty parked car may stand whole in the background of another page.`,
    `In every view the baby and the driver face opposite ways. In the car give everyone's where facing "" (the view says it), and never write that the baby faces forward or the road.`,
    `From the moment the drive starts until they are home, everyone stays in their own seat inside the car, also when it stops or parks, unless the page's words say someone gets out or climbs in the back. Nobody stands outside looking at a view, and the baby is never alone in the car.`,
    `Never plan a car that is cut open, sliced, see-through or missing its side, roof, hood or a wheel so that we can look in.`,
  ].join("\n");
}

type CarScene = Pick<Scene, "action" | "framing" | "mustShow">;
const RIDING = /\b(?:car seat|back ?seat|(?:in|inside) (?:the|their|our) (?:[\w-]+ ){0,3}car|buckl\w*|at the wheel|steering wheel|driv(?:e|es|ing|er)|wind(?:screen|shield)|rear window)\b/i;

/** The one view a page with someone in the car is painted from, whatever its camera line says; "" when the car only stands there. */
function viewLine(scene: CarScene, baby: string): string {
  if (/\bopen (?:back|rear|car)(?: car)? door\b/i.test(scene.framing)) return `We stand on the sidewalk beside the parked car, looking in at the side of its back seat through its one open back door.`;
  if (!RIDING.test([scene.action, scene.framing, ...(scene.mustShow ?? [])].join(" "))) return "";
  return `Whatever the camera line says, we are inside the car at its rear window, looking forward, and we never see the car from outside. Nearest us, ${baby} lies back in the baby's car seat and faces us, feet toward us. Past the car seat are the backs of the two front seats. Whoever is driving sits in one of them and looks away from us at the road, unless the scene says they turn round; when the one who drives has climbed in the back, both front seats are empty. Whatever the scene puts outside the car is seen ahead of us through the big windscreen or through the side windows.`;
}

/** The painter's rule, on pages that show the car. copied: the name of the car picture the page copies, which decides the view. */
export function carPaintRule(names: string[], scene?: CarScene, copied?: string): string {
  const baby = names.length === 1 ? names[0] : "each baby";
  return [
    `The car in this picture is one whole, ordinary small car. Never draw it cut open, sliced, see-through or like a doll's house, and never leave out its side, a door, the roof, the hood, the windscreen or a wheel to show who is inside. Seen from inside, we look out through its windows.`,
    `${capitalize(baby)}'s car seat is strapped to the back seat and faces BACKWARD, away from the driver and the steering wheel: ${baby}'s head is at the end nearest the front of the car, ${baby}'s feet point to the rear window, and ${baby} never looks the way the car drives. So when the front of the car points right in the picture, the baby's head is on the right and the feet are on the left; when it points left, the other way round; and seen from the rear window looking forward, the baby faces us.`,
    scene ? viewLine(copied && mentionsCar(copied) ? { ...scene, framing: copied } : scene, baby) : "",
    `The baby is a few days old and lies well back in the seat, nearly flat, head resting.`,
    `A grown-up riding in the back sits on that same back seat, right next to the baby's car seat, close enough to lean over the baby. There is never a seat or a person between the baby's car seat and the front seats.`,
    `Everyone in this picture is in their seat inside the car unless the scene says they are standing outside it, and the baby is never alone in the car.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What the picture check looks for, added to "does the picture show what the words say". */
export const CAR_CHECK = ` If there is a car in the picture, look at it too. Each of these is a real mistake: storyScore is at most 0.5, and missing says what to draw instead, starting with "${CAR_MISTAKE}". (a) The baby's car seat faces the way the car drives. Find the steering wheel and the hood first: the baby's head must be nearer to them than the baby's feet. The baby and the driver must face opposite ways. (b) A grown-up who rides beside the baby sits in a different row, or a seat or a person is between the baby and the front seats. (c) The car is cut open or see-through, or its hood, windscreen, roof, side or a wheel is left out so that we can look in. (d) The baby is alone in the car. These are fine: one open back door while the car is parked, and a view from inside, where the rest of the car lies outside the picture and the street shows through the windows.`;

/** True when a picture check found one of those: worth one more try at once, because a car seat the wrong way round is not safe to show. */
export const carIsWrong = (missing: string[]): boolean => missing.some((m) => m.trim().toLowerCase().startsWith(CAR_MISTAKE.toLowerCase()));

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A planned place that is really the car (its inside or its back seat), not the street it is on or the doors it waits by. */
const NEAR_IT = /\b(?:street|road|curb|kerb|sidewalk|pavement|outside|driveway|garage|park(?:ing)?|doors?|(?:by|beside|near|behind|past|next to|in front of) (?:the|a|their|our) (?:[\w-]+ ){0,3}car)\b/i;
const isCar = (p: { id: string; name: string }) => [p.name, p.id.replace(/-/g, " ")].some((t) => /\b(?:car|back ?seat)\b/i.test(t)) && !NEAR_IT.test(p.name);

const CUT_OPEN = /\b(?:cut[- ]?away|cut[- ]open|cross[- ]section|see[- ]through|sliced|doll'?s?[- ]?house|(?:side|door|roof|hood|front)s? (?:is |are )?(?:removed|missing|left out|taken off))\b/i;
/** "never cut open" says it is whole. */
const SAYS_NOT = /\b(?:no|not|never|nothing|without|isn't|aren't)\b[^.;,]{0,40}$/i;
const cutOpen = (text: string) => {
  const at = text.search(CUT_OPEN);
  return at >= 0 && !SAYS_NOT.test(text.slice(0, at));
};

/** One of the two views, which may also say what is outside. */
const FROM_INSIDE = /\brear window\b|\blooking forward\b|\b(?:from )?inside\b|\bopen (?:back |rear )?door\b/i;
const FROM_OUTSIDE = /\bcar\b[^.;]*\bfrom (?:the )?(?:outside|(?:its |the |one )?side|behind)\b|\b(?:outside|side view|exterior)\b[^.;]*\bcar\b/i;

/** Car mistakes in a picture plan that are worth its one more try. */
export function carProblems(a: { pages: Array<{ pageNumber: number; scene: Scene }>; set?: SetSheet }, fixed: Shipped = []): string[] {
  const places = (a.set?.places ?? []).filter((p) => isCar(p) && !isShipped(fixed, p)).map((p) => `"${p.name}" is the car, which is never a place: take it out of places, give its scenes place "" and one of the car's two views in framing, and list the car in props.`);
  const isCut = ({ scene }: { scene: Scene }) => showsTheCar(scene) && [scene.action, scene.setting, scene.framing, ...scene.mustShow].some(cutOpen);
  const cut = a.pages.filter(isCut).map((p) => `Page ${p.pageNumber} shows the car cut open. Use one of the car's two views, with the car whole.`);
  const outside = a.pages.filter((p) => !isCut(p) && FROM_OUTSIDE.test(p.scene.framing) && !FROM_INSIDE.test(p.scene.framing)).map((p) => `Page ${p.pageNumber} shows the car from outside. With the baby in it, use "from the rear window, looking forward", with what is outside seen through its windows.`);
  return [...places, ...cut, ...outside];
}

/** Nobody in the car is said to face a way: the plan means the way it drives, and the baby faces the other. */
function facingInTheCar(set: SetSheet): SetSheet {
  return { ...set, states: set.states.map((t) => (t.aspect !== "where" ? t : { ...t, steps: t.steps.map((s) => (s.facing && mentionsCar(s.value) ? { ...s, facing: "" as const } : s)) })) };
}

/**
 * Takes the car out of a plan's places when it is still listed there, so its side view is never copied from
 * page to page. Whoever was at one of its spots keeps that in words. A car that ships with the story stays.
 */
export function carIsNoPlace<A extends { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene; set?: SetSheet }>(art: A, fixed: Shipped = []): A {
  const set = art.set;
  const cars = (set?.places ?? []).filter((p) => isCar(p) && !isShipped(fixed, p));
  if (!set) return art;
  if (!cars.length) return { ...art, set: facingInTheCar(set) };
  const said = new Map<string, string>();
  for (const car of cars) {
    said.set(placeId(car.id), "in the car");
    for (const sp of car.spots ?? []) said.set(placeId(sp.id), mentionsCar(sp.at) ? sp.at : `in the car, ${sp.at}`);
  }
  const gone = new Set(cars.map((c) => placeId(c.id)));
  const out = (place: string | undefined) => (gone.has(placeId(place ?? "")) ? "" : (place ?? ""));
  return {
    ...art,
    pages: art.pages.map((p) => ({ ...p, scene: { ...p.scene, place: out(p.scene.place) } })),
    coverScene: { ...art.coverScene, place: out(art.coverScene.place) },
    set: facingInTheCar({
      ...set,
      places: set.places.filter((p) => !cars.includes(p)),
      props: set.props.map((p) => ({ ...p, place: out(p.place) })),
      platePlace: out(set.platePlace),
      states: set.states.map((t) =>
        t.aspect !== "where" ? t : { ...t, steps: t.steps.map((s) => (said.has(placeId(s.spot)) ? { ...s, spot: "", value: [said.get(placeId(s.spot)), s.value].filter(Boolean).join(", ") } : s)) },
      ),
    }),
  };
}
