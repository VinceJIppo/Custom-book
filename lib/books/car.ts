import type { Scene, SetSheet } from "../schemas/story";
import { placeId } from "./state";

/**
 * How a car is drawn in a story with a drive (lib/schemas/theme.ts babyRides). Planned as a place, a car
 * comes out seen from the side and cut open, with every seat in a row of its own and the baby facing the
 * way it drives. So it is a thing, never a place, and each picture of it takes one of three views.
 */

/** True when a page's picture is in or at the car. Only what the picture shows counts, never the words: a daydream's words may start at a red light. */
export function showsTheCar(scene: Pick<Scene, "action" | "setting" | "framing" | "mustShow">): boolean {
  return mentionsCar([scene.action, scene.setting, scene.framing, ...(scene.mustShow ?? [])].join(" "));
}
export const mentionsCar = (text: string): boolean => /\b(?:cars?|back ?seats?|wind(?:screen|shield)|steering wheel|dashboard)\b/i.test(text);

/** The picture planner's rule for the car. riders: everyone behind the driver, the baby too. */
export function carPlanRule(names: string[], riders: number): string {
  const baby = names.length === 1 ? names[0] : "each baby";
  const seat = names.length === 1 ? "the baby's car seat" : "each baby's car seat";
  return [
    `THE CAR: it is a thing, not a place. Never list it, its inside or its back seat in places, and never make it the platePlace; the rules about a place's viewpoint and about seeing it from the side are not for it. List it in props as "car", with its outside shape and color and its seats' color in look. A scene inside it has place "".`,
    `It is one ordinary small family car: the driver in front, and one back seat behind the driver with ${seat} on it. A grown-up who rides in the back sits on that same back seat, right next to ${seat}, never in a row of their own and never between the baby and the front seats.${riders > 3 ? " Older children who do not fit on it sit in one more row behind it." : " There is no third row."}`,
    `Every picture of the car takes exactly one of these three views. Name it in the scene's framing:`,
    `(1) "the whole car from outside": the closed car on the street with its hood, windscreen, roof, doors and wheels all there, and its people seen only through its windows. ${capitalize(seat)} is on our side with the grown-up just beyond it on the same back seat, leaning in, so both show in the big back window. For a page about the street, the town or a view.`,
    `(2) "from the rear window, looking forward": we are inside the car at the back window. ${capitalize(seat)} is nearest, with ${baby} lying back and facing us, the grown-up right beside it, and past them the backs of the two front seats, the back of the driver's head and the windscreen. For a page about the faces. A driver who has pulled over and parked may turn round to them.`,
    `(3) "through the open back door": only while the car is parked, from the sidewalk, through its one open back door.`,
    `Never plan a car that is cut open, sliced, see-through or missing its side, roof, hood or a wheel so that we can look in, and never ask for the street in full and everyone's whole body in the same picture: choose the view that fits the page's words.`,
  ].join("\n");
}

/** The painter's rule, on pages that show the car. */
export function carPaintRule(names: string[]): string {
  const one = names.length === 1;
  const baby = one ? names[0] : "each baby";
  return [
    `The car in this picture is one whole, ordinary small car. Never draw it cut open, sliced, see-through or like a doll's house, and never leave out its side, a door, the roof, the hood, the windscreen or a wheel to show who is inside. Seen from outside, it is closed and its people show only through its windows (or, while it is parked, through one open back door). Seen from inside, we look out through its windows.`,
    `${capitalize(baby)}'s car seat is strapped to the back seat and faces BACKWARD, away from the driver and the steering wheel: ${baby}'s head is at the end nearest the front of the car, ${baby}'s feet point to the rear window, and ${baby} never looks the way the car drives. So when the front of the car points right in the picture, the baby's head is on the right and the feet are on the left; when it points left, the other way round; and seen from the rear window looking forward, the baby faces us.`,
    `A grown-up riding in the back sits on that same back seat, right next to the baby's car seat. There is never a seat or a person between the baby's car seat and the front seats.`,
  ].join(" ");
}

/** What the picture check looks for, added to "does the picture show what the words say". */
export const CAR_CHECK = ` If there is a car in the picture, look at it too. Each of these is a real mistake: storyScore is at most 0.5, and missing says what to draw instead. (a) The baby's car seat faces the way the car drives. Find the steering wheel and the hood first: the baby's head must be nearer to them than the baby's feet, with the face toward the rear window. (b) A grown-up who rides beside the baby sits in a different row, or a seat or a person is between the baby and the front seats. (c) The car is cut open or see-through, or its hood, windscreen, roof, side or a wheel is left out so that we can look in. These are fine: people seen through a window, one open back door while the car is parked, a view from inside where the rest of the car lies outside the picture, and only a little of the baby showing through a window.`;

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

/** Car mistakes in a picture plan that are worth its one more try. */
export function carProblems(a: { pages: Array<{ pageNumber: number; scene: Scene }>; set?: SetSheet }): string[] {
  const places = (a.set?.places ?? []).filter(isCar).map((p) => `"${p.name}" is the car, which is never a place: take it out of places, give its scenes place "" and one of the car's three views in framing, and list the car in props.`);
  const cut = a.pages.filter((p) => showsTheCar(p.scene) && [p.scene.action, p.scene.setting, p.scene.framing, ...p.scene.mustShow].some(cutOpen)).map((p) => `Page ${p.pageNumber} shows the car cut open. Use one of the car's three views, with the car whole.`);
  return [...places, ...cut];
}

/**
 * Takes the car out of a plan's places when it is still listed there, so its side view is never copied from
 * page to page. Whoever was at one of its spots keeps that in words.
 */
export function carIsNoPlace<A extends { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene; set?: SetSheet }>(art: A): A {
  const set = art.set;
  const cars = (set?.places ?? []).filter(isCar);
  if (!set || !cars.length) return art;
  const said = new Map<string, string>();
  for (const car of cars) {
    said.set(placeId(car.id), `in ${car.name}`);
    for (const sp of car.spots ?? []) said.set(placeId(sp.id), sp.at);
  }
  const gone = new Set(cars.map((c) => placeId(c.id)));
  const out = (place: string | undefined) => (gone.has(placeId(place ?? "")) ? "" : (place ?? ""));
  return {
    ...art,
    pages: art.pages.map((p) => ({ ...p, scene: { ...p.scene, place: out(p.scene.place) } })),
    coverScene: { ...art.coverScene, place: out(art.coverScene.place) },
    set: {
      ...set,
      places: set.places.filter((p) => !cars.includes(p)),
      props: set.props.map((p) => ({ ...p, place: out(p.place) })),
      platePlace: out(set.platePlace),
      states: set.states.map((t) =>
        t.aspect !== "where" ? t : { ...t, steps: t.steps.map((s) => (said.has(placeId(s.spot)) ? { ...s, spot: "", value: [said.get(placeId(s.spot)), s.value].filter(Boolean).join(", ") } : s)) },
      ),
    },
  };
}
