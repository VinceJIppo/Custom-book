import type { NextRequest } from "next/server";
import { z } from "zod";
import { isAdminEmail } from "@/lib/admin";
import { getOptionalUser } from "@/lib/auth";
import { errorMessage, log } from "@/lib/log";
import { copyOwnVoice, deleteOwnVoice, type DeletedResult, type OwnVoiceResult } from "@/lib/samples/ownVoice";
import { RECORDING_RATE, TALK_SECONDS, VOICE_NAME_MOST } from "@/lib/samples/ownVoiceRules";
import { answerWithin, TAKING_LONGER } from "@/lib/visitorWait";

export const dynamic = "force-dynamic";

/** Two WAV files as text, for the same reason as photos (lib/images/photoText.ts). Room for the longest one and a second more. */
const Recording = z.string().regex(/^[A-Za-z0-9+/]+=*$/).max(Math.ceil(((TALK_SECONDS.most + 1) * RECORDING_RATE * 2 * 4) / 3));
const Recordings = z.object({ name: z.string().max(VOICE_NAME_MOST * 2), talk: Recording, consent: Recording });
const answer = (r: OwnVoiceResult | DeletedResult, status = 200) => Response.json(r, { status, headers: { "Cache-Control": "no-store" } });

/** The admin asking, or the answer for anyone else. Another site's page can't ask: see app/api/home-screen-app. */
async function adminOf(req: NextRequest) {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return answer({ ok: false, message: "Open this page on the site itself." }, 403);
  const user = await getOptionalUser().catch(() => null);
  return user && isAdminEmail(user.email) ? user : answer({ ok: false, message: "Sign in again, then come back to this page." }, 404);
}

/** Copies a voice recorded on /admin/voices, for the admin who asks (lib/samples/ownVoice.ts). */
export async function POST(req: NextRequest) {
  const user = await adminOf(req);
  if (user instanceof Response) return user;
  const sent = Recordings.safeParse(await req.json().catch(() => null));
  if (!sent.success) return answer({ ok: false, message: "The recordings didn't arrive whole. Reload the page and record both again." }, 400);
  const [talk, consent] = [sent.data.talk, sent.data.consent].map((r) => Buffer.from(r, "base64"));
  return answer(await answerWithin<OwnVoiceResult>("A copy of an admin's voice", () => copyOwnVoice(user.id, sent.data.name, talk, consent), { ok: false, message: TAKING_LONGER }));
}

/** Deletes the one named in `?voice=`. */
export async function DELETE(req: NextRequest) {
  const user = await adminOf(req);
  if (user instanceof Response) return user;
  const voice = req.nextUrl.searchParams.get("voice");
  if (!voice) return answer({ ok: false, message: "Reload the page and try again." }, 400);
  try {
    await deleteOwnVoice(user.id, voice);
    return answer({ ok: true });
  } catch (err) {
    log.warn("A copy of an admin's voice couldn't be deleted", { err: errorMessage(err) });
    return answer({ ok: false, message: `This voice couldn't be deleted. Try again in a minute. ${errorMessage(err).slice(0, 300)}` });
  }
}
