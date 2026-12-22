import { db } from "../db";
import { screenUrl } from "../images/screen";

const TTL = 3600;

/** A cover picture for each book (or its first painted page while the cover is on its way). */
export async function bookThumbs(books: Array<{ id: string; coverImageKey: string | null }>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const missing = books.filter((b) => !b.coverImageKey).map((b) => b.id);
  const firstPages = missing.length
    ? await db.page.findMany({ where: { bookId: { in: missing }, kind: "story", imageKey: { not: null } }, orderBy: { index: "asc" }, select: { bookId: true, imageKey: true } })
    : [];
  await Promise.all(
    books.map(async (b) => {
      const key = b.coverImageKey ?? firstPages.find((p) => p.bookId === b.id)?.imageKey;
      if (key) out[b.id] = await screenUrl(key, TTL);
    }),
  );
  return out;
}

/** Each person's approved character picture, for round portraits. */
export async function portraits(profiles: Array<{ id: string; activeCharacterSheetId: string | null }>): Promise<Record<string, string>> {
  const ids = profiles.map((p) => p.activeCharacterSheetId).filter((x): x is string => !!x);
  if (!ids.length) return {};
  const sheets = await db.characterSheet.findMany({ where: { id: { in: ids }, selectedIndex: { not: null } }, select: { id: true, imageKeys: true, selectedIndex: true } });
  const out: Record<string, string> = {};
  await Promise.all(
    profiles.map(async (p) => {
      const s = sheets.find((x) => x.id === p.activeCharacterSheetId);
      const key = s ? (s.imageKeys as string[])[s.selectedIndex!] : null;
      if (key) out[p.id] = await screenUrl(key, TTL);
    }),
  );
  return out;
}
