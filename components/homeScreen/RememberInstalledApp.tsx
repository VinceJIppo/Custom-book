"use client";

import { useEffect } from "react";
import { HOME_SCREEN_APP_ENDPOINT, markedInstalled } from "@/components/brand/installedApp";
import { deviceFrom } from "@/lib/homeScreen/device";

/** Sent at most once per page load, however often this is drawn. */
let sent = false;

/** What tellServerOnce reads from the page: the document, the window and the browser's name and touch screen. */
export interface AppPage {
  doc: Pick<Document, "documentElement">;
  win: object;
  nav: { userAgent: string; maxTouchPoints?: number };
}

/**
 * Inside the installed app on a phone or tablet (<html data-app="installed">, set before first paint
 * by the head script, and an iPhone, iPad or Android browser name), posts once to
 * HOME_SCREEN_APP_ENDPOINT; a call that fails can go again on the next page load. True when it posted.
 * A browser tab never posts, and nor does a computer: StoryStar installed from Chrome or Edge on a
 * computer is not the phone's home screen app the privacy page speaks of, so its tips stay.
 */
export function tellServerOnce(page: AppPage, post: (url: string) => Promise<unknown>): boolean {
  if (sent) return false;
  if (!markedInstalled(page.doc, page.win)) return false;
  try {
    const device = deviceFrom(page.nav.userAgent ?? "", page.nav.maxTouchPoints ?? 0);
    if (device !== "iphone" && device !== "android") return false;
  } catch {
    return false;
  }
  sent = true;
  post(HOME_SCREEN_APP_ENDPOINT).catch(() => {
    sent = false;
  });
  return true;
}

/** For tests: as on a fresh page load. */
export function forgetToldServer() {
  sent = false;
}

/**
 * Inside the installed home screen app on a phone or tablet, tells our server once that this
 * signed-in account opened it, so the home screen tips stop in the browser too
 * (app/api/home-screen-app/route.ts). The layout draws this only for a signed-in account that hasn't
 * told us yet.
 */
export function RememberInstalledApp() {
  useEffect(() => {
    tellServerOnce({ doc: document, win: window, nav: navigator }, (url) => fetch(url, { method: "POST", cache: "no-store", credentials: "same-origin" }));
  }, []);
  return null;
}
