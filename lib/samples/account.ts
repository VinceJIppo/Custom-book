/**
 * The account the sample books belong to (lib/samples). It is the site's own, made the first time an admin
 * makes a sample. Nobody can sign in to it, it is never emailed, it never pays first, prints or counts as a
 * customer. It is not an admin either: every place that treats it like one says so with isHouseAccount.
 * What its books cost is recorded with the admins' own use, so the site's daily alerts and limits count it.
 */
import type { User } from "@prisma/client";
import { isAdminEmail } from "../admin";
import { db } from "../db";

/** ".invalid" is reserved: no such address can ever exist, so nothing sent to it could arrive. */
export const SAMPLES_EMAIL = "samples@storystar.invalid";

export const isSamplesEmail = (email: string) => email.trim().toLowerCase() === SAMPLES_EMAIL;

/** The site's own work: an admin's, or a sample book. Its cost is recorded and it is never held to a customer's limits. */
export const isHouseAccount = (email: string) => isSamplesEmail(email) || isAdminEmail(email);

/** The samples account, made on first use. */
export async function samplesUser(): Promise<User> {
  const found = await db.user.findUnique({ where: { email: SAMPLES_EMAIL } });
  if (found) return found;
  try {
    return await db.user.create({ data: { email: SAMPLES_EMAIL, name: "Sample books", approval: "approved", ageConfirmedAt: new Date() } });
  } catch (err) {
    // Another press made it first.
    if ((err as { code?: string }).code !== "P2002") throw err;
    return db.user.findUniqueOrThrow({ where: { email: SAMPLES_EMAIL } });
  }
}

/** Whether something of this account's (a book, a job) is a sample book's. */
export async function isSamplesUser(userId: string): Promise<boolean> {
  return (await db.user.count({ where: { id: userId, email: SAMPLES_EMAIL } })) > 0;
}
