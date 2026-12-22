import { getConfig } from "@/lib/config";
import { EmailText } from "@/components/EmailText";

/** What a page shows for the contact email until SUPPORT_EMAIL is set. */
export const CONTACT_EMAIL_PLACEHOLDER = "[CONTACT EMAIL]";

/** The public contact address (the SUPPORT_EMAIL setting), or null while it isn't set. */
export function contactEmail(): string | null {
  return getConfig().SUPPORT_EMAIL ?? null;
}

/**
 * The contact address as an email link, filled from SUPPORT_EMAIL when the page is shown, the way
 * the contact page fills its reply time from SUPPORT_RESPONSE_TIME. Without the setting it stays
 * the bracketed placeholder, so the missing fact is easy to spot.
 */
export function ContactEmail({ email }: { email?: string | null }) {
  if (!email) return <>{CONTACT_EMAIL_PLACEHOLDER}</>;
  return (
    <a href={`mailto:${email}`} className="ss-link break-words">
      <EmailText email={email} />
    </a>
  );
}
