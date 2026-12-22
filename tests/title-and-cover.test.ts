import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { cleanTitle, updateTitleAndCover } from "@/lib/books/cover";
import { CoverFront } from "@/components/book/BookPage";
import { makeUser, resetDb } from "./helpers";

describe("changing a book's title and cover words", () => {
  let userId: string;
  let bookId: string;

  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "dragon-knight")!.id;
    const child = await createChild(userId, { firstName: "Ava", age: 6, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "6-8", style: "paper-cutout", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
    await drainQueue();
  });

  const bookNow = () => db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });

  it("keeps a title on one line with a capital first letter, and never a comma", () => {
    expect(cleanTitle("  ava   and the   moon ")).toEqual({ title: "Ava and the moon" });
    expect(cleanTitle("Ava, the Brave")).toMatchObject({ problem: expect.stringMatching(/comma/) });
    expect(cleanTitle("A")).toMatchObject({ problem: expect.stringMatching(/title/) });
    expect(cleanTitle("x".repeat(81))).toMatchObject({ problem: expect.stringMatching(/under 80/) });
    // Commas from any keyboard, and a capital even after an opening quote.
    for (const t of ["Ava\uFF0C the brave", "Ava\u3001 the brave", "Ava\u201A the brave"]) expect(cleanTitle(t)).toMatchObject({ problem: expect.stringMatching(/comma/) });
    expect(cleanTitle("'twas the night before Ava's birthday")).toEqual({ title: "'Twas the night before Ava's birthday" });
    expect(cleanTitle('"the night garden"')).toEqual({ title: '"The night garden"' });
  });

  it("never refuses the book's own people for their names, and still refuses anyone else's character", async () => {
    // A real child can be called Moana.
    const b = await bookNow();
    await db.book.update({ where: { id: bookId }, data: { childSnapshot: { ...(b.childSnapshot as object), firstName: "Moana" } } });
    const ok = await updateTitleAndCover(userId, bookId, { title: "Moana and the lighthouse keeper", coverLine: "starring Moana", backBlurb: b.backBlurb! });
    expect(ok).toMatchObject({ ok: true, changed: true });
    await db.book.update({ where: { id: bookId }, data: { childSnapshot: b.childSnapshot as object } });
    const no = await updateTitleAndCover(userId, bookId, { title: "Ava meets Moana", coverLine: "", backBlurb: b.backBlurb! });
    expect(no).toMatchObject({ ok: false, field: "title" });
  });

  it("waits while the story is being written, since writing it sets the title and back cover", async () => {
    const b = await bookNow();
    await db.generationJob.create({ data: { type: "book.pages", status: "queued", userId, bookId, payload: {} } });
    const res = await updateTitleAndCover(userId, bookId, { title: "A new name", coverLine: "", backBlurb: b.backBlurb! });
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/still being written/) });
    expect((await bookNow()).title).toBe(b.title);
  });

  it("keeps what a picture job saved to the plan while the words were being checked", async () => {
    const b = await bookNow();
    // The word check takes a moment; the cover job finishes during it.
    resetProviders({
      moderation: {
        name: "slow",
        check: async () => {
          const now = await db.book.findUniqueOrThrow({ where: { id: bookId } });
          await db.book.update({ where: { id: bookId }, data: { outline: { ...(now.outline as object), coverFit: "below-title", coverVersion: 7 } } });
          return { ok: true, flagged: false, categories: [], usage: { provider: "slow", costUsd: 0 } };
        },
      },
    });
    const res = await updateTitleAndCover(userId, bookId, { title: "Ava and the lantern", coverLine: "", backBlurb: b.backBlurb! });
    expect(res).toMatchObject({ ok: true, changed: true });
    const outline = (await bookNow()).outline as Record<string, unknown>;
    expect(outline).toMatchObject({ title: "Ava and the lantern", coverFit: "below-title", coverVersion: 7 });
  });

  it("changes the title, the line under it and the back cover, everywhere they print", async () => {
    const before = await bookNow();
    const keyBefore = (await buildBookView(before)).contentKey;
    const res = await updateTitleAndCover(userId, bookId, { title: "ava and the night garden", coverLine: "for Ava from Grandma", backBlurb: "One starry night Ava finds a garden that only grows in the dark." });
    expect(res).toMatchObject({ ok: true, changed: true, saved: { title: "Ava and the night garden", coverLine: "for Ava from Grandma" } });
    const after = await bookNow();
    expect(after).toMatchObject({ title: "Ava and the night garden", coverLine: "for Ava from Grandma", backBlurb: "One starry night Ava finds a garden that only grows in the dark.", version: before.version + 1 });
    // The story's own plan carries the new title too.
    expect((after.outline as { title?: string }).title).toBe("Ava and the night garden");
    const view = await buildBookView(after);
    expect(view.title).toBe("Ava and the night garden");
    expect(view.coverLine).toBe("for Ava from Grandma");
    // New print files are made from the new words before the next order.
    expect(view.contentKey).not.toBe(keyBefore);
    const html = renderToStaticMarkup(createElement(CoverFront, { book: view, mode: "screen" }));
    expect(html).toContain("Ava and the night garden");
    expect(html).toContain("for Ava from Grandma");
    expect(html).not.toContain("starring");
  });

  it("goes back to the usual starring line when the cover line is left empty", async () => {
    await updateTitleAndCover(userId, bookId, { title: "Ava and the moon", coverLine: "my own line", backBlurb: "A story about Ava and the moon at night." });
    await updateTitleAndCover(userId, bookId, { title: "Ava and the moon", coverLine: "   ", backBlurb: "A story about Ava and the moon at night." });
    const after = await bookNow();
    expect(after.coverLine).toBeNull();
    expect((await buildBookView(after)).coverLine).toBe("starring Ava");
  });

  it("changes print files only when something changed, and only for a new title or new cover words", async () => {
    const book = await bookNow();
    const same = await updateTitleAndCover(userId, bookId, { title: book.title!, coverLine: "", backBlurb: book.backBlurb ?? "" });
    expect(same).toMatchObject({ ok: true, changed: false });
    expect((await bookNow()).version).toBe(book.version);
    // A new title alone: the title is part of the print files' key, so no new version is needed.
    await updateTitleAndCover(userId, bookId, { title: "A whole new title", coverLine: "", backBlurb: book.backBlurb ?? "" });
    expect((await bookNow()).version).toBe(book.version);
  });

  it("checks the new words like a page's words, and says which box needs a fix", async () => {
    const book = await bookNow();
    const blocked = await updateTitleAndCover(userId, bookId, { title: "The knife fight", coverLine: "", backBlurb: book.backBlurb ?? "" });
    expect(blocked).toMatchObject({ ok: false, field: "title" });
    const named = await updateTitleAndCover(userId, bookId, { title: "Ava and the moon", coverLine: "a Marvel adventure", backBlurb: book.backBlurb ?? "" });
    expect(named).toMatchObject({ ok: false, field: "coverLine" });
    const short = await updateTitleAndCover(userId, bookId, { title: "Ava and the moon", coverLine: "", backBlurb: "Hi" });
    expect(short).toMatchObject({ ok: false, field: "backBlurb" });
    // Nothing was saved.
    expect((await bookNow()).title).toBe(book.title);
  });

  it("only lets the book's owner change it", async () => {
    const stranger = await makeUser("someone@else.test");
    const res = await updateTitleAndCover(stranger.id, bookId, { title: "Not mine", coverLine: "", backBlurb: "Someone else's words for this book." });
    expect(res).toMatchObject({ ok: false, message: "Book not found." });
  });
});
