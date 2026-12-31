import type { Metadata } from "next";
import { getConfig } from "../config";

/**
 * What a messaging app shows for a gift's link before it is opened: the wrapped parcel, with no name and no
 * book title, so the surprise keeps and nothing about the child is stored by the app that fetched it.
 * Search engines are asked to stay away (also by a header, next.config.ts).
 */
export function giftMetadata(title: string, description: string): Metadata {
  return {
    metadataBase: new URL(getConfig().APP_URL),
    title,
    description,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    openGraph: { title, description, siteName: "StoryStar", type: "website", images: [{ url: "/brand/gift-preview.jpg", width: 1200, height: 630, alt: "A wrapped present under a ceiling of stars" }] },
    twitter: { card: "summary_large_image", title, description, images: ["/brand/gift-preview.jpg"] },
  };
}
