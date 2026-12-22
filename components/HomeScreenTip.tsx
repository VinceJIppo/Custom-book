import Link from "next/link";
import type { ReactNode } from "react";
import { HOME_SCREEN_PATH } from "@/lib/homeScreen/device";
import { InstallButton } from "@/components/homeScreen/InstallButton";

/** Between two controls in the tip's row: seen, not read out. */
const DOT = <span aria-hidden> · </span>;

/**
 * A quiet "put StoryStar on your home screen" tip: an info note (ss-note, never a persimmon button)
 * with a "Show me how" link to the help page. Class ss-home-tip hides it inside the home screen app
 * itself (app/brand/storystar.css, set by components/brand/installedApp.ts).
 *
 * Where tips may and may never go, and when they stop, is in lib/homeScreen/tips.ts: the page asks
 * homeScreenTipsWanted on the server before drawing one, so a hidden tip never flashes. The words come
 * first, then the controls in a row of their own, each at least 44px tall, so they never split across
 * lines: "Show me how", then `dismiss`, an optional control (HideTips) for tips that stay put; the
 * painting tip has none, since it goes away by itself when the book is done. With `install`, the
 * quiet "Install StoryStar" link (Android only, once Chrome can install; nothing elsewhere) goes on a
 * line of its own under them: three controls in one row would wrap at a phone's width.
 * `label` comes first ("Tip:" unless the words say it themselves; null for none).
 */
export function HomeScreenTip({ children, dismiss, install = false, label = "Tip:", className = "", testId = "home-screen-tip" }: { children: ReactNode; dismiss?: ReactNode; install?: boolean; label?: string | null; className?: string; testId?: string }) {
  return (
    <div className={`ss-note ss-home-tip ${className}`} data-testid={testId}>
      {label && <>{label} </>}
      {children}{" "}
      <div className="flex flex-wrap items-center gap-x-2">
        <Link href={HOME_SCREEN_PATH} className="ss-link inline-flex min-h-11 items-center whitespace-nowrap">
          Show me how
        </Link>
        {dismiss && (
          <>
            {DOT}
            {dismiss}
          </>
        )}
      </div>
      {install && (
        <>
          {" "}
          <InstallButton className="block" />
        </>
      )}
    </div>
  );
}
