import type { CSSProperties } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireOnboardedUser } from "@/lib/session";
import { getStorage } from "@/lib/storage";
import { getConfig } from "@/lib/config";
import { characterPagePrimary, MAX_PHOTOS, photoTips } from "@/lib/characters/service";
import { ART_STYLE_LABELS, HOUSE_STYLE, type ArtStyle } from "@/lib/schemas/theme";
import { CharacterBibleSchema } from "@/lib/schemas/story";
import { babyLookFacts, parseBabyLook, profileSubject } from "@/lib/schemas/child";
import { activeProviderNames } from "@/lib/providers/registry";
import { isAdminEmail } from "@/lib/admin";
import { approveSheetAction, deletePhotoAction, setDeleteOriginalsAction } from "@/app/actions";
import { ApproveSheetButton, BibleForm, PhotoUpload, StartSheetForm } from "@/components/CharacterForms";
import { AutoRefresh } from "@/components/AutoRefresh";
import { DeleteCharacterButton } from "@/components/DeleteCharacterButton";
import { DrawingStatus } from "@/components/DrawingStatus";
import { characterDrawing } from "@/lib/drawingCopy";

export const dynamic = "force-dynamic";

/** A small delft tile frame for uploaded photos: delft border with quarter-round corner motifs (after .ss-frame). */
const tileFrame: CSSProperties = {
  background: ["0 0", "100% 0", "0 100%", "100% 100%"].map((at) => `radial-gradient(circle at ${at}, var(--delft) 0 9px, transparent 10px)`).join(", ") + ", var(--paper-raised)",
};

function Img({ src, alt, className }: { src: string; alt: string; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} />;
}

