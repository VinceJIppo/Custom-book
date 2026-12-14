import Link from "next/link";
import { PhotoDropZone } from "@/components/PhotoDrop";
import { Star } from "@/components/brand/Star";
import { nameList } from "@/lib/familyPhotos/checks";
import { FAMILY_CONSENT_HREF, FAMILY_PHOTOS_GUIDANCE, consentParts } from "@/lib/familyPhotos/contract";

/** Said when the finder can't run in this browser (no WebAssembly, the files didn't load, or it stopped working). */
export const CANT_LOOK = "This browser can't look through photos here.";

export interface StartViewProps {
  mode: "start" | "resume";
  head: React.ReactNode;
  names: string[];
  /** State A's made note (1.1); [] for none. */
  madeIds: string[];
  consent: boolean;
  ready: boolean;
  engineState: string;
  runError: string | null;
  fileInput: React.ReactNode;
  oneAtATime: React.ReactNode;
  maxPhotos: number;
  onConsent: (v: boolean) => void;
  onPickUp: () => void;
  onStartOver: () => void;
  onPhotos: (f: File[]) => void;
  busy: boolean;
}

/**
 * The first screen of "Add your family from photos" (no hooks): State A, the permission box and
 * Choose photos, or State A2, a sort to pick up (Pick up or Start over). One persimmon either way.
 */
export function StartView(p: StartViewProps) {
  if (p.mode === "resume") {
    return (
      <>
        {p.head}
        <p className="ss-note" role="status" data-testid="resume-note">
          {p.names.length ? `You were part way through: ${nameList(p.names)}.` : "You were part way through adding your family."}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="ss-btn ss-btn--primary w-full sm:w-auto" disabled={!p.ready || p.busy} onClick={p.onPickUp} data-testid="pick-up">
            <Star />
            Pick up
          </button>
          <button type="button" className="ss-btn ss-btn--secondary w-full sm:w-auto" disabled={!p.ready || p.busy} onClick={p.onStartOver} data-testid="start-over">
            Start over
          </button>
        </div>
      </>
    );
  }

  const [before, link, after] = consentParts();
  return (
    <>
      {p.head}
      <PhotoDropZone onPhotos={p.onPhotos} enabled={p.consent && p.ready && p.engineState !== "failed"} className="space-y-4 p-2" testId="family-photos-drop">
        {p.madeIds.length > 0 && (
          <p className="ss-note" role="status" data-testid="made-note">
            You just made characters from photos.{" "}
            <Link href={`/family/ready?people=${p.madeIds.join(",")}`} className="ss-link">
              See your characters
            </Link>
          </p>
        )}
        <p className="body-s text-ink-muted">{FAMILY_PHOTOS_GUIDANCE}</p>
        <label className="ss-option body-s">
          <input
            type="checkbox"
            name="consent"
            checked={p.consent}
            disabled={!p.ready}
            onChange={(e) => p.onConsent(e.currentTarget.checked)}
            className="ss-check mt-0.5 shrink-0"
            data-testid="family-photos-consent"
          />
          <span>
            {before}
            <Link href={FAMILY_CONSENT_HREF} className="ss-link">
              {link}
            </Link>
            {after}
          </span>
        </label>
        {p.runError && (
          <p className="ss-note ss-note--error" role="alert" data-testid="run-error">
            {p.runError}
          </p>
        )}
        {p.engineState === "failed" ? (
          <p className="ss-note" role="status">
            {CANT_LOOK} {p.oneAtATime}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            {p.fileInput}
            {p.oneAtATime}
          </div>
        )}
        {p.engineState === "slow" && (
          <p className="body-s text-ink-muted" role="status" data-testid="slow-load">
            The photo finder is taking a while to load. Choose your photos and we&apos;ll keep trying.
          </p>
        )}
        <p className="body-s text-ink-muted">
          Up to {p.maxPhotos} photos<span className="hidden pointer-fine:inline">. Or drag them here</span>.
        </p>
      </PhotoDropZone>
    </>
  );
}
