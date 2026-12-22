/**
 * Running as the home screen app: set before first paint by an inline <head> script (app/layout.tsx,
 * like THEME_SCRIPT), so the "put StoryStar on your home screen" tips (class ss-home-tip) never show
 * inside the app itself, not even for a moment. The CSS rule that hides them is at the end of
 * app/brand/storystar.css.
 *
 * An installed app reports one of the display modes standalone or minimal-ui; iPhone and iPad report
 * fullscreen instead (WebKit bug 264218), so fullscreen counts only there (on a computer it is just a
 * browser in full screen, F11). iPhone's older home screen apps set navigator.standalone. A browser
 * tab reports "browser" and sets nothing. Everything is wrapped in try/catch, so an old browser just
 * shows the tips.
 *
 * It also sets window[INSTALLED_KEY], which React never touches: if React redraws <html> (it can
 * after a "not found" in the middle of a page) the attribute is gone, and KeepInstalledMark
 * (components/homeScreen/KeepInstalledMark.tsx) puts it back from there, the way the header puts
 * data-theme back.
 *
 * The same script catches Chrome's install signals, which usually come while the page loads, before
 * React runs (components/homeScreen/InstallButton.tsx shows the "Install StoryStar" button later):
 * - beforeinstallprompt: Chrome's own mini bar is held back (preventDefault), the event is kept on
 *   window[INSTALL_PROMPT_KEY] for the button's tap (its prompt() works once), and INSTALL_READY_EVENT
 *   tells a button already on the page.
 * - appinstalled: StoryStar was just installed from this tab, so the tab is marked installed too
 *   (the tips and the button hide), the kept event is forgotten, and APP_INSTALLED_EVENT is sent.
 */
export const INSTALLED_APP_ATTRIBUTE = "data-app";
/** window[INSTALLED_KEY] is true once the head script found the installed app (or StoryStar was installed from this tab). */
export const INSTALLED_KEY = "__ssInstalled";
/** Where the kept beforeinstallprompt event waits for a tap, or null once it is used or the app is installed. */
export const INSTALL_PROMPT_KEY = "__ssInstallPrompt";
/** Sent on window when Chrome says StoryStar can be installed. */
export const INSTALL_READY_EVENT = "ss-install-ready";
/** Sent on window when StoryStar was installed from this tab. */
export const APP_INSTALLED_EVENT = "ss-app-installed";
/** Where the installed app tells our server, once, that a signed-in account opened it (app/api/home-screen-app/route.ts). */
export const HOME_SCREEN_APP_ENDPOINT = "/api/home-screen-app";

export const INSTALLED_APP_SCRIPT = `(function(){try{var n=window.navigator,u=n.userAgent||"",m=function(q){try{return !!(window.matchMedia&&window.matchMedia("(display-mode: "+q+")").matches)}catch(e){return false}},ios=/iPhone|iPad|iPod/.test(u)||(/Macintosh/.test(u)&&n.maxTouchPoints>1);if(n.standalone===true||m("standalone")||(ios&&m("fullscreen"))||m("minimal-ui")){window["${INSTALLED_KEY}"]=true;document.documentElement.setAttribute("${INSTALLED_APP_ATTRIBUTE}","installed")}}catch(e){}try{var w=window,tell=function(t){try{w.dispatchEvent(new Event(t))}catch(e){}};w.addEventListener("beforeinstallprompt",function(e){e.preventDefault();w["${INSTALL_PROMPT_KEY}"]=e;tell("${INSTALL_READY_EVENT}")});w.addEventListener("appinstalled",function(){w["${INSTALL_PROMPT_KEY}"]=null;w["${INSTALLED_KEY}"]=true;document.documentElement.setAttribute("${INSTALLED_APP_ATTRIBUTE}","installed");tell("${APP_INSTALLED_EVENT}")})}catch(e){}})();`;

/**
 * True on a page marked as the installed app: the attribute, or window[INSTALLED_KEY] when React has
 * redrawn <html> and the attribute is not back yet. False when either can't be read.
 */
export function markedInstalled(doc: Pick<Document, "documentElement">, win: object): boolean {
  try {
    return doc.documentElement.getAttribute(INSTALLED_APP_ATTRIBUTE) === "installed" || (win as Record<string, unknown>)[INSTALLED_KEY] === true;
  } catch {
    return false;
  }
}
