import type { Metadata, Viewport } from "next";
import "@fontsource/andika/400.css";
import "@fontsource/andika/400-italic.css";
import "@fontsource/andika/700.css";
import "@fontsource/fredoka/500.css";
import "@fontsource/fredoka/600.css";
import "@fontsource/fraunces/400.css";
import "@fontsource/fraunces/500.css";
import "@fontsource/fraunces/600.css";
import "@fontsource/eb-garamond/400.css";
import "@fontsource/eb-garamond/400-italic.css";
import "@fontsource/cormorant-garamond/500.css";
import "@fontsource/cormorant-garamond/500-italic.css";
import "@fontsource/eb-garamond/500.css";
import "./globals.css";
import { StarSymbol } from "@/components/brand/Star";
import { SiteHeader } from "@/components/brand/SiteHeader";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { STYLE_GUARD_SCRIPT, THEME_SCRIPT } from "@/components/brand/theme";
import { CODE_GUARD_SCRIPT } from "@/components/brand/codeGuard";
import { INSTALLED_APP_SCRIPT } from "@/components/brand/installedApp";
import { TIME_ZONE_SCRIPT } from "@/lib/time/format";
import { saveTimeZone, timeZoneToSave } from "@/lib/time";
import { afterAnswer } from "@/lib/afterAnswer";
import { CodeReady } from "@/components/brand/CodeReady";
import { KeepPinned } from "@/components/brand/KeepPinned";
import { FeedbackButton } from "@/components/feedback/FeedbackButton";
import { STEP_BACK_SCRIPT } from "@/components/feedback/stepBack";
import { RememberInstalledApp } from "@/components/homeScreen/RememberInstalledApp";
import { KeepInstalledMark } from "@/components/homeScreen/KeepInstalledMark";
import { unstable_rethrow } from "next/navigation";
import { authMode, getOptionalUser } from "@/lib/auth";
import { errorMessage, log } from "@/lib/log";
import { isAdminEmail } from "@/lib/admin";
import { ADMIN_HOME, ADMIN_MENU_LINKS } from "@/lib/adminPages";
import { cartCount } from "@/lib/orders/cart";
import { signOutAction } from "./signin/actions";

