import { moderate } from "../safety/moderate";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { getStorage, keys } from "../storage";
import {
  HairLengthSchema,
  ChildProfileInputSchema,
  ChildSnapshotSchema,
  GrownUpInputSchema,
  PetInputSchema,
  babyLookText,
  parseBabyLook,
  type ChildProfileInput,
  type GrownUpInput,
  type PetInput,
} from "../schemas/child";
import { checkFieldsForProtectedNames } from "../safety/protectedNames";
import { log } from "../log";
import { closeCheckouts } from "../orders/closeCheckouts";
import { isChipWord, PET_CHIPS, RELATIONSHIP_SUGGESTIONS } from "../family";
import { WRITTEN } from "../books/storyCounts";

export type FieldErrors = Record<string, string>;
export type SaveResult = { ok: true; id: string } | { ok: false; errors: FieldErrors; message?: string; suggestedThemeIds?: string[] };

/** Validate, moderate and check for protected names. Shared by create and update. */
export async function validateChildInput(raw: unknown, userId?: string): Promise<{ ok: true; data: ChildProfileInput } | Extract<SaveResult, { ok: false }>> {
  const parsed = ChildProfileInputSchema.safeParse(raw);
  if (!parsed.success) {
    const errors: FieldErrors = {};
    for (const i of parsed.error.issues) errors[i.path.join(".")] ??= i.message;
    return { ok: false, errors, message: "Please fix the highlighted fields." };
  }
  // A newborn has age 0 and a baby look; anyone else has neither (whatever else was sent).
  const d: ChildProfileInput = parsed.data.newborn
    ? { ...parsed.data, newborn: true, age: 0 }
    : { ...parsed.data, newborn: undefined, babyLook: undefined };
  // Names (child, pet, friends) are never checked: a real child can be called Elsa.
  const protectedHit = checkFieldsForProtectedNames({
    "favorites.colors": d.favorites.colors,
    "favorites.animals": d.favorites.animals,
    "favorites.foods": d.favorites.foods,
    "favorites.activities": d.favorites.activities,
    petType: d.petType,
    lesson: d.lesson,
    "babyLook.details": d.babyLook?.details,
  });
  if (protectedHit) {
    return {
      ok: false,
      errors: { [protectedHit.field]: protectedHit.match.message },
      message: protectedHit.match.message,
      suggestedThemeIds: protectedHit.match.suggestedThemeIds,
    };
  }
  // One paid word check per save, over every free-text field.
  const freeText = [...Object.values(d.favorites).flat(), d.petType, d.lesson, d.babyLook?.details].filter(Boolean).join(". ");
  const mod = await moderate(freeText, userId ? { userId } : undefined);
  if (!mod.ok) return { ok: false, errors: {}, message: mod.message };
  return { ok: true, data: d };
}

