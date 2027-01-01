import { createHash } from "node:crypto";
import type { Book, GenerationJob, Prisma } from "@prisma/client";
import sharp from "sharp";
import { withSpecies } from "../../books/appearance";
import { heroCallName } from "../../books/familyNames";
import { storyContextFor } from "../../books/context";
import { queuePictures } from "../../books/pictures";
import { MAX_DRAWN_PEOPLE, dressedBible, madeUpIn, outfitId, referencesOf, wantedReferences, type References, type WantedReferences } from "../../books/references";
import { copyFixed } from "../../books/fixedPictures";
import { plateOf, setOf } from "../../books/set";
import { coverFromPreview, pagesFromPreview } from "../../books/preview";
import { freshScene, skyOn, wearsIn } from "../../books/state";
import { getConfig } from "../../config";
import { checkCeilingUsd, withCostCeiling } from "../../cost/ceiling";
import { VISION_CHECK_USD } from "../../cost/prices";
import { db } from "../../db";
import { deleteWithScreenCopy } from "../../images/screen";
import { toReference } from "../../images/process";
import { errorMessage, log } from "../../log";
import { getImageProvider, getVisionProvider } from "../../providers/registry";
import { PermanentProviderError, ProviderAuthError, costOf, sumUsage, type ImageData, type Usage } from "../../providers/types";
import type { CharacterSheetRequest } from "../../providers/image/types";
import type { PageCheckInput } from "../../providers/vision/types";
import { OPENING_PAGES } from "../../schemas/opening";
import { CharacterBibleSchema, type CharacterBible, SceneSchema, type Scene, type SetPlace, type SetSheet } from "../../schemas/story";
import type { ArtStyle } from "../../schemas/theme";
import { getStorage, keys } from "../../storage";
import type { JobOutcome } from "../types";
import { loadImage } from "./characters";
import { maybeFinalizeBook } from "./finalize";
import { bookGuide, castInScene, extFor, renderArt } from "./illustrate";

/**
 * Drawn at the same time: none needs another, and every page waits for the last of them. One by one when the
 * worker is set to do one thing at a time (the advice for an image account with a low limit).
 */
const AT_ONCE = 4;

type Ctx = ReturnType<typeof storyContextFor>;
/** One finished drawing (null when it came out wrong twice), with every picture it took. */
interface Drawing {
  image: ImageData | null;
  usage: Usage;
}
/** One of the drawings this book still needs. */
interface Todo {
  /** What it is, as kept with the book when it is given up on. */
  id: string;
  /** What its file's name starts with. */
  file: string;
  draw: () => Promise<Drawing>;
  /** The approved drawing it is made from, which may be deleted meanwhile. */
  from?: string;
  add: (refs: References, key: string, usd: number) => void;
}

/**
 * The drawings every page of the book copies (lib/books/references.ts), made before the first page: each
 * shared place with nobody in it, each lasting change of clothes, each made-up character. Each is kept as
 * soon as it is drawn, so another try draws only the rest, and one that can't be drawn is left out: the
 * pages get its words, as they always did. When all are settled, the pages are queued.
 */
