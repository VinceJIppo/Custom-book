import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authMode, getOptionalUser, SIGNIN_EMAIL_COOKIE } from "@/lib/auth";
import { normalizeEmail, signInCodesOn } from "@/lib/auth/magicLink";
import { SignInForm } from "@/components/SignInForm";
import { turnstileEnabled } from "@/lib/security/turnstile";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function SignIn({ searchParams }: { searchParams: Promise<{ error?: string; signedOut?: string }> }) {
  if (authMode() === "single") redirect("/");
  if (await getOptionalUser()) redirect("/");
  const sp = await searchParams;
  // An email asked for in this browser in the last few minutes: open on its code box.
  const pendingEmail = normalizeEmail((await cookies()).get(SIGNIN_EMAIL_COOKIE)?.value) ?? undefined;
  return (
    <div className="mx-auto w-full max-w-md">
      <div className="ss-card ss-card--piped space-y-5 p-6 sm:p-8">
        <div className="text-center">
          {/* Delft wordmark by day; the light (on-ceiling) one at bedtime, where delft would vanish on the night card. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/logos/storystar-wordmark.svg" alt="storystar" width={150} height={40} className="mx-auto h-10 w-auto [[data-theme=bedtime]_&]:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/logos/storystar-wordmark-cream.svg" alt="storystar" width={150} height={40} className="mx-auto hidden h-10 w-auto [[data-theme=bedtime]_&]:block" />
          <p className="eyebrow mt-6">Welcome</p>
          <h1 className="heading mt-2">Sign in to StoryStar</h1>
        </div>
        {sp.signedOut && (
          <p className="ss-note" role="status">
            You&apos;re signed out.
          </p>
        )}
        {sp.error && (
          <p className="ss-note ss-note--warn" role="alert">
            {sp.error}
          </p>
        )}
        <SignInForm turnstileSiteKey={turnstileEnabled() ? getConfig().TURNSTILE_SITE_KEY : undefined} pendingEmail={pendingEmail} codes={signInCodesOn()} />
      </div>
    </div>
  );
}
