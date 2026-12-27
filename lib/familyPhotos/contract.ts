/**
 * The family photo sorter ("Add your family from photos", open to every signed-in parent): the one contract between the server
 * (lib/familyPhotos/service.ts, app/family/photos/actions.ts), the pure client logic
 * (lib/familyPhotos/picker.ts, checks.ts, draft.ts, recut.ts, photoKey.ts,
 * components/familyPhotos/checkQueue.ts) and the screen (components/familyPhotos/*.tsx).
 * Plain values, types and Zod schemas only, safe in the browser and on the server.
 *
 * Nothing here describes a face beyond a box in photo pixels, and nothing ever compares two faces.
 */
import { z } from "zod";
import { FAMILY_MAX_ROWS, READY_MAX_PEOPLE, type FamilySaved, type FamilyState, type Who } from "../family";
import type { Box } from "./types";

// ---------------------------------------------------------------- the permission box

export const FAMILY_CONSENT_SCOPE = "family-photos";
/**
 * A run whose ConsentRecord has another version can't be used (CONSENT_STALE: "This page has changed. Please reload it and tick the box again.").
 * family-photos-1 (to December 20, 2026) ended "as Photo privacy explains." and linked to /photo-privacy; that page is now the
 * privacy policy, and its section on the sorter is FAMILY_CONSENT_HREF.
 */
export const FAMILY_CONSENT_VERSION = "family-photos-2";
/** The exact words agreed to (design 4.1). The server hashes these, never words sent by a browser. */
export const FAMILY_CONSENT_WORDS =
  "I am the parent or legal guardian of each child I add from these photos, or I have permission from their parent or legal guardian, and each grown-up I add is me or has given me permission. I understand that StoryStar’s software finds the faces and dogs in the photos I choose on this device, and that only the photos cut out for the people and dogs I add are sent to StoryStar, checked by Anthropic’s Claude and drawn by Google’s Gemini, as our privacy policy explains.";
/** The words of FAMILY_CONSENT_WORDS shown as a link to FAMILY_CONSENT_HREF. */
export const FAMILY_CONSENT_LINK = "privacy policy";
/** The privacy policy's section on adding your family from photos (app/privacy/page.tsx, id "family-photos"). */
export const FAMILY_CONSENT_HREF = "/privacy#family-photos";
/** The line above the box (guidance, not part of what is agreed to). */
export const FAMILY_PHOTOS_GUIDANCE = "Please add photos of your own family, and leave out photos of other people’s children where you can.";

/** FAMILY_CONSENT_WORDS split around the link. */
export function consentParts(): [before: string, link: string, after: string] {
  const at = FAMILY_CONSENT_WORDS.lastIndexOf(FAMILY_CONSENT_LINK);
  return [FAMILY_CONSENT_WORDS.slice(0, at), FAMILY_CONSENT_LINK, FAMILY_CONSENT_WORDS.slice(at + FAMILY_CONSENT_LINK.length)];
}

// ---------------------------------------------------------------- limits and timings

/** Photos per person or dog (the server's MAX_PHOTOS). */
export const CARD_PHOTOS = 3;
/** Checked crops one run may hold: everyone on one "Your new characters" page with 3 photos each. */
export const FAMILY_CROPS_MAX = READY_MAX_PEOPLE * CARD_PHOTOS;
/** A card's faces are checked once its face list (and chips) stayed the same this long. */
export const CHECK_DEBOUNCE_MS = 1500;
/** Another paid call of this account is running: wait this long, up to BUSY_RETRIES times. */
export const BUSY_RETRY_MS = 2000;
export const BUSY_RETRIES = 3;
/** "Moved to Leo. Undo" stays this long. */
export const UNDO_MS = 8000;
/** The draft is saved this long after the last change. */
export const DRAFT_SAVE_MS = 2000;
/** In UTF-8 bytes of the draft's JSON (jsonBytes), on both sides. */
export const FAMILY_DRAFT_MAX_BYTES = 32 * 1024;
/** Signed links to staged crops (lib/storage). */
export const CROP_URL_SECONDS = 300;
/** A run made this recently shows "You just made characters from photos" on State A. */
export const MADE_RECENTLY_MS = 30 * 60_000;

