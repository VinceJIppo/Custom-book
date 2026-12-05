import { Prisma } from "@prisma/client";
import { db } from "./db";
import { ThemeConfigSchema, type ThemeConfig } from "./schemas/theme";
import { BUILT_IN_THEME_FILES } from "../themes";

/** Validates every built-in theme. Throws with the file name on a bad file. */
export function loadBuiltInThemeFiles(files: Record<string, unknown> = BUILT_IN_THEME_FILES): ThemeConfig[] {
  return Object.keys(files)
    .sort()
    .map((f) => {
      const parsed = ThemeConfigSchema.safeParse(files[f]);
      if (!parsed.success) throw new Error(`Invalid theme file ${f}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      if (parsed.data.licensed) throw new Error(`Built-in theme ${f} must not be licensed`);
      if (`${parsed.data.id}.json` !== f) throw new Error(`Theme file ${f} must be named after its id (${parsed.data.id}.json)`);
      return parsed.data;
    });
}

let synced = false;

/** The database id of a built-in theme created by syncBuiltInThemes (older rows keep their random ids). */
export const builtInThemeId = (slug: string) => `builtin-${slug}`;

/**
 * Upsert built-in themes into the DB so books can reference them. Cheap and idempotent, and safe when
 * two processes sync at once (the website and the worker both start together): a new built-in theme is
 * created under a fixed id, so the second process's create fails on that id and it updates instead of
 * adding a second copy. Every built-in row with the slug gets the current config.
 */
export async function syncBuiltInThemes(force = false) {
  if (synced && !force) return;
  for (const t of loadBuiltInThemeFiles()) {
    const data = { name: t.name, config: t as unknown as Prisma.InputJsonValue, licensed: false };
    const updated = await db.theme.updateMany({ where: { slug: t.id, isBuiltIn: true }, data });
    if (updated.count) continue;
    try {
      await db.theme.create({ data: { ...data, id: builtInThemeId(t.id), slug: t.id, isBuiltIn: true } });
    } catch (err) {
      // Another process created it a moment ago: keep its row, with this config.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      await db.theme.updateMany({ where: { slug: t.id, isBuiltIn: true }, data });
    }
  }
  synced = true;
}

export interface ThemeListing {
  id: string;
  slug: string;
  isBuiltIn: boolean;
  config: ThemeConfig;
}

/**
 * Themes a user may pick: built-ins, their own custom themes, and licensed
 * themes only when they have a current License record.
 */
export async function listThemesForUser(userId: string, opts: { allCopies?: boolean } = {}): Promise<ThemeListing[]> {
  await syncBuiltInThemes();
  const now = new Date();
  const rows = await db.theme.findMany({
    where: { OR: [{ isBuiltIn: true }, { ownerId: userId }] },
    include: { license: true },
    orderBy: [{ isBuiltIn: "desc" }, { createdAt: "asc" }],
  });
  // A database that already holds two copies of a built-in theme (from before syncs were safe to run
  // at once) lists it once: the oldest copy. getThemeForUser still finds a book's copy by its id.
  const seen = new Set<string>();
  return rows
    .filter((r) => !r.licensed || (r.license && (!r.license.expiresAt || r.license.expiresAt > now)))
    .filter((r) => opts.allCopies || !r.isBuiltIn || (!seen.has(r.slug) && !!seen.add(r.slug)))
    .flatMap((r) => {
      const parsed = ThemeConfigSchema.safeParse(r.config);
      return parsed.success ? [{ id: r.id, slug: r.slug, isBuiltIn: r.isBuiltIn, config: parsed.data }] : [];
    });
}

export async function getThemeForUser(themeId: string, userId: string) {
  const all = await listThemesForUser(userId, { allCopies: true });
  return all.find((t) => t.id === themeId) ?? null;
}
