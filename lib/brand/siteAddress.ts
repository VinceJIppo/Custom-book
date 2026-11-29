import { getConfig } from "../config";
import { log } from "../log";

let warned = false;

/**
 * The web address printed on the back of every book ("storystar.com"): BOOK_SITE_ADDRESS, or
 * APP_URL's address without "www.". Printed books can't be changed later, so in production it
 * warns (once) when the address is clearly not the public one.
 */
export function printedSiteAddress(): string {
  const cfg = getConfig();
  const address = cfg.BOOK_SITE_ADDRESS ?? new URL(cfg.APP_URL).host.replace(/^www\./, "");
  if (!warned && cfg.NODE_ENV === "production" && /(^localhost|\.onrender\.com$|\.invalid$)/.test(address)) {
    warned = true;
    log.warn("Books will be printed with this web address on the back. Set BOOK_SITE_ADDRESS to your own domain.", { address });
  }
  return address;
}
