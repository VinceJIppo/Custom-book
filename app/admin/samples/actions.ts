"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminEmail } from "@/lib/admin";
import { getCurrentUser } from "@/lib/auth";
import { makeAllSamples, makeSample, startSampleOver, trySampleAgain, type SampleResult } from "@/lib/samples/make";
import { publishSample, takeSampleDown } from "@/lib/samples/publish";
import { readSamples } from "@/lib/samples/reading";

export type SampleFormState = { ok: boolean; message: string } | null;
export type SampleAction = (prev: SampleFormState, fd: FormData) => Promise<SampleFormState>;

/** Runs one step on the story named in the form, for admins only. */
async function forAdmin(fd: FormData, said: string, run: (story: string) => Promise<SampleResult>): Promise<SampleFormState> {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  const story = String(fd.get("story") ?? "");
  const r = await run(story);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/admin/samples");
  if (story) revalidatePath(`/admin/samples/${story}`);
  return { ok: true, message: said };
}

export const makeSampleAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", makeSample);
export const makeAllSamplesAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", () => makeAllSamples(fd.get("pictureSpeed") === "overnight" ? "overnight" : "now"));
export const trySampleAgainAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", trySampleAgain);
export const startSampleOverAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", startSampleOver);
export const publishSampleAction: SampleAction = async (_prev, fd) => forAdmin(fd, "Published.", publishSample);
/** One story's recordings, or everyone's when the form names none. */
export const readSamplesAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", (story) => readSamples(story || undefined));
export const takeSampleDownAction: SampleAction = async (_prev, fd) => forAdmin(fd, "It is off the site.", takeSampleDown);
