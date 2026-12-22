import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild, createGrownUp, createPet } from "@/lib/children/service";
import { resetProviders } from "@/lib/providers/registry";
import { makeUser, resetDb } from "./helpers";

// The character page reads the signed-in parent and refreshes itself through the app router.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {} }),
}));

import CharacterPage from "@/app/children/[id]/character/page";
import ChildPage from "@/app/children/[id]/page";

const none = { colors: [], animals: [], foods: [], activities: [] };

let userId: string;
beforeEach(async () => {
  await resetDb();
  session.user = await makeUser();
  userId = session.user.id;
});
afterEach(() => resetProviders());

async function created(run: Promise<{ ok: boolean; id?: string }>) {
  const res = await run;
  if (!res.ok || !res.id) throw new Error(JSON.stringify(res));
  return res.id;
}

const page = async (id: string, sp: Record<string, string> = {}) => renderToStaticMarkup(await CharacterPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }));

/** Where a server page sends the parent (Next.js redirects by throwing). */
async function goesTo(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (e) {
    const digest = String((e as { digest?: string }).digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
    throw e;
  }
  return null;
}

describe("a person's page is their character page", () => {
  it("the old profile address goes straight to the character page (keeping a mistyped-name note)", async () => {
    const mia = await created(createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: none, friends: [] }));
    expect(await goesTo(() => ChildPage({ params: Promise.resolve({ id: mia }), searchParams: Promise.resolve({}) }))).toBe(`/children/${mia}/character`);
    expect(await goesTo(() => ChildPage({ params: Promise.resolve({ id: mia }), searchParams: Promise.resolve({ deleteError: "1" }) }))).toBe(`/children/${mia}/character?deleteError=1`);
  });

  it("has everything the profile page had: edit, their books, and delete tucked away at the foot", async () => {
    const mia = await created(createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: none, friends: [] }));
    const mom = await created(createGrownUp(userId, { firstName: "Rita", relationship: "Mom", pronouns: "she" }));
    const theme = await db.theme.create({ data: { slug: "test-world", name: "Test world", config: {}, isBuiltIn: false, ownerId: userId } });
    const book = await db.book.create({
      data: { userId, childId: mia, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, castSnapshot: [{ id: mom }], title: "Mia and the Moon", status: "ready", style: "painted-whimsy", trimSize: "square-8.5", options: {} },
    });

    const html = await page(mia);
    expect(html).toContain("← My books and characters");
    expect(html).toContain(`href="/children/${mia}/edit"`);
    expect(html).toContain("Edit details");
    expect(html).toContain("Books with Mia");
    expect(html).toContain(`href="/books/${book.id}"`);
    expect(html).toContain("Delete Mia");
    // Deleting is rare: closed until a mistyped name brings the parent back to it.
    expect(html).not.toMatch(/<details[^>]*open/);
    expect(await page(mia, { deleteError: "1" })).toContain("The name didn&#x27;t match, so nothing was deleted.");
    // The one persimmon button per view.
    expect(html.match(/ss-btn--primary/g)?.length ?? 0).toBeLessThanOrEqual(1);

    // A grown-up's page lists the books they star in, and edits on the grown-up form.
    const momHtml = await page(mom);
    expect(momHtml).toContain(`href="/people/${mom}/edit"`);
    expect(momHtml).toContain("Books with Rita");
    // A pet edits on the pet form; with no books there's no empty books section.
    const biscuit = await created(createPet(userId, { firstName: "Biscuit", species: "cat" }));
    const petHtml = await page(biscuit);
    expect(petHtml).toContain(`href="/pets/${biscuit}/edit"`);
    expect(petHtml).not.toContain("Books with Biscuit");
  });

  it("every link to a person and every save goes to the character page, never the old profile page", () => {
    const files = ["app/page.tsx", "app/books/[id]/page.tsx", "app/actions.ts", "app/people/actions.ts", "app/pets/actions.ts"];
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      // `/children/${id}` with nothing after it (or a query) is the old page.
      expect(src, f).not.toMatch(/`\/children\/\$\{[^}]+\}(\?[^`]*)?`/);
    }
  });
});

describe("a drawing whose picture is missing", () => {
  async function sheetWith(childId: string, status: "approved" | "draft", stored: boolean) {
    const key = `users/${userId}/children/${childId}/sheets/s-${status}-0.png`;
    if (stored) await (await import("@/lib/storage")).getStorage().put(key, Buffer.from("png"), "image/png");
    return db.characterSheet.create({ data: { childId, style: "painted-whimsy", status, round: 1, imageKeys: [key], selectedIndex: status === "approved" ? 0 : null, approvedAt: status === "approved" ? new Date() : null } });
  }

  it("says so, and how to make a new one, instead of showing a broken picture", async () => {
    const karla = await created(createGrownUp(userId, { firstName: "Karla", relationship: "Aunt", pronouns: "she" }));
    await sheetWith(karla, "approved", false);
    const html = await page(karla);
    expect(html).toContain("We couldn&#x27;t find the picture for this drawing.");
    // Her photos were deleted on approval, so the way back is a new photo.
    expect(html).toContain("Add a photo of Karla above, then draw again to make a new character.");
  });

  it("a waiting drawing with no picture can't be used; one with its picture shows normally", async () => {
    const mia = await created(createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: none, friends: [] }));
    await sheetWith(mia, "draft", false);
    const gone = await page(mia);
    expect(gone).toContain("We couldn&#x27;t find the picture for this drawing.");
    expect(gone).not.toContain('data-testid="approve-0"');

    const leo = await created(createChild(userId, { firstName: "Leo", age: 6, pronouns: "he", favorites: none, friends: [] }));
    await sheetWith(leo, "approved", true);
    const fine = await page(leo);
    expect(fine).not.toContain("couldn&#x27;t find the picture");
    expect(fine).toContain('alt="Leo&#x27;s character"');
  });
});
