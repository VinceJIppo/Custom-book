import Link from "next/link";
import { requireOnboardedUser } from "@/lib/session";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { READY_MAX_PEOPLE, safeReturnTo } from "@/lib/family";
import { charactersWaiting, chosenPortraits } from "@/lib/characters/ready";
import { familyDrawing } from "@/lib/drawingCopy";
import { AutoRefresh } from "@/components/AutoRefresh";
import { DrawingStatus } from "@/components/DrawingStatus";
import { ReadyCharacters } from "@/components/ReadyCharacters";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your new characters | StoryStar" };

/**
 * "Your new characters": every family member's new drawing on one page, used with one tap,
 * instead of a trip to each person's page. Once nothing is waiting, it shows who is ready.
 */
export default async function FamilyReady({ searchParams }: { searchParams: Promise<{ approved?: string; returnTo?: string; people?: string }> }) {
  const user = await requireOnboardedUser();
  const sp = await searchParams;
  const returnTo = safeReturnTo(sp.returnTo);
  const approved = (sp.approved ?? "").split(",").filter((id) => /^[a-z0-9]{8,40}$/i.test(id));
  // From the family screen: just the people it saved. From anywhere else: everyone waiting.
  const people = sp.people ? sp.people.split(",").filter((id) => /^[a-z0-9]{8,40}$/i.test(id)).slice(0, READY_MAX_PEOPLE) : undefined;
  const cards = await charactersWaiting(user.id, { only: people });
  const drawing = cards.filter((c) => c.status === "generating");
  const ready = cards.filter((c) => c.status === "draft");
  const bookHref = returnTo !== "/" ? returnTo : "/books/new";

  if (!drawing.length && !ready.length) {
    const portraits = await chosenPortraits(user.id, approved);
    const failed = cards.filter((c) => c.status === "failed");
    return (
      <div className="space-y-6">
        <div>
          <Link href="/" className="ss-link body-s inline-flex min-h-11 items-center">
            ← My books and characters
          </Link>
          <h1 className="heading mt-1">{portraits.length ? "Your family is ready" : "Nothing is waiting"}</h1>
          <p className="mt-2 text-ink-muted">
            {portraits.length
              ? "These are their characters now. They look the same on every page of every book."
              : failed.length
                ? `No drawings are waiting to be used. ${failed.length === 1 ? "One" : failed.length} didn’t work: see below.`
                : "No drawings are waiting to be used right now."}
          </p>
        </div>
        {portraits.length > 0 && (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3" data-testid="family-portraits">
            {portraits.map((p) => (
              <li key={p.childId} className="min-w-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={`${p.name}'s character`} className="aspect-[3/2] w-full rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line" />
                <p className="mt-1 break-words font-semibold">{p.name}</p>
              </li>
            ))}
          </ul>
        )}
        {failed.length > 0 && <ReadyCharacters cards={failed.map(({ createdAt: _c, ...c }) => c)} style={HOUSE_STYLE} returnTo={returnTo} approvedBefore={approved} />}
        <div className="flex flex-wrap items-center gap-3">
          <Link href={bookHref} className="ss-btn ss-btn--primary" data-testid="start-book">
            {returnTo !== "/" ? "Back to your book" : "Start a book"}
          </Link>
          <Link href={returnTo !== "/" ? `/people/new?returnTo=${encodeURIComponent(returnTo)}` : "/people/new"} className="ss-btn ss-btn--secondary">
            Add more people
          </Link>
        </div>
        {returnTo === "/" && <p className="body-s text-ink-muted">A book stars one child, and up to 3 others can join the story.</p>}
      </div>
    );
  }

  const copy = familyDrawing(drawing.length);
  const firstStarted = drawing.reduce((t, c) => (c.createdAt < t ? c.createdAt : t), drawing[0]?.createdAt ?? new Date());
  return (
    <div className="space-y-6">
      <AutoRefresh active={drawing.length > 0} what="family" id={people?.join(",") ?? ""} />
      <div>
        <Link href="/" className="ss-link body-s inline-flex min-h-11 items-center">
          ← My books and characters
        </Link>
        <h1 className="heading mt-1">Your new characters</h1>
        {returnTo !== "/" && (
          <Link href={returnTo} className="ss-link body-s inline-flex min-h-11 items-center">
            Back to your book
          </Link>
        )}
        <p className="mt-2 text-ink-muted">
          {ready.length
            ? "Look at each drawing. Untick any you'd like to redo, then use the rest in one go."
            : "Your family is being drawn. Each drawing shows up here when it's done."}
        </p>
      </div>
      {drawing.length > 0 && <DrawingStatus title={copy.title} detail={copy.detail} startedAt={firstStarted.toISOString()} slowAfterSeconds={null} />}
      <ReadyCharacters cards={cards.map(({ createdAt: _c, ...c }) => c)} style={HOUSE_STYLE} returnTo={returnTo} approvedBefore={approved} people={people} />
    </div>
  );
}