export const metadata: Metadata = {
  title: "StoryStar",
  description: "Personalized picture books where your child is the hero.",
  // Added to an iPhone home screen: named StoryStar (not the page's title) with the header logo
  // (app/apple-icon.png), opening as an installed app (the manifest's display "standalone", app/manifest.ts).
  // It keeps its own sign-in, apart from Safari, so the email's 6-digit code signs it in.
  // Next 16 writes <meta name="mobile-web-app-capable" content="yes">, apple-mobile-web-app-title and
  // apple-mobile-web-app-status-bar-style; iPhone takes the app's display from the manifest.
  // "black": a solid black status bar with white text above the page. It reads in both themes and sits
  // above the header's dark ceiling in each (delft in Daytime, the deep wash in Bedtime). The page never
  // goes under it, as it would with "black-translucent", whose white text would sit on a light page.
  appleWebApp: { title: "StoryStar", capable: true, statusBarStyle: "black" },
  // iPhone turns words that look like a phone number, a date or an address into links while the page
  // loads. That changes the page before React starts, which then draws the whole page again, and an order
  // number or an error's reference isn't a phone number. A real phone or email link is written as one.
  formatDetection: { telephone: false, date: false, address: false, email: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

/**
 * The signed-in account for the header, or null. A failed lookup (a database hiccup) shows the header
 * signed out for this request instead of failing the whole page into the bare error document: the
 * page itself still asks for its account (requireUser and friends share this request's answer), so
 * a page that needs one shows the site's own error page (app/error.tsx) inside this layout.
 * Next.js's own signals (a redirect, or "this page is dynamic" while building) pass through.
 */
async function headerUser() {
  try {
    return await getOptionalUser();
  } catch (err) {
    unstable_rethrow(err);
    log.error("Couldn't look up the session for the header, so it shows signed out", { err: errorMessage(err) });
    return null;
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await headerUser();
  // The header's lookups all at once: the books waiting in the cart (the header links to it while there
  // are some), and whether the account's time zone needs saving.
  const [inCart, zone] = user
    ? await Promise.all([
        cartCount(user.id).catch(() => 0),
        timeZoneToSave(user).catch((err) => {
          log.warn("Couldn't read the account's time zone", { err: errorMessage(err) });
          return undefined;
        }),
      ])
    : [0, undefined];
  // An admin's account keeps the browser's time zone for the admin emails that show a clock time
  // (written only when it changed). A customer's account never keeps one (lib/time). The write
  // waits until the page has gone out, so no page waits for it.
  if (user && zone !== undefined) afterAnswer(() => saveTimeZone(user, zone).catch((err) => log.warn("Couldn't save the account's time zone", { err: errorMessage(err) })));
  const signIn = authMode() === "email";
  // Admins get one Admin link (the hub at /admin) and, in the menu, an Admin group with every admin page.
  const admin = !!user && isAdminEmail(user.email);
  return (
    // data-theme is set before first paint by the script below (Daytime is the CSS default without it).
    // It is left out of the markup so React never writes it back; the header restores it if React redraws <html>.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* data-app="installed" when this is the home screen app, so the home screen tips (ss-home-tip) stay hidden there. It also keeps
            Chrome's install signal for the "Install StoryStar" button (components/homeScreen/InstallButton.tsx). */}
        <script dangerouslySetInnerHTML={{ __html: INSTALLED_APP_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: STYLE_GUARD_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: CODE_GUARD_SCRIPT }} />
        {/* The browser's time zone, for the server to show times in it (lib/time). */}
        <script dangerouslySetInnerHTML={{ __html: TIME_ZONE_SCRIPT }} />
        {/* Hears of a step back before the page's router, for the testers' feedback window. */}
        <script dangerouslySetInnerHTML={{ __html: STEP_BACK_SCRIPT }} />
      </head>
      <body className="flex min-h-screen flex-col bg-paper font-sans text-ink antialiased">
        <StarSymbol />
        <SiteHeader
          links={
            user
              ? [
                  { href: "/", label: "My books and characters" },
                  { href: "/people/new", label: "Add family members" },
                  { href: "/orders", label: "Orders" },
                  ...(inCart > 0 ? [{ href: "/cart", label: `Cart (${inCart})` }] : []),
                  ...(admin ? [{ ...ADMIN_HOME, inlineOnly: true }] : []),
                  { href: "/account", label: "Account" },
                ]
              : [
                  { href: "/#how", label: "How it works" },
                  { href: "/#stories", label: "Stories" },
                  { href: "/examples", label: "Peek inside" },
                ]
          }
          adminLinks={admin ? ADMIN_MENU_LINKS : undefined}
          signOut={user && signIn ? signOutAction : undefined}
          signInHref={!user && signIn ? "/signin" : undefined}
          email={user?.email}
          showCta={!user}
          // The Cart link makes the nav longer, and an admin's longer still: an admin's folds into the menu
          // button below desktop width (where the menu's Admin group is), and with the Cart up to a wider screen.
          longNav={admin && inCart > 0 ? "longer" : admin || inCart > 0}
        />
        <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 sm:px-10 sm:py-12">{children}</main>
        <SiteFooter signedIn={!!user} />
        {/* Only for people testing the site (lib/feedback). */}
        {user?.testerAt && <FeedbackButton />}
        <CodeReady />
        <KeepPinned />
        {/* Puts data-app="installed" back if React redraws <html>, so the tips stay hidden inside the app (components/brand/installedApp.ts). */}
        <KeepInstalledMark />
        {/* Inside the installed app, tells our server once that this account opened it, so the tips stop in the browser too (lib/homeScreen/tips.ts). */}
        {user && !user.homeScreenAppAt && <RememberInstalledApp />}
        {/* Shown only when the page's code never started (components/brand/codeGuard.ts), so its buttons would stay greyed out. */}
        <div className="ss-code-note ss-pinned ss-note ss-note--warn fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md items-center justify-between gap-3 shadow-lift" role="alert" data-testid="code-note">
          <span>This page didn&apos;t finish loading.</span>
          <button type="button" id="ss-code-reload" className="ss-link min-h-11 shrink-0">
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