export async function setHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId } }) : null;
  if (!book) throw new PermanentProviderError("Book no longer exists");
  const set = setOf(book);
  // Nothing to draw, or already settled: the pages were (or will be) queued by whoever settled it. "Try again"
  // after a give-up runs this on a book whose pages were drawn without them: that book is finished here.
  if (!set || plateOf(book)) {
    await maybeFinalizeBook(book.id);
    return { result: { skipped: true } };
  }
  // Switched off since it was queued: the pages go ahead with the set's words only. That is recorded, so a
  // second run of this job can't queue the pages and the cover again.
  if (!getConfig().SET_PICTURE) {
    await settle(book.id);
    return { result: { skipped: true } };
  }
  const save = saver(book.id);
  const folder = `${keys.bookPrefix(book.userId, book.childId, book.id)}set/`;
  const have = await withShipped(book, referencesOf(book), save, folder, job.id);
  const todo = await stillToDraw(book, set, have);
  const usages: Usage[] = [];
  // A try cut off by a restart kept its drawings but never got to say what they cost: that is charged now.
  const mine = [...have.places, ...have.outfits, ...have.people].filter((d) => d.key.includes(job.id)).reduce((n, d) => n + d.usd, 0);
  if (mine - job.costUsd > 0.0001) usages.push({ provider: getImageProvider().name, costUsd: mine - job.costUsd });
  const spent = (): Usage => ({ ...sumUsage(getImageProvider().name, usages), imageCalls: usages.reduce((n, u) => n + (u.imageCalls ?? 0), 0), drawsCounted: true }) as Usage;
  // An earlier try may have stopped because nothing could be stored: that is found out before more is bought.
  if (job.attempts > 1 && todo.length) {
    const probe = `${folder}check-${job.id}.txt`;
    await getStorage().put(probe, Buffer.from("ok"), "text/plain");
    await getStorage().delete(probe).catch(() => undefined);
  }
  let stopped: unknown;
  let drawn = 0;
  const left = [...todo];
  const next = async () => {
    for (let t = left.shift(); t; t = left.shift()) {
      const { id, file, from, add, draw } = t;
      let paid = false;
      try {
        const r = await draw();
        usages.push(r.usage);
        paid = true;
        if (!r.image) {
          log.warn("A reference drawing came out wrong twice: its pages go by the words", { book: book.id, what: id.split(":")[0] });
          if ((await save((refs) => void refs.skipped.push({ id }))) === "gone") left.length = 0;
          continue;
        }
        // Named by what it is, so a later try never stores one over another's.
        const key = `${folder}${file}-${createHash("sha256").update(id).digest("hex").slice(0, 12)}-${job.id}.${extFor(r.image.mimeType)}`;
        await getStorage().put(key, r.image.data, r.image.mimeType);
        const kept = await save((refs) => add(refs, key, r.usage.costUsd), from);
        if (kept === "kept") drawn++;
        else {
          // The book, or the drawing of them it was made from, was deleted while it was drawn: its file goes too,
          // it is still charged, and for a deleted book nothing more is drawn.
          await deleteWithScreenCopy(key);
          if (kept === "gone") left.length = 0;
        }
      } catch (err) {
        const cost = costOf(err);
        if (cost) usages.push(cost);
        const refused = err instanceof ProviderAuthError;
        if ((err as { permanent?: boolean }).permanent && !refused) {
          log.warn("A reference drawing can't be made: its pages go by the words", { book: book.id, what: id.split(":")[0], err: errorMessage(err) });
          await save((refs) => void refs.skipped.push({ id })).catch(() => undefined);
        } else {
          stopped ??= err;
          // Drawn and paid for, but it couldn't be kept, or the image service refuses the site itself: nothing more now.
          if (paid || refused) left.length = 0;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: getConfig().WORKER_CONCURRENCY === 1 ? 1 : AT_ONCE }, next));
  // Another try draws only what is left. What this one drew is kept, and charged now.
  if (stopped) throw Object.assign(stopped as object, { usage: spent() });
  const outcome = await settle(book.id).catch((err) => {
    throw Object.assign(err as object, { usage: spent() });
  });
  return { usage: spent(), result: outcome === "settled" ? { drawn, skipped: todo.length - drawn } : { [outcome]: true } };
}

/** No more tries: the pages are drawn with whatever was made, and with words for the rest. */
export async function setGaveUp(job: GenerationJob) {
  if (job.bookId) await settle(job.bookId);
}

/** Marks the reference drawings as settled and queues the pages, once. */
async function settle(bookId: string): Promise<"settled" | "taken" | "gone"> {
  return db.$transaction(async (tx) => {
    const book = await tx.book.findUnique({ where: { id: bookId } });
    if (!book) return "gone" as const;
    if (plateOf(book)) return "taken" as const;
    const main = referencesOf(book).places.find((p) => p.id === setOf(book)?.platePlace);
    const setPlate = main ? { key: main.key, placeId: main.id } : { failed: true };
    await tx.book.update({ where: { id: book.id }, data: { outline: { ...((book.outline ?? {}) as object), setPlate } as unknown as Prisma.InputJsonValue } });
    await queuePictures(book, tx);
    return "settled" as const;
  });
}

/**
 * Keeps drawings with the book one after the other: each reads what is there and adds to it. "gone" when the
 * book is, "unwanted" when the approved drawing it was made from (`from`) is (lib/books/outfitDrawings.ts).
 */
function saver(bookId: string) {
  let last: Promise<unknown> = Promise.resolve();
  return (change: (refs: References) => void, from?: string): Promise<"kept" | "gone" | "unwanted"> => {
    const mine = last.then(() =>
      db.$transaction(async (tx) => {
        const book = await tx.book.findUnique({ where: { id: bookId }, select: { outline: true } });
        if (!book) return "gone" as const;
        if (from && !(await tx.characterSheet.count({ where: { id: from, status: { not: "deleted" } } }))) return "unwanted" as const;
        const references = referencesOf(book);
        change(references);
        const saved = await tx.book.updateMany({ where: { id: bookId }, data: { outline: { ...((book.outline ?? {}) as object), references } as unknown as Prisma.InputJsonValue } });
        return saved.count ? ("kept" as const) : ("gone" as const);
      }),
    );
    last = mine.catch(() => undefined);
    return mine;
  };
}

