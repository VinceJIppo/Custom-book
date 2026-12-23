import { notFound } from "next/navigation";
import { isAdminEmail } from "./admin";
import { getCurrentUser } from "./auth";

/**
 * The theme builder and the story maker are for admins only (lib/adminPages.ts): anyone else gets "not
 * found", as on their pages and the admin pages, before the form is read or anything is checked, drafted
 * or charged. Every one of their actions calls this first (app/actions.ts, app/storyActions.ts). It isn't
 * in either of those files, because everything they export can be called from a browser.
 */
export async function themeAdmin() {
  const user = await getCurrentUser();
  if (!isAdminEmail(user.email)) notFound();
  return user;
}
