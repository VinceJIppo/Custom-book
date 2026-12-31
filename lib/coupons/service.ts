/**
 * Coupons an admin makes for friends and family: making them, reading a code, and keeping count.
 *
 * Someone opens the coupon's link (or types its code at checkout), and it is saved on their account until
 * they buy. A coupon works once for each account, for as many accounts as it was made for (one for test
 * orders works for that many orders, whoever places them). A checkout holds
 * its place while it can still be paid, so the last use can't be sold twice, and gives it back when it expires.
 */
import crypto from "node:crypto";
import type { Coupon, Prisma } from "@prisma/client";
import { z } from "zod";
import { isAdminEmail } from "../admin";
import { getConfig } from "../config";
import { db } from "../db";
import { startTesting } from "../feedback/testers";
import { log } from "../log";
import { HOUR, hit } from "../rateLimit";
import { CODE_ALPHABET, CODE_LETTERS, codeFrom, COUPON_KINDS, couponLabel, couponPath, readCode, showCode } from "./rules";

export const COUPON_LIMITS = { note: 80, uses: 100, amountUsd: 200 } as const;
/** How long a new coupon can last, in days (0: until it is turned off). */
export const COUPON_DAYS = [30, 90, 180, 365, 0] as const;
/** Wrong codes one account may try in an hour. */
const TRIES_PER_HOUR = 20;

/** Orders that can still be paid: they hold the coupon's place. (A payment the bank refused can't be: that checkout is over.) */
const OPEN = ["awaiting_payment"];

const text = (v: unknown) => (typeof v === "string" ? v.trim() : v);
const CouponInput = z
  .object({
    note: z.preprocess(text, z.string().min(1, "Say who it's for, so you can tell your coupons apart.").max(COUPON_LIMITS.note, `Keep this under ${COUPON_LIMITS.note} characters.`)),
    kind: z.enum(COUPON_KINDS, { message: "Choose what it covers." }),
    shipping: z.boolean(),
    amount: z.preprocess(text, z.string().optional()),
    percent: z.preprocess(text, z.string().optional()),
    uses: z.coerce.number({ message: "Enter a whole number." }).int("Enter a whole number.").min(1, "At least one person needs to be able to use it.").max(COUPON_LIMITS.uses, `At most ${COUPON_LIMITS.uses} people.`),
    days: z.coerce.number().refine((d) => (COUPON_DAYS as readonly number[]).includes(d), "Choose how long it lasts."),
  })
  .superRefine((v, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.kind === "amount") {
      if (!/^\$?\d{1,4}(\.\d{1,2})?$/.test(v.amount ?? "")) bad("amount", "Enter an amount in dollars, like 20.");
      else if (dollars(v.amount!) < 1 || dollars(v.amount!) > COUPON_LIMITS.amountUsd) bad("amount", `Choose between $1 and $${COUPON_LIMITS.amountUsd}.`);
    }
    if (v.kind === "percent" && !(/^\d{1,3}%?$/.test(v.percent ?? "") && parseInt(v.percent!, 10) >= 1 && parseInt(v.percent!, 10) <= 100)) bad("percent", "Choose between 1 and 100.");
  });
const dollars = (s: string) => Number(s.replace("$", ""));

export type CouponErrors = Partial<Record<"note" | "kind" | "amount" | "percent" | "uses" | "days", string>>;