/** The story pages with each character's kind in their scene, and the words. */
async function plannedPages(book: Book, guide: ReturnType<typeof bookGuide>) {
  const rows = await db.page.findMany({ where: { bookId: book.id, kind: "story", storyNumber: { not: null } }, orderBy: { index: "asc" } });
  return rows.flatMap((p) => {
    try {
      return [{ page: p.storyNumber!, text: p.text ?? "", scene: withSpecies(freshScene(p, book), guide) }];
    } catch {
      return [];
    }
  });
}

/** The reference drawings with the book's own copies of the pictures that ship with its story, which cost nothing. */
async function withShipped(book: Book, have: References, save: ReturnType<typeof saver>, folder: string, job: string): Promise<References> {
  const ctx = storyContextFor(book);
  if (!ctx.theme.fixedPictures?.length) return have;
  const guide = bookGuide(book);
  const cover = SceneSchema.safeParse((book.outline as { coverScene?: unknown } | null)?.coverScene);
  const scenes = [...(await plannedPages(book, guide)).map((p) => p.scene), ...(cover.success ? [cover.data] : [])];
  const made = await copyFixed({ ctx, guide, scenes, have, folder, job });
  if (!made.places.length && !made.people.length) return have;
  const kept = await save((refs) => {
    refs.places.push(...made.places);
    refs.people.push(...made.people);
  });
  // The book was deleted meanwhile: its copies go too, and nothing more is drawn for it (setHandler finds it gone).
  if (kept !== "kept") for (const d of [...made.places, ...made.people]) await deleteWithScreenCopy(d.key);
  return { ...have, places: [...have.places, ...made.places], people: [...have.people, ...made.people] };
}

/** What the book wants drawn and doesn't have yet, each with how to draw it. */
async function stillToDraw(book: Book, set: SetSheet, have: References): Promise<Todo[]> {
  const ctx = storyContextFor(book);
  const hero = heroCallName(ctx.child);
  const guide = bookGuide(book);
  const pages = await plannedPages(book, guide);
  const people = await approvedDrawings(book, ctx);
  const wanted = wantedReferences({
    ctx,
    set,
    guide,
    pages,
    drawings: new Map([...people].map(([who, p]) => [who, p.sheetId])),
    // The hero's own drawing always goes with a picture, then the family's. Four of those or more make a lineup.
    room: (p) => MAX_DRAWN_PEOPLE - (people.has("hero") ? 1 : 0) - castInScene(ctx, p.scene, hero, { words: p.text, page: p.page }).filter((f) => people.has(f.m.id)).length,
    fixed: new Set((ctx.theme.fixedPictures ?? []).flatMap((f) => [...have.places.filter((p) => p.id === f.id).map((p) => p.id), ...have.people.filter((p) => p.key.includes(`/fixed-${f.id}-`)).map((p) => p.name)])),
  });
  // Pages painted before the book was bought show some of it already: its drawing matches the first of them.
  const seen = await paintedPages(book, guide, pages);
  const shown = (shows: (scene: Scene) => boolean) => seen.find((p) => shows(p.scene))?.load() ?? Promise.resolve(null);
  const done = new Set([...have.places.map((p) => `place:${p.id}`), ...have.outfits.map(outfitId), ...have.people.map((p) => `person:${p.name}`), ...have.skipped.map((s) => s.id)]);
  return [
    ...wanted.places.map((place) => ({
      id: `place:${place.id}`,
      file: "plate",
      draw: async () => drawPlace(book, ctx, set, place, pages.filter((p) => p.scene.place === place.id).map((p) => p.page), await shown((s) => s.place === place.id)),
      add: (refs: References, key: string, usd: number) => void refs.places.push({ id: place.id, key, usd }),
    })),
    ...wanted.outfits.map((o) => ({
      id: outfitId(o),
      file: "outfit",
      draw: async () => drawOutfit(book, ctx, people.get(o.who)!, o, await shown((s) => wearsIn(set, s.plan, o.subject) === o.value)),
      from: o.from,
      add: (refs: References, key: string, usd: number) => void refs.outfits.push({ ...o, key, usd }),
    })),
    ...wanted.people.map((c) => ({
      id: `person:${c.name}`,
      file: "person",
      draw: async () => drawMadeUp(book, c, await shown((s) => madeUpIn([c.name], s, guide.map((g) => g.name)).length > 0)),
      add: (refs: References, key: string, usd: number) => void refs.people.push({ name: c.name, key, usd }),
    })),
  ].filter((t) => !done.has(t.id));
}

