import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { FAMILY_CONSENT_SCOPE, FAMILY_CONSENT_VERSION, FAMILY_CONSENT_WORDS, FAMILY_PHOTOS_GUIDANCE, consentParts, type DraftCard, type FamilyDraft } from "@/lib/familyPhotos/contract";
import { makeUser, resetDb } from "./helpers";

// The pages read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Outside Next.js: "not found" throws as it does there, and the router is a stand-in.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (url: string) => {
    throw Object.assign(new Error(`redirect ${url}`), { url });
  },
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import FamilyFromPhotos, { metadata } from "@/app/family/photos/page";
import AddFamilyMembers from "@/app/people/new/page";
import { consentHash } from "@/lib/familyPhotos/service";

const ADMIN = "owner@storystar.test";
const MINUTE = 60_000;
const user = (email: string) => ({ id: `user_${email.split("@")[0]}`, email, ageConfirmedAt: new Date() }) as User;
const photosPage = async () => renderToStaticMarkup(await FamilyFromPhotos());
const familyPage = async () => renderToStaticMarkup(await AddFamilyMembers({ searchParams: Promise.resolve({}) }));
const thrown = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as Error).message;
  }
  return "rendered";
};

/** House rules: no dashes, and headings start with a capital and have no comma. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  const headings = [...html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)].map((m) => m[1]);
  expect(headings.length).toBeGreaterThan(0);
  for (const heading of headings) {
    expect(heading).toMatch(/^[A-Z]/);
    expect(heading).not.toContain(",");
  }
}

/** A run of this account with its permission on record. */
async function run(userId: string, data: { status?: string; draft?: FamilyDraft; updatedAt?: Date } = {}) {
  const consent = await db.consentRecord.create({ data: { userId, scope: FAMILY_CONSENT_SCOPE, version: FAMILY_CONSENT_VERSION, textHash: consentHash(), wording: FAMILY_CONSENT_WORDS } });
  return db.familyPhotoRun.create({
    data: {
      userId,
      consentId: consent.id,
      status: data.status ?? "open",
      expiresAt: new Date(Date.now() + 20 * 60 * MINUTE),
      ...(data.draft ? { draft: data.draft } : {}),
      ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
    },
  });
}

const draftCard = (key: string, name: string): DraftCard => ({
  key,
  kind: "person",
  name,
  who: "girl",
  age: 6,
  relationship: "",
  pronouns: null,
  babyLook: {},
  picks: [],
  babyFaces: [],
});

const draftOf = (cards: DraftCard[]): FamilyDraft => ({
  v: 1,
  next: cards.length + 1,
  cards,
  saved: [],
  rounds: [],
  stats: { photosLooked: 3, facesFound: 5, facesTooSmall: 0, dogsFound: 0, faceMoves: 0 },
});

