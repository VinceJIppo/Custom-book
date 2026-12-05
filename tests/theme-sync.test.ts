import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { builtInThemeId, getThemeForUser, listThemesForUser, loadBuiltInThemeFiles, syncBuiltInThemes } from "@/lib/themes";
import { houseStories } from "@/lib/schemas/theme";
import { makeUser, resetDb } from "./helpers";

const copiesBySlug = async () => {
  const rows = await db.theme.findMany({ where: { isBuiltIn: true }, select: { slug: true } });
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.slug, (counts.get(r.slug) ?? 0) + 1);
  return counts;
};

describe("built-in themes in the database", () => {
  beforeEach(async () => {
    await resetDb();
    await db.theme.deleteMany({ where: { isBuiltIn: true } });
  });

  it("are stored once each, even when the website and the worker sync at the same moment", async () => {
    await Promise.all([syncBuiltInThemes(true), syncBuiltInThemes(true), syncBuiltInThemes(true)]);
    const counts = await copiesBySlug();
    expect(counts.size).toBe(loadBuiltInThemeFiles().length);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
    expect(await db.theme.findUnique({ where: { id: builtInThemeId("telling-the-moon") } })).not.toBeNull();
  });

  it("show a theme stored twice by an older sync only once, and still find a book's copy by its id", async () => {
    await syncBuiltInThemes(true);
    const moon = loadBuiltInThemeFiles().find((t) => t.id === "telling-the-moon")!;
    await db.theme.create({ data: { id: "old-copy-of-the-moon", slug: moon.id, name: "Old name", config: { ...moon, name: "Old name" }, isBuiltIn: true, createdAt: new Date(Date.now() + 60_000) } });
    const user = await makeUser();

    const listed = await listThemesForUser(user.id);
    expect(listed.filter((t) => t.slug === "telling-the-moon")).toHaveLength(1);
    expect(houseStories(listed).filter((s) => s.starter.id === "telling-the-moon")).toHaveLength(1);
    expect(listed.find((t) => t.slug === "telling-the-moon")!.id).toBe(builtInThemeId("telling-the-moon"));
    expect((await getThemeForUser("old-copy-of-the-moon", user.id))?.slug).toBe("telling-the-moon");

    // The next sync brings every copy up to date.
    await syncBuiltInThemes(true);
    expect((await db.theme.findUniqueOrThrow({ where: { id: "old-copy-of-the-moon" } })).name).toBe(moon.name);
  });
});
