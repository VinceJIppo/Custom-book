import type { MetadataRoute } from "next";
import { getConfig } from "@/lib/config";
import { PUBLIC_PAGES } from "@/lib/shareMeta";

/** Read when asked for, so it has the address the site runs at, not the one it was built with. */
export const dynamic = "force-dynamic";

/** The public pages, for search engines. */
export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PAGES.map((path) => ({ url: new URL(path, getConfig().APP_URL).href }));
}
