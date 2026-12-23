import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, User } from "@prisma/client";

// A save answers within 100 ms here, instead of 90 seconds.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/visitorWait", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/visitorWait")>();
  return { ...real, answerWithin: <T,>(label: string, work: () => Promise<T>, late: T) => real.answerWithin(label, work, late, 100) };
});
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { mockDraftTheme } from "@/lib/providers/story/mock";
import { TAKING_LONGER } from "@/lib/visitorWait";
import { saveThemeAction } from "@/app/actions";
import { configHash } from "@/lib/configHash";
import { makeUser, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";

describe("a theme save whose word checks are slow", () => {
  beforeEach(async () => {
    process.env.ADMIN_EMAILS = ADMIN;
    resetConfigCache();
    await resetDb();
    session.user = await makeUser(ADMIN);
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    resetProviders();
    session.user = null;
  });

  it("tells the admin it is taking longer, so what they typed stays on the page, and still saves once it is checked", async () => {
    let answer!: () => void;
    const slow = new Promise<void>((r) => (answer = r));
    resetProviders({
      moderation: {
        name: "anthropic",
        async check() {
          await slow;
          return { ok: true, categories: [] };
        },
      },
    });
    const c = { ...mockDraftTheme({ description: "loves rockets" }), id: "rockets" };
    const theme = await db.theme.create({ data: { slug: c.id, name: c.name, config: c as unknown as Prisma.InputJsonValue, ownerId: session.user!.id, isBuiltIn: false } });
    const fd = new FormData();
    const fields = { themeId: theme.id, filledFrom: configHash(c), name: "Rocket Hill", genre: c.genre ?? "", ageMin: "3", ageMax: "7", pitch: c.pitch, setting: c.setting, storyBeats: c.storyBeats.join("\n"), contentRules: c.contentRules.join("\n"), defaultStyle: c.artDirection.defaultStyle, mood: c.artDirection.mood, palette0: "#112233", palette1: "#445566" };
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    expect(await saveThemeAction(null, fd)).toEqual({ message: TAKING_LONGER, errors: undefined });
    const name = async () => (await db.theme.findUniqueOrThrow({ where: { id: theme.id } })).name;
    expect(await name()).toBe(c.name);
    answer();
    await vi.waitFor(async () => expect(await name()).toBe("Rocket Hill"));
    // Pressed again on the same page: its own save is no change made somewhere else.
    expect(await saveThemeAction(null, fd)).toMatchObject({ ok: true });
    fd.set("name", "Rocket Valley");
    expect(await saveThemeAction(null, fd)).toMatchObject({ changed: true });
    expect(await name()).toBe("Rocket Hill");
  });
});
