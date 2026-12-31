import { sampleBook } from "@/lib/samples";
import { sampleStar } from "@/lib/samples/about";

export const dynamic = "force-dynamic";

/** A story's published sample book, for the reader that opens over the page where a book is started (components/SampleReader.tsx). Anyone may read it, as on /examples/<story>. */
export async function GET(_req: Request, { params }: { params: Promise<{ story: string }> }) {
  const { story } = await params;
  const book = await sampleBook(story);
  const headers = { "Cache-Control": "no-store" };
  return book ? Response.json({ book, madeUp: sampleStar(story).madeUp }, { headers }) : Response.json({ error: "not_found" }, { status: 404, headers });
}
