import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));
import Home from "@/app/page";

describe("the bookshelf", () => {
  beforeEach(resetDb);

  it("has one way to start a book for each person: the button beside their name", async () => {
    const user = await makeUser();
    session.user = user;
    const reader = await db.childProfile.create({ data: { userId: user.id, firstName: "Rosa", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const fresh = await db.childProfile.create({ data: { userId: user.id, firstName: "Theo", age: 3, pronouns: "he", favorites: {}, friends: [] } });
    const theme = await db.theme.create({ data: { slug: "stars", name: "Stars", config: {}, isBuiltIn: false, ownerId: user.id } });
    await db.book.create({ data: { userId: user.id, childId: reader.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, title: "Rosa and the Stars", style: "crayon", trimSize: "square-8.5", options: {}, status: "ready" } });
    const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }));
    const shelves = html.split('data-testid="child-shelf"').slice(1).map((part) => part.slice(0, part.indexOf("</section>")));
    expect(shelves).toHaveLength(2);
    for (const child of [reader, fresh]) {
      const shelf = shelves.find((s) => s.includes(child.firstName))!;
      expect(shelf.split(`/books/new?childId=${child.id}`)).toHaveLength(2);
      // No empty row of books under someone who has none yet.
      expect(shelf.includes("<ul")).toBe(child === reader);
    }
  });
});
