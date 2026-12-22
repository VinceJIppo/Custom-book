import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import type { User } from "@prisma/client";

const session = vi.hoisted(() => ({ user: null as Partial<User> | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));

import BookLayout from "@/app/books/[id]/layout";
import PersonLayout from "@/app/children/[id]/layout";
import PeopleLayout from "@/app/people/layout";

/** Every loading.tsx under app, and the folder it sits in. */
function loadingScreens(dir = path.join(process.cwd(), "app")): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? loadingScreens(path.join(dir, e.name)) : e.name === "loading.tsx" ? [dir] : []));
}

/** The digest Next.js gives a redirect() it throws: "NEXT_REDIRECT;replace;/welcome;307;". */
async function redirectOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return String((err as { digest?: string }).digest ?? err);
  }
}

// A loading screen wraps the pages under it in a boundary that starts the answer at once, so a
// redirect a page throws comes too late to be a 307. The layouts beside them send the visitor on first.
describe("pages behind a loading screen", () => {
  it("each have a layout above the screen that checks the visitor first", () => {
    const screens = loadingScreens();
    expect(screens.length).toBeGreaterThan(0);
    const app = path.join(process.cwd(), "app");
    for (const dir of screens) {
      // The loading screen's own folder, or one above it under app/, has a layout that checks.
      const layouts: string[] = [];
      for (let d = dir; d !== app; d = path.dirname(d)) if (fs.existsSync(path.join(d, "layout.tsx"))) layouts.push(fs.readFileSync(path.join(d, "layout.tsx"), "utf8"));
      expect(layouts.some((l) => l.includes("await requireOnboardedUser()")), path.relative(app, dir)).toBe(true);
    }
  });

  it("send a visitor who hasn't confirmed they are 18 or older to Welcome with a real redirect, and let everyone else through", async () => {
    for (const Layout of [BookLayout, PersonLayout, PeopleLayout]) {
      session.user = { id: "u1", email: "new@example.com", ageConfirmedAt: null };
      expect(await redirectOf(Layout({ children: createElement("p") }))).toBe("NEXT_REDIRECT;replace;/welcome;307;");
      session.user = { id: "u1", email: "new@example.com", ageConfirmedAt: new Date() };
      const child = createElement("p", null, "the page");
      expect(await Layout({ children: child })).toBe(child);
    }
  });
});
