import type { NextRequest } from "next/server";
import { z } from "zod";
import { isAdminEmail } from "@/lib/admin";
import { getOptionalUser } from "@/lib/auth";
import { STORY_ID } from "@/lib/samples";
import { makeVoice, READING_VOICE_IDS, type VoiceResult } from "@/lib/samples/voices";
import { answerWithin, TAKING_LONGER } from "@/lib/visitorWait";

export const dynamic = "force-dynamic";

const Ask = z.object({ story: z.string().regex(STORY_ID), voice: z.enum(READING_VOICE_IDS) });
const answer = (r: VoiceResult, status = 200) => Response.json(r, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Makes one AI voice for /admin/voices, for admins only. The page asks for each voice on its own, at the
 * same time, so one slow voice never holds up the others or runs past the site's front door. Another
 * site's page can't ask: see app/api/home-screen-app.
 */
export async function POST(req: NextRequest) {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return answer({ ok: false, message: "Open this page on the site itself." }, 403);
  const user = await getOptionalUser().catch(() => null);
  if (!user || !isAdminEmail(user.email)) return answer({ ok: false, message: "Sign in again, then come back to this page." }, 404);
  const ask = Ask.safeParse(await req.json().catch(() => null));
  if (!ask.success) return answer({ ok: false, message: "Reload the page and try again." }, 400);
  return answer(await answerWithin<VoiceResult>("An AI voice sample", () => makeVoice(ask.data.story, ask.data.voice, user.id), { ok: false, message: TAKING_LONGER }));
}
