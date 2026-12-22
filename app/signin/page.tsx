import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authMode, getOptionalUser, SIGNIN_EMAIL_COOKIE, whereAfterSignIn } from "@/lib/auth";
import { normalizeEmail, signInCodesOn } from "@/lib/auth/magicLink";
import { safeNextPath } from "@/lib/auth/next";
import { SignInForm } from "@/components/SignInForm";
import { turnstileEnabled } from "@/lib/security/turnstile";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

/**
 * ?next= is the page that sent the visitor here (lib/auth/next.ts). It stays in this page's address,
 * so a reload keeps it, and goes in a hidden field of the email form and the code form; anything
 * that isn't a safe path on this site is dropped. Someone already signed in goes straight there.
 */
export default async function SignIn({ searchParams }: { searchParams: Promise<{ error?: string; signedOut?: string; next?: string | string[] }> }) {
  if (authMode() === "single") redirect("/");
  const sp = await searchParams;
  const user = await getOptionalUser();
  if (user) redirect(whereAfterSignIn(user, sp.next));
  const next = safeNextPath(sp.next) ?? undefined;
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
        <SignInForm turnstileSiteKey={turnstileEnabled() ? getConfig().TURNSTILE_SITE_KEY : undefined} pendingEmail={pendingEmail} codes={signInCodesOn()} next={next !== "/" ? next : undefined} />
      </div>
    </div>
  );
}
