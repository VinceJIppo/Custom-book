import Link from "next/link";
import { getConfig } from "@/lib/config";
import { supportInbox } from "@/lib/support/service";
import { Star } from "@/components/brand/Star";

export const metadata = { title: "Message sent | StoryStar" };

/** After a contact message: the reference to quote and what happens next. */
export default async function ContactSent({ searchParams }: { searchParams: Promise<{ ref?: string }> }) {
  const ref = (await searchParams).ref;
  const valid = ref && /^SS-[A-Z0-9]{4,8}$/.test(ref) ? ref : null;
  const reply = getConfig().SUPPORT_RESPONSE_TIME ?? "[RESPONSE TIME]";
  return (
    <div className="ss-card mx-auto w-full max-w-md space-y-4 p-6 text-center sm:p-8" data-testid="contact-sent">
      <div className="flex items-end justify-center gap-2" aria-hidden="true">
        <Star className="h-4 w-4 rotate-[-18deg] text-delft" />
        <Star className="h-7 w-7 rotate-[8deg] text-buttercup" />
        <Star className="h-4 w-4 rotate-[24deg] text-persimmon" />
      </div>
      <h1 className="heading">We got your message</h1>
      {valid && (
        <p>
          Your reference is <span className="font-semibold" data-testid="contact-reference">{valid}</span>.
        </p>
      )}
      <p className="text-ink-muted">
        We reply {reply}. We&apos;ve emailed you a copy with your reference
        {/* Replies reach us only when there's an inbox to send them to. */}
        {supportInbox().length ? ", so you can add anything else by replying to it." : "."}
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Link href="/" className="ss-btn ss-btn--secondary">
          Back to StoryStar
        </Link>
      </div>
    </div>
  );
}
