import type { ReactNode } from "react";
import { requireOnboardedUser } from "@/lib/session";

/**
 * Sends a visitor who isn't signed in (or hasn't confirmed they are 18 or older) on before the family forms
 * start, above the loading screen beside this layout. A redirect thrown by the page itself would come
 * inside that loading screen's boundary, after the answer has started: a 200 with a redirect the
 * browser's script has to follow, instead of a real 307. The page's own check reads the same cached
 * user (lib/auth.ts), so this costs no extra query.
 */
export default async function PeopleLayout({ children }: { children: ReactNode }) {
  await requireOnboardedUser();
  return children;
}
