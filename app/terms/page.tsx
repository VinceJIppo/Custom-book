import { LegalPage } from "@/components/LegalPage";
import { contactEmail } from "@/components/ContactEmail";
import { TERMS } from "@/lib/legal/terms";

// [CONTACT EMAIL] is filled from the SUPPORT_EMAIL setting when the page is shown, not when it is built.
export const dynamic = "force-dynamic";
export const metadata = { title: "Terms | StoryStar", description: TERMS.description };

/** The Terms of service (a draft for legal review). Its only bracket left, [CONTACT EMAIL], is filled from the SUPPORT_EMAIL setting. */
export default function TermsPage() {
  return <LegalPage page={TERMS} eyebrow="Terms" contactEmail={contactEmail()} />;
}
