/** Who is testing the site (User.testerAt): an admin adds them, or saving a test coupon does (lib/coupons). */
import type { Prisma } from "@prisma/client";
import { db } from "../db";

/** Everyone testing the site, the newest first, with how much each has told us. */
export const listTesters = () =>
  db.user.findMany({ where: { testerAt: { not: null }, deletedAt: null }, orderBy: { testerAt: "desc" }, select: { id: true, email: true, testerAt: true, _count: { select: { feedback: true } } } });

/** Marks an account as a tester, keeping the day it started. */
export const startTesting = (userId: string, client: Prisma.TransactionClient = db) => client.user.updateMany({ where: { id: userId, testerAt: null, deletedAt: null }, data: { testerAt: new Date() } });

/** No more button or questions. What they told us stays. */
export const stopTesting = (userId: string) => db.user.updateMany({ where: { id: userId }, data: { testerAt: null } });

/** Makes the account with this email a tester. */
export async function addTester(rawEmail: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return { ok: false, message: "Write the email they sign in with." };
  const user = await db.user.findFirst({ where: { email, deletedAt: null }, select: { id: true } });
  if (!user) return { ok: false, message: "No account uses that email yet. Ask them to sign in once, then add them here." };
  await startTesting(user.id);
  return { ok: true };
}
