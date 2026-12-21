import type { MetadataRoute } from "next";

/**
 * What a phone uses when someone adds StoryStar to their home screen or installs it (Android reads
 * this; iPhone reads its display too, and uses app/apple-icon.png and the appleWebApp title in
 * app/layout.tsx). The icons are the header logo on delft, made by scripts/make-app-icons.mjs.
 *
 * display "standalone": StoryStar opens from its icon as an installed app in its own window, with no
 * address bar or browser buttons, so every page has its own way back (components/BackLink.tsx).
 * - Android: Chrome installs it as a real app (in the app drawer), which shares Chrome's sign-in. The
 *   "Install StoryStar" button (components/homeScreen/InstallButton.tsx) opens Chrome's install sheet.
 * - iPhone and iPad: the Home Screen app keeps its own sign-in, apart from Safari, and links in our
 *   emails open in Safari. The 6-digit code in the sign-in email (lib/auth/magicLink.ts) signs the
 *   app in, and sign-in comes back to the page the parent was going to (lib/auth/next.ts).
 * - Links outside the site (Stripe's checkout, Lulu and carrier tracking, other sites) open in a
 *   browser sheet over the app, which isn't signed in to StoryStar.
 *
 * id and scope "/": the app's identity and the pages it covers. Keep id the same for good: a phone
 * treats a new id as a different app, and navigator.install() needs it.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "StoryStar",
    short_name: "StoryStar",
    description: "Personalized picture books where your child is the hero.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#2e4c9e",
    theme_color: "#2e4c9e",
    icons: [
      { src: "/brand/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
