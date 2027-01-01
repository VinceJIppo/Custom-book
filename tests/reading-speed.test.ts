import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`sent to ${to}`);
  },
}));

import { saveReadingSpeedAction } from "@/app/admin/voices/actions";
import { readingSpeed, saveReadingSpeed } from "@/lib/books/readingSpeed";
import { deviceRate, playAt, speedName, SPEEDS } from "@/lib/books/speeds";
import { giftView } from "@/lib/books/gift";
import { buildBookView } from "@/lib/books/view";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { sampleBook } from "@/lib/samples";
import { syncBuiltInThemes } from "@/lib/themes";
import { finishedBook } from "./gift-helpers";
import { makeUser, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("ADMIN_EMAILS", "owner@storystar.test");
  resetConfigCache();
});

describe("how fast books are read aloud", () => {
  it("is as recorded until a speed from the list is saved", async () => {
    expect(await readingSpeed()).toBe(1);
    for (const s of SPEEDS) {
      expect(await saveReadingSpeed(s)).toBe(true);
      expect(await readingSpeed()).toBe(s);
    }
    for (const s of [0, 0.5, 1.25, 16, NaN, Infinity]) expect(await saveReadingSpeed(s), String(s)).toBe(false);
    expect(await readingSpeed()).toBe(1.5);
    await db.siteState.update({ where: { key: "reading-speed" }, data: { value: "fast" } });
    expect(await readingSpeed()).toBe(1);
  });

  it("never stops a book from opening", async () => {
    const find = vi.spyOn(db.siteState, "findUnique").mockRejectedValue(new Error("the database is away") as never);
    expect(await readingSpeed()).toBe(1);
    find.mockRestore();
  });

  it("goes with a sample book and with a customer's own on the screen, never into print", async () => {
    await db.sampleBook.create({ data: { storyId: "lumas-glow", bookId: "b", title: "Luma", cover: "cover.webp", view: { title: "Luma", pages: [] }, version: "mabc123def456", contentKey: "k" } });
    await saveReadingSpeed(1.3);
    expect(await sampleBook("lumas-glow")).toEqual({ title: "Luma", pages: [], voiceSpeed: 1.3 });
    await syncBuiltInThemes(true);
    const { id } = await finishedBook(await makeUser("parent@storystar.test"), {}, "Madison");
    const book = await db.book.findUniqueOrThrow({ where: { id }, include: { pages: true } });
    const screen = await buildBookView(book, { screen: true });
    expect(screen.voiceSpeed).toBe(1.3);
    expect((await giftView(book, "x".repeat(40))).voiceSpeed).toBe(1.3);
    // What is printed, ordered or published doesn't change with it.
    const plain = await buildBookView(book);
    expect(plain).not.toHaveProperty("voiceSpeed");
    expect(plain.contentKey).toBe(screen.contentKey);
  });

  it("is an admin's to choose", async () => {
    session.user = await makeUser("parent@storystar.test");
    await expect(saveReadingSpeedAction(1.2)).rejects.toThrow("sent to /");
    expect(await readingSpeed()).toBe(1);
    session.user = await makeUser("owner@storystar.test");
    expect(await saveReadingSpeedAction(1.2)).toBe(true);
    expect(await saveReadingSpeedAction(9)).toBe(false);
    expect(await readingSpeed()).toBe(1.2);
  });

  it("plays the next recording at the same speed too, and the device's own voice as much faster", () => {
    const el = { defaultPlaybackRate: 1, playbackRate: 1 };
    playAt(el, 1.2);
    expect(el).toEqual({ defaultPlaybackRate: 1.2, playbackRate: 1.2 });
    expect([deviceRate(1), deviceRate(1.2), deviceRate(1.5)]).toEqual([0.9, 1.08, 1.35]);
    expect(SPEEDS.map(speedName)).toEqual(["As recorded", "10% faster", "20% faster", "30% faster", "40% faster", "50% faster"]);
  });
});
