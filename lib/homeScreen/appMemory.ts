import { db } from "@/lib/db";

/**
 * Remembers the first time this account opened StoryStar as the installed home screen app
 * (User.homeScreenAppAt), and never writes again: true only for the call that wrote it. A deleted
 * account is left alone.
 */
export async function rememberHomeScreenApp(userId: string, at = new Date()): Promise<boolean> {
  const written = await db.user.updateMany({ where: { id: userId, homeScreenAppAt: null, deletedAt: null }, data: { homeScreenAppAt: at } });
  return written.count === 1;
}
