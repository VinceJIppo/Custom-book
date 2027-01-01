/**
 * The drawings the pages of a test run copy (its people, places, clothes, made-up characters and first pages), kept
 * in the run's folder with a drawings.json that says what each one is, so a later run of the same story can use them
 * again for nothing (--keep). Also what each picture was asked for, for finding causes. Only for lib/samples/storyRun.ts.
 *
 * A drawing is used again only for exactly the same request: the same words sent to the same painter with the
 * same pictures beside them. So someone described anew is drawn anew, and so is everything drawn from them.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { toReference } from "../images/process";
import { buildCharacterSheetPrompt, buildEditPrompt, buildIllustrationPrompt } from "../providers/image/prompt";
import { referenceImages, sheetImages, type CharacterSheetRequest, type IllustrationRequest, type ImageProvider } from "../providers/image/types";
import { getImageProvider } from "../providers/registry";
import type { ImageData, WithUsage } from "../providers/types";

type Kind = "person" | "place" | "clothes" | "character" | "first page";

export interface SavedDrawing {
  file: string;
  kind: Kind;
  /** Who or where it is. */
  name: string;
  /** How they are described, the part of the prompt a fix is likely to change. */
  words: string;
  /** What it cost when it was painted. */
  usd: number;
  /** painted: in this run. kept: from an earlier run, and used in this one. unused: from an earlier run, and not asked for. */
  from: "painted" | "kept" | "unused";
  prompt: string;
  /** Of everything sent for it. */
  key: string;
  mimeType: ImageData["mimeType"];
  width: number;
  height: number;
}

/** One picture asked for: a page or the cover, or a change to one. */
export interface Painting {
  /** 0 is the cover. */
  page: number;
  round: number;
  /** All of the words sent. */
  prompt: string;
  /** The pictures sent along, by what they show. */
  copies: string[];
  usd: number;
}

const sha = (...parts: Array<string | Buffer>) => parts.reduce((h, p) => h.update(createHash("sha256").update(p).digest()), createHash("sha256")).digest("hex");
const INDEX = "drawings.json";
/** The page a picture is of, by its label ("Page 5", "Cover"). */
const pageIn = (label: string) => Number(/^Page (\d+)$/.exec(label)?.[1] ?? 0);

/** What goes along with a picture, in words and in the order it is sent. */
const copiesIn = (r: IllustrationRequest) => [
  ...(r.characterRef ? [r.childName] : []),
  ...(r.cast ?? []).filter((c) => c.image).map((c) => c.name),
  ...(r.lineup ? [`lineup of ${r.lineup.names.join(", ")}`] : []),
  ...(r.set?.plate ? [r.set.plate.placeName] : []),
];

export interface Watch {
  out: string;
  /** An earlier run's folder. */
  keep?: string;
  /** The made-up character with this description. */
  nameOf: (description: string) => Promise<string>;
  /** Someone in the family by their description, and whether any picture of this run shows them. */
  person: (look: string) => { name: string; shown: boolean };
  /** Whether a page is one of the book's first pages that may come from the earlier run. Undefined when it isn't a first page at all. */
  firstPage: (page: number) => "keep" | "new" | undefined;
  round: () => number;
}

