import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { storyCounts } from "@/lib/books/storyCounts";
import { viewerTimes } from "@/lib/time";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { EmailText } from "@/components/EmailText";

export const dynamic = "force-dynamic";
export const metadata = { title: "Story counts | StoryStar" };

const LIST = "divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** How many stories each account has had written, the most first, with a search for one account. */
export default async function AdminStories({ searchParams }: { searchParams: Promise<{ find?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const raw = (await searchParams).find;
  const find = (typeof raw === "string" ? raw : "").trim().slice(0, 254);
  const [{ rows, accounts, stories, none }, times] = await Promise.all([storyCounts(find), viewerTimes()]);
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">Story counts</h1>
        <p className="mt-2" data-testid="story-total">
          {find ? `${count(accounts, "account", "accounts")} with "${find}" in the email.` : `${count(stories, "story", "stories")} written for ${count(accounts, "account", "accounts")}.`}
          {none > 0 && ` ${count(none, "more account has", "more accounts have")} no story yet.`}
        </p>
        <p className="body-s mt-1 text-ink-muted">Each book counts once its words are written, and still counts if it&apos;s deleted later. Books deleted before December 31, 2026 aren&apos;t in these numbers.</p>
      </div>
      <form action="/admin/stories" className="flex flex-wrap items-end gap-3">
        <label className="block min-w-0 flex-1 basis-56 sm:max-w-sm">
          <span className="label">Find by email</span>
          <input type="search" name="find" defaultValue={find} maxLength={254} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" className="ss-input mt-1" />
        </label>
        <button className="ss-btn ss-btn--secondary">Find</button>
        {find && (
          <Link href="/admin/stories" className="ss-link body-s inline-flex min-h-11 items-center">
            Show everyone
          </Link>
        )}
      </form>
      {rows.length > 0 ? (
        <ul className={LIST} data-testid="story-counts">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/admin/stories/${r.id}`} className="flex min-h-11 items-center justify-between gap-4 px-4 py-3 no-underline hover:bg-paper-sunk">
                <span className="min-w-0 break-words">
                  <span className="font-semibold text-ink">
                    <EmailText email={r.email} />
                  </span>
                  <span className="block text-sm text-ink-muted">
                    {r.admin && "Admin · "}
                    {r.tester && "Tester · "}
                    {r.latest ? <>Latest started {times.moment(r.latest, "date")}</> : r.stories ? "All deleted since" : "No story yet"}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-2xl tabular-nums text-ink">{r.stories.toLocaleString("en-US")}</span>
                  <span className="block text-sm text-ink-muted">{r.stories === 1 ? "story" : "stories"}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ink-muted">{find ? "No account has that in its email." : "No stories written yet."}</p>
      )}
      {accounts > rows.length && (
        <p className="body-s text-ink-muted">
          Showing the first {rows.length} of {accounts.toLocaleString("en-US")}. Find an email to see anyone else.
        </p>
      )}
    </div>
  );
}
