// Paints The Littlest Hat's car pages (real money: about $0.034 each). DRY=1 prints the instructions and spends nothing.
// PLATE=paint paints the empty back seat once; PLATE=use paints the pages from it (6 of 6 right on 2027-01-01).
// Copy it to the top of the repo first (its imports start there), then:
//   PLATE=use PAGES=4,11,15 TAG=a NODE_USE_ENV_PROXY=1 IMAGE_PROVIDER=gemini GEMINI_API_KEY=dummy-for-the-proxy npx tsx car-pages.ts
import fs from "node:fs";
const root = process.cwd(), out = process.env.OUT ?? "story-lab/car";
(async () => {
  const { SAMPLE_PEOPLE } = await import(`${root}/lib/samples/people`);
  const { buildIllustrationPrompt } = await import(`${root}/lib/providers/image/prompt`);
  const { loadBuiltInThemeFiles } = await import(`${root}/lib/themes`);
  const t = loadBuiltInThemeFiles().find((x: { id: string }) => x.id === "littlest-hat")!;
  const p = SAMPLE_PEOPLE["littlest-hat"];
  const cast = p.family.map((m: { nickname: string; relationship: string; look: string }) => ({ name: m.nickname, kind: "grownup", label: `Rosie's ${m.relationship.toLowerCase()}`, look: m.look }));
  const words = t.starters[0].words.two.pages.map((s: string) => s.replaceAll("{driver}", "Daddy").replaceAll("{beside}", "Mama").replaceAll("{driver.he}", "he").replaceAll("{driver.his}", "his"));
  const car = { name: "car", look: "a small round sage green family car with cream seats", here: true };
  const set = { world: "a small chilly town with red brick houses, orange autumn trees and pale morning light", indoor: false, props: [car] };
  const S = (action: string, framing: string, mustShow: string[], setting: string) => ({ action, framing, mustShow, setting, mood: t.artDirection.mood, continuity: "Rosie wears the same small green knitted hat, plain and round on top, and a cream sleepsuit", characters: ["Rosie", "Mama", "Daddy"], place: "" });
  const pages: Record<string, ReturnType<typeof S>> = {
    3: S("Daddy leans in from the sidewalk and checks the buckles of Rosie's car seat while Mama, already in the car, leans over Rosie from the far half of the back seat", "through the open back door of the parked car, medium close", ["Daddy's hands on the buckles", "Mama right beside Rosie's car seat"], "the parked car by big glass doors"),
    4: S("Daddy drives very slowly down the town street. Rosie lies in the car seat with Mama leaning in beside. Through the big windscreen a bus and someone on a bicycle are already far ahead, and a small brown duck is walking past on the sidewalk, just ahead of the car", "from the rear window, looking forward, wide", ["the bus and the bicycle ahead through the windscreen", "a small brown duck walking on the sidewalk, seen through a window"], "inside the car, on a quiet town street"),
    11: S("At the top of the hill Daddy at the wheel and Mama beside Rosie look out at the view, and Rosie is fast asleep in the car seat", "from the rear window, looking forward, wide", ["the river, the train tracks and the whole town far below, through the windscreen", "Rosie asleep"], "inside the car, at the top of a hill above the town"),
    15: S("The car stops at home. Mama's finger is still in Rosie's tiny hand while Rosie sleeps, and through the windows the red front door shows, with a small brown duck sitting on the step", "from the rear window, looking forward", ["Rosie's hand around Mama's finger", "a small brown duck sitting on the step of a house with a red front door, seen through a window"], "inside the car, in front of their home"),
    14: S("In the parked car Mama holds out one finger and Rosie's whole tiny hand grips it, while Daddy has turned round in the driver's seat to watch", "from the rear window, looking forward, close", ["Rosie's tiny hand around Mama's finger", "Rosie lying back in the car seat, buckled in"], "inside the car, parked at the curb"),
  };
  fs.mkdirSync(out, { recursive: true });
  const want = (process.env.PAGES ?? "3,4,11,14").split(",");
  const reqs = want.map((n) => ({ n, req: { characterRef: null, bible: null, childName: "Rosie", heroNewborn: true, heroRides: true, style: "painted-whimsy", aspect: 1.5, textZone: null, palette: t.artDirection.palette, label: `car ${n}`, cast, set, story: { pageText: words[+n - 1], characters: [`Rosie (a newborn baby): ${p.star.look}`] }, scene: pages[n] } }));
  if (process.env.DRY) { for (const r of reqs) console.log(`==== page ${r.n}\n${buildIllustrationPrompt(r.req)}\n`); return; }
  const { getConfig } = await import(`${root}/lib/config`);
  const { GeminiImageProvider } = await import(`${root}/lib/providers/gemini/image`);
  const image = new GeminiImageProvider({ apiKey: "dummy-for-the-proxy", model: getConfig().GEMINI_IMAGE_MODEL, pageSize: "1K" });
  let spent = 0;
  // A fixed picture of the back seat, painted once with nobody in it, for every car page to copy.
  const plateFile = process.env.PLATE_FILE ?? `${out}/plate.png`;
  const layout = "the inside of a small family car, seen from the rear window looking forward. Across the bottom is the cream back seat. On its left half a rear-facing baby car seat is strapped in: its tall curved back leans against the back of the front passenger seat, its open hollow side faces US, and its low foot end is nearest us, at the bottom of the picture, so we look straight into the empty seat with its soft lining and two flat straps. The right half of the back seat is empty. Beyond are the backs of the two cream front seats with their headrests, the steering wheel on the far right, the dashboard, and the big windscreen across the top with the road going away from us; one side window on each side. Sage green doors and roof lining";
  if (process.env.PLATE === "paint") {
    const r = await image.generateIllustration({ kind: "set", childName: "", characterRef: null, bible: null, style: "painted-whimsy", aspect: 1.5, textZone: null, palette: t.artDirection.palette, label: "car plate", cast: [], set: { ...set, props: [], place: { name: "the back of the car", layout } }, scene: { action: "the place with nobody in it", characters: [], setting: layout, mood: "calm", framing: "from the rear window, looking forward", mustShow: [], continuity: "", place: "car" } });
    fs.writeFileSync(plateFile, r.value.data); console.log("plate spent", r.usage.costUsd.toFixed(3)); return;
  }
  if (process.env.PLATE === "use") for (const r of reqs) Object.assign(r.req, { set: { ...set, place: { name: "the back of the car", layout: layout.replace("the empty seat", "the baby car seat").replace("The right half of the back seat is empty. ", "") }, plate: { image: { data: fs.readFileSync(plateFile), mimeType: "image/png" }, placeName: "the back of the car", same: true } } });
  await Promise.all(reqs.map(async ({ n, req }) => {
    const r = await image.generateIllustration(req);
    spent += r.usage.costUsd;
    fs.writeFileSync(`${out}/p${n}-${process.env.TAG ?? "a"}.png`, r.value.data);
  }));
  console.log("spent", spent.toFixed(3));
})().catch((e) => { console.error(e.message); process.exit(1); });
