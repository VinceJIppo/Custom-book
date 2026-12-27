import Link from "next/link";
import { notFound } from "next/navigation";
import { Flipbook } from "@/components/flipbook/Flipbook";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { sampleOrPlaceholder } from "@/lib/samplePlaceholders";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sample book | StoryStar" };

/** One story's sample book for an admin to page through, finished or not. */
export default async function AdminSample({ params }: { params: Promise<{ story: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sample = sampleOrPlaceholder((await params).story);
  if (!sample) notFound();
  return (
    <div className="space-y-6">
      <Link href="/admin/samples" className="ss-link body-s inline-flex min-h-11 items-center">
        ← Sample books
      </Link>
      <div className="max-w-2xl">
        <h1 className="heading break-words">{sample.book.title}</h1>
        <p className="mt-2 text-ink-muted" data-testid="sample-state">
          {sample.ready ? "Finished. This is what customers read." : "Placeholder. The cover picture and page count are real. The words and pictures inside are still to come."}
        </p>
      </div>
      <Flipbook book={sample.book} />
    </div>
  );
}
