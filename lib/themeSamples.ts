import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { getStorage } from "./storage";
import type { ThemeConfig } from "./schemas/theme";

const SAMPLE_DIR = path.join(process.cwd(), "public", "theme-samples");

/** The sample pictures shipped in public/theme-samples/<slug>/ (made with `npm run theme-samples`), up to three. */
export function shippedSamples(slug: string): string[] {
  const dir = path.join(SAMPLE_DIR, slug);
  const files = /^[a-z0-9-]+$/.test(slug) && fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort() : [];
  return files.slice(0, 3).map((f) => `/theme-samples/${slug}/${f}`);
}

/**
 * Up to three sample pictures per theme, so parents can see what a theme looks like:
 * 1. pictures shipped in public/theme-samples/<slug>/ (made with `npm run theme-samples`);
 * 2. otherwise pictures from this parent's own finished books in that theme.
 */
export async function themeSamples(userId: string, themes: Array<{ id: string; slug: string }>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const needOwn: string[] = [];
  for (const t of themes) {
    const shipped = shippedSamples(t.slug);
    if (shipped.length) out[t.id] = shipped;
    else needOwn.push(t.id);
  }
  if (needOwn.length) {
    const pages = await db.page.findMany({
      where: { kind: "story", imageKey: { not: null }, imageStatus: "ready", book: { userId, themeId: { in: needOwn }, status: "ready" } },
      orderBy: [{ bookId: "asc" }, { index: "asc" }],
      select: { imageKey: true, book: { select: { themeId: true } } },
      take: 200,
    });
    const storage = getStorage();
    for (const p of pages) {
      const list = (out[p.book.themeId] ??= []);
      if (list.length < 3 && p.imageKey && !p.imageKey.endsWith(".svg")) list.push(await storage.signedUrl(p.imageKey, 3600));
    }
  }
  return out;
}

/**
 * One picture per ready-made story for the story cards:
 * public/theme-samples/<slug>/stories/<storyId>.jpg (made with `npm run theme-samples`),
 * otherwise the theme's sample pictures in turn.
 */
export function storyPictures(slug: string, storyIds: string[], fallback: string[] = []): Record<string, string | null> {
  const dir = path.join(SAMPLE_DIR, slug, "stories");
  const ok = /^[a-z0-9-]+$/.test(slug);
  return Object.fromEntries(
    storyIds.map((id, i) => {
      const file = ok && /^[a-z0-9-]+$/.test(id) ? path.join(dir, `${id}.jpg`) : "";
      return [id, file && fs.existsSync(file) ? `/theme-samples/${slug}/stories/${id}.jpg` : (fallback[i % Math.max(1, fallback.length)] ?? null)];
    }),
  );
}

/**
 * Who the sample pictures (`npm run theme-samples`) show: a generic storybook child of about five or,
 * for a story made for newborns, a tiny baby held close or lying in a crib (a grown-up drawn whole,
 * head and face included), since that story's hero can never walk, talk or sit up.
 */
/** Sample pictures never show a grown-up cut off at the neck or by the frame (a body with no head). */
const WHOLE_GROWN_UPS = "any grown-up in the picture is drawn whole, with their head and face in view, never cut off at the neck or by the edge of the picture";

export function sampleHero(t: Pick<ThemeConfig, "forNewborns" | "contentRules"> & Partial<Pick<ThemeConfig, "forPets" | "forGrandparents">>) {
  // A story made for grandparents stars a grandparent: the samples show a warm grandmother with two grandkids.
  if (t.forGrandparents) {
    return {
      name: "the grandmother",
      who: "A warm, lively grandmother in her sixties with short silver hair, reading glasses and a long red knitted cardigan, a real grown-up at grown-up height, with two small grandchildren beside her",
      framing: `medium-wide storybook scene, whole figures in view; ${WHOLE_GROWN_UPS}`,
      newborn: false,
      grownUp: true,
    };
  }
  // A story made for pets stars the family's pet: the samples show a friendly dog, a real dog on four legs.
  if (t.forPets) {
    return {
      name: "the dog",
      who: "A friendly medium-size family dog with a warm golden coat, a real dog on four legs with natural animal anatomy, never standing up like a person and never in clothes",
      framing: `medium-wide storybook scene, whole figures in view; ${WHOLE_GROWN_UPS}`,
      newborn: false,
      species: "dog",
    };
  }
  if (t.forNewborns) {
    return {
      name: "the baby",
      who: "A tiny newborn baby a few weeks old in a soft sleepsuit, held in a grown-up's arms or lying in a crib. A grown-up in the picture is drawn whole, with their head and a kind face in view, never cut off at the neck or by the edge of the picture",
      framing: `close, cozy storybook scene with the whole baby in view; ${WHOLE_GROWN_UPS}`,
      newborn: true,
    };
  }
  // The picture prompt doesn't see the story's rules, so carry the one safety detail that must show.
  const gear = t.contentRules.some((r) => /riding helmet/i.test(r))
    ? " wearing a buckled riding helmet and short boots"
    : t.contentRules.some((r) => /helmet/i.test(r))
      ? " wearing a buckled bike helmet"
      : "";
  return { name: "the child", who: `A cheerful young child (about five)${gear}`, framing: `medium-wide storybook scene, whole figures in view; ${WHOLE_GROWN_UPS}`, newborn: false };
}
