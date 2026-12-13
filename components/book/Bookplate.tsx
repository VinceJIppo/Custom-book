/**
 * "This book belongs to": the bookplate at the front of every book, in StoryStar's own look like
 * the "Our story" page at the back (the same piped frame, paper and ink). The name is written by
 * hand in the brand's script, in its ballet-deep pink, with a looping underline and a star (the
 * brand keeps its script for names and sign-offs). With no name (a pet's own book with no child
 * in it) it leaves a line to write one on.
 */

/** Sacramento writes about this wide per letter, in ems (measured; a little to spare). */
const SCRIPT_EM_PER_LETTER = 0.46;
/** The room the name has across the plate, in inches. */
const NAME_ROOM_IN = 4.6;
const NAME_MAX_IN = 1.05;
const NAME_MIN_IN = 0.42;

/**
 * The name as the bookplate writes it. One typed all in capitals is written as a name (OLIVER as
 * Oliver): the script's capitals are wide swashes, never for whole words (the brand never sets it
 * in capitals).
 */
export function bookplateName(name: string): string {
  const raw = name.trim().replace(/\s+/g, " ");
  return /\p{Ll}/u.test(raw) ? raw : raw.replace(/\p{L}+/gu, (w) => w[0] + w.slice(1).toLocaleLowerCase());
}

/** How big the name is written, in inches: as big as it fits on one line, within bounds. */
export function bookplateNameSize(name: string): number {
  // Capitals are about twice as wide as small letters in this script.
  const trimmed = name.trim();
  const letters = Math.max(1, trimmed.length + (trimmed.match(/\p{Lu}/gu)?.length ?? 0));
  return Math.max(NAME_MIN_IN, Math.min(NAME_MAX_IN, NAME_ROOM_IN / (SCRIPT_EM_PER_LETTER * letters)));
}

export function BookplateContent({ name }: { name: string }) {
  const written = bookplateName(name);
  return (
    <div className="bk-plate" data-testid="bookplate">
      <div className="bk-plate-frame">
        <div className="bk-plate-inner">
          <div className="bk-plate-stars" aria-hidden>
            ✦ ✧ ✦
          </div>
          <p className="bk-plate-heading">This book belongs to</p>
          {written ? (
            <p className="bk-plate-name" style={{ fontSize: `calc(var(--in) * ${bookplateNameSize(written).toFixed(3)})` }} data-testid="bookplate-name">
              {written}
            </p>
          ) : (
            <div className="bk-plate-blank" />
          )}
          {/* A hand-drawn underline that loops once and ends in a star. */}
          <svg className="bk-plate-swash" viewBox="0 0 320 44" aria-hidden>
            <path d="M8 26 C 58 12, 104 34, 150 24 S 214 6, 238 20 C 250 28, 240 38, 230 32 C 222 26, 236 16, 262 18 L 286 19" fill="none" stroke="var(--bk-brand-ballet-deep)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            <path
              transform="translate(302 18) scale(0.95)"
              d="M0.06,-10.12 L3.19,-4.30 L9.77,-3.06 L4.71,1.53 L6.11,8.47 L0.05,5.41 L-5.81,8.10 L-4.97,1.60 L-9.07,-2.88 L-2.95,-4.15Z"
              fill="var(--bk-brand-buttercup)"
              stroke="var(--bk-brand-buttercup)"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );
}
