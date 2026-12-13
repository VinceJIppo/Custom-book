import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { resetConfigCache } from "@/lib/config";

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
import { SORT_PERMISSION } from "@/components/familyPhotos/FamilyPhotos";

const ADMIN = "owner@storystar.test";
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

describe("Add your family from photos (admin preview)", () => {
  beforeEach(() => {
    process.env.ADMIN_EMAILS = ADMIN;
    resetConfigCache();
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    session.user = null;
  });

  it("an admin gets the start screen: the permission box, then one persimmon Choose photos that waits for the tick", async () => {
    session.user = user(ADMIN);
    const html = await photosPage();
    expect(metadata.title).toBe("Add family from photos | StoryStar");
    expect(html).toContain('data-state="start"');
    expect(html).toContain('<p class="eyebrow">Admin preview</p>');
    expect(html).toContain('<h1 class="heading mt-1">Add your family from photos</h1>');
    expect(html).toContain(
      "Choose up to 30 everyday photos of the children, grown-ups and dogs you want in your books. Group photos are fine. Your browser finds the faces and dogs on this phone or computer, and you tap who is who. Only the photos cut out for the people and dogs you add leave your device.",
    );
    // Exactly one persimmon button, and it is the photo chooser.
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    const chooser = /<label class="ss-btn ss-btn--primary[^"]*"[^>]*>[\s\S]*?<\/label>/.exec(html)?.[0] ?? "";
    expect(chooser).toContain("Choose photos");
    expect(chooser).toMatch(/<input type="file" multiple="" accept="image\/\*"[^>]*disabled=""/);
    // The permission box comes first, unticked, with the words the parent agrees to.
    expect(SORT_PERMISSION).toBe(
      "I am the parent or legal guardian of each child I add from these photos, or I have permission from their parent or legal guardian, and each grown-up I add is me or has given me permission.",
    );
    expect(html).toContain(SORT_PERMISSION);
    const box = /<input type="checkbox"[^>]*data-testid="family-photos-consent"[^>]*>/.exec(html)?.[0] ?? "";
    expect(box).toContain('name="consent"');
    expect(box).not.toContain("checked");
    expect(html.indexOf(SORT_PERMISSION)).toBeLessThan(html.indexOf("Choose photos"));
    // Nothing to sort yet: no faces, cards or Make button.
    expect(html).not.toContain("face-tile");
    expect(html).not.toContain("Make ");
    expect(html).toContain('href="/people/new"');
    // House rules: no dashes, and headings start with a capital and have no comma.
    expect(html).not.toMatch(/[\u2014\u2013]/);
    for (const [, heading] of html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)) {
      expect(heading).toMatch(/^[A-Z]/);
      expect(heading).not.toContain(",");
    }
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
