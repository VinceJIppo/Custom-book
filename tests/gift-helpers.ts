import { db } from "@/lib/db";
import { listThemesForUser } from "@/lib/themes";
import { sampleChild, sampleOptions, superhero } from "./helpers";

export type Who = { id: string; email: string };

/** A finished book about a child (Teddy unless named) with two pictures. */
export async function finishedBook(user: Who, extra: Record<string, unknown> = {}, nickname = "Teddy") {
  const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Theodore", nickname, age: 5, pronouns: "he", favorites: {}, friends: [] } });
  return db.book.create({
    data: {
      userId: user.id,
      childId: child.id,
      themeId: (await listThemesForUser(user.id)).find((t) => t.slug === "superhero-squad")!.id,
      themeSnapshot: superhero() as never,
      childSnapshot: { ...sampleChild, id: child.id, nickname } as never,
      options: sampleOptions as never,
      style: "bold-comic",
      trimSize: "square-8.5",
      status: "ready",
      title: "Teddy and the Otter Moon",
      coverLine: "starring Teddy",
      coverImageKey: `users/${user.id}/cover-v1.jpg`,
      pages: {
        create: [
          { index: 1, kind: "dedication", text: "For Teddy", layout: "text-only" },
          { index: 2, kind: "story", layout: "full-bleed", storyNumber: 1, text: "Teddy waved.", imageStatus: "ready", imageKey: `users/${user.id}/p2-v1.jpg` },
          { index: 3, kind: "story", layout: "full-bleed", storyNumber: 2, text: "The otter waved back.", imageStatus: "ready", imageKey: `users/${user.id}/p3-v1.jpg` },
        ],
      },
      ...extra,
    } as never,
    include: { pages: true },
  });
}

/** A paid order with one book on it, in the shape from before the cart. */
export const order = (user: Who, bookId: string, status = "in_production", more: Record<string, unknown> = {}) =>
  db.order.create({ data: { userId: user.id, bookId, bookTitle: "Teddy and the Otter Moon", provider: "mock", status, totalCents: 4000, paidAt: new Date(), ...more } as never });

/** A paid order with several books, as the cart places it. */
export const orderOf = (user: Who, books: Array<{ id: string; title: string | null }>, status = "in_production") =>
  db.order.create({
    data: {
      userId: user.id,
      bookTitle: "Several books",
      provider: "mock",
      status,
      totalCents: 9000,
      paidAt: new Date(),
      items: { create: books.map((b, position) => ({ bookId: b.id, bookTitle: b.title ?? "", pageCount: 24, quantity: 1, position, productId: "hardcover-8.5" })) },
    },
  });
