import { screenUrl } from "@/lib/images/screen";
import type { CSSProperties } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireOnboardedUser } from "@/lib/session";
import { existsWithin, getStorage } from "@/lib/storage";
import { getConfig } from "@/lib/config";
import { characterPagePrimary, MAX_PHOTOS, photoTips } from "@/lib/characters/service";
import { ART_STYLE_LABELS, HOUSE_STYLE, houseStories, type ArtStyle } from "@/lib/schemas/theme";
import { listThemesForUser } from "@/lib/themes";
import { CharacterBibleSchema } from "@/lib/schemas/story";
import { babyLookFacts, canStarInGrandparentStory, canStarInPetStory, dogLookFacts, isDogSpecies, parseBabyLook, petDescription, profileSubject } from "@/lib/schemas/child";
import { activeProviderNames } from "@/lib/providers/registry";
import { isAdminEmail } from "@/lib/admin";
import { NOT_DELETED, type NotDeleted } from "@/lib/children/service";
import { approveSheetAction, deleteChildAction, deletePhotoAction, setDeleteOriginalsAction } from "@/app/actions";
import { bookStatusLabel, bookStatusPill } from "@/lib/books/statusLabels";
import { ApproveSheetButton, BibleForm, PhotoUpload, StartSheetForm } from "@/components/CharacterForms";
import { Disclosure } from "@/components/Disclosure";
import { bibleFieldsFor } from "@/lib/characters/bibleFields";
import { AutoRefresh } from "@/components/AutoRefresh";
import { DeleteCharacterButton } from "@/components/DeleteCharacterButton";
import { DrawingStatus } from "@/components/DrawingStatus";
import { characterDrawing } from "@/lib/drawingCopy";
import { DrawingImage } from "@/components/DrawingImage";
import { log } from "@/lib/log";
import { outfitWord } from "@/lib/characters/fromDrawing";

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
  searchParams: Promise<{ approved?: string; deleted?: string; characterDeleted?: string; characterError?: string; deleteError?: string; approveError?: string; new?: string; drawNote?: string }>;
}) {
  const user = await requireOnboardedUser();
  const { id } = await params;
  const sp = await searchParams;
  const child = await db.childProfile.findFirst({
    where: { id, userId: user.id },
    include: { photos: { orderBy: { createdAt: "asc" } }, characterSheets: { orderBy: { createdAt: "desc" } }, books: { orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true, preview: { select: { title: true } } } } },
  });
  if (!child) notFound();
  const storage = getStorage();
  const name = child.nickname || child.firstName;
  const subject = profileSubject(child);
  // A newborn is drawn from the parent's description (no photos); everyone else from photos.
  const newborn = subject === "newborn";
  const pet = subject === "pet";
  // Grown-ups and pets join children's books; a pet can also star in a story made for pets, and a
  // grandparent in a story made for grandparents (below).
  const joinsBooks = subject === "grownup" || pet;
  // This page is the person's own page: their character, their books, and editing or deleting them.
  const editHref = subject === "grownup" ? `/people/${child.id}/edit` : pet ? `/pets/${child.id}/edit` : `/children/${child.id}/edit`;
  const castIn = (await db.book.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true, castSnapshot: true, preview: { select: { title: true } } } })).filter(
    (b) => Array.isArray(b.castSnapshot) && (b.castSnapshot as Array<{ id: string }>).some((c) => c.id === child.id),
  );
  // Everyone's own books (a pet can star in a story made for pets), then the books they joined.
  const books = [...child.books, ...castIn.filter((b) => !child.books.some((own) => own.id === b.id))];
  // A pet can star in its own book when there are stories made for pets.
  const petStar = pet && canStarInPetStory(child.species) && houseStories(await listThemesForUser(user.id), { pet: true }).length > 0;
  // A grandparent can star in their own book when there are stories made for grandparents.
  const grandStar = subject === "grownup" && canStarInGrandparentStory(child) && houseStories(await listThemesForUser(user.id), { grandparent: true }).length > 0;
  const baby = newborn ? parseBabyLook(child.babyLook) : null;
  // A dog can be described instead of (or as well as) photographed, and drawn from the description.
  const dog = pet && isDogSpecies(child.species);
  const dogLook = petDescription(child);
  const fromWords = !!dogLook && child.photos.length === 0;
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
        const urls = await Promise.all(keys.map((k) => screenUrl(k)));
        // A drawing someone can see (waiting to be picked, or the character) must have its file: if
        // it is gone, the page says so (and how to fix it) instead of showing a broken picture.
        const shown = s.status === "draft" ? keys : s.status === "approved" && s.selectedIndex != null ? [keys[s.selectedIndex]] : [];
        // Asked all at once, and a check storage doesn't answer within 2 seconds counts as there (as a failed one does).
        const missing = new Set<string>();
        const there = await Promise.all(shown.map((k) => (k ? existsWithin(k) : null)));
        shown.forEach((k, i) => {
          if (k && there[i] === false) missing.add(k);
        });
        if (missing.size) log.error("Character drawing's picture is missing from storage", { childId: child.id, sheetId: s.id, status: s.status, keys: [...missing] });
        const gone = keys.map((k) => missing.has(k));
        const bible = s.bible ? CharacterBibleSchema.safeParse(s.bible) : null;
        return { ...s, urls, gone, bible: bible?.success ? bible.data : null };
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
  // No photos left (they're deleted once a character is chosen, by default): the chosen character is drawn
  // again from its own drawing, with the parent's changes, as long as its picture is still there.
  const chosen = approved[0];
  const fromDrawing = !newborn && photos.length === 0 && !dogLook && !!chosen && chosen.selectedIndex != null && !chosen.gone[chosen.selectedIndex];
  const canStart = newborn ? !!baby : photos.length > 0 || !!dogLook || fromDrawing;
  // As many tries as the parent likes: the free drawings and the daily limits say how many (lib/spending).
  const canDrawAgain = canStart;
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
  const bibleFields = bibleFieldsFor({ pet, newborn });
  const emptyBible = { hair: "", eyes: "", skinTone: "", faceShape: "", glasses: "none", freckles: "none", signatureOutfit: pet ? "none" : "", otherDetails: "" };

  // A dog's description: shown first when the dog is drawn from it (no photos), else under the photos.
  const dogBlock = dog ? (
    <div data-testid="dog-description">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="title min-w-0 break-words">{dogLook ? `How ${name} looks` : child.photos.length > 0 ? `Describe ${name} too` : `No photo of ${name}? Describe ${name} instead`}</h3>
        <Link href={dogLook ? `/pets/${child.id}/edit` : `/pets/${child.id}/edit?describe=1`} className="ss-btn ss-btn--secondary ss-btn--sm">
          {dogLook ? "Edit description" : `Describe ${name}`}
        </Link>
      </div>
      {dogLook ? (
        <>
          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            {dogLookFacts(dogLook).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="body-s font-semibold text-ink-muted">{k}</dt>
                <dd className="mt-0.5 break-words">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="body-s mt-3 text-ink-muted">{photos.length > 0 ? "We draw from your photos and this description together: clear photos give the likeness, and the description settles the details." : `We draw ${name} from this description. A photo helps too, even one that isn't perfect.`}</p>
        </>
      ) : (
        <p className="mt-2 text-ink-muted">
          {child.photos.length > 0
            ? `Tell us ${name}'s size, coat, colors, markings, ears and tail. Clear photos give the likeness, and your words settle the details.`
            : `Tell us ${name}'s size, coat, colors, markings, ears and tail, and we draw ${name} from your words.`}
        </p>
      )}
    </div>
  ) : null;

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
      <AutoRefresh active={busy} what="drawing" id={child.id} />
      <div>
        <Link href="/" className="ss-link body-s inline-flex min-h-11 items-center">
          ← My books and characters
        </Link>
        {sp.new && <p className="eyebrow mt-2">Step 2 of 2</p>}
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="heading min-w-0 break-words">{sp.new ? (newborn || fromWords ? `Drawing ${name}` : `Photos of ${name}`) : `${name}'s character`}</h1>
          <Link href={editHref} className="ss-btn ss-btn--secondary ss-btn--sm">
            Edit details
          </Link>
        </div>
        <p className="mt-2 text-ink-muted">
          {newborn
            ? `We draw ${name} from your description. No photo needed. Then use the drawing or draw again.`
            : fromWords
              ? `We draw ${name} from your description. No photo needed, but one helps even if it's blurry or far away. Then use the drawing or draw again.`
            : dog && sp.new
              ? `Add 1 to 3 photos, or describe ${name} instead. We start drawing ${name} as soon as there's a photo or a description. You only do this once: ${name} looks the same in every book.`
            : sp.new
              ? `Add 1 to 3 photos. We start drawing ${name} as soon as they're added. Then use the drawing or draw again. You only do this once: ${name} looks the same in every book.`
              : joinsBooks
                ? `We turn a few photos of ${name} into an illustrated character, then draw that same character whenever ${name} is in a book.`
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
      {sp.characterError && (
        <p className="ss-note ss-note--error" role="alert" data-testid="character-error">
          {sp.characterError.slice(0, 300)}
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
          <h2 className="title">{dog ? "1. Photos or a description" : "1. Photos"}</h2>
          {dogBlock && fromWords && <div className="mt-4 border-b border-line pb-5">{dogBlock}</div>}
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
                {(dogLook ? [`Any photo of ${name} helps, even a blurry or faraway one: your description fills in the details. Just no people in it.`] : photoTips(subject)).map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className="mt-3 text-sm text-ink-muted">
                Photos are stored encrypted, location data is removed, and they are only used to draw the character, never the book pages.{" "}
                <Link href="/privacy#photos" className="ss-link">
                  How we handle photos
                </Link>
              </p>
            </div>
          </div>
          {dogBlock && !fromWords && <div className="mt-6 border-t border-line pt-5">{dogBlock}</div>}
        </section>
      )}

      <section className="ss-card scroll-mt-4" id="draw">
        <h2 className="title">2. Draw the character</h2>
        <div className="mt-4">
          <StartSheetForm
            childId={child.id}
            style={HOUSE_STYLE}
            options={cfg.CHARACTER_SHEET_OPTIONS}
            disabled={!canStart}
            again={drafts.length > 0 || approved.length > 0}
            drawing={generating}
            primary={primary === "draw"}
            fromDrawing={fromDrawing ? `There are no photos of ${name} now, so we draw ${name} from the character you chose and change only what you ask. Say what should change, or choose ${outfitWord(pet)}.` : undefined}
            {...(newborn
              ? { outfitLabel: "A sleepsuit or swaddle (optional)", outfitExample: "e.g. a pale yellow sleepsuit with little stars", noteExample: "e.g. less hair, chubbier cheeks", blocked: `Describe how ${name} looks first` }
              : pet
                ? { outfitLabel: "A collar or bandana (optional)", outfitExample: "e.g. a red collar with a little bell", noteExample: "e.g. fluffier fur, floppier ears, a darker nose", ...(dog ? { blocked: `Add a photo or describe ${name}` } : {}) }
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
                    confirmText={`Discard ${s.urls.length > 1 ? "these options? Their pictures" : "this drawing? Its picture"} will be erased.`}
                  />
                )}
              </div>
              {s.note && <p className="body-s mt-1 break-words text-ink-muted">Drawn again with your changes: {s.note}</p>}
              {s.status === "generating" && <DrawingStatus {...characterDrawing(name, cfg.CHARACTER_SHEET_OPTIONS)} startedAt={s.createdAt.toISOString()} />}
              {s.status === "failed" && <p className="ss-note ss-note--error mt-2">This try didn&apos;t work: {(s.error ?? "unknown error").replace(/\.$/, "")}. Please draw again.</p>}
              {s.status === "draft" && (
                <div className={`mt-3 grid gap-4 ${s.urls.length > 1 ? "sm:grid-cols-3" : "max-w-xl"}`}>
                  {s.urls.map((u, i) => (
                    // Keyed by position, not by the picture's link: a new link only swaps the picture in place.
                    <form key={i} action={approveSheetAction} className="ss-card ss-card--sunk flex flex-col gap-3 p-3">
                      <input type="hidden" name="sheetId" value={s.id} />
                      <input type="hidden" name="childId" value={child.id} />
                      <input type="hidden" name="index" value={i} />
                      <DrawingImage src={u} missing={s.gone[i]} alt={s.urls.length > 1 ? `Character option ${i + 1}` : `${name}'s new character`} className="aspect-[3/2] w-full rounded-[var(--radius-sm)] bg-paper-raised object-cover" />
                      {/* A drawing whose picture is gone can't be the character. */}
                      {!s.gone[i] && <ApproveSheetButton label={s.urls.length > 1 ? `Use option ${i + 1}` : "Use this character"} testId={`approve-${i}`} primary={primary === "use" && s.id === waiting?.id} />}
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
            <div key={s.id} className="space-y-5" data-testid="approved-sheet">
              <div className="grid gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div className="min-w-0">
                  {s.selectedIndex != null && s.urls[s.selectedIndex] && (
                    <>
                      <DrawingImage src={s.urls[s.selectedIndex]} missing={s.gone[s.selectedIndex]} alt={`${name}'s character`} className="w-full rounded-[var(--radius-sm)] bg-paper-sunk ring-1 ring-line" />
                      {s.gone[s.selectedIndex] && (
                        <p className="body-s mt-2 text-ink-muted" data-testid="drawing-missing-help">
                          {canDrawAgain ? `Draw ${name} again above to make a new character.` : `Add a photo of ${name} above, then draw again to make a new character.`}
                        </p>
                      )}
                    </>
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
                  {s.bible && (
                    <div className="mt-4" data-testid="bible-summary">
                      <p className="label">How we describe {name} to the artist</p>
                      <dl className="body-s mt-2 space-y-1.5">
                        {bibleFields
                          .filter((f) => s.bible?.[f.key])
                          .map((f) => (
                            <div key={f.key}>
                              <dt className="inline font-semibold">{f.label}:</dt> <dd className="inline break-words">{s.bible?.[f.key]}</dd>
                            </div>
                          ))}
                      </dl>
                    </div>
                  )}
                </div>
              </div>
              {(s.bible || s.bibleStatus === "failed") && (
                <Disclosure
                  defaultOpen={s.bibleStatus === "failed"}
                  className="border-t border-line pt-4"
                  summaryClassName="ss-summary body-s font-semibold text-delft"
                  summary={pet ? "Fix a detail: coat, markings, collar and more" : newborn ? "Fix a detail: hair, eyes, sleepsuit and more" : "Fix a detail: hair, glasses, outfit and more"}
                >
                  <div className="body-s my-3 max-w-3xl space-y-2 text-ink-muted" data-testid="bible-explainer">
                    <p>
                      These words go to the artist with {name}&apos;s drawing for every picture, so {name} looks the same on every page.
                    </p>
                    <ul className="list-disc space-y-1 pl-5">
                      <li>Fix any word that doesn&apos;t match the drawing, {pet ? "like the wrong coat color or a collar that isn't there" : newborn ? "like the wrong hair or eye color" : "like the wrong eye color or glasses that aren't there"}.</li>
                      <li>
                        Saving changes every picture drawn from now on, in every book with {name}: new books, pages still to be drawn, and any page or cover you redraw. Pictures already drawn stay as they are until you redraw them.
                      </li>
                      <li>The drawing itself doesn&apos;t change. To change how {name} looks, use Draw again in step 2 and say what should change.</li>
                      <li>Keep the words true to the drawing. If they disagree (red hair here but brown hair in the drawing), pictures can come out mixed.</li>
                    </ul>
                  </div>
                  <BibleForm childId={child.id} sheetId={s.id} bible={s.bible ?? emptyBible} pet={pet} newborn={newborn} />
                </Disclosure>
              )}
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
        {approved.length > 0 &&
          (petStar || grandStar ? (
            // A pet can star in its own adventure, and a grandparent in their own story, or join a child's book.
            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2">
              <Link href={`/books/new?childId=${child.id}`} className="ss-btn ss-btn--primary h-auto min-h-[52px] max-w-full py-3 text-center" data-testid={petStar ? "pet-star-book" : "grandparent-star-book"}>
                Make a book starring {name} →
              </Link>
              <Link href="/books/new" className="ss-link inline-flex min-h-11 items-center">
                or add {name} to a child&apos;s book
              </Link>
            </div>
          ) : (
            <Link href={joinsBooks ? "/books/new" : `/books/new?childId=${child.id}`} className="ss-btn ss-btn--primary mt-6 h-auto min-h-[52px] max-w-full py-3 text-center">
              {joinsBooks ? `Add ${name} to a child’s book →` : `Make a book with ${name} →`}
            </Link>
          ))}
      </section>

      {books.length > 0 && (
        <section aria-labelledby="books-with">
          <h2 id="books-with" className="title break-words">
            Books with {name}
          </h2>
          <ul className="mt-3 space-y-2">
            {books.map((b) => (
              <li key={b.id}>
                <Link
                  href={`/books/${b.id}`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[var(--radius-md)] bg-paper-raised px-4 py-3 ring-1 ring-line hover:bg-paper-sunk"
                >
                  <span className="min-w-0 break-words font-display">{b.title ?? b.preview?.title ?? "New story"}</span>
                  <span className={bookStatusPill(b.status)}>{bookStatusLabel(b.status)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Deleting someone is rare: it sits closed at the foot of the page (open after a mistyped name). */}
      <Disclosure defaultOpen={!!sp.deleteError} className="border-t border-line pt-4" summaryClassName="ss-summary body-s font-semibold text-ink-muted" summary={`Delete ${child.firstName}`}>
        <div className="ss-card ss-card--sunk mt-3">
          <h2 className="title break-words">Delete {child.firstName} and everything about them</h2>
          <p className="body-s mt-1 text-ink-muted">This permanently removes this profile, all photos, character art, books and pages from storage and the database. It cannot be undone.</p>
          <form action={deleteChildAction} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <input type="hidden" name="id" value={child.id} />
            <input name="confirmName" placeholder={`Type "${child.firstName}" to confirm`} aria-label={`Type ${child.firstName} to confirm`} className="ss-input min-w-0 sm:max-w-xs" autoComplete="off" />
            <button className="ss-btn ss-btn--danger">Delete everything</button>
          </form>
          {sp.deleteError && (
            <p className="ss-note ss-note--error mt-3" role="alert">
              {NOT_DELETED[sp.deleteError as NotDeleted] ?? "The name didn't match, so nothing was deleted."}
            </p>
          )}
        </div>
      </Disclosure>
    </div>
  );
}
