import type { MetadataRoute } from "next";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

/**
 * Points search engines to the sitemap. Gift links are left out on purpose: a crawler must be able to
 * read their "noindex" (next.config.ts), and naming private paths here would only advertise them.
 * Everything else private asks for sign-in.
 */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: "/api/" }, sitemap: new URL("/sitemap.xml", getConfig().APP_URL).href };
}
