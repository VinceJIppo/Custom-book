/**
 * How fast the Read button reads every book, which an admin chooses on /admin/voices. It changes how
 * recordings are played, never the recordings, so a new speed costs nothing and holds for all of them at once.
 */
import { db } from "../db";
import { errorMessage, log } from "../log";
import { SPEEDS } from "./speeds";

const KEY = "reading-speed";

/** As recorded until an admin chooses, and when it can't be looked up: a book always opens. */
export async function readingSpeed(): Promise<number> {
  try {
    const row = await db.siteState.findUnique({ where: { key: KEY }, select: { value: true } });
    return SPEEDS.find((s) => String(s) === row?.value) ?? 1;
  } catch (err) {
    log.warn("Couldn't look up the reading speed", { err: errorMessage(err) });
    return 1;
  }
}

/** False for a speed that isn't one of the choices. */
export async function saveReadingSpeed(speed: number): Promise<boolean> {
  if (!SPEEDS.includes(speed)) return false;
  const value = String(speed);
  await db.siteState.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return true;
}
