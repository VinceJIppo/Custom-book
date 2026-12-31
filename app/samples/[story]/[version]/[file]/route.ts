import { newerPictureUrl, publishedPictureKey } from "@/lib/samples";
import { getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

/**
 * A picture of a published sample book (lib/samples), for anyone. Only files of the version that is public
 * now are ever found. Each is a small WebP and a version's address is never used again, so it is sent once
 * and kept by the browser (and anything in between) for good, instead of a link that changes on every visit.
 * A page opened just before the sample was published again is sent on to the new version's picture.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ story: string; version: string; file: string }> }) {
  const { story, version, file } = await params;
  const key = await publishedPictureKey(story, version, file);
  const picture = key && (await getStorage().get(key));
  if (!picture) {
    const newer = await newerPictureUrl(story, version, file);
    if (newer) return new Response(null, { status: 307, headers: { Location: newer, "Cache-Control": "no-store" } });
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return new Response(new Uint8Array(picture.data), {
    headers: { "Content-Type": "image/webp", "Content-Length": String(picture.data.length), "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
