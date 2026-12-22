/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { MAX_PHOTOS } from "@/lib/characters/service";
import { familyProgress, type NeedsCharacter } from "@/lib/characters/ready";
import { familyDrawing } from "@/lib/drawingCopy";
import { AutoRefresh } from "./AutoRefresh";
import { DrawingStatus } from "./DrawingStatus";
import { ReadyCharacters } from "./ReadyCharacters";
import { PhotoUpload, StartSheetForm } from "./CharacterForms";

/** What one person still needs, in a line. */
function needsText(n: NeedsCharacter): string {
  if (n.subject === "newborn") return `${n.name}'s drawing hasn't started yet.`;
  if (n.photos > 0) return `${n.photos} photo${n.photos > 1 ? "s" : ""} saved. ${n.photos < MAX_PHOTOS ? `Add another and we start drawing, or draw ${n.name} now.` : `Draw ${n.name} now.`}`;
  if (n.canDraw) return `We can draw ${n.name} from your description, or add photos first.`;
  return n.subject === "pet" ? `Add photos of ${n.name} (just the pet) and we start drawing straight away.` : `Add photos of ${n.name} and we start drawing straight away.`;
}

/**
 * The family screen after a save: every person it saved, from photos to a chosen character, on one
 * page. People with nothing on its way add photos (or start their drawing) here; drawings show up
 * as they are made, and are used (or drawn again) here, as on "Your new characters"; chosen
 * characters show as portraits. The page refreshes itself while anything is being drawn.
 */
export async function FamilyCharacters({ userId, people, approved, returnTo }: { userId: string; people: string[]; approved: string[]; returnTo: string }) {
  const { cards, needs, portraits } = await familyProgress(userId, people);
  const drawing = cards.filter((c) => c.status === "generating");
  const ready = cards.filter((c) => c.status === "draft");
  const done = !cards.length && !needs.length;
  const bookHref = returnTo !== "/" ? returnTo : "/books/new";
  const copy = familyDrawing(drawing.length);
  const firstStarted = drawing.reduce((t, c) => (c.createdAt < t ? c.createdAt : t), drawing[0]?.createdAt ?? new Date());
  return (
    <section className="space-y-5" data-testid="family-characters">
      <AutoRefresh active={drawing.length > 0} what="family" id={people.join(",")} />
      <div>
        <h2 className="heading">{done ? "Your family is ready" : "Their characters"}</h2>
        <p className="mt-2 text-ink-muted">
          {done
            ? "These are their characters now. They look the same on every page of every book."
            : ready.length
              ? "Look at each drawing. Untick any you'd like to redo, then use the rest in one go."
              : drawing.length
                ? "Each drawing shows up here when it's done. You can stay on this page."
                : needs.some((n) => n.subject !== "newborn" && n.photos === 0)
                  ? "Add photos for each person below and we draw them here."
                  : "Draw again any that didn't work, or start the drawings below."}
        </p>
      </div>
      {drawing.length > 0 && <DrawingStatus title={copy.title} detail={copy.detail} startedAt={firstStarted.toISOString()} slowAfterSeconds={null} />}

      {needs.length > 0 && (
        <ul className="grid gap-5 sm:grid-cols-2" data-testid="family-needs">
          {needs.map((n) => (
            <li key={n.childId} id={`needs-${n.childId}`} className="ss-card min-w-0 scroll-mt-4 space-y-3" data-testid={`needs-${n.childId}`}>
              <h3 className="title min-w-0 break-words">{n.name}</h3>
              <p className="body-s text-ink-muted">{needsText(n)}</p>
              {/* Kept on the card even once it has 3 photos, so what the last upload said stays on screen. */}
              {n.subject !== "newborn" && (
                <PhotoUpload childId={n.childId} consentGiven={n.consent} remaining={Math.max(0, MAX_PHOTOS - n.photos)} subject={n.subject} name={n.name} primary={false} onFamilyPage />
              )}
              {n.canDraw && (
                <StartSheetForm
                  childId={n.childId}
                  style={HOUSE_STYLE}
                  disabled={false}
                  again={false}
                  primary={false}
                  {...(n.subject === "newborn"
                    ? { outfitLabel: "A sleepsuit or swaddle (optional)", outfitExample: "e.g. a pale yellow sleepsuit with little stars" }
                    : n.subject === "pet"
                      ? { outfitLabel: "A collar or bandana (optional)", outfitExample: "e.g. a red collar with a little bell" }
                      : {})}
                />
              )}
              <Link href={`/children/${n.childId}/character`} className="ss-link body-s inline-flex min-h-11 items-center">
                Open {n.name}&apos;s page
              </Link>
            </li>
          ))}
        </ul>
      )}

      {cards.length > 0 && <ReadyCharacters cards={cards.map(({ createdAt: _c, ...c }) => c)} style={HOUSE_STYLE} returnTo={returnTo} approvedBefore={approved} people={people} base="/people/new" />}

      {portraits.length > 0 && (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3" data-testid="family-portraits">
          {portraits.map((p) => (
            <li key={p.childId} className="min-w-0">
              <img src={p.url} alt={`${p.name}'s character`} className="aspect-[3/2] w-full rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line" />
              <p className="mt-1 break-words font-semibold">{p.name}</p>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {/* "Use these" is the page's one persimmon button while drawings wait to be used. */}
        <Link href={bookHref} className={`ss-btn ${ready.length ? "ss-btn--secondary" : "ss-btn--primary"}`} data-testid="start-book">
          {returnTo !== "/" ? "Back to your book" : "Start a book"}
        </Link>
        {/* A fresh page (a full load), so the form starts empty. */}
        <a href={returnTo !== "/" ? `/people/new?returnTo=${encodeURIComponent(returnTo)}` : "/people/new"} className="ss-btn ss-btn--secondary" data-testid="add-more-people">
          Add more people
        </a>
      </div>
    </section>
  );
}
