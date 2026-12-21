import type { MetadataRoute } from "next";

/**
 * What a phone uses when someone adds StoryStar to their home screen (Android reads this; iPhone
 * uses app/apple-icon.png and the appleWebApp title in app/layout.tsx). The icons are the header
 * logo on delft, made by scripts/make-app-icons.mjs.
 *
 * display "browser": the home screen icon opens the site in the phone's browser, not as a separate
 * full-screen app. A separate app keeps its own sign-in, but the sign-in link from the email opens
 * in the browser, so the parent would land in the app signed out. Since iOS 26 an iPhone opens
 * every site on the Home Screen as its own web app anyway; the 6-digit code in the same email
 * (lib/auth/magicLink.ts) signs that app in.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "StoryStar",
    short_name: "StoryStar",
    description: "Personalized picture books where your child is the hero.",
    start_url: "/",
    display: "browser",
    background_color: "#2e4c9e",
    theme_color: "#2e4c9e",
    icons: [
      { src: "/brand/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
