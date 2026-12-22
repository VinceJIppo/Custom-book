"use client";

import { useActionState, useState, type ClipboardEvent, type FormEvent } from "react";
import { requestLinkAction, verifyCodeAction, type CodeState, type SignInState } from "@/app/signin/actions";
import { EmailText } from "@/components/EmailText";
import { TurnstileWidget } from "@/components/TurnstileWidget";

/**
 * The sign-in (and sign-up) form, then the "Check your email" screen with the code box.
 * `turnstileSiteKey`: Cloudflare's bot check, when it's set up. `pendingEmail`: the address this
 * browser last asked for an email for, while its code still works (app/signin reads it from a
 * cookie), so the code box is back after a reload. `codes`: false while sign-in codes are off
 * (lib/auth/magicLink.ts signInCodesOn), so the screen offers only the link. `next`: the page that
 * sent the visitor to sign in (already checked by lib/auth/next.ts), in a hidden field of both
 * forms, so the emailed link and the code both land there.
 */
export function SignInForm({ turnstileSiteKey, pendingEmail, codes = true, next }: { turnstileSiteKey?: string; pendingEmail?: string; codes?: boolean; next?: string }) {
  const [state, action, pending] = useActionState<SignInState | null, FormData>(requestLinkAction, null);
  // "Ask for a new one" goes back to the email form until the next email goes out (a new state).
  const [askedAgainAt, setAskedAgainAt] = useState<SignInState | null | undefined>(undefined);
  const sentTo = state?.sent ? state.email : state === null ? pendingEmail : undefined;
  if (sentTo && askedAgainAt !== state) {
    return <CodeScreen email={sentTo} codes={codes} next={next} devLink={state?.devLink} devCode={state?.devCode} onAskAgain={() => setAskedAgainAt(state)} />;
  }
  return (
    <form action={action} className="space-y-4">
      {next && <input type="hidden" name="next" value={next} />}
      <label className="block">
        <span className="text-sm font-semibold">Your email</span>
        <input name="email" type="email" required autoComplete="email" defaultValue={state?.email ?? pendingEmail} className="ss-input mt-1" placeholder="you@example.com" />
      </label>
      {/* A field people never see; bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {turnstileSiteKey && <TurnstileWidget siteKey={turnstileSiteKey} resetKey={state} />}
      {state?.message && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <button disabled={pending} className="ss-btn ss-btn--primary ss-btn--block" data-testid="send-link">
        {pending ? "Sending..." : "Email me a sign-in link"}
      </button>
      <p className="text-center text-sm text-ink-muted">No password needed. New here? The same email creates your account.</p>
    </form>
  );
}

const CODE_LENGTH = 6;

/** Keeps only digits as they're typed, so spaces or a dash never use up the 6 places. */
function digitsOnly(e: FormEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  const clean = el.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
  if (clean !== el.value) el.value = clean;
}

/** A pasted "123 456" or "123-456" goes in whole (the browser would cut it at 6 characters first). */
function pasteDigits(e: ClipboardEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  e.preventDefault();
  el.value = (el.value.slice(0, start) + e.clipboardData.getData("text") + el.value.slice(end)).replace(/\D/g, "").slice(0, CODE_LENGTH);
}

/** "Check your email": the link works in the browser it opens in, and the code works here, wherever "here" is. */
function CodeScreen({ email, codes, next, devLink, devCode, onAskAgain }: { email: string; codes: boolean; next?: string; devLink?: string; devCode?: string; onAskAgain: () => void }) {
  const [codeState, codeAction, checking] = useActionState<CodeState | null, FormData>(verifyCodeAction, null);
  return (
    <div className="space-y-4" data-testid="link-sent">
      <p className="title">Check your email</p>
      <p className="break-words text-ink-muted">
        {codes ? (
          <>
            We sent a sign-in link and a 6-digit code to <strong className="text-ink"><EmailText email={email} /></strong>. Tap the link, or type the code here. They work once and expire in 15 minutes.
          </>
        ) : (
          <>
            We sent a sign-in link to <strong className="text-ink"><EmailText email={email} /></strong>. Tap it to sign in. It works once and expires in 15 minutes.
          </>
        )}
      </p>
      {codes && (
        <form action={codeAction} className="space-y-4" data-testid="code-form">
          {next && <input type="hidden" name="next" value={next} />}
          <label className="block">
            <span className="text-sm font-semibold">6-digit code from the email</span>
            <input
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={CODE_LENGTH}
              required
              onInput={digitsOnly}
              onPaste={pasteDigits}
              aria-invalid={codeState?.message ? true : undefined}
              aria-describedby={codeState?.message ? "signin-code-problem" : undefined}
              className="ss-input mt-1 text-center text-2xl font-semibold tracking-[0.3em] tabular-nums"
              data-testid="signin-code"
            />
          </label>
          {codeState?.message && (
            <p id="signin-code-problem" className="ss-note ss-note--error" role="alert" data-testid="code-problem">
              {codeState.message}
            </p>
          )}
          <button disabled={checking} className="ss-btn ss-btn--primary ss-btn--block" data-testid="code-signin">
            {checking ? "Checking..." : "Sign in"}
          </button>
        </form>
      )}
      <p className="text-center text-sm text-ink-muted">
        No email? Check your spam folder, or{" "}
        <button type="button" onClick={onAskAgain} className="ss-link min-h-11" data-testid="ask-again">
          ask for a new one
        </button>
        .
      </p>
      {(devLink || devCode) && (
        <p className="ss-note">
          {/* While codes are off (lib/auth/magicLink.ts signInCodesOn) there's no code, so only the link is shown. */}
          Development mode (no email service set up), so here {devCode ? "they are" : "it is"}:{" "}
          {devCode && (
            <>
              the code is{" "}
              <strong className="tabular-nums" data-testid="dev-code">
                {devCode}
              </strong>
              {devLink && ", or "}
            </>
          )}
          {devLink && (
            <a href={devLink} className="ss-link" data-testid="dev-link">
              open the sign-in link
            </a>
          )}
          .
        </p>
      )}
    </div>
  );
}
