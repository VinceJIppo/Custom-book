import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import sharp from "sharp";
import { portraits } from "@/lib/books/thumbs";
import { deleteCharacterSheet } from "@/lib/characters/service";
import { db } from "@/lib/db";
import { FACE_EDGE, makeFaceCopy, readDrawing, storeFaceCopy } from "@/lib/images/face";
import { deleteWithScreenCopy, faceKeyFor, faceUrl, forgetScreenCopies, screenKeyFor, storeScreenCopy } from "@/lib/images/screen";
import { FACE_COPIES_STATE, fillMissingCopies, fillMissingFaceCopies, SCREEN_COPIES_STATE } from "@/lib/images/screenBackfill";
import { bibleHandler, sheetHandler } from "@/lib/jobs/handlers/characters";
import { getStorage, keys } from "@/lib/storage";
import * as registry from "@/lib/providers/registry";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));
import Home from "@/app/page";
import NewBook from "@/app/books/new/page";

/** The size a drawing is laid out at here: 3:2, like the real ones. */
const W = 1200;
const H = 800;
const PAPER = "#fdfcf8";
const SKIN = "#e8b48f";

/** A round head with hair, ears and a face, on shoulders. `r` is the head's half width, (x, y) the middle of the face. */
const bust = (x: number, y: number, r: number, skin = SKIN) =>
  `<path d="M${x - r * 1.35} ${y + r * 2} q0 ${-r} ${r * 1.35} ${-r} t${r * 1.35} ${r}z" fill="#3f7a63"/>
   <rect x="${x - r * 0.3}" y="${y + r * 0.7}" width="${r * 0.6}" height="${r * 0.5}" fill="${skin}"/>
   <circle cx="${x}" cy="${y}" r="${r}" fill="#6b4429"/><ellipse cx="${x}" cy="${y + r * 0.15}" rx="${r * 0.8}" ry="${r * 0.82}" fill="${skin}"/>
   <circle cx="${x - r * 0.3}" cy="${y + r * 0.1}" r="${r * 0.08}" fill="#221"/><circle cx="${x + r * 0.3}" cy="${y + r * 0.1}" r="${r * 0.08}" fill="#221"/>`;
/** The same person from head to toe. */
const standing = (x: number, top: number, tall: number) => {
  const r = tall * 0.12;
  const y = top + r;
  return `${bust(x, y, r)}<rect x="${x - r * 1.3}" y="${y + r * 1.9}" width="${r * 2.6}" height="${tall * 0.4}" fill="#3f7a63"/>
    <rect x="${x - r}" y="${y + r * 1.9 + tall * 0.4}" width="${r * 0.8}" height="${tall - r * 2.9 - tall * 0.4}" fill="#33475b"/><rect x="${x + r * 0.2}" y="${y + r * 1.9 + tall * 0.4}" width="${r * 0.8}" height="${tall - r * 2.9 - tall * 0.4}" fill="#33475b"/>`;
};
/** A dog from the side, looking right: its head is at one end of a long body. */
const dog = (x: number, y: number, s: number) =>
  `<ellipse cx="${x}" cy="${y}" rx="${s}" ry="${s * 0.42}" fill="#4a4a50"/><path d="M${x - s * 0.9} ${y - s * 0.1} q${-s * 0.3} ${-s * 0.5} ${-s * 0.1} ${-s * 0.7}" stroke="#4a4a50" stroke-width="${s * 0.12}" fill="none"/>
   <circle cx="${x + s * 0.95}" cy="${y - s * 0.45}" r="${s * 0.36}" fill="#4a4a50"/>${[-0.7, -0.4, 0.45, 0.75].map((k) => `<rect x="${x + s * k}" y="${y + s * 0.2}" width="${s * 0.16}" height="${s * 0.75}" fill="#4a4a50"/>`).join("")}`;
