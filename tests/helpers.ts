import { vi } from "vitest";
import { db } from "@/lib/db";
import { SITE_LOCK_WAIT_MS, withSiteLock } from "@/lib/spending/lock";
import type { ChildSnapshot } from "@/lib/schemas/child";
import type { BookOptions } from "@/lib/schemas/book";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { resetSignupBackfill } from "@/lib/accounts/signupLog";
import { resetPayerCache } from "@/lib/payments/payer";
import { forgetSamples } from "@/lib/samples";
import type { EmailMessage, EmailProvider } from "@/lib/providers/email/types";
import { MockSpeechProvider } from "@/lib/providers/speech/mock";
import type { SpeechProvider } from "@/lib/providers/speech/types";

export const sampleChild: ChildSnapshot = {
  id: "child_test",
  firstName: "Theodore",
  nickname: "Teddy",
  age: 5,
  pronouns: "he",
  favorites: { colors: ["green"], animals: ["otters"], foods: ["pancakes"], activities: ["building forts"] },
  petName: "Biscuit",
  petType: "puppy",
  friends: ["Maya"],
  lesson: "bravery",
};

export const sampleOptions: BookOptions = {
  length: 16,
  readingLevel: "4-6",
  style: "bold-comic",
  trimSize: "square-8.5",
  includePet: true,
  includeFriend: true,
};

export const superhero = () => loadBuiltInThemeFiles().find((t) => t.id === "superhero-squad")!;

export async function resetDb() {
  // The abuse-defense logs outlive accounts on purpose, so tests clear them explicitly.
  await db.signupEvent.deleteMany();
  await db.rateEvent.deleteMany();
  await db.spendLog.deleteMany();
  // So are the site health records (/admin/health).
  await db.clientReport.deleteMany();
  await db.serverBoot.deleteMany();
  // And the site's own small facts, such as how far the screen copy catch-up has got.
  await db.siteState.deleteMany();
  resetSignupBackfill();
  resetPayerCache();
  await db.loginToken.deleteMany();
  await db.supportRequest.deleteMany();
  await db.feedback.deleteMany();
  await db.generationJob.deleteMany();
  await db.order.deleteMany();
  await db.sampleDraft.deleteMany();
  await db.sampleBook.deleteMany();
  forgetSamples();
  await db.page.deleteMany();
  await db.book.deleteMany();
  await db.familyPhotoCrop.deleteMany();
  await db.familyPhotoRun.deleteMany();
  await db.consentRecord.deleteMany();
  await db.childProfile.deleteMany();
  await db.storyProject.deleteMany();
  await db.theme.deleteMany({ where: { isBuiltIn: false } });
  await db.user.deleteMany();
}

export async function makeUser(email = "test@example.com") {
  return db.user.create({ data: { email, ageConfirmedAt: new Date() } });
}

/**
 * Holds the site lock (lib/spending/lock.ts) until `release()`, as a stuck save would. While it is
 * held, a request's 10 s wait for its turn runs out at once, so tests don't wait 10 s each.
 */
export async function holdSiteLock() {
  const realSetTimeout = globalThis.setTimeout;
  const wait = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => realSetTimeout(fn, ms === SITE_LOCK_WAIT_MS ? 5 : ms, ...args)) as typeof setTimeout);
  let release!: () => void;
  let held!: Promise<void>;
  await new Promise<void>((started) => {
    held = withSiteLock(() => {
      started();
      return new Promise<void>((r) => (release = r));
    });
  });
  return {
    release: async () => {
      wait.mockRestore();
      release();
      await held;
    },
  };
}

/**
 * An email provider for tests that keeps every message it accepted and every attempt. Addresses
 * in `failFor` (or every address while `failAll` is on) fail like an email service outage.
 */
export class RecordingEmail implements EmailProvider {
  readonly name = "recording";
  readonly sent: EmailMessage[] = [];
  readonly attempts: EmailMessage[] = [];
  failAll = false;
  failFor = new Set<string>();
  /** Runs inside each send, before it succeeds or fails (to act while an email is going out). */
  during?: (m: EmailMessage) => Promise<void>;
  async send(m: EmailMessage) {
    this.attempts.push(m);
    await this.during?.(m);
    if (this.failAll || this.failFor.has(m.to)) throw new Error("Resend failed (HTTP 503)");
    this.sent.push(m);
    return { id: `rec_${this.sent.length}` };
  }
  to(address: string) {
    return this.sent.filter((m) => m.to === address);
  }
}

/** An email address as the server writes it into a page (components/EmailText.tsx): the "@" in an element of its own. */
export const emailInHtml = (email: string) => email.replace("@", "<span>@</span>");

/** Stands in for Google's voices: what `speak` says, and the Mock's way of copying one unless `over` has another. */
export const fakeSpeech = (speak: SpeechProvider["speak"], over: Partial<SpeechProvider> = {}): SpeechProvider => Object.assign(new MockSpeechProvider(), { name: "fake", model: "m1", speak, ...over });