/** Puts itself between the app and its painter until stopWatching. What the app asks for, and gets, stays the same. */
export function watchPainter(o: Watch) {
  const painter = getImageProvider();
  const own = { sheet: painter.generateCharacterSheet.bind(painter), art: painter.generateIllustration.bind(painter), edit: painter.editIllustration.bind(painter) };
  const drawings: SavedDrawing[] = o.keep ? earlier(o.keep, o.out) : [];
  const paintings: Painting[] = [];
  /** Whose drawing it is, by the copy of it that is sent along. */
  const owners = new Map<string, string>();
  const write = () => fs.writeFileSync(path.join(o.out, INDEX), JSON.stringify(drawings, null, 2));
  write();

  /** The kept drawing of exactly this, or a new one. A `fresh` one is always painted; the first of those is kept. */
  const once = async (what: Pick<SavedDrawing, "kind" | "name" | "words" | "prompt">, images: ImageData[], draw: () => Promise<WithUsage<ImageData>>, fresh = false): Promise<WithUsage<ImageData>> => {
    const key = sha(painter.name, painter.model, what.prompt, ...images.map((i) => i.data));
    const had = drawings.find((d) => d.key === key);
    if (had && !fresh) {
      if (had.from === "unused") had.from = "kept";
      write();
      return { value: { data: fs.readFileSync(path.join(o.out, had.file)), mimeType: had.mimeType, width: had.width, height: had.height }, usage: { provider: painter.name, model: painter.model, imageCalls: 0, costUsd: 0 } };
    }
    const r = await draw();
    if (had?.from === "painted") return r;
    const { data, mimeType, width, height } = r.value;
    const ext = mimeType === "image/svg+xml" ? "svg" : mimeType.split("/")[1].replace("jpeg", "jpg");
    const file = had?.file ?? `${[what.kind, what.name].join(" ").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)}-${key.slice(0, 8)}.${ext}`;
    fs.writeFileSync(path.join(o.out, file), data);
    if (had) drawings.splice(drawings.indexOf(had), 1);
    drawings.push({ file, ...what, usd: r.usage.costUsd, from: "painted", key, mimeType, width, height });
    write();
    return r;
  };

  painter.generateCharacterSheet = async (req: CharacterSheetRequest) => {
    if (req.count !== 1) return own.sheet(req);
    const description = req.description ?? "";
    const person = req.subject === "character" || req.drawing ? null : o.person(description);
    // Nobody will see it: the book only needs a drawing to be there.
    if (person && !person.shown) return { value: [await blank()], usage: { provider: painter.name, model: painter.model, imageCalls: 0, costUsd: 0 } };
    // The same words the painters send (lib/providers/gemini/image.ts).
    const prompt = buildCharacterSheetPrompt({ ...req, variant: req.firstVariant ?? 0, hasPrevious: !!req.previous, hasPhotos: req.photos.length > 0, fromDrawing: !!req.drawing, hasPainted: !!req.painted });
    const what = person
      ? { kind: "person" as const, name: person.name, words: description }
      : req.drawing
        ? { kind: "clothes" as const, name: owners.get(sha(req.drawing.data)) ?? "someone", words: req.outfit ?? "" }
        : { kind: "character" as const, name: await o.nameOf(description), words: description };
    const r = await once({ ...what, prompt }, sheetImages(req), async () => {
      const { value, usage } = await own.sheet(req);
      return { value: value[0], usage };
    });
    if (person) owners.set(sha((await toReference(r.value)).data), person.name);
    return { value: [r.value], usage: r.usage };
  };

  painter.generateIllustration = async (req: IllustrationRequest) => {
    const prompt = buildIllustrationPrompt(req);
    const images = referenceImages(req);
    if (req.kind === "set") return once({ kind: "place", name: req.set?.place?.name ?? "the place", words: req.set?.place?.layout ?? "", prompt }, images, () => own.art(req));
    const page = pageIn(req.label);
    const first = o.firstPage(page);
    const r = await (first ? once({ kind: "first page", name: req.label, words: req.scene.action, prompt }, images, () => own.art(req), first === "new") : own.art(req));
    paintings.push({ page, round: o.round(), prompt, copies: copiesIn(req), usd: r.usage.costUsd });
    return r;
  };

  painter.editIllustration = async (req) => {
    const r = await own.edit(req);
    // Pages are painted one after the other, so it changes the last one.
    paintings.push({ page: paintings.at(-1)?.page ?? 0, round: o.round(), prompt: buildEditPrompt({ ...req, hasCharacterRef: !!req.characterRef }), copies: ["the picture itself", ...(req.characterRef ? [req.childName] : []), ...(req.cast ?? []).map((c) => c.name)], usd: r.usage.costUsd });
    return r;
  };

  return { paintings, drawings };
}

/** Back to the painter's own ways, which watchPainter laid its own over. */
export function stopWatching() {
  const painter: Partial<ImageProvider> = getImageProvider();
  for (const f of ["generateCharacterSheet", "generateIllustration", "editIllustration"] as const) delete painter[f];
}

/** The drawings of an earlier run, copied into this one's folder. */
function earlier(keep: string, out: string): SavedDrawing[] {
  const from = path.resolve(keep);
  const index = path.join(from, INDEX);
  if (!fs.existsSync(index)) throw new Error(`--keep: there is no ${INDEX} in ${keep}, so it has no drawings to keep.`);
  const all = (JSON.parse(fs.readFileSync(index, "utf8")) as SavedDrawing[]).map((d) => ({ ...d, file: path.basename(d.file), from: "unused" as const })).filter((d) => fs.existsSync(path.join(from, d.file)));
  if (from !== out) for (const d of all) fs.copyFileSync(path.join(from, d.file), path.join(out, d.file));
  return all;
}

async function blank(): Promise<ImageData> {
  const [width, height] = [1536, 1024];
  return { data: await sharp({ create: { width, height, channels: 3, background: "#dddddd" } }).jpeg().toBuffer(), mimeType: "image/jpeg", width, height };
}