/** UTF-8 bytes of JSON.stringify(v): how the draft limit is measured in the browser and on the server. */
export function jsonBytes(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v)).length;
}

// ---------------------------------------------------------------- ids

export const CROP_ID = /^[0-9a-f]{32}$/;
export const PHOTO_KEY = /^[0-9a-f]{64}$/;
export const SLOT = /^c[1-9][0-9]{0,2}$/;
export const ROUND_KEY = /^r[0-9a-z]{16}$/;
export const RUN_ID = /^[a-z0-9]{20,40}$/;

// ---------------------------------------------------------------- server results

/** Whose photo a check is for: from the card's chip ("pet" for a dog card). */
export type CheckSubject = "child" | "grownup" | "pet";

export interface CheckPlan {
  /** Photo checks this account may still start this hour; null when no limit applies (admins, the mock checker). */
  checksLeft: number | null;
  /** ISO time when the next check is allowed, while checksLeft is 0; else null. Never guessed: from the rate events. */
  nextCheckAt: string | null;
  /** Free drawings left now; null when there is no such limit (paying customers, admins). */
  drawingsCovered: number | null;
}

/** Where the checker saw the main face (or animal), in fractions of the crop that was sent. */
export interface CropHint {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** unavailable: photo checks are paused on our side (the AI service refused StoryStar's account): no "Check again", and the queue sends no more. */
export type CheckFailReason = "refused" | "unreadable" | "busy" | "hourly" | "daily" | "allowance" | "failed" | "unavailable" | "run" | "full";

export type CheckCropResult =
  | { ok: true; cropId: string; plan: CheckPlan }
  | { ok: false; reason: CheckFailReason; message: string; problems: string[]; crop?: CropHint; plan: CheckPlan | null };

export type StartRunResult = { ok: true; runId: string } | { ok: false; message: string };
export type SaveDraftResult = { ok: true } | { ok: false; message: string; gone: boolean };
export type ResumeResult = { ok: true; draft: FamilyDraft; urls: Record<string, string>; plan: CheckPlan } | { ok: false; message: string };
/** What /family/photos passes to the screen when the account has a sort to pick up. */
export interface ResumeOffer {
  runId: string;
  names: string[];
}
/** What /family/photos reads once (openRunForPage). */
export interface PageOffer {
  /** An open, unexpired run with a draft: State A2. */
  resume: ResumeOffer | null;
  /** When there is nothing to pick up: the profiles of the newest run made in the last MADE_RECENTLY_MS; else []. */
  madeIds: string[];
}
export type MakeResult = FamilyState;
/** The root's data-draft: pending while the draft on screen differs from the last one saved. */
export type DraftSaveState = "idle" | "pending" | "saving" | "saved" | "error";

// ---------------------------------------------------------------- the draft (saved to the run)

const Count = z.number().int().min(0).max(100_000);
const Px = z.number();
export const BoxSchema = z.object({ x: Px.min(0).max(100_000), y: Px.min(0).max(100_000), w: Px.positive().max(100_000), h: Px.positive().max(100_000) });
/** "" when the browser couldn't make a photo key (no WebCrypto). */
export const PhotoKeySchema = z.union([z.literal(""), z.string().regex(PHOTO_KEY)]);
export const FaceRefSchema = z.object({ photoKey: PhotoKeySchema, box: BoxSchema });
export const DraftPickSchema = FaceRefSchema.extend({ cropId: z.string().regex(CROP_ID) });
const LookValue = z.string().max(40).optional();
export const BabyLookDraftSchema = z.object({
  hairAmount: LookValue,
  hairColor: LookValue,
  hairTexture: LookValue,
  eyeColor: LookValue,
  skinTone: LookValue,
  details: z.string().max(160).optional(),
});
export type BabyLookDraft = z.infer<typeof BabyLookDraftSchema>;

/** The person chips on the sorter (WHO without the pets). */
export const PERSON_WHO = ["girl", "boy", "baby", "mom", "dad", "grandma", "grandpa", "aunt", "uncle", "grownup"] as const satisfies readonly Who[];
export type PersonWho = (typeof PERSON_WHO)[number];

export const SavedSchema = z.object({
  key: z.string().regex(SLOT),
  id: z.string().min(8).max(40),
  name: z.string().max(40),
  kind: z.enum(["child", "grownup", "pet"]),
  newborn: z.boolean().optional(),
  photo: z.enum(["none", "drawing", "added", "notStarted", "fix", "pending"]),
  note: z.string().max(300).optional(),
}) satisfies z.ZodType<FamilySaved>;

export const DraftCardSchema = z.object({
  key: z.string().regex(SLOT),
  kind: z.enum(["person", "dog"]),
  name: z.string().max(40),
  who: z.enum(PERSON_WHO).nullable(),
  age: z.number().int().min(1).max(12).nullable(),
  relationship: z.string().max(40),
  pronouns: z.enum(["he", "she"]).nullable(),
  babyLook: BabyLookDraftSchema,
  /** Passed picks only, in order (the first is the main photo). */
  picks: z.array(DraftPickSchema).max(CARD_PHOTOS),
  /**
   * The card's other faces whose check hadn't answered yet (not sent, being checked, or waiting for
   * the hourly check limit): no crop, only where they are, so they are checked once their photo is
   * chosen again. Left out when there are none.
   */
  unchecked: z.array(FaceRefSchema).max(CARD_PHOTOS).optional(),
  babyFaces: z.array(FaceRefSchema).max(CARD_PHOTOS),
  savedId: z.string().min(8).max(40).optional(),
});
export type DraftCard = z.infer<typeof DraftCardSchema>;

export const DraftStatsSchema = z.object({ photosLooked: Count, facesFound: Count, facesTooSmall: Count, dogsFound: Count, faceMoves: Count });
export type DraftStats = z.infer<typeof DraftStatsSchema>;

export const FamilyDraftSchema = z
  .object({
    v: z.literal(1),
    next: z.number().int().min(1).max(999),
    cards: z.array(DraftCardSchema).max(READY_MAX_PEOPLE),
    saved: z.array(SavedSchema).max(READY_MAX_PEOPLE),
    rounds: z.array(z.object({ roundKey: z.string().regex(ROUND_KEY), slots: z.array(z.string().regex(SLOT)).min(1).max(FAMILY_MAX_ROWS) })).max(8),
    stats: DraftStatsSchema,
  })
  .superRefine((d, ctx) => {
    if (new Set(d.cards.map((c) => c.key)).size !== d.cards.length) ctx.addIssue({ code: "custom", path: ["cards"], message: "Card keys repeat." });
  });
export type FamilyDraft = z.infer<typeof FamilyDraftSchema>;

/** The names typed so far, in card order, without repeats (for "You were part way through: ..."). */
export function draftNames(d: FamilyDraft): string[] {
  const out: string[] = [];
  for (const c of d.cards) {
    const n = c.name.trim();
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

// ---------------------------------------------------------------- Make

export const MakePersonSchema = z.object({
  slot: z.string().regex(SLOT),
  kind: z.enum(["child", "grownup", "pet"]),
  firstName: z.string().max(40),
  newborn: z.boolean().optional(),
  babyLook: BabyLookDraftSchema.optional(),
  age: z.number().int().min(1).max(12).optional(),
  pronouns: z.enum(["he", "she"]).optional(),
  relationship: z.string().max(40).optional(),
  species: z.literal("Dog").optional(),
  /** Staged crops in order, the main photo first (the server refuses more than CARD_PHOTOS). */
  cropIds: z.array(z.string().regex(CROP_ID)).max(10),
});
export type MakePerson = z.infer<typeof MakePersonSchema>;

export const MakeInputSchema = z
  .object({
    roundKey: z.string().regex(ROUND_KEY),
    /** The last round of this Make: the server then deletes the unused crops and the draft, and closes the run. */
    final: z.boolean(),
    /** The server refuses more than FAMILY_MAX_ROWS. */
    people: z.array(MakePersonSchema).min(1).max(24),
  })
  .superRefine((m, ctx) => {
    if (new Set(m.people.map((p) => p.slot)).size !== m.people.length) ctx.addIssue({ code: "custom", path: ["people"], message: "Slots repeat." });
  });
export type MakeInput = z.infer<typeof MakeInputSchema>;

// ---------------------------------------------------------------- the screen's state (lib/familyPhotos/picker.ts)

/** Where a picked face's check is. */
export type PickStatus = "unchecked" | "queued" | "checking" | "passed" | "waiting" | "error";

/** A face (or dog) found in this visit, by its box. */
export interface Face {
  /** The grid id in this visit (`${photo}-f${n}`, `${photo}-d${n}`); when restored and not on the grid yet, `s-${cropId}` for a pick, `u-${cardKey}-${n}` for a pick not checked yet and `b-${cardKey}-${n}` for a baby face (unique; bind replaces them). */
  id: string;
  /** The File's index in this visit; -1 when restored and not on the grid yet. */
  photo: number;
  /** lib/familyPhotos/photoKey.ts; "" when unknown. */
  photoKey: string;
  /** In the photo's own pixels. */
  box: Box;
}

/** A face (or dog) on a card: what will be checked, kept and drawn from. */
export interface Pick extends Face {
  status: PickStatus;
  /** The staged crop once its check passed. */
  cropId: string | null;
  /** waiting: when more checks are allowed (ISO, always from the server). */
  waitUntil?: string;
  /** error: what to say on the card. */
  note?: string;
  /** error: true when "Check again" can help (busy, failed, daily cap, free allowance, a failed cut); false for an ended, too old or full run and an unreadable crop. */
  retry?: boolean;
  /** error: photo checks are paused on our side (CheckFailReason "unavailable"): nothing is wrong with the photo. */
  paused?: true;
}

/** A face whose check said no in this visit: greyed out, so it is never paid for twice. */
export interface RefusedFace extends Face {
  cardKey: string;
  message: string;
}

export type CardKind = "person" | "dog";

export interface Card {
  /** "c1", "c2"... (SLOT): the server's familySlot. */
  key: string;
  kind: CardKind;
  /** At most CARD_PHOTOS, each from a different photo. */
  picks: Pick[];
  name: string;
  who: PersonWho | null;
  age: number | null;
  /** Typed for "Someone else". */
  relationship: string;
  /** "Someone else" and Baby: picked; the other chips say it themselves. */
  pronouns: "he" | "she" | null;
  /** Baby: what BabyLookFields holds. */
  babyLook: BabyLookDraft;
  /** Baby: the faces tapped for the baby. Never cut, checked, sent or kept. */
  babyFaces: Face[];
  /** The profile made for this card; it is then never sent again. */
  savedId?: string;
}

export type CardFields = { name?: string; who?: PersonWho | null; age?: number | null; relationship?: string; pronouns?: "he" | "she" | null };

/** The last move, new person or join, while "Moved to Leo. Undo" shows. */
export type UndoEntry =
  | { token: number; kind: "move"; text: string; pickId: string; from: string; fromIndex: number; to: string; newCard: boolean }
  | {
      token: number;
      kind: "join";
      text: string;
      /** The card joined into the other, as it was. */
      from: Card;
      fromIndex: number;
      into: string;
      /** Fields `into` took from `from` because its own were empty. */
      filled: CardFields;
      /** Picks left out by the join (same photo, or over CARD_PHOTOS): their crops are dropped when the entry ends without Undo. */
      leftOut: Array<{ pick: Pick; card: string; index: number }>;
    };

export interface PickerState {
  cards: Card[];
  /** The card new taps go to. */
  open: string | null;
  /** The number in the next card's key. */
  next: number;
  refused: RefusedFace[];
  undo: UndoEntry | null;
  undoSeq: number;
  /** Moves, new persons and joins made (FamilyPhotoRun.faceMoves; no face data). */
  moves: number;
  /** Make rounds sent, so a retry after a reload reuses its key. */
  rounds: Array<{ roundKey: string; slots: string[] }>;
}

export type PickResult =
  | { status: "passed"; cropId: string }
  | { status: "refused"; message: string }
  | { status: "waiting"; until: string }
  /** paused: photo checks are paused on our side ("unavailable"), so the card doesn't ask for another photo. */
  | { status: "error"; note: string; retry: boolean; paused?: true };

export type PickerAction =
  | { type: "tap"; kind: CardKind; pick: Face; target?: number }
  | { type: "close" }
  | { type: "open"; key: string }
  | { type: "name"; key: string; name: string }
  | { type: "who"; key: string; who: PersonWho }
  | { type: "age"; key: string; age: number }
  | { type: "relationship"; key: string; relationship: string }
  | { type: "pronouns"; key: string; pronouns: "he" | "she" }
  | { type: "babyLook"; key: string; look: BabyLookDraft }
  | { type: "removePhoto"; key: string; id: string }
  | { type: "leaveOut"; key: string }
  | { type: "saved"; ids: Record<string, string> }
  | { type: "move"; id: string; to: string }
  | { type: "newPerson"; id: string }
  | { type: "leaveOutFace"; id: string }
  | { type: "useFirst"; id: string }
  | { type: "join"; from: string; into: string }
  | { type: "undo"; token: number }
  | { type: "undoExpired"; token: number }
  | { type: "queued"; ids: string[] }
  | { type: "checking"; id: string }
  /** face: the face the check was for (the hook keeps it per job), so a refusal for a pick that left its card is still remembered. */
  | { type: "checked"; id: string; result: PickResult; face?: Face }
  | { type: "retry"; key: string }
  | { type: "restore"; state: PickerState }
  | { type: "bind"; faces: Face[] }
  | { type: "round"; roundKey: string; slots: string[] };

export type TapOutcome =
  /** It is on an unsaved card: the face menu opens for it. */
  | { does: "menu"; key: string; id: string }
  | { does: "add"; key: string }
  | { does: "new"; key: string }
  | { does: "nothing" };

export type Missing = "name" | "who" | "age" | "relationship" | "pronouns" | "look" | "photo";
/** After the check queue is idle: why a complete card still can't be made. pending: a pick is still unchecked, queued or checking (check again, never "refused"). */
export type Unready = "pending" | "refused" | "waiting" | "error";

export type PillKind = "working" | "ready" | "attention";
export const PILL_TEXT: Record<PillKind, string> = { working: "Checking photos", ready: "Photos ready", attention: "Pick another photo" };
export interface CardCheck {
  pill: PillKind | null;
  note: string | null;
  /** Some pick couldn't be checked for a moment: show "Check again". */
  canRetry: boolean;
  /** Photo checks are paused on our side and nothing on the card passed or was refused: no pill, and no call for more photos (each would get the same note). */
  paused?: true;
}

// ---------------------------------------------------------------- the check queue (components/familyPhotos/checkQueue.ts)

export interface CheckJob {
  pickId: string;
  subject: CheckSubject;
  /** Cuts the crop (FaceEngine.cut). */
  cut: () => Promise<Blob>;
  /** A tighter crop around the checker's main face or animal, or null when none is worth a check (lib/familyPhotos/recut.ts). */
  recut?: (hint: CropHint) => Promise<Blob | null>;
}

export interface CheckQueueDeps {
  /** checkCropAction with the run id. */
  send: (subject: CheckSubject, jpeg: Blob) => Promise<CheckCropResult>;
  update: (pickId: string, result: PickResult | { status: "checking" }) => void;
  plan: (plan: CheckPlan) => void;
  /** Injectable for tests. Defaults: setTimeout and Date.now. */
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface CheckQueue {
  /** FIFO; a pickId already queued or in flight is ignored. While paused for the hourly limit, the job gets the paused job's `waiting {until}` at once. While stopped, it gets the stop's error at once, with no request. */
  add(job: CheckJob): void;
  /** Drops a queued job (an in-flight one still reports its result). */
  cancel(pickId: string): void;
  has(pickId: string): boolean;
  /** Queued plus in flight. */
  pending(): number;
  /** Resolves when nothing is queued or in flight, or the queue is waiting for the hourly limit. */
  idle(): Promise<void>;
  /** After a stop (daily cap, free allowance, run gone): send again. */
  resume(): void;
  dispose(): void;
}