describe("Add your family from photos (admin preview)", () => {
  beforeEach(async () => {
    await resetDb();
    process.env.ADMIN_EMAILS = ADMIN;
    resetConfigCache();
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    session.user = null;
  });

  it("an admin gets the start screen: the guidance, the permission box, then one persimmon Choose photos that waits for the tick", async () => {
    session.user = user(ADMIN);
    const html = await photosPage();
    expect(metadata.title).toBe("Add family from photos | StoryStar");
    expect(html).toContain('data-state="start"');
    expect(html).toContain('data-draft="idle"');
    expect(html).toContain('<p class="eyebrow">Admin preview</p>');
    expect(html).toContain('<h1 class="heading mt-1">Add your family from photos</h1>');
    expect(html).toContain(
      "Choose up to 30 everyday photos of the children, grown-ups and dogs you want in your books. Group photos are fine. Your browser finds the faces and dogs on this phone or computer, and you tap who is who. Only the photos cut out for the people and dogs you add leave your device.",
    );
    expect(html).toContain("Up to 30 photos");
    // Exactly one persimmon button, and it is the photo chooser.
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    const chooser = /<label class="ss-btn ss-btn--primary[^"]*"[^>]*>[\s\S]*?<\/label>/.exec(html)?.[0] ?? "";
    expect(chooser).toContain("Choose photos");
    expect(chooser).toMatch(/<input type="file" multiple="" accept="image\/\*"[^>]*disabled=""/);
    // The guidance comes before the box; the box holds the exact words, with "Photo privacy" as a link.
    const box = /<input type="checkbox"[^>]*data-testid="family-photos-consent"[^>]*>/.exec(html)?.[0] ?? "";
    expect(html.indexOf(FAMILY_PHOTOS_GUIDANCE)).toBeGreaterThan(-1);
    expect(html.indexOf(FAMILY_PHOTOS_GUIDANCE)).toBeLessThan(html.indexOf(box));
    const [before, , after] = consentParts();
    expect(after).toBe(" explains.");
    expect(html).toContain(`${before}<a class="ss-link" href="/photo-privacy">Photo privacy</a>${after}`);
    expect(box).toContain('name="consent"');
    expect(box).not.toContain("checked");
    expect(html.indexOf(box)).toBeLessThan(html.indexOf("Choose photos"));
    // Nothing to sort yet: no faces, cards or Make button, and nothing made recently.
    expect(html).not.toContain("face-tile");
    expect(html).not.toContain("Make ");
    expect(html).not.toContain("made-note");
    expect(html).not.toContain("resume-note");
    expect(html).toContain('href="/people/new"');
    expectHouseRules(html);
  });

  it("says so, with a link and no second persimmon, when characters were made from photos in the last half hour", async () => {
    const admin = await makeUser(ADMIN);
    session.user = admin;
    const made = await run(admin.id, { status: "made", updatedAt: new Date(Date.now() - 5 * MINUTE) });
    const t = Date.now();
    const profile = (firstName: string, at: number) =>
      db.childProfile.create({
        data: { userId: admin.id, firstName, age: 6, pronouns: "she", favorites: {}, friends: [], familyRunId: made.id, familySlot: `c${at + 1}`, createdAt: new Date(t - (10 - at) * 1000) },
      });
    const a = await profile("Mia", 0);
    const b = await profile("Leo", 1);
    const html = await photosPage();
    expect(html).toContain('data-state="start"');
    const note = /<p class="ss-note" role="status" data-testid="made-note">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
    expect(note).toContain("You just made characters from photos.");
    expect(note).toContain(`<a class="ss-link" href="/family/ready?people=${a.id},${b.id}">See your characters</a>`);
    // A text link, so Choose photos stays the only primary; the made note comes before the guidance.
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(html.indexOf("made-note")).toBeLessThan(html.indexOf(FAMILY_PHOTOS_GUIDANCE));
    expectHouseRules(html);

    // Over half an hour ago: nothing to say.
    await db.familyPhotoRun.update({ where: { id: made.id }, data: { updatedAt: new Date(Date.now() - 31 * MINUTE) } });
    expect(await photosPage()).not.toContain("made-note");
  });

  it("offers to pick up a sort with a draft: Pick up is the one persimmon, both buttons wait for the page's code, and there is no box", async () => {
    const admin = await makeUser(ADMIN);
    session.user = admin;
    await run(admin.id, { draft: draftOf([draftCard("c1", "Mia"), draftCard("c2", "Leo")]) });
    const html = await photosPage();
    expect(html).toContain('data-state="resume"');
    expect(html).toContain('<h1 class="heading mt-1">Add your family from photos</h1>');
    expect(html).toContain('<p class="ss-note" role="status" data-testid="resume-note">You were part way through: Mia and Leo.</p>');
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    const pickUp = /<button[^>]*data-testid="pick-up"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
    const startOver = /<button[^>]*data-testid="start-over"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
    expect(pickUp).toContain("ss-btn--primary");
    expect(pickUp).toContain("Pick up");
    expect(pickUp).toContain('disabled=""');
    expect(startOver).toContain("ss-btn--secondary");
    expect(startOver).toContain("Start over");
    expect(startOver).toContain('disabled=""');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("family-photos-consent");
    expect(html).not.toContain("made-note");
    expectHouseRules(html);

    // A draft with no names yet still offers it, in general words.
    await resetDb();
    const again = await makeUser(ADMIN);
    session.user = again;
    await run(again.id, { draft: draftOf([draftCard("c1", " ")]) });
    expect(await photosPage()).toContain("You were part way through adding your family.");
  });

  it("is not found for anyone who isn't an admin", async () => {
    session.user = user("parent@example.com");
    expect(await thrown(photosPage)).toBe("not found");
    session.user = user(ADMIN.toUpperCase());
    expect(await thrown(photosPage)).toBe("rendered");
  });

  it("the Add family members page links to it for admins only, and is otherwise unchanged", async () => {
    session.user = user(ADMIN);
    const admin = await familyPage();
    expect(admin).toMatch(/<a class="ss-link body-s inline-flex min-h-11 items-center"[^>]*href="\/family\/photos"[^>]*>Add from photos \(admin preview\)<\/a>/);
    expect(admin.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(admin).toContain('<h1 class="heading">Add family members</h1>');

    session.user = user("parent@example.com");
    const parent = await familyPage();
    expect(parent).not.toContain("/family/photos");
    expect(parent).not.toContain("admin preview");
    expect(parent.match(/ss-btn--primary/g)).toHaveLength(1);
    // Apart from the link, the page is the same for both.
    expect(admin.replace(/<a [^>]*href="\/family\/photos"[^>]*>[^<]*<\/a>/, "")).toBe(parent);
  });
});