const soft = (x: number, y: number, rx: number) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="16" fill="#8a8780" opacity=".35" filter="url(#blur)"/>`;

async function drawing(body: string, paper = PAPER, grain = 6): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><filter id="blur"><feGaussianBlur stdDeviation="8"/></filter><radialGradient id="glow"><stop offset="0" stop-color="#ffd890"/><stop offset=".5" stop-color="#ffe8b8"/><stop offset="1" stop-color="${paper}"/></radialGradient></defs><rect width="${W}" height="${H}" fill="${paper}"/>${body}</svg>`;
  const { data } = await sharp(Buffer.from(svg)).flatten({ background: "#fff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  // A little paper grain, the same in every run.
  for (let i = 0; i < W * H; i++) {
    const g = ((Math.imul(i, 2654435761) >>> 24) % (grain * 2 + 1)) - grain;
    for (let c = 0; c < 3; c++) data[i * 3 + c] = Math.max(0, Math.min(255, data[i * 3 + c] + g));
  }
  return sharp(data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}

/** How far the found square's middle is from the face's, as a share of the square, and the head's width as a share of it. */
async function aim(picture: Buffer, face: { x: number; y: number; r: number }) {
  const { face: found, scale } = await readDrawing(picture);
  if (!found) return null;
  return { x: (face.x - (found.x + found.side / 2) * scale) / (found.side * scale), y: (face.y - (found.y + found.side / 2) * scale) / (found.side * scale), head: (face.r * 2) / (found.side * scale) };
}
function expectCentered(a: Awaited<ReturnType<typeof aim>>, low = 0.14) {
  expect(a).not.toBeNull();
  expect(Math.abs(a!.x)).toBeLessThan(0.1);
  expect(Math.abs(a!.y)).toBeLessThan(low);
  // The whole head fits in the circle, and fills a good part of it.
  expect(a!.head).toBeGreaterThan(0.5);
  expect(a!.head).toBeLessThan(0.85);
}

/** Someone's two whole-body views, and where the close-up beside them usually is. */
const TWO = standing(190, 60, 690) + standing(540, 60, 690);
const FACE = { x: 940, y: 330, r: 120 };

const LINE = `stroke="#33261f" stroke-width="4" stroke-linejoin="round"`;
/** A pet's head from the front with ears standing up (`ear`: how far their tips are above its middle), on a neck that ends at `cut`. */
const petHead = (x: number, y: number, s: number, ear: number, color: string, cut = 200, line = LINE) =>
  `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-72 50 Q-96 ${cut * 0.6} -120 ${cut} L120 ${cut} Q96 ${cut * 0.6} 72 50z" fill="${color}" ${line}/>
   ${[1, -1].map((k) => `<path d="M${k * 93} -10 L${k * 74} ${-ear} L${k * 18} -78z" fill="${color}" ${line}/>`).join("")}
   <ellipse cx="0" cy="8" rx="100" ry="98" fill="${color}" ${line}/><circle cx="-38" cy="-8" r="12" fill="#221"/><circle cx="38" cy="-8" r="12" fill="#221"/><ellipse cx="0" cy="40" rx="16" ry="11" fill="#1c1512"/></g>`;
/** The same pet sitting, and from the side: low and wide. */
const petViews = (color: string, ear: number, line = LINE) =>
  `<rect x="100" y="420" width="140" height="330" rx="60" fill="${color}" ${line}/>${petHead(170, 380, 0.75, ear, color, 90, line)}
   <ellipse cx="500" cy="590" rx="150" ry="72" fill="${color}" ${line}/>${[390, 440, 540, 590].map((x) => `<rect x="${x}" y="620" width="30" height="130" fill="${color}" ${line}/>`).join("")}${petHead(640, 500, 0.6, ear, color, 60, line)}`;

/** The pixels of a face picture. */
const pixels = async (picture: Buffer) => (await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true })).data;
const count = (data: Buffer, is: (r: number, g: number, b: number) => boolean) => {
  let n = 0;
  for (let i = 0; i < data.length; i += 3) if (is(data[i], data[i + 1], data[i + 2])) n++;
  return n;
};
const red = (r: number, g: number, b: number) => r > 170 && g < 80 && b < 80;

