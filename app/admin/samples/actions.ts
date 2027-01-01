"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminEmail } from "@/lib/admin";
import { getCurrentUser } from "@/lib/auth";
import { makeAllSamples, makeSample, startSampleOver, trySampleAgain, type SampleResult } from "@/lib/samples/make";
import { publishSample, takeSampleDown } from "@/lib/samples/publish";
import { readSamples } from "@/lib/samples/reading";

/** `ask`: nothing is done yet. The form sends it back with the next press, which then does it. */
export type SampleFormState = { ok: boolean; message: string; ask?: string } | null;
export type SampleAction = (prev: SampleFormState, fd: FormData) => Promise<SampleFormState>;

/** Runs one step on the story named in the form, for admins only. */
async function forAdmin(fd: FormData, said: string, run: (story: string) => Promise<SampleResult & { ask?: string }>): Promise<SampleFormState> {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  const story = String(fd.get("story") ?? "");
  const r = await run(story);
  if (!r.ok) return { ok: false, message: r.message, ...(r.ask ? { ask: r.ask } : {}) };
  revalidatePath("/admin/samples");
  if (story) revalidatePath(`/admin/samples/${story}`);
  return { ok: true, message: said };
}

export const makeSampleAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", makeSample);
export const makeAllSamplesAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", () => makeAllSamples(fd.get("pictureSpeed") === "overnight" ? "overnight" : "now"));
export const trySampleAgainAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", trySampleAgain);
export const startSampleOverAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", startSampleOver);
export const publishSampleAction: SampleAction = async (_prev, fd) => forAdmin(fd, "Published.", (story) => publishSample(story, String(fd.get("seen") ?? "")));
/** One story's recordings, or everyone's when the form names none. */
export const readSamplesAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", (story) => readSamples(story || undefined));
export const takeSampleDownAction: SampleAction = async (_prev, fd) => forAdmin(fd, "It is off the site.", takeSampleDown);
