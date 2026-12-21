/** The help page's full address on this site, on the server (it reads the APP_URL setting). */
import { getConfig } from "../config";
import { HOME_SCREEN_PATH } from "./device";

/** The /home-screen help page's full address (APP_URL), for its QR code and the first "Your book is ready" email. */
export function homeScreenUrl(): string {
  return `${getConfig().APP_URL.replace(/\/$/, "")}${HOME_SCREEN_PATH}`;
}
