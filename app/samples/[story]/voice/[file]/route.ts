import { publishedRecording } from "@/lib/samples/reading";

export const dynamic = "force-dynamic";

/**
 * The recording of a page of a published sample book (lib/samples/reading.ts), for anyone. The player is sent
 * on to the file in storage: iPhones only play a sound they can ask for in parts, which storage answers
 * and this server doesn't (Next.js leaves out the length they need).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ story: string; file: string }> }) {
  const { story, file } = await params;
  const url = await publishedRecording(story, file);
  const headers = { "Cache-Control": "no-store" };
  return url ? new Response(null, { status: 307, headers: { ...headers, Location: url } }) : new Response("Not found", { status: 404, headers });
}
