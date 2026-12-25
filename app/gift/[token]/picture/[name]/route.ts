import { NextResponse } from "next/server";
import { GIFT_PICTURE_REUSE, giftPicture } from "@/lib/books/gift";
import { presentPicture } from "@/lib/books/pile";

/**
 * A picture of a digital gift (lib/books/gift.ts): while the link is on, passes the browser on to a
 * private link that works for a few minutes. Asked for again each time, so a gift opened hours after
 * its page was loaded still has its pictures, and one whose link was turned off has none.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string; name: string }> }) {
  const { token, name } = await params;
  // A picture of a link with several books starts with its present's number.
  const url = await (/^\d/.test(name) ? presentPicture : giftPicture)(token, name);
  if (!url) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(null, { status: 302, headers: { Location: url, "Cache-Control": `private, max-age=${GIFT_PICTURE_REUSE}` } });
}