/** Makes a coupon. Admins only, checked here as well as on the page. */
export async function createCoupon(admin: { email: string }, input: unknown, now = new Date()): Promise<{ ok: true; coupon: Coupon } | { ok: false; errors: CouponErrors }> {
  if (!isAdminEmail(admin.email)) throw new Error("Not an admin");
  const parsed = CouponInput.safeParse(input);
  if (!parsed.success) {
    const errors: CouponErrors = {};
    for (const i of parsed.error.issues) errors[(i.path[0] ?? "kind") as keyof CouponErrors] ??= i.message;
    return { ok: false, errors };
  }
  const v = parsed.data;
  const coupon = await db.coupon.create({
    data: {
      code: codeFrom(Array.from({ length: CODE_LETTERS }, () => crypto.randomInt(CODE_ALPHABET.length))),
      note: v.note,
      kind: v.kind,
      shipping: v.kind === "book" && v.shipping,
      amountCents: v.kind === "amount" ? Math.round(dollars(v.amount!) * 100) : null,
      percent: v.kind === "percent" ? parseInt(v.percent!, 10) : null,
      maxUses: v.uses,
      expiresAt: v.days ? new Date(now.getTime() + v.days * 86_400_000) : null,
    },
  });
  log.info("Coupon made", { couponId: coupon.id, kind: coupon.kind, uses: coupon.maxUses });
  return { ok: true, coupon };
}

/** Turns a coupon off, or on again. Checkouts already started with it can still be paid. */
export async function setCouponOff(admin: { email: string }, id: string, off: boolean) {
  if (!isAdminEmail(admin.email)) throw new Error("Not an admin");
  const r = await db.coupon.updateMany({ where: { id }, data: { offAt: off ? new Date() : null } });
  if (r.count) log.info(off ? "Coupon turned off" : "Coupon turned on", { couponId: id });
  return r.count === 1;
}

export const couponUrl = (code: string) => `${getConfig().APP_URL.replace(/\/$/, "")}${couponPath(code)}`;

/** The uses that count: a paid order, or a checkout that can still be paid. A refunded order gives the coupon back. */
const counting: Prisma.CouponUseWhereInput = { OR: [{ usedAt: { not: null }, order: { status: { not: "refunded" } } }, { order: { status: { in: OPEN } } }] };

/** Every coupon for the admin page, newest first, with who used it. */
export async function listCoupons() {
  const coupons = await db.coupon.findMany({
    orderBy: { createdAt: "desc" },
    include: { uses: { where: counting, orderBy: { createdAt: "asc" }, include: { user: { select: { email: true, deletedAt: true } }, order: { select: { id: true, bookTitle: true, status: true } } } } },
  });
  return coupons.map((c) => ({ ...c, state: stateOf(c, c.uses.length) }));
}
export type ListedCoupon = Awaited<ReturnType<typeof listCoupons>>[number];

export type CouponState = "on" | "off" | "expired" | "used";
function stateOf(c: Pick<Coupon, "offAt" | "expiresAt" | "maxUses">, uses: number, now = new Date()): CouponState {
  if (c.offAt) return "off";
  if (c.expiresAt && c.expiresAt <= now) return "expired";
  return uses >= c.maxUses ? "used" : "on";
}

const NO_COUPON = "We couldn't find that coupon. Check the code and try again.";
const PROBLEMS: Record<Exclude<CouponState, "on">, string> = {
  off: "This coupon has been turned off.",
  expired: "This coupon has expired.",
  used: "This coupon has already been used.",
};

export type CouponCheck = { ok: true; coupon: Coupon } | { ok: false; message: string };

/** This account and any other made with the same inbox ("+tags" and Gmail dots aside): a coupon works once for all of them. */
async function sameInbox(userId: string, client: Prisma.TransactionClient): Promise<string[]> {
  const mine = await client.signupEvent.findUnique({ where: { userId }, select: { emailKeyHash: true } });
  if (!mine) return [userId];
  return [userId, ...(await client.signupEvent.findMany({ where: { emailKeyHash: mine.emailKeyHash, userId: { not: userId } }, select: { userId: true }, take: 50 })).map((e) => e.userId)];
}

/**
 * Whether an account can use a coupon now. An unpaid checkout of its own doesn't count against it: the
 * next one takes its place (holdCoupon). Signed out, only the coupon itself is looked at.
 */
