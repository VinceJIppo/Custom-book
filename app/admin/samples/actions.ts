"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminEmail } from "@/lib/admin";
import { getCurrentUser } from "@/lib/auth";
import { requestNewArt, requestNewCover, updatePageText } from "@/lib/books/pages";
import { makeSample, startSampleOver, trySampleAgain, type SampleResult } from "@/lib/samples/make";
import { publishSample, takeSampleDown } from "@/lib/samples/publish";
import { sampleState } from "@/lib/samples/state";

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
  revalidatePath(`/admin/samples/${story}`);
  return { ok: true, message: said };
}

/**
 * The finished sample of a story, to change. Everything the form says is looked up from here: the book is the
 * story's own sample, never one named by the form, so nobody's book but a sample can be reached.
 */
async function finishedSample(story: string) {
  const { at, book } = await sampleState(story);
  return at === "finished" ? book : null;
}
const NOT_FINISHED = { ok: false as const, message: "This sample isn't finished, so it can't be changed yet." };

async function samplePage(story: string, fd: FormData, run: (userId: string, pageId: string) => Promise<SampleResult>): Promise<SampleResult> {
  const book = await finishedSample(story);
  if (!book) return NOT_FINISHED;
  const page = book.pages.find((p) => p.id === fd.get("page") && p.kind === "story");
  return page ? run(book.userId, page.id) : { ok: false, message: "That page isn't in this sample. Refresh and try again." };
}

const text = (fd: FormData, name: string) => String(fd.get(name) ?? "");

export const makeSampleAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", makeSample);
export const trySampleAgainAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", trySampleAgain);
export const startSampleOverAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", startSampleOver);
export const publishSampleAction: SampleAction = async (_prev, fd) => forAdmin(fd, "Published.", publishSample);
export const takeSampleDownAction: SampleAction = async (_prev, fd) => forAdmin(fd, "It is off the site.", takeSampleDown);

export const saveSampleWordsAction: SampleAction = async (_prev, fd) => forAdmin(fd, "Saved.", (story) => samplePage(story, fd, (userId, pageId) => updatePageText(userId, pageId, text(fd, "words"))));
export const redrawSamplePageAction: SampleAction = async (_prev, fd) => forAdmin(fd, "", (story) => samplePage(story, fd, (userId, pageId) => requestNewArt(userId, pageId, "redraw", text(fd, "note"))));
export const redrawSampleCoverAction: SampleAction = async (_prev, fd) =>
  forAdmin(fd, "", async (story) => {
    const book = await finishedSample(story);
    return book ? requestNewCover(book.userId, book.id, text(fd, "note")) : NOT_FINISHED;
  });
