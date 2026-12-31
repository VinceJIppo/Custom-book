import { publishedRecording } from "@/lib/samples/reading";

export const dynamic = "force-dynamic";

/**
 * The recording of a page of a published sample book (lib/samples/reading.ts), for anyone. Its name comes
 * from its words, so it never changes and is kept by the browser for good. iPhones ask for a sound in
 * parts ("Range") and don't play one that is only ever sent whole.
 */
export async function GET(req: Request, { params }: { params: Promise<{ story: string; file: string }> }) {
  const { story, file } = await params;
  const sound = await publishedRecording(story, file);
  if (!sound) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const size = sound.data.length;
  const headers = { "Content-Type": sound.meta.contentType, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" };
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "") ?? [];
  if (!from && !to) return new Response(new Uint8Array(sound.data), { headers: { ...headers, "Content-Length": String(size) } });
  // "bytes=5-" is everything from there on, "bytes=-5" the last five.
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(sound.data.subarray(start, end + 1)), { status: 206, headers: { ...headers, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}` } });
}
