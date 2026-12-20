import { db } from "../db";
import { validTimeZone } from "./format";

/**
 * The time zone each of these addresses' accounts last browsed in (User.timeZone, kept by
 * lib/time's rememberTimeZone), by lowercased address. An address with no account, or whose
 * account hasn't been seen with a zone yet, isn't in the map: its email says UTC.
 */
export async function accountTimeZones(emails: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(emails.flatMap((e) => [e, e.toLowerCase()]))];
  if (!wanted.length) return new Map();
  const rows = await db.user.findMany({ where: { email: { in: wanted }, deletedAt: null, timeZone: { not: null } }, select: { email: true, timeZone: true } });
  const out = new Map<string, string>();
  for (const r of rows) {
    const zone = validTimeZone(r.timeZone);
    if (zone) out.set(r.email.toLowerCase(), zone);
  }
  return out;
}
