import { NextResponse, type NextRequest } from "next/server";
import { getOptionalUser } from "@/lib/auth";
import { rememberHomeScreenApp } from "@/lib/homeScreen/appMemory";
import { errorMessage, log } from "@/lib/log";

export const dynamic = "force-dynamic";

const answer = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * The installed home screen app says "this account opened me" (components/homeScreen/RememberInstalledApp.tsx),
 * so the account stops showing the "put StoryStar on your home screen" tips in the browser too, which
 * can't see the app (lib/homeScreen/tips.ts). The account keeps only the date of the first time.
 *
 * - Signed out: 401, nothing written.
 * - Another site's page can't send it: the session cookie is SameSite=Lax, so it arrives signed out,
 *   and a browser that says the request came from elsewhere (Sec-Fetch-Site) gets 403.
 * - Written once per account: later calls change nothing (204 either way), so it needs no counter.
 */
export async function POST(req: NextRequest) {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return answer(403);
  const user = await getOptionalUser().catch(() => null);
  if (!user) return answer(401);
  try {
    await rememberHomeScreenApp(user.id);
  } catch (err) {
    log.warn("Couldn't remember that the home screen app was opened", { err: errorMessage(err) });
    return answer(503);
  }
  return answer(204);
}
