import { redirect } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { safeReturnTo } from "@/lib/family";
import { pagesToPick } from "@/lib/feedback/service";
import { requireOnboardedUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Send feedback | StoryStar" };

/** The Send feedback form as a page, for when the button's window can't open: the page's code hasn't loaded, or never did. */
export default async function FeedbackPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const user = await requireOnboardedUser();
  if (!user.testerAt) redirect("/contact");
  const { from } = await searchParams;
  const path = typeof from === "string" && /^\/(?!\/)[^?#\\\s]*$/.test(from) ? from.slice(0, 200) : "";
  const story = await pagesToPick(user.id, path);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackLink href={path.startsWith("/gift/") ? "/" : safeReturnTo(path)}>Back to where you were</BackLink>
      <div>
        <h1 className="heading">Send feedback</h1>
        <p className="mt-2 text-ink-muted">Anything that stopped you, made you guess or made you smile.</p>
      </div>
      <FeedbackForm path={path} reading={story && { ...story, page: null }} />
    </div>
  );
}
