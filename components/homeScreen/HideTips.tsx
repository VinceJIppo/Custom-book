import { hideHomeScreenTipsAction } from "@/app/home-screen/actions";

/**
 * The "Hide this tip" control inside a HomeScreenTip: a small form that posts to our server, which
 * remembers it with the ss-tips cookie (app/home-screen/actions.ts). It works before the page's code
 * has loaded, and it is styled as a link, never a button that competes with the page's own, at least
 * 44px tall to tap like the site's other link buttons.
 */
export function HideTips() {
  return (
    <form action={hideHomeScreenTipsAction} className="inline">
      <button type="submit" className="ss-link inline-flex min-h-11 items-center whitespace-nowrap" data-testid="hide-tips">
        Hide this tip
      </button>
    </form>
  );
}