describe("finding the face in a character drawing", () => {
  it("centers on the close-up on the right of a person, wherever it sits and however big it is", async () => {
    const views = standing(190, 60, 690) + standing(540, 60, 690) + soft(190, 752, 120) + soft(540, 752, 120);
    for (const face of [
      { x: 960, y: 300, r: 130 },
      { x: 930, y: 480, r: 105 },
      { x: 1010, y: 220, r: 150 },
    ])
      expectCentered(await aim(await drawing(views + bust(face.x, face.y, face.r)), face));
  });

  it("centers on a pet's face, not on the side of its body", async () => {
    const face = { x: 990, y: 330, r: 135 };
    const head = `<circle cx="${face.x}" cy="${face.y}" r="${face.r}" fill="#4a4a50"/><ellipse cx="${face.x - 110}" cy="${face.y - 70}" rx="45" ry="80" fill="#333338"/><ellipse cx="${face.x + 110}" cy="${face.y - 70}" rx="45" ry="80" fill="#333338"/><rect x="${face.x - 90}" y="${face.y + 90}" width="180" height="170" fill="#4a4a50"/>`;
    expectCentered(await aim(await drawing(dog(170, 560, 140) + dog(560, 560, 150) + soft(170, 700, 150) + soft(560, 700, 160) + head), face));
  });

  it("finds the close-up when the views touch, on other papers, on a round backdrop and with ruled lines", async () => {
    const face = { x: 940, y: 330, r: 120 };
    const views = standing(190, 60, 690) + standing(540, 60, 690);
    const touching = views + `<rect x="600" y="420" width="220" height="26" fill="#6b4429"/>` + bust(face.x, face.y, face.r);
    expectCentered(await aim(await drawing(touching), face));
    for (const paper of ["#ffffff", "#f6ecd9", "#cfdcea"]) expectCentered(await aim(await drawing(views + bust(face.x, face.y, face.r), paper), face));
    expectCentered(await aim(await drawing(`${views}<circle cx="${face.x}" cy="${face.y + 40}" r="235" fill="#f0dfc6"/>${bust(face.x, face.y, face.r)}`), face));
    expectCentered(await aim(await drawing(`${views}<path d="M362 20V780M710 20V780" stroke="#b9ab98" stroke-width="4"/>${bust(face.x, face.y, face.r)}`), face));
  });

  it("finds a face whose skin is nearly as pale as the paper", async () => {
    const face = { x: 950, y: 330, r: 120 };
    const pale = "#fbeadd";
    const bald = `${bust(face.x, face.y, face.r, pale).replace("#6b4429", "#f3dccb")}`;
    expectCentered(await aim(await drawing(standing(190, 60, 690) + standing(540, 60, 690) + bald), face));
  });

  it("looks below ears that stand up, and never takes the side of an animal for its face", async () => {
    const face = { x: 960, y: 370, r: 150 };
    // A cat, a shepherd and a rabbit: the taller the ears, the smaller the part the head has in the close-up.
    for (const ear of [150, 185, 260]) {
      const a = await aim(await drawing(petViews("#8a6238", ear) + petHead(face.x, face.y, 1.5, ear, "#8a6238")), face);
      expect(a).not.toBeNull();
      expect(Math.abs(a!.x)).toBeLessThan(0.1);
      // With ears this tall the circle sits a little high; the eyes and nose are well inside.
      expect(Math.abs(a!.y)).toBeLessThan(0.3);
      expect(a!.head).toBeGreaterThan(0.45);
      expect(a!.head).toBeLessThan(0.95);
    }
  });

  it("looks below a bun or a tall hat", async () => {
    const tops = [`<circle cx="${FACE.x}" cy="${FACE.y - 165}" r="62" fill="#6b4429"/>`, `<rect x="${FACE.x - 75}" y="${FACE.y - 270}" width="150" height="190" fill="#2b2b33"/>`];
    for (const top of tops) {
      const chest = `<rect x="${FACE.x - 162}" y="560" width="324" height="150" fill="#3f7a63"/>`;
      const a = await aim(await drawing(TWO + top + bust(FACE.x, FACE.y, FACE.r) + chest), FACE);
      expect(a).not.toBeNull();
      expect(Math.abs(a!.x)).toBeLessThan(0.1);
      expect(Math.abs(a!.y)).toBeLessThan(0.25);
      expect(a!.head).toBeGreaterThan(0.45);
    }
  });

  it("finds pale and evenly colored pets, not what they wear or the paper between their ears", async () => {
    const face = { x: 960, y: 330, r: 150 };
    // White fur, a shade grayer than the paper, with a red bandana.
    const white = petViews("#f1eee8", 150, `stroke="#c9c5bd" stroke-width="3"`) + petHead(face.x, face.y, 1.5, 150, "#f1eee8", 200, `stroke="#c9c5bd" stroke-width="3"`) + `<path d="M${face.x - 130} 470 H${face.x + 130} L${face.x} 600z" fill="#c23b3b"/>`;
    // One flat color without an outline: easily taken for a backdrop someone stands on.
    const flat = petViews("#b9bcc0", 150, "") + petHead(face.x, face.y, 1.5, 150, "#b9bcc0", 200, "");
    // And with a rabbit's ears, where the paper between them is as large as a face.
    const ears = petViews("#b9bcc0", 260, "") + petHead(face.x, face.y, 1.5, 260, "#b9bcc0", 200, "");
    for (const sheet of [white, flat, ears]) {
      const a = await aim(await drawing(sheet, "#fcfaf5", 3), face);
      expect(a).not.toBeNull();
      expect(Math.abs(a!.x)).toBeLessThan(0.1);
      expect(Math.abs(a!.y)).toBeLessThan(0.25);
      expect(a!.head).toBeGreaterThan(0.45);
      expect(a!.head).toBeLessThan(0.95);
    }
  });

  it("isn't thrown off by a glow behind the head, a shadow on the floor, arms held out, color dots or a frame", async () => {
    const close = bust(FACE.x, FACE.y, FACE.r);
    expectCentered(await aim(await drawing(`${TWO}<circle cx="${FACE.x}" cy="${FACE.y}" r="230" fill="url(#glow)"/>${close}`), FACE));
    // One long shadow on the floor under everyone.
    const low = { ...FACE, y: 390 };
    expectCentered(await aim(await drawing(`${TWO}<ellipse cx="640" cy="620" rx="560" ry="40" fill="#8a8780" opacity=".2" filter="url(#blur)"/>${bust(low.x, low.y, low.r)}`), low));
    const wide = { ...FACE, r: 100 };
    const arms = `<rect x="${wide.x - 230}" y="${wide.y + 112}" width="460" height="45" fill="#3f7a63"/><rect x="${wide.x - 135}" y="${wide.y + 150}" width="270" height="150" fill="#3f7a63"/>`;
    expectCentered(await aim(await drawing(TWO + arms + bust(wide.x, wide.y, wide.r)), wide));
    const dots = [850, 910, 970, 1030].map((x, i) => `<circle cx="${x}" cy="60" r="24" fill="${["#6b4429", SKIN, "#3f7a63", "#33475b"][i]}"/>`).join("");
    expectCentered(await aim(await drawing(TWO + dots + close), FACE));
    // Lines that run through the close-up's body and around everything: without them wiped, it is all one figure.
    const frame = `<rect x="14" y="14" width="1172" height="772" fill="none" stroke="#8a7a66" stroke-width="5"/><path d="M362 14V786M735 14V786" stroke="#8a7a66" stroke-width="5"/>`;
    expectCentered(await aim(await drawing(`${frame}${TWO}${close}<rect x="${FACE.x - 162}" y="560" width="324" height="226" fill="#3f7a63"/>`), FACE), 0.2);
  });

  it("finds the close-up when the views were drawn in another order", async () => {
    const face = { x: 220, y: 320, r: 130 };
    expectCentered(await aim(await drawing(bust(face.x, face.y, face.r) + standing(600, 60, 690) + standing(1000, 60, 690)), face));
    // A pet from the side is wide and low, so its whole body could pass for the biggest head.
    const pet = { x: 230, y: 330, r: 125 };
    const side = `<ellipse cx="630" cy="590" rx="215" ry="65" fill="#8a6238" ${LINE}/>${[470, 520, 700, 750].map((x) => `<rect x="${x}" y="620" width="30" height="110" fill="#8a6238" ${LINE}/>`).join("")}${petHead(815, 500, 0.5, 110, "#8a6238", 60)}`;
    const front = `<rect x="985" y="420" width="130" height="330" rx="60" fill="#8a6238" ${LINE}/>${petHead(1050, 380, 0.7, 110, "#8a6238", 90)}`;
    const a = await aim(await drawing(petHead(pet.x, pet.y, 1.25, 110, "#8a6238") + front + side), pet);
    expect(a).not.toBeNull();
    expect(Math.abs(a!.x)).toBeLessThan(0.1);
    expect(Math.abs(a!.y)).toBeLessThan(0.25);
  });

  it("puts the face in the middle of the picture it makes", async () => {
    for (const face of [
      { x: 960, y: 300, r: 130 },
      { x: 930, y: 480, r: 105 },
    ]) {
      const data = await pixels((await makeFaceCopy(await drawing(TWO + bust(face.x, face.y, face.r)))).data);
      // The box around the hair and the skin.
      const box = { x0: FACE_EDGE, x1: 0, y0: FACE_EDGE };
      for (let i = 0; i < FACE_EDGE * FACE_EDGE; i++) {
        if (!(data[i * 3] > data[i * 3 + 1] + 25 && data[i * 3 + 1] > data[i * 3 + 2] + 15)) continue;
        box.x0 = Math.min(box.x0, i % FACE_EDGE);
        box.x1 = Math.max(box.x1, i % FACE_EDGE);
        box.y0 = Math.min(box.y0, Math.floor(i / FACE_EDGE));
      }
      expect(Math.abs((box.x0 + box.x1) / 2 / FACE_EDGE - 0.5)).toBeLessThan(0.05);
      const wide = (box.x1 - box.x0) / FACE_EDGE;
      expect(wide).toBeGreaterThan(0.5);
      expect(wide).toBeLessThan(0.85);
      // The top of the head is just inside, with as much room above it as belongs there.
      expect(box.y0 / FACE_EDGE).toBeGreaterThan(0.02);
      expect(box.y0 / FACE_EDGE).toBeLessThan(0.2);
    }
  });

  it("leaves the other views out of the picture, on both sides", async () => {
    const close = bust(FACE.x, FACE.y, FACE.r);
    // The middle view is a dog nose to tail: its red muzzle ends just before the close-up, inside the square.
    for (const end of [872, 886, 900]) {
      const muzzle = `<rect x="440" y="300" width="${end - 460}" height="90" fill="#4a4a50"/><rect x="${end - 60}" y="300" width="60" height="90" fill="#d02020"/>`;
      const head = `<circle cx="1040" cy="330" r="120" fill="#4a4a50"/><rect x="960" y="410" width="160" height="150" fill="#4a4a50"/>`;
      const made = await makeFaceCopy(await drawing(standing(190, 60, 690) + muzzle + head));
      expect(made.found).toBe(true);
      expect(count(await pixels(made.data), red)).toBe(0);
    }
    // And with the close-up first, something of the next view just right of it.
    const first = { x: 250, y: 320, r: 130 };
    const next = `<rect x="430" y="300" width="100" height="40" fill="#d02020"/>`;
    expect(count(await pixels((await makeFaceCopy(await drawing(bust(first.x, first.y, first.r) + standing(560, 60, 690) + next + standing(1000, 60, 690)))).data), red)).toBe(0);
    // The red would be seen if it were the close-up's own.
    expect(count(await pixels((await makeFaceCopy(await drawing(`${TWO}${close}<circle cx="${FACE.x}" cy="${FACE.y + 40}" r="16" fill="#d02020"/>`))).data), red)).toBeGreaterThan(50);
  });

  it("makes a small square picture, with bare paper where the drawing ends or another view begins", async () => {
    const face = { x: 1080, y: 130, r: 120 };
    // Someone's arm reaches almost to the close-up.
    const arm = `<rect x="560" y="60" width="350" height="60" fill="#d02020"/>`;
    const made = await makeFaceCopy(await drawing(standing(190, 60, 690) + standing(540, 60, 690) + arm + bust(face.x, face.y, face.r)));
    expect(made.found).toBe(true);
    const { data, info } = await sharp(made.data).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([FACE_EDGE, FACE_EDGE]);
    expect(count(data, red)).toBe(0);
    // Above the drawing's top edge: the paper's own color, not black or stark white.
    expect(Math.abs(data[(3 * info.width + 128) * 3 + 2] - 0xf8)).toBeLessThan(8);
  });

  it("falls back to where the close-up belongs when no one can be made out", async () => {
    // A dark picture with no light background to tell anyone from, and a red dot where the close-up belongs.
    const scene = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#28503c"/><circle cx="738" cy="252" r="40" fill="#d02020"/></svg>`);
    const made = await makeFaceCopy(await sharp(scene).png().toBuffer());
    expect(made.found).toBe(false);
    expect((await sharp(made.data).metadata()).width).toBe(FACE_EDGE);
    const middle = (FACE_EDGE / 2) * FACE_EDGE + FACE_EDGE / 2;
    const data = await pixels(made.data);
    expect(red(data[middle * 3], data[middle * 3 + 1], data[middle * 3 + 2])).toBe(true);
    expect((await makeFaceCopy(await drawing(""))).found).toBe(false);
  });

  it("reads small, tall, see-through and gray pictures without failing", async () => {
    for (const p of [
      sharp({ create: { width: 3, height: 2, channels: 3, background: "#eee" } }),
      sharp({ create: { width: 1, height: 1, channels: 3, background: "#eee" } }),
      sharp({ create: { width: 300, height: 1200, channels: 3, background: "#eee" } }),
      sharp({ create: { width: 600, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }),
      sharp(await drawing(bust(900, 300, 100))).grayscale(),
    ])
      expect((await sharp((await makeFaceCopy(await p.png().toBuffer())).data).metadata()).width).toBe(FACE_EDGE);
  });
});

describe("face pictures next to the drawings", () => {
  const person = () => drawing(standing(190, 60, 690) + standing(540, 60, 690) + bust(950, 330, 120));
  beforeEach(async () => {
    await resetDb();
    forgetScreenCopies();
  });
  afterEach(() => vi.restoreAllMocks());

  async function childWithDrawing(data: Buffer, ext = "png") {
    const user = await makeUser(`parent-${ext}@example.com`);
    const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const sheet = await db.characterSheet.create({ data: { childId: child.id, style: "crayon", status: "approved", imageKeys: [], selectedIndex: 0 } });
    const key = keys.sheetImage(user.id, child.id, sheet.id, 0, ext);
    await db.characterSheet.update({ where: { id: sheet.id }, data: { imageKeys: [key] } });
    const profile = await db.childProfile.update({ where: { id: child.id }, data: { activeCharacterSheetId: sheet.id } });
    await getStorage().put(key, data, ext === "svg" ? "image/svg+xml" : "image/png");
    return { user, profile, sheet, key };
  }

  it("shows the face on the bookshelf once it is made, and the drawing until then", async () => {
    const { profile, key } = await childWithDrawing(await person());
    expect((await portraits([profile]))[profile.id]).toMatchObject({ face: false });
    expect(await storeFaceCopy(key, await person())).toBe(true);
    const shown = (await portraits([profile]))[profile.id];
    expect(shown.face).toBe(true);
    expect(shown.src).toContain(".face.jpg");
    // The offline stand-in drawings (SVG) have none.
    const offline = await childWithDrawing(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "svg");
    expect(await storeFaceCopy(offline.key, Buffer.from("x"))).toBe(false);
    expect(await faceUrl(offline.key)).toBeNull();
    expect((await portraits([offline.profile]))[offline.profile.id].face).toBe(false);
  });

  it("tells two people with the same name apart by their pictures when starting a book", async () => {
    const { user, profile, key } = await childWithDrawing(await person());
    await storeFaceCopy(key, await person());
    session.user = await db.user.update({ where: { id: user.id }, data: { ageConfirmedAt: new Date() } });
    // Two dads called Cody: one with a character, one without, and a second Isla without one.
    const dad = { userId: user.id, kind: "grownup", firstName: "Cody", relationship: "Dad", age: 0, pronouns: "he", favorites: {}, friends: [] };
    const drawn = await db.childProfile.create({ data: dad });
    const plain = await db.childProfile.create({ data: dad });
    await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 4, pronouns: "she", favorites: {}, friends: [] } });
    const sheet = await db.characterSheet.create({ data: { childId: drawn.id, style: "crayon", status: "approved", imageKeys: [], selectedIndex: 0 } });
    const dadKey = keys.sheetImage(user.id, drawn.id, sheet.id, 0, "png");
    await db.characterSheet.update({ where: { id: sheet.id }, data: { imageKeys: [dadKey] } });
    await db.childProfile.update({ where: { id: drawn.id }, data: { activeCharacterSheetId: sheet.id } });
    await getStorage().put(dadKey, await person(), "image/png");
    await storeFaceCopy(dadKey, await person());

    const list = renderToStaticMarkup(await NewBook({ searchParams: Promise.resolve({ childId: profile.id }) }));
    const row = (id: string) => new RegExp(`<label[^>]*><input[^>]*value="${id}".*?</label>`).exec(list)![0];
    expect(row(drawn.id)).toContain(sheet.id);
    expect(row(drawn.id)).toContain(".face.jpg");
    expect(row(plain.id)).toContain('data-testid="person-initial"');
    expect(row(plain.id)).not.toContain("<img");

    // Whose book is it: the same, on each name's button.
    const who = renderToStaticMarkup(await NewBook({ searchParams: Promise.resolve({}) }));
    const buttons = [...who.matchAll(/<a [^>]*href="\/books\/new\?childId=[^>]*>.*?<\/a>/g)].map((m) => m[0]);
    expect(buttons.map((b) => b.includes(".face.jpg"))).toEqual([true, false]);
    expect(buttons[1]).toContain('data-testid="person-initial"');
  });

  it("deletes the face with the drawing, and never leaves one behind for a drawing already deleted", async () => {
    const { user, sheet, key } = await childWithDrawing(await person());
    const storage = getStorage();
    await storeScreenCopy(key, await person());
    await storeFaceCopy(key, await person());
    expect(await storage.exists(faceKeyFor(key))).toBe(true);
    expect(await deleteCharacterSheet(user.id, sheet.id)).toEqual({ ok: true });
    for (const k of [key, screenKeyFor(key), faceKeyFor(key)]) expect(await storage.exists(k)).toBe(false);
    expect(await storeFaceCopy(key, await person())).toBe(false);
    expect(await storage.exists(faceKeyFor(key))).toBe(false);
    // A book picture has no face picture, so deleting one asks storage for nothing more.
    const del = vi.spyOn(storage, "delete");
    await deleteWithScreenCopy("users/u/children/c/books/b/pages/p-v1.png");
    expect(del.mock.calls.map((c) => c[0])).toEqual(["users/u/children/c/books/b/pages/p-v1.png", "users/u/children/c/books/b/pages/p-v1.screen.jpg"]);
  });

  it("gives older drawings their face once, also where the screen copies were finished long ago", async () => {
    const { profile, key } = await childWithDrawing(await person());
    await db.siteState.create({ data: { key: SCREEN_COPIES_STATE, value: JSON.stringify({ done: true }) } });
    const pages = vi.spyOn(db.page, "findMany");
    expect(await fillMissingFaceCopies({ restMs: 0 })).toEqual({ made: 1, looked: 1, done: true });
    // Only the character drawings are looked through.
    expect(pages).not.toHaveBeenCalled();
    expect(await getStorage().exists(faceKeyFor(key))).toBe(true);
    expect((await portraits([profile]))[profile.id].face).toBe(true);
    expect(JSON.parse((await db.siteState.findUniqueOrThrow({ where: { key: FACE_COPIES_STATE } })).value)).toEqual({ done: true });
    const sheets = vi.spyOn(db.characterSheet, "findMany");
    expect(await fillMissingFaceCopies({ restMs: 0 })).toEqual({ made: 0, looked: 0, done: true });
    expect(sheets).not.toHaveBeenCalled();
  });

  it("makes the face as soon as a character is drawn", async () => {
    const { user, profile } = await childWithDrawing(await person());
    const drawn = await db.characterSheet.create({ data: { childId: profile.id, style: "crayon", status: "generating", imageKeys: [], round: 2, note: "Smile more" } });
    const real = registry.getImageProvider();
    vi.spyOn(registry, "getImageProvider").mockReturnValue(
      Object.assign(Object.create(real), { generateCharacterSheet: async () => ({ value: [{ data: await person(), mimeType: "image/png" }], usage: { provider: "mock", model: "mock", costUsd: 0 } }) }),
    );
    await sheetHandler({ payload: { sheetId: drawn.id } } as never);
    const [key] = (await db.characterSheet.findUniqueOrThrow({ where: { id: drawn.id } })).imageKeys as string[];
    expect(key).toContain(`users/${user.id}/`);
    expect(await getStorage().exists(faceKeyFor(key))).toBe(true);
  });

  it("makes a face that was missed when its drawing was stored as soon as that drawing is chosen", async () => {
    const { sheet, profile, key } = await childWithDrawing(await person());
    // The catch-up was done long ago, so it never comes back for this one.
    await db.siteState.create({ data: { key: FACE_COPIES_STATE, value: JSON.stringify({ done: true }) } });
    const storage = getStorage();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const put = vi.spyOn(storage, "put").mockRejectedValueOnce(new Error("Storage is down"));
    expect(await storeFaceCopy(key, await person())).toBe(false);
    put.mockRestore();
    expect((await portraits([profile]))[profile.id].face).toBe(false);
    // Choosing it queues its description, which the worker writes.
    forgetScreenCopies();
    await bibleHandler({ payload: { sheetId: sheet.id } } as never);
    forgetScreenCopies();
    expect((await portraits([profile]))[profile.id].face).toBe(true);
    // One that has its face isn't cut out again.
    const again = vi.spyOn(storage, "put");
    await bibleHandler({ payload: { sheetId: sheet.id } } as never);
    expect(again).not.toHaveBeenCalled();
  });

  it("does both catch-up passes in the worker's one step, and says when nothing is left", async () => {
    const { key } = await childWithDrawing(await person());
    expect(await fillMissingCopies({ restMs: 0, stopping: () => true })).toBe(false);
    expect(await fillMissingCopies({ restMs: 0 })).toBe(true);
    for (const k of [screenKeyFor(key), faceKeyFor(key)]) expect(await getStorage().exists(k)).toBe(true);
    // One pass being done isn't enough.
    await db.siteState.delete({ where: { key: SCREEN_COPIES_STATE } });
    expect(await fillMissingCopies({ restMs: 0, stopping: () => true })).toBe(false);
    // The worker runs this step, and nothing else of the passes.
    const worker = await readFile("scripts/worker.ts", "utf8");
    expect(worker).toMatch(/fillMissingCopies\(\{ stopping: /);
  });

  it("waits for slow storage once, not once for the face and again for the drawing", async () => {
    const { profile } = await childWithDrawing(await person());
    vi.spyOn(getStorage(), "exists").mockImplementation(() => new Promise((done) => setTimeout(() => done(false), 400)));
    const from = performance.now();
    expect((await portraits([profile]))[profile.id].face).toBe(false);
    expect(performance.now() - from).toBeLessThan(700);
  });

  it("shows the face in the bookshelf's round frame, and before it exists the close-up at the right of the drawing", async () => {
    const { user, sheet, key } = await childWithDrawing(await person());
    session.user = user;
    const picture = async () => {
      forgetScreenCopies();
      const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }));
      const tags = (html.match(/<img[^>]*>/g) ?? []).filter((t) => t.includes(sheet.id));
      expect(tags).toHaveLength(1);
      return tags[0];
    };
    const before = await picture();
    expect(before).toContain("right-0");
    expect(before).not.toContain("object-cover");
    await storeFaceCopy(key, await person());
    const after = await picture();
    expect(after).toContain(".face.jpg");
    expect(after).toContain("object-cover");
    expect(after).not.toContain("right-0");
  });
});