async function check(coupon: Coupon | null, userId: string | null, client: Prisma.TransactionClient = db): Promise<CouponCheck> {
  if (!coupon) return { ok: false, message: NO_COUPON };
  const uses = await client.couponUse.findMany({ where: { AND: [{ couponId: coupon.id }, counting] }, select: { userId: true, usedAt: true } });
  const mine = userId && coupon.kind !== "test" ? await sameInbox(userId, client) : [];
  if (uses.some((u) => u.usedAt && u.userId && mine.includes(u.userId))) return { ok: false, message: "You have already used this coupon." };
  const state = stateOf(coupon, uses.filter((u) => u.usedAt || !userId || u.userId !== userId).length);
  return state === "on" ? { ok: true, coupon } : { ok: false, message: PROBLEMS[state] };
}

/** A code from its link. Reading one tells nothing but what the coupon is worth, and there are too many to guess. */
export async function couponFor(raw: unknown, userId: string | null): Promise<CouponCheck> {
  const code = readCode(raw);
  return check(code ? await db.coupon.findUnique({ where: { code } }) : null, userId);
}

/** Saves a coupon on the account (from its link, or typed at checkout), in place of any other. Whoever saves a test coupon is testing the site. */
export async function saveCoupon(userId: string, raw: unknown): Promise<CouponCheck> {
  if (!(await hit("coupon.try", userId, TRIES_PER_HOUR, HOUR))) return { ok: false, message: "That's a lot of tries. Please wait an hour and try again." };
  const found = await couponFor(raw, userId);
  if (found.ok) await db.user.update({ where: { id: userId }, data: { savedCouponId: found.coupon.id } });
  if (found.ok && found.coupon.kind === "test") await startTesting(userId);
  return found;
}

export const dropSavedCoupon = (userId: string) => db.user.updateMany({ where: { id: userId }, data: { savedCouponId: null } });

/** The coupon saved on the account and whether it still works, or null. */
export async function savedCoupon(userId: string): Promise<CouponCheck | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { savedCoupon: true } });
  return user?.savedCoupon ? check(user.savedCoupon, userId) : null;
}

/** The saved coupon for the box above an order form, whether or not it still works. */
export interface CouponForBox {
  usable: Coupon | null;
  saved: { code: string; label: string; problem: string | null; test: boolean; tester: boolean } | null;
}
export async function couponBox(userId: string): Promise<CouponForBox> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { savedCoupon: true, testerAt: true } });
  if (!user?.savedCoupon) return { usable: null, saved: null };
  const c = user.savedCoupon;
  const found = await check(c, userId);
  return { usable: found.ok ? c : null, saved: { code: showCode(c.code), label: couponLabel(c), problem: found.ok ? null : found.message, test: c.kind === "test", tester: !!user.testerAt } };
}

/** The coupon that comes off this account's next order, or null when none is saved or it stopped working. */
export async function usableCoupon(userId: string): Promise<Coupon | null> {
  const saved = await savedCoupon(userId);
  return saved?.ok ? saved.coupon : null;
}

/**
 * Holds a coupon for an order, in the transaction that writes the order. Taking the coupon's row first
 * makes two checkouts wait for each other, so the last use goes to one of them. The account's own
 * earlier checkouts with it must be closed before this.
 */
export async function holdCoupon(tx: Prisma.TransactionClient, couponId: string, userId: string, orderId: string, cents: number): Promise<CouponCheck> {
  await tx.coupon.updateMany({ where: { id: couponId }, data: { updatedAt: new Date() } });
  const found = await check(await tx.coupon.findUnique({ where: { id: couponId } }), userId, tx);
  if (found.ok) await tx.couponUse.create({ data: { couponId, userId, orderId, cents } });
  return found;
}

/** The order was paid (or was free): its coupon is used for good, and leaves the account. */
export async function spendCoupon(tx: Prisma.TransactionClient, orderId: string) {
  const use = await tx.couponUse.findUnique({ where: { orderId }, select: { id: true, couponId: true, userId: true } });
  if (!use) return;
  await tx.couponUse.update({ where: { id: use.id }, data: { usedAt: new Date() } });
  if (use.userId) await tx.user.updateMany({ where: { id: use.userId, savedCouponId: use.couponId }, data: { savedCouponId: null } });
}
