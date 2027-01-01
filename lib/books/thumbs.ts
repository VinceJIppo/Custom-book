import { db } from "../db";
import { faceUrl, screenUrl } from "../images/screen";

const TTL = 3600;

/** A cover picture for each book: the one of its first pages (lib/books/preview.ts) before it has its own, or its first painted page. */
export async function bookThumbs(books: Array<{ id: string; coverImageKey: string | null }>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const missing = books.filter((b) => !b.coverImageKey).map((b) => b.id);
  const firstPages = missing.length
    ? await db.page.findMany({ where: { bookId: { in: missing }, kind: "story", imageKey: { not: null } }, orderBy: { index: "asc" }, select: { bookId: true, imageKey: true } })
    : [];
  const previews = missing.length ? await db.bookPreview.findMany({ where: { bookId: { in: missing }, coverKey: { not: null } }, select: { bookId: true, coverKey: true } }) : [];
  await Promise.all(
    books.map(async (b) => {
      const key = b.coverImageKey ?? previews.find((p) => p.bookId === b.id)?.coverKey ?? firstPages.find((p) => p.bookId === b.id)?.imageKey;
      if (key) out[b.id] = await screenUrl(key, TTL);
    }),
  );
  return out;
}

/** A round preview's picture: just the face (`face`), or the whole character drawing until that is made. */
export interface Portrait {
  src: string;
  face: boolean;
}

/** Each person's approved character, for the round previews. */
export async function portraits(profiles: Array<{ id: string; activeCharacterSheetId: string | null }>): Promise<Record<string, Portrait>> {
  const ids = profiles.map((p) => p.activeCharacterSheetId).filter((x): x is string => !!x);
  if (!ids.length) return {};
  const sheets = await db.characterSheet.findMany({ where: { id: { in: ids }, selectedIndex: { not: null } }, select: { id: true, imageKeys: true, selectedIndex: true } });
  const out: Record<string, Portrait> = {};
  await Promise.all(
    profiles.map(async (p) => {
      const s = sheets.find((x) => x.id === p.activeCharacterSheetId);
      const key = s ? (s.imageKeys as string[])[s.selectedIndex!] : null;
      if (!key) return;
      // Asked together, so slow storage holds the page up once, not twice.
      const [face, drawing] = await Promise.all([faceUrl(key, TTL), screenUrl(key, TTL)]);
      out[p.id] = face ? { src: face, face: true } : { src: drawing, face: false };
    }),
  );
  return out;
}