/** The pages painted before the book was bought (lib/books/preview.ts), in order, and then its cover, each with its picture to look at. */
async function paintedPages(book: Book, guide: ReturnType<typeof bookGuide>, scenes: Array<{ page: number; scene: Scene }>): Promise<Array<{ scene: Scene; load: () => Promise<ImageData | null> }>> {
  const pages = await db.page.findMany({ where: { bookId: book.id, kind: "story", imageStatus: { in: ["ready", "flagged"] }, imageKey: { not: null } }, orderBy: { index: "asc" }, take: OPENING_PAGES, select: { storyNumber: true, imageKey: true, workingImageKey: true } });
  const seen = pages.length ? await pagesFromPreview(book.id, pages) : new Set<number>();
  // Worth having, not worth stopping for.
  const from = (key: string) => () => loadImage(key).then(toReference).catch(() => null);
  const painted = pages.flatMap((p) => {
    const scene = p.storyNumber != null && seen.has(p.storyNumber) ? scenes.find((s) => s.page === p.storyNumber)?.scene : undefined;
    return scene ? [{ scene, load: from(p.workingImageKey ?? p.imageKey!) }] : [];
  });
  const cover = (await coverFromPreview(book)) ? SceneSchema.safeParse((book.outline as { coverScene?: unknown } | null)?.coverScene) : null;
  return cover?.success ? [...painted, { scene: withSpecies(cover.data, guide), load: from(book.coverImageKey!) }] : painted;
}

/** Everyone in the book with an approved drawing, by who they are ("hero" or the cast member's id). */
async function approvedDrawings(book: Book, ctx: Ctx) {
  const ids = [["hero", book.characterSheetId], ...(ctx.cast ?? []).map((m) => [m.id, m.characterSheetId])].filter((x): x is [string, string] => !!x[1]);
  const sheets = await db.characterSheet.findMany({ where: { id: { in: ids.map(([, id]) => id) } } });
  const out = new Map<string, { sheetId: string; key: string; bible: CharacterBible | null }>();
  for (const [who, id] of ids) {
    const sheet = sheets.find((s) => s.id === id);
    const key = sheet?.selectedIndex != null ? (sheet.imageKeys as string[])[sheet.selectedIndex] : undefined;
    const bible = sheet?.bible ? CharacterBibleSchema.safeParse(sheet.bible) : null;
    if (key) out.set(who, { sheetId: id, key, bible: bible?.success ? bible.data : null });
  }
  return out;
}

/**
 * One place with nobody in it. It is checked like a page and always redrawn once if the check fails, and
 * kept small, as it is only ever copied from.
 */
async function drawPlace(book: Book, ctx: Ctx, set: SetSheet, place: SetPlace, pagesHere: number[], painted: ImageData | null): Promise<Drawing> {
  // Every page here copies this picture, so only what is there on most of them is in it: footprints from page 16 were on page 9 too.
  const mostly = (p: { fromPage: number; untilPage: number }) => !pagesHere.length || pagesHere.filter((n) => n >= p.fromPage && (!p.untilPage || n <= p.untilPage)).length * 2 >= pagesHere.length;
  const props = set.props.filter((p) => p.place === place.id && mostly(p));
  // A place people move through is drawn side-on with its spots open, in the light of its first page.
  const spots = (place.spots ?? []).map((sp) => sp.at);
  const sky = set.states.length ? skyOn(set, pagesHere[0] ?? 1) : "";
  // The land is home's: a room has none, and neither has a faraway place on a journey (lib/books/set.ts sceneSet).
  const world = place.indoor || (ctx.theme.journey && !!set.platePlace && place.id !== set.platePlace) ? "" : set.world;
  const r = await renderArt({
    book,
    kind: "set",
    scene: {
      action: "the place with nobody in it",
      characters: [],
      setting: place.layout,
      mood: ctx.theme.artDirection.mood,
      framing: "the whole place from its viewpoint",
      mustShow: [place.layout.slice(0, 200), ...props.map((p) => `${p.name}: ${p.look}`), "nobody in the picture"],
      continuity: world,
      place: place.id,
    },
    layout: "fullBleed",
    textZone: null,
    label: "Set picture",
    pageNumber: null,
    set: {
      world,
      indoor: place.indoor,
      place: { name: place.name, layout: place.layout, ...(spots.length ? { spots } : {}) },
      props: props.map((p) => ({ name: p.name, look: p.look, here: true })),
      ...(sky ? { sky } : {}),
      ...(painted ? { painted } : {}),
    },
  });
  // Every page there would copy its mistakes: one that still fails its check is not kept. One no check came back for is.
  if (r.flagged && !r.unchecked) return { image: null, usage: r.usage };
  return { image: await shrunk(r.working, 1024), usage: r.usage };
}

