import { NextResponse } from "next/server";
import { getOptionalUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { errorMessage, log } from "@/lib/log";
import { WATCH_KINDS, watchStamp, type WatchKind } from "@/lib/watch/stamps";
import { isDatabaseBusy, tryLater } from "@/lib/watch/tryLater";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/**
 * What a page asks while its background work runs (components/AutoRefresh.tsx): ?what= one of
 * WATCH_KINDS and ?id= the thing watched. It answers { busy, stamp } in one or two small queries; the
 * page re-renders itself only when the stamp changes. A busy database answers 503 with Retry-After,
 * and the page keeps what it shows.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const what = params.get("what") ?? "";
  const id = (params.get("id") ?? "").slice(0, 1000);
  if (!(WATCH_KINDS as readonly string[]).includes(what)) return NextResponse.json({ error: "Unknown" }, { status: 400, headers: noStore });
  try {
    const user = await getOptionalUser();
    if (!user) return NextResponse.json({ error: "Signed out" }, { status: 401, headers: noStore });
    const answer = await watchStamp(user.id, { kind: what as WatchKind, id }, { admin: isAdminEmail(user.email) });
    if (!answer) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
    return NextResponse.json(answer, { headers: noStore });
  } catch (err) {
    if (isDatabaseBusy(err)) return tryLater();
    log.error("Couldn't tell a page whether its work changed", { what, err: errorMessage(err) });
    return NextResponse.json({ error: "Failed" }, { status: 500, headers: noStore });
  }
}