export default async function CharacterPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ approved?: string; deleted?: string; characterDeleted?: string; deleteError?: string; approveError?: string; new?: string; drawNote?: string }>;
}) {
  const user = await requireOnboardedUser();
  const { id } = await params;
  const sp = await searchParams;
  const child = await db.childProfile.findFirst({
    where: { id, userId: user.id },
    include: { photos: { orderBy: { createdAt: "asc" } }, characterSheets: { orderBy: { createdAt: "desc" } } },
  });
  if (!child) notFound();
  const storage = getStorage();
  const name = child.nickname || child.firstName;
  const subject = profileSubject(child);
  // A newborn is drawn from the parent's description (no photos); everyone else from photos.
  const newborn = subject === "newborn";
  const pet = subject === "pet";
  // Grown-ups and pets join children's books; only children have books of their own.
  const joinsBooks = subject === "grownup" || pet;
  const baby = newborn ? parseBabyLook(child.babyLook) : null;
  const cfg = getConfig();
  const providers = activeProviderNames();

  const photos = await Promise.all(child.photos.map(async (p) => ({ ...p, url: await storage.signedUrl(p.storageKey) })));
  // Only drawings of who they are now: unticking newborn starts afresh from photos, with its own tries
  // (the baby drawings stay with books made earlier and come back if the box is ticked again).
  const ownSheets = child.characterSheets.filter((s) => s.newborn === newborn);
  const sheets = await Promise.all(
    ownSheets
      .filter((s) => s.status !== "rejected" && s.status !== "deleted")
      .map(async (s) => {
        const keys = s.imageKeys as string[];
        const urls = await Promise.all(keys.map((k) => storage.signedUrl(k)));
        const bible = s.bible ? CharacterBibleSchema.safeParse(s.bible) : null;
        return { ...s, urls, bible: bible?.success ? bible.data : null };
      }),
  );
  // Every new book uses the house style; characters in other styles only serve books made earlier.
  const approved = sheets.filter((s) => s.status === "approved" && s.style === HOUSE_STYLE);
  const older = sheets.filter((s) => s.status === "approved" && s.style !== HOUSE_STYLE);
  // Every try still waiting for a decision, plus the newest failed try if it came after them.
  const live = sheets.filter((s) => s.status === "draft" || s.status === "generating");
  const lastFailed = sheets.find((s) => s.status === "failed");
  const drafts = lastFailed && (!live[0] || lastFailed.createdAt > live[0].createdAt) ? [lastFailed, ...live] : live;
  const generating = sheets.some((s) => s.status === "generating");
  const busy = generating || sheets.some((s) => s.status === "approved" && s.bibleStatus === "pending");
  const rounds: Record<string, number> = {};
  // Deleted characters still count (deleting isn't a way to get more tries).
  // (Sets made before an admin reset the account's character count don't count either.)
  for (const s of ownSheets) if (s.status !== "failed" && (!user.characterResetAt || s.createdAt >= user.characterResetAt)) rounds[s.style] = (rounds[s.style] ?? 0) + 1;
  const canStart = newborn ? !!baby : photos.length > 0;
  const canDrawAgain = canStart && (rounds[HOUSE_STYLE] ?? 0) < cfg.CHARACTER_SHEET_MAX_ROUNDS;
  const waiting = drafts.find((s) => s.status === "draft");
  // The page's one persimmon button (or none while a drawing is on its way).
  const primary = characterPagePrimary({
    approved: approved.length > 0,
    generating,
    waitingOptions: waiting ? waiting.urls.length : null,
    canDraw: canDrawAgain,
    newborn,
    hasLook: !newborn || !!baby,
    photos: photos.length,
  });
  // A refused automatic start (a new newborn), shown until something is drawn.
  const drawNote = sp.drawNote && !sheets.some((s) => s.status === "generating" || s.status === "draft" || s.status === "approved") ? sp.drawNote.slice(0, 300) : null;
  const emptyBible = { hair: "", eyes: "", skinTone: "", faceShape: "", glasses: "none", freckles: "none", signatureOutfit: pet ? "none" : "", otherDetails: "" };

  const photoList = photos.length > 0 && (
    <ul className="flex flex-wrap gap-5 pt-2">
      {photos.map((p) => (
        <li key={p.id} className="relative">
          <div className="rounded-[var(--radius-md)] border-2 border-delft p-2.5 shadow-lift" style={tileFrame}>
            <Img src={p.url} alt="Uploaded photo" className="size-24 rounded-[var(--radius-sm)] bg-paper-sunk object-cover" />
          </div>
          <form action={deletePhotoAction}>
            <input type="hidden" name="photoId" value={p.id} />
            <input type="hidden" name="childId" value={child.id} />
            <button
              className="absolute -right-3 -top-3 flex size-9 items-center justify-center rounded-full bg-paper-raised text-xl leading-none text-ink shadow-lift ring-1 ring-line before:absolute before:-inset-1 before:content-[''] hover:bg-persimmon-wash"
              aria-label="Remove photo"
            >
              ×
            </button>
          </form>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="space-y-8">
      <AutoRefresh active={busy} />
      <div>
        <Link href={`/children/${child.id}`} className="ss-link body-s inline-flex min-h-11 items-center">
          ← {name}
        </Link>
        {sp.new && <p className="eyebrow mt-2">Step 2 of 2</p>}
        <h1 className="heading mt-1 break-words">{sp.new ? (newborn ? `Drawing ${name}` : `Photos of ${name}`) : `${name}'s character`}</h1>
        <p className="mt-2 text-ink-muted">
          {newborn
            ? `We draw ${name} from your description. No photo needed. Then use the drawing or draw again.`
            : sp.new
              ? `Add 1 to 3 photos. We start drawing ${name} as soon as they're added. Then use the drawing or draw again. You only do this once: ${name} looks the same in every book.`
              : joinsBooks
                ? `We turn a few photos of ${name} into an illustrated character, then draw that same character whenever ${name} appears in a child’s book.`
                : "We turn a few photos into an illustrated character, then draw that same character on every page."}
        </p>
        {providers.image === "mock" && isAdminEmail(user.email) && <p className="body-s mt-2 text-ink-muted">Admin only: pictures use placeholder art until a Gemini key is set.</p>}
      </div>

      {drawNote && (
        <p className="ss-note ss-note--warn" role="alert">
          {drawNote}
        </p>
      )}
      {sp.characterDeleted && (
        <p className="ss-note ss-note--success" role="status">
          Character deleted. Its pictures have been erased.
        </p>
      )}
      {sp.deleteError && (
        <p className="ss-note ss-note--error" role="alert">
          {sp.deleteError}
        </p>
      )}
      {sp.approveError && (
        <p className="ss-note ss-note--error" role="alert">
          {sp.approveError}
        </p>
      )}
      {sp.approved && (
        <p className="ss-note ss-note--success" role="status">
          Character approved!{Number(sp.deleted) > 0 && ` As you asked, the ${sp.deleted} original photo(s) were deleted.`}
        </p>
      )}

      {newborn ? (
        <section className="ss-card ss-card--piped">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h2 className="title min-w-0 break-words">1. How {name} looks</h2>
            <Link href={`/children/${child.id}/edit`} className={primary === "describe" ? "ss-btn ss-btn--primary ss-btn--sm" : "ss-btn ss-btn--secondary ss-btn--sm"}>
              Edit
            </Link>
          </div>
          {baby ? (
            <dl className="mt-4 grid gap-4 sm:grid-cols-2">
              {babyLookFacts(baby).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="body-s font-semibold text-ink-muted">{k}</dt>
                  <dd className="mt-0.5 break-words">{v}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="mt-2 text-ink-muted">Describe how {name} looks first. Then we can draw {name}.</p>
          )}
          {photoList && (
            <div className="mt-6">
              <p className="body-s text-ink-muted">Not used while {name} is a newborn. You can remove these photos.</p>
              {photoList}
            </div>
          )}
        </section>
      ) : (
        <section className="ss-card ss-card--piped">
          <h2 className="title">1. Photos</h2>
          <div className="mt-4 grid gap-6 md:grid-cols-2">
            <div className="min-w-0 space-y-4">
              {photoList}
              <PhotoUpload childId={child.id} consentGiven={!!child.guardianConsentAt} remaining={MAX_PHOTOS - photos.length} subject={subject} name={name} primary={primary === "upload"} />
              <form action={setDeleteOriginalsAction} className="body-s flex flex-wrap items-center gap-x-3 gap-y-2">
                <input type="hidden" name="childId" value={child.id} />
                <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input type="checkbox" name="value" defaultChecked={child.deleteOriginalsAfterApproval} className="ss-check shrink-0" />
                  <span>Delete the original photos once I approve a character</span>
                </label>
                <button className="ss-btn ss-btn--secondary ss-btn--sm">Save</button>
              </form>
            </div>
            <div className="ss-card ss-card--sunk body-s min-w-0">
              <p className="label">Photo tips</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {photoTips(subject).map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className="mt-3 text-sm text-ink-muted">
                Photos are stored encrypted, location data is removed, and they are only used to draw the character, never the book pages.{" "}
                <Link href="/photo-privacy" className="ss-link">
                  How we handle photos
                </Link>
              </p>
            </div>
          </div>
        </section>
      )}

      <section className="ss-card scroll-mt-4" id="draw">
        <h2 className="title">2. Draw the character</h2>
        <div className="mt-4">
          <StartSheetForm
            childId={child.id}
            style={HOUSE_STYLE}
            used={rounds[HOUSE_STYLE] ?? 0}
            maxRounds={cfg.CHARACTER_SHEET_MAX_ROUNDS}
            options={cfg.CHARACTER_SHEET_OPTIONS}
            disabled={!canStart}
            again={drafts.length > 0 || approved.length > 0}
            primary={primary === "draw"}
            {...(newborn
              ? { outfitLabel: "A sleepsuit or swaddle (optional)", outfitExample: "e.g. a pale yellow sleepsuit with little stars", blocked: `Describe how ${name} looks first` }
              : pet
                ? { outfitLabel: "A collar or bandana (optional)", outfitExample: "e.g. a red collar with a little bell" }
                : {})}
          />
        </div>

        <div className="mt-6 space-y-6">
          {drafts.map((s) => (
            <div key={s.id} data-testid={`sheet-${s.status}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  {ART_STYLE_LABELS[s.style as ArtStyle]} · try {s.round}
                  {s.status === "draft" && <span className="font-normal text-ink-muted"> · {s.urls.length > 1 ? "pick your favorite" : canDrawAgain ? "use it or draw again" : "use it"}</span>}
                </p>
                {s.status === "draft" && (
                  <DeleteCharacterButton
                    childId={child.id}
                    sheetId={s.id}
                    label={s.urls.length > 1 ? "Discard these options" : "Discard this drawing"}
                    confirmText={`Discard ${s.urls.length > 1 ? "these options? Their pictures" : "this drawing? Its picture"} will be erased. This still counts as one of your tries.`}
                  />
                )}
              </div>
              {s.status === "generating" && <DrawingStatus {...characterDrawing(name, cfg.CHARACTER_SHEET_OPTIONS)} startedAt={s.createdAt.toISOString()} />}
              {s.status === "failed" && <p className="ss-note ss-note--error mt-2">This try didn&apos;t work: {(s.error ?? "unknown error").replace(/\.$/, "")}. It doesn&apos;t count as one of your tries, so draw again.</p>}
              {s.status === "draft" && (
                <div className={`mt-3 grid gap-4 ${s.urls.length > 1 ? "sm:grid-cols-3" : "max-w-xl"}`}>
                  {s.urls.map((u, i) => (
                    // Keyed by position, not by the picture's link: a new link only swaps the picture in place.
                    <form key={i} action={approveSheetAction} className="ss-card ss-card--sunk flex flex-col gap-3 p-3">
                      <input type="hidden" name="sheetId" value={s.id} />
                      <input type="hidden" name="childId" value={child.id} />
                      <input type="hidden" name="index" value={i} />
                      <Img src={u} alt={s.urls.length > 1 ? `Character option ${i + 1}` : `${name}'s new character`} className="aspect-[3/2] w-full rounded-[var(--radius-sm)] bg-paper-raised object-cover" />
                      <ApproveSheetButton label={s.urls.length > 1 ? `Use option ${i + 1}` : "Use this character"} testId={`approve-${i}`} primary={primary === "use" && s.id === waiting?.id} />
                    </form>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="ss-card ss-card--piped">
        <h2 className="title break-words">3. {name}&apos;s character</h2>
        {approved.length === 0 && <p className="mt-2 text-ink-muted">None yet. Draw one above and choose it.</p>}
        <div className="mt-4 space-y-8">
          {approved.map((s) => (
            <div key={s.id} className="grid gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" data-testid="approved-sheet">
              <div className="min-w-0">
                {s.selectedIndex != null && s.urls[s.selectedIndex] && (
                  <Img src={s.urls[s.selectedIndex]} alt="Approved character" className="w-full rounded-[var(--radius-sm)] bg-paper-sunk ring-1 ring-line" />
                )}
                <p className="mt-2 font-semibold">{ART_STYLE_LABELS[s.style as ArtStyle]}</p>
                <div className="mt-2">
                  <DeleteCharacterButton
                    childId={child.id}
                    sheetId={s.id}
                    label="Delete character"
                    confirmText={`Delete ${name}'s ${ART_STYLE_LABELS[s.style as ArtStyle]} character? Its pictures will be erased. Books already made keep their pictures, but new pictures in those books won't match it. This can't be undone.`}
                  />
                </div>
              </div>
              <div className="min-w-0">
                <p className="ss-pill ss-pill--ready">Ready for every book ✓</p>
                {s.bibleStatus === "pending" && <p className="body-s mt-2 animate-pulse text-ink-muted">Noting the details we keep the same on every page...</p>}
                {s.bibleStatus === "failed" && <p className="ss-note ss-note--warn mt-2">We couldn&apos;t note the details automatically. Please fill them in below.</p>}
                {(s.bible || s.bibleStatus === "failed") && (
                  <details open={s.bibleStatus === "failed"} className="mt-2">
                    <summary className="ss-summary body-s font-semibold text-delft">
                      {pet ? "Fix a detail (coat, markings, collar...)" : newborn ? "Fix a detail (hair, eyes, sleepsuit...)" : "Fix a detail (hair, glasses, outfit...)"}
                    </summary>
                    <p className="body-s my-2 text-ink-muted">Every page is drawn with these. Change anything that&apos;s not quite right.</p>
                    <BibleForm childId={child.id} sheetId={s.id} bible={s.bible ?? emptyBible} pet={pet} newborn={newborn} />
                  </details>
                )}
              </div>
            </div>
          ))}
        </div>
        {older.length > 0 && (
          <details className="mt-6 text-sm">
            <summary className="ss-summary body-s text-ink-muted">Characters in other styles ({older.length}), used only by books made earlier</summary>
            <ul className="mt-2 space-y-1">
              {older.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2">
                  {ART_STYLE_LABELS[s.style as ArtStyle]}
                  <DeleteCharacterButton childId={child.id} sheetId={s.id} label="Delete" confirmText={`Delete ${name}'s ${ART_STYLE_LABELS[s.style as ArtStyle]} character? Books already made keep their pictures.`} />
                </li>
              ))}
            </ul>
          </details>
        )}
        {approved.length > 0 && (
          <Link href={joinsBooks ? "/books/new" : `/books/new?childId=${child.id}`} className="ss-btn ss-btn--primary mt-6 h-auto min-h-[52px] max-w-full py-3 text-center">
            {joinsBooks ? `Add ${name} to a child’s book →` : `Make a book with ${name} →`}
          </Link>
        )}
      </section>
    </div>
  );
}
