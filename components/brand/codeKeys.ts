/**
 * What the page's guard (codeGuard.ts, a script in the page's head) and the page's own code (CodeReady.tsx)
 * share. In a file of its own so the browser doesn't download the guard's text a second time.
 */

/** sessionStorage: this tab's last automatic reload, until the page's code runs. */
export const CODE_RETRY_KEY = "ss-code-retry";

/** window[CODE_RAN_KEY] is true once the page's code has run, even if an error page replaces the page (and <html>'s data-code) later. */
export const CODE_RAN_KEY = "__ssCodeRan";

/** window[CODE_ERRORS_KEY]: the errors the guard has caught, for its report. An error page adds the one it replaced the page for, which React keeps to itself. */
export const CODE_ERRORS_KEY = "__ssCodeErrors";