/** Someone in clothes they wear for a while, drawn from their approved drawing so they stay the same person. */
async function drawOutfit(book: Book, ctx: Ctx, person: { key: string; bible: CharacterBible | null }, o: WantedReferences["outfits"][number], painted: ImageData | null): Promise<Drawing> {
  const m = (ctx.cast ?? []).find((c) => c.id === o.who);
  const sheet = await toReference(await loadImage(person.key));
  return drawSheet(
    { photos: [], drawing: sheet, painted, subject: (m ?? ctx.child).kind === "grownup" ? "grownup" : "child", style: book.style as ArtStyle, outfit: o.outfit, pronouns: (m ?? ctx.child).pronouns, hairLength: (m ?? ctx.child).hairLength ?? undefined },
    { childName: o.subject, sheet, bible: dressedBible(person.bible, o.outfit), mustShow: [`${o.subject} ${o.value}`] },
  );
}

/** A character the story made up, from the words every page is told about them. */
async function drawMadeUp(book: Book, c: WantedReferences["people"][number], painted: ImageData | null): Promise<Drawing> {
  return drawSheet({ photos: [], painted, subject: "character", description: `${c.species}: ${c.look}`, style: book.style as ArtStyle }, { childName: c.name, sheet: null, bible: null, mustShow: [`${c.name}, ${c.species}: ${c.look}`] });
}

/** A character drawing for the pages to copy, checked, and drawn once more when it is wrong. Wrong twice, it isn't used. */
async function drawSheet(req: Omit<CharacterSheetRequest, "count">, look: Pick<PageCheckInput, "childName" | "sheet" | "bible" | "mustShow">): Promise<Drawing> {
  const provider = getImageProvider();
  const usages: Usage[] = [];
  let draws = 0;
  const usage = (): Usage => ({ ...sumUsage(provider.name, usages), imageCalls: draws, drawsCounted: true }) as Usage;
  try {
    let note: string | undefined;
    while (draws < 2) {
      const r = await provider.generateCharacterSheet({ ...req, count: 1, size: "1K", ...(note ? { note } : {}) });
      usages.push(r.usage);
      draws++;
      const wrong = await problemsWith(r.value[0], look, usages);
      if (!wrong) return { image: await shrunk(r.value[0], 1536), usage: usage() };
      note = wrong;
    }
    return { image: null, usage: usage() };
  } catch (err) {
    throw Object.assign(err as object, { usage: usage() });
  }
}

/** What a check finds wrong with a character drawing, or null when it is right (or couldn't be checked). */
async function problemsWith(image: ImageData, look: Pick<PageCheckInput, "childName" | "sheet" | "bible" | "mustShow">, usages: Usage[]): Promise<string | null> {
  if (!getConfig().CONSISTENCY_QA || image.mimeType === "image/svg+xml") return null;
  const vision = getVisionProvider();
  try {
    const r = await withCostCeiling("picture.check", checkCeilingUsd(vision.model, VISION_CHECK_USD[vision.name] ?? 0.03), async () => vision.checkPage({ ...look, page: await toReference(image), pageText: "", continuity: "", subject: "sheet" }));
    usages.push(r.usage);
    if (r.value.ok) return null;
    const found = [...(r.value.likeness?.issues ?? []), ...r.value.story.missing];
    return found.join("; ") || "draw them exactly as described";
  } catch (err) {
    const paid = costOf(err);
    if (paid) usages.push(paid);
    log.warn("Reference drawing check failed; using the drawing unchecked", { err: errorMessage(err), costUsd: paid?.costUsd ?? 0 });
    return null;
  }
}

/** A JPEG of at most `edge` pixels: plenty to copy from (the mock's SVG is kept as it is). */
async function shrunk(image: ImageData, edge: number): Promise<ImageData> {
  if (image.mimeType === "image/svg+xml") return image;
  const { data, info } = await sharp(image.data).resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
  return { data, mimeType: "image/jpeg", width: info.width, height: info.height };
}
