import Link from "next/link";
import { headers } from "next/headers";
import { authMode, getOptionalUser } from "@/lib/auth";
import { signInPathFor } from "@/lib/auth/next";
import { deviceFrom, HOME_SCREEN_PATH, type HomeScreenDevice } from "@/lib/homeScreen/device";
import { homeScreenUrl } from "@/lib/homeScreen/address";
import { qrCode } from "@/lib/homeScreen/qr";
import { OpenForThisDevice } from "@/components/homeScreen/OpenForThisDevice";
import { InstallButton } from "@/components/homeScreen/InstallButton";
import { MenuDotsIcon, MoreIcon, ShareIcon } from "@/components/homeScreen/icons";

// The QR code is of this site's own address (APP_URL), read from the settings when the page is shown.
export const dynamic = "force-dynamic";
export const metadata = {
  title: "StoryStar on your home screen",
  description: "How to put StoryStar on your phone's home screen, with the steps for iPhone and iPad, Android and a computer.",
};

/** A button or menu item's name as the phone shows it, so a parent can spot it. */
const B = ({ children }: { children: React.ReactNode }) => <strong className="font-semibold">{children}</strong>;
const HINT = "body-s mt-1 block text-ink-muted";
const STEPS = "list-decimal space-y-3 pl-6 marker:font-semibold marker:text-delft";

function Section({ device, open, title, children }: { device: HomeScreenDevice; open: boolean; title: string; children: React.ReactNode }) {
  return (
    <details id={device} data-device={device} open={open} className="ss-card scroll-mt-6" data-testid={`steps-${device}`}>
      <summary className="ss-summary">
        <h2 className="title m-0">{title}</h2>
      </summary>
      <div className="mt-4 space-y-4">{children}</div>
    </details>
  );
}

/**
 * How to put StoryStar on a phone's home screen, for everyone (signed out too): the steps for an
 * iPhone or iPad, an Android phone and a computer, each folded, with the visitor's own open. The
 * server opens it when the browser's name is clear; OpenForThisDevice settles a Mac or an iPad
 * after load. A website can't add itself to an iPhone, so the steps are the help we can give.
 * On a computer, a QR code (made on our own server) opens this page on the phone.
 */
export default async function HomeScreenPage() {
  const [user, h] = await Promise.all([getOptionalUser(), headers()]);
  const device = deviceFrom(h.get("user-agent") ?? "", null);
  const signIn = authMode() === "email";
  const address = homeScreenUrl();
  const qr = qrCode(address);
  const shown = address.replace(/^https?:\/\//, "");

  return (
    <article className="mx-auto max-w-3xl space-y-8 text-[17px] leading-[26px]" data-testid="home-screen-page">
      <header className="space-y-3">
        <p className="eyebrow">Help</p>
        <h1 className="display-l break-words">StoryStar on your home screen</h1>
        <p className="text-ink-muted">Add StoryStar to your phone&apos;s home screen and your books are one tap away, next to your other apps. Open the steps for your device below.</p>
      </header>

      <OpenForThisDevice>
        <Section device="iphone" open={device === "iphone"} title="On an iPhone or iPad">
          {signIn && !user && (
            <p className="ss-note">
              Before you start:{" "}
              {/* Signing in comes back to these steps (lib/auth/next.ts). */}
              <Link href={signInPathFor(HOME_SCREEN_PATH)} className="ss-link">
                Sign in
              </Link>{" "}
              first so StoryStar opens already signed in.
            </p>
          )}
          <h3 className="text-[19px] leading-[26px]">Add StoryStar to your Home Screen</h3>
          <ol className={STEPS}>
            <li>
              Tap <MoreIcon /> next to the web address, then tap <B>Share</B>.
              <span className={HINT}>
                Don&apos;t see <MoreIcon />? Tap the <B>Share</B> button <ShareIcon />, the square with an arrow.
              </span>
            </li>
            <li>
              Scroll down and tap <B>Add to Home Screen</B>.<span className={HINT}>Not in the list? Tap <B>Edit Actions</B> at the bottom and add it.</span>
            </li>
            <li>
              If you see <B>Open as Web App</B>, leave it on.
            </li>
            <li>
              Tap <B>Add</B>, then open StoryStar from its new icon.
            </li>
          </ol>
          {signIn && <p>Signed out in the app? Ask for a sign-in email and type the 6-digit code.</p>}
          <p>
            Using Chrome on iPhone? Tap <B>Share</B> at the right of the address bar, then <B>Add to Home Screen</B>.
          </p>
          <p className="body-s text-ink-muted">Don&apos;t see Add to Home Screen? Open this page in Safari.</p>
        </Section>

        <Section device="android" open={device === "android"} title="On an Android phone">
          <ol className={STEPS}>
            <li>
              Open StoryStar in Chrome and tap Chrome&apos;s menu <MenuDotsIcon />, the three dots next to the web address.
            </li>
            <li>
              Tap <B>Add to home screen</B> or <B>Install app</B>.<span className={HINT}>The words differ between Chrome versions, so look for either one.</span>
            </li>
            <li>
              Tap <B>Add</B> or <B>Install</B>, then open StoryStar from its new icon.
            </li>
          </ol>
          {/* Chrome's own install sheet, on Android only and only while Chrome can install StoryStar; the steps above stay for everyone else. */}
          <InstallButton variant="secondary" lead={<span>Or let Chrome add it for you in one tap:</span>} />
          <p className="body-s text-ink-muted">Don&apos;t see Add to home screen? Open this page in Chrome.</p>
        </Section>

        <Section device="computer" open={device === "computer"} title="On a computer">
          <p>StoryStar works in the web browser on your computer. To put it on your phone, open this page on the phone.</p>
          <figure className="m-0 flex flex-col items-center gap-3 text-center sm:flex-row sm:items-center sm:gap-6 sm:text-left">
            {/* Dark modules on a light tile in both themes: the Daytime tokens apply inside it, so a camera always reads it. */}
            <div data-theme="daytime" className="shrink-0 rounded-md border border-line bg-paper-raised p-2 text-ink" data-testid="home-screen-qr-tile">
              <svg role="img" aria-label={`QR code for ${shown}`} viewBox={`0 0 ${qr.size} ${qr.size}`} width="184" height="184" shapeRendering="crispEdges" className="block" data-testid="home-screen-qr">
                <path fill="currentColor" d={qr.path} />
              </svg>
            </div>
            <figcaption className="space-y-2">
              <span className="block font-semibold">Point your phone&apos;s camera at the code to open StoryStar there</span>
              <span className="body-s block text-ink-muted">
                Or type this address on your phone: <span className="break-all font-semibold text-ink">{shown}</span>
              </span>
            </figcaption>
          </figure>
        </Section>
      </OpenForThisDevice>
    </article>
  );
}