function toRow(d: ChildProfileInput) {
  const baby = d.newborn ? d.babyLook : undefined;
  return {
    firstName: d.firstName,
    nickname: d.nickname ?? null,
    age: baby ? 0 : d.age,
    pronouns: d.pronouns,
    favorites: d.favorites as unknown as Prisma.InputJsonValue,
    petName: d.petName ?? null,
    petType: d.petType ?? null,
    friends: d.friends as unknown as Prisma.InputJsonValue,
    lesson: d.lesson ?? null,
    // A newborn is drawn from their look; unticking newborn clears both.
    newborn: !!baby,
    babyLook: baby ? (baby as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    look: baby ? babyLookText(baby) : null,
  };
}

/** The write for a checked child, so several people can be saved together (lib/children/family.ts). */
/** Ties a profile made from "Add your family from photos" to its permission, run and card. */
export interface ProfileLink {
  consentRecordId: string;
  familyRunId: string;
  familySlot: string;
  guardianConsentAt: Date | null;
}

export function insertChild(userId: string, d: ChildProfileInput, link?: ProfileLink) {
  return db.childProfile.create({ data: { userId, ...toRow(d), ...(link ?? {}) } });
}

export async function createChild(userId: string, raw: unknown): Promise<SaveResult> {
  const v = await validateChildInput(raw, userId);
  if (!v.ok) return v;
  const child = await insertChild(userId, v.data);
  return { ok: true, id: child.id };
}

export async function updateChild(userId: string, childId: string, raw: unknown): Promise<SaveResult> {
  const v = await validateChildInput(raw, userId);
  if (!v.ok) return v;
  const before = await db.childProfile.findFirst({ where: { id: childId, userId, kind: "child" }, select: { newborn: true } });
  const row = toRow(v.data);
  const res = await db.childProfile.updateMany({ where: { id: childId, userId, kind: "child" }, data: row });
  if (res.count !== 1) return { ok: false, errors: {}, message: "Child not found." };
  if (before && before.newborn !== row.newborn) {
    // Ticking or unticking newborn changes who is drawn (a baby from the description, or a child from
    // photos). The other one's drawings stop being this child's character (books made earlier keep
    // them), so the next photo starts a drawing and the character page asks for one.
    const next = await db.characterSheet.findFirst({ where: { childId, status: "approved", newborn: row.newborn }, orderBy: { approvedAt: "desc" }, select: { id: true } });
    await db.childProfile.update({ where: { id: childId }, data: { activeCharacterSheetId: next?.id ?? null } });
  }
  return { ok: true, id: childId };
}

/** Grown-ups (parents, grandparents...) who can star in a child's book. */
export async function validateGrownUpInput(raw: unknown, userId?: string): Promise<{ ok: true; data: GrownUpInput } | Extract<SaveResult, { ok: false }>> {
  const parsed = GrownUpInputSchema.safeParse({ ...(raw as object), kind: "grownup" });
  if (!parsed.success) {
    const errors: FieldErrors = {};
    for (const i of parsed.error.issues) errors[i.path.join(".")] ??= i.message;
    return { ok: false, errors, message: "Please fix the highlighted fields." };
  }
  const d = parsed.data;
  const hit = checkFieldsForProtectedNames({ about: d.about, look: d.look });
  if (hit) return { ok: false, errors: { [hit.field]: hit.match.message }, message: hit.match.message, suggestedThemeIds: hit.match.suggestedThemeIds };
  // A relationship from the family page's buttons ("Mom") is our own word: only typed words are checked.
  const text = [isChipWord(d.relationship, RELATIONSHIP_SUGGESTIONS) ? "" : d.relationship, d.about, d.look].filter(Boolean).join(". ");
  if (!text) return { ok: true, data: d };
  const mod = await moderate(text, userId ? { userId } : undefined);
  if (!mod.ok) return { ok: false, errors: {}, message: mod.message };
  return { ok: true, data: d };
}

function grownUpRow(d: GrownUpInput) {
  return {
    kind: "grownup",
    firstName: d.firstName,
    nickname: d.nickname ?? null,
    relationship: d.relationship,
    pronouns: d.pronouns,
    about: d.about ?? null,
    look: d.look ?? null,
    hairLength: d.pronouns === "she" ? (d.hairLength ?? null) : null,
    age: 0,
    favorites: { colors: [], animals: [], foods: [], activities: [] } as unknown as Prisma.InputJsonValue,
    friends: [] as unknown as Prisma.InputJsonValue,
  };
}

/** Saves a grown-up that validateGrownUpInput has already passed (so their words are checked once). */
export function insertGrownUp(userId: string, d: GrownUpInput, link?: ProfileLink) {
  return db.childProfile.create({ data: { userId, ...grownUpRow(d), ...(link ?? {}) } });
}

export async function createGrownUp(userId: string, raw: unknown): Promise<SaveResult> {
  const v = await validateGrownUpInput(raw, userId);
  if (!v.ok) return v;
  const p = await insertGrownUp(userId, v.data);
  return { ok: true, id: p.id };
}

export async function updateGrownUp(userId: string, id: string, raw: unknown): Promise<SaveResult> {
  const v = await validateGrownUpInput(raw, userId);
  if (!v.ok) return v;
  const res = await db.childProfile.updateMany({ where: { id, userId, kind: "grownup" }, data: grownUpRow(v.data) });
  if (res.count !== 1) return { ok: false, errors: {}, message: "Person not found." };
  return { ok: true, id };
}

/** The family's pets: what kind of animal, how they look and what they're like. */
export async function validatePetInput(raw: unknown, userId?: string): Promise<{ ok: true; data: PetInput } | Extract<SaveResult, { ok: false }>> {
  const parsed = PetInputSchema.safeParse({ ...(raw as object), kind: "pet" });
  if (!parsed.success) {
    const errors: FieldErrors = {};
    for (const i of parsed.error.issues) errors[i.path.join(".")] ??= i.message;
    return { ok: false, errors, message: "Please fix the highlighted fields." };
  }
  const d = parsed.data;
  // The pet's name is never checked (a real dog can be called Pluto); what it is and how it looks are.
  // A described dog's look is written from its description, so the description's own words are checked.
  const own = d.petLook;
  const hit = checkFieldsForProtectedNames({
    species: d.species,
    look: own ? undefined : d.look,
    about: d.about,
    "petLook.breed": own?.breed,
    "petLook.colors": own?.colors,
    "petLook.markings": own?.markings,
    "petLook.collar": own?.collar,
    "petLook.details": own?.details,
  });
  if (hit) return { ok: false, errors: { [hit.field]: hit.match.message }, message: hit.match.message, suggestedThemeIds: hit.match.suggestedThemeIds };
  // "Dog" or "Cat" from the family page's buttons is our own word: only typed words are checked.
  const text = [isChipWord(d.species, PET_CHIPS) ? "" : d.species, own ? [own.breed, own.colors, own.markings, own.collar, own.details].filter(Boolean).join(". ") : d.look, d.about].filter(Boolean).join(". ");
  if (!text) return { ok: true, data: d };
  const mod = await moderate(text, userId ? { userId } : undefined);
  if (!mod.ok) return { ok: false, errors: {}, message: mod.message };
  return { ok: true, data: d };
}

function petRow(d: PetInput) {
  return {
    kind: "pet",
    firstName: d.firstName,
    nickname: d.nickname ?? null,
    species: d.species,
    pronouns: d.pronouns,
    look: d.look ?? null,
    // A described dog keeps its description (its look above is written from it); anyone else has none.
    petLook: d.petLook ? (d.petLook as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    about: d.about ?? null,
    age: 0,
    favorites: { colors: [], animals: [], foods: [], activities: [] } as unknown as Prisma.InputJsonValue,
    friends: [] as unknown as Prisma.InputJsonValue,
  };
}

/** Saves a pet that validatePetInput has already passed (so its words are checked once). */
export function insertPet(userId: string, d: PetInput, link?: ProfileLink) {
  return db.childProfile.create({ data: { userId, ...petRow(d), ...(link ?? {}) } });
}

export async function createPet(userId: string, raw: unknown): Promise<SaveResult> {
  const v = await validatePetInput(raw, userId);
  if (!v.ok) return v;
  const p = await insertPet(userId, v.data);
  return { ok: true, id: p.id };
}

export async function updatePet(userId: string, id: string, raw: unknown): Promise<SaveResult> {
  const v = await validatePetInput(raw, userId);
  if (!v.ok) return v;
  const res = await db.childProfile.updateMany({ where: { id, userId, kind: "pet" }, data: petRow(v.data) });
  if (res.count !== 1) return { ok: false, errors: {}, message: "Pet not found." };
  return { ok: true, id };
}

/** Everyone a book can include: the parent's children, grown-ups and pets. */
export async function listPeople(userId: string) {
  return db.childProfile.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
}

export async function getChild(userId: string, childId: string) {
  return db.childProfile.findFirst({ where: { id: childId, userId } });
}

export function childSnapshot(child: NonNullable<Awaited<ReturnType<typeof getChild>>>) {
  return ChildSnapshotSchema.parse({
    id: child.id,
    firstName: child.firstName,
    nickname: child.nickname ?? undefined,
    age: child.age,
    pronouns: child.pronouns,
    favorites: child.favorites,
    petName: child.petName ?? undefined,
    petType: child.petType ?? undefined,
    friends: child.friends,
    lesson: child.lesson ?? undefined,
    newborn: child.newborn || undefined,
    babyLook: child.newborn ? (parseBabyLook(child.babyLook) ?? undefined) : undefined,
    // A pet star (a story made for pets): what kind of animal, and the family's words about it.
    ...(child.kind === "pet"
      ? { kind: "pet" as const, species: child.species ?? undefined, about: child.about ?? undefined, look: child.look ?? undefined, newborn: undefined, babyLook: undefined }
      : {}),
    // A grandparent star (a story made for grandparents): who they are to the grandchildren, and the family's words.
    ...(child.kind === "grownup"
      ? {
          kind: "grownup" as const,
          relationship: child.relationship ?? undefined,
          about: child.about ?? undefined,
          look: child.look ?? undefined,
          hairLength: child.pronouns === "she" ? (HairLengthSchema.safeParse(child.hairLength).data ?? undefined) : undefined,
          newborn: undefined,
          babyLook: undefined,
          petName: undefined,
          petType: undefined,
          lesson: undefined,
        }
      : {}),
  });
}

/**
 * "Delete this child and everything about them": stops their jobs, removes
 * every stored file under the child's prefix, then removes the DB rows
 * (photos, character sheets, books, pages and jobs cascade).
 * Paid print orders are kept as records: their link to the book is cleared
 * and their frozen PDFs (stored under the book's prefix) are deleted with it.
 */
/** Why someone can't be deleted while a book of theirs is paid for and not printed. */
export const WAITING_BOOK = "A book you paid for is still being made, so nothing was deleted. Approve it for printing first, or write to us if you need to cancel.";
/** The other reasons nothing was deleted: a payment that could still go through for a book that would be gone. */
export const NOT_DELETED = {
  order: WAITING_BOOK,
  payment: "A payment for one of these books is still being processed by your bank, so nothing was deleted. Please try again once it clears.",
  service: "We couldn't reach the payment service to close an unfinished checkout, so nothing was deleted. Please try again in a few minutes.",
} as const;
export type NotDeleted = keyof typeof NOT_DELETED;

export async function deleteChildEverything(userId: string, childId: string) {
  const child = await db.childProfile.findFirst({ where: { id: childId, userId }, select: { id: true } });
  if (!child) return { ok: false as const };
  const stop = (reason: NotDeleted) => ({ ok: false as const, reason, message: NOT_DELETED[reason] });
  const bookIds = (await db.book.findMany({ where: { childId }, select: { id: true } })).map((b) => b.id);
  // A book that's paid for and still being made would go too: it's printed or refunded first.
  const waiting = () => db.order.count({ where: { bookId: { in: bookIds }, prepaid: true, printApprovedAt: null, status: { in: ["paid", "disputed"] } } });
  if (await waiting()) return stop("order");
  // Unpaid orders with these books are deleted below. Their checkouts close first, so a payment
  // page left open can't take money for an order that's gone; one paid meanwhile becomes a paid
  // order: a book still to be made then stops the delete, and any other order is kept.
  const unpaidWhere = { OR: [{ bookId: { in: bookIds } }, { items: { some: { bookId: { in: bookIds } } } }], status: { in: ["awaiting_payment", "expired", "payment_failed"] } };
  const unpaid = await db.order.findMany({ where: { ...unpaidWhere, status: { in: ["awaiting_payment", "payment_failed"] } }, select: { checkoutSessionId: true, paymentProvider: true, status: true } });
  try {
    const closed = await closeCheckouts(unpaid.flatMap((o) => (o.checkoutSessionId ? [{ id: o.checkoutSessionId, provider: o.paymentProvider, failed: o.status === "payment_failed" }] : [])));
    // A bank payment still clearing would find its order gone, and nobody would know to send the money back.
    if (closed === "processing") return stop("payment");
  } catch (err) {
    log.warn("Couldn't close the checkouts of a child about to be deleted", { userId, err: err instanceof Error ? err.message : String(err) });
    return stop("service");
  }
  if (await waiting()) return stop("order");
  // Overnight pictures still waiting at the image provider are stopped and deleted there too.
  const { cancelProviderBatches } = await import("../jobs/handlers/batch");
  await cancelProviderBatches({ bookId: { in: bookIds } });
  // The child's books and character drawings: work not yet started never runs; work already
  // running finishes, is still charged, and cleans up after itself.
  await db.generationJob.updateMany({
    where: { OR: [{ bookId: { in: bookIds } }, { childId }], status: { in: ["queued", "running"] } },
    data: { status: "cancelled" },
  });
  let files = await getStorage().deletePrefix(keys.childPrefix(userId, childId));
  // Links to several of an order's books (lib/books/pile.ts) lose this child's presents and the names on them.
  const { dropFromPiles } = await import("../books/pile");
  const piles = await dropFromPiles(userId, bookIds);
  const written = await db.book.count({ where: { childId, ...WRITTEN } });
  // Drawings of them in other clothes that somebody else's book was made with.
  const { dropOutfitDrawings } = await import("../books/outfitDrawings");
  const drawings = (await db.characterSheet.findMany({ where: { childId }, select: { id: true } })).map((d) => d.id);
  files += await dropOutfitDrawings(userId, drawings);
  await db.$transaction([
    ...piles,
    // Unpaid orders with any of these books go (a cart order may hold other books too: it's
    // checked out again without them); paid ones stay as records (their book link and frozen PDFs
    // are removed). The books leave the cart with them.
    db.order.deleteMany({ where: unpaidWhere }),
    db.childProfile.delete({ where: { id: childId } }),
    // An admin's count of the stories written for this account keeps the deleted books' (lib/books/storyCounts.ts).
    db.user.updateMany({ where: { id: userId }, data: { storiesDeleted: { increment: written } } }),
  ]);
  // And once more for a gift link saved on another device while this was going on.
  await Promise.all(await dropFromPiles(userId, bookIds));
  files += await dropOutfitDrawings(userId, drawings).catch((err) => {
    log.warn("Second pass over a deleted person's drawings in other clothes failed", { err: err instanceof Error ? err.message : String(err) });
    return 0;
  });
  // Once more now the rows are gone: a picture a running job stored between the first pass and
  // the delete would otherwise be left behind. A job that stores one after this finds no page
  // or book to save it on and removes it itself.
  files += await getStorage()
    .deletePrefix(keys.childPrefix(userId, childId))
    .catch((err) => {
      log.warn("Second pass over a deleted child's files failed", { err: err instanceof Error ? err.message : String(err) });
      return 0;
    });
  log.info("Deleted child and all data", { files, books: bookIds.length });
  return { ok: true as const, files, books: bookIds.length };
}
