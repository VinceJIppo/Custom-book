"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { APP_INSTALLED_EVENT, INSTALL_PROMPT_KEY, INSTALL_READY_EVENT, markedInstalled } from "@/components/brand/installedApp";
import { canOfferInstall, installFromTap, type InstallPrompt } from "@/lib/homeScreen/install";

type InstallWindow = Window & { [INSTALL_PROMPT_KEY]?: InstallPrompt | null };
type InstallNavigator = Navigator & { install?: () => Promise<unknown> };

function offerNow(): boolean {
  try {
    const w = window as InstallWindow;
    const n = navigator as InstallNavigator;
    return canOfferInstall({
      userAgent: n.userAgent,
      touchPoints: n.maxTouchPoints ?? 0,
      installed: markedInstalled(document, w),
      savedPrompt: !!w[INSTALL_PROMPT_KEY],
      installMethod: typeof n.install === "function",
    });
  } catch {
    return false;
  }
}

/** Buttons on the page, told again after a tap (the kept prompt is used up then, with no event to say so). */
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Chrome's signals from the head script (a prompt kept, StoryStar installed) and taps redraw the button. */
function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener(INSTALL_READY_EVENT, onChange);
  window.addEventListener(APP_INSTALLED_EVENT, onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener(INSTALL_READY_EVENT, onChange);
    window.removeEventListener(APP_INSTALLED_EVENT, onChange);
  };
}

/** The server, and the browser's first draw, never show it. */
const never = () => false;

/**
 * "Install StoryStar": one tap opens Chrome's own install sheet, on Android only (lib/homeScreen/install.ts).
 * Nothing is drawn on the server or until Chrome says StoryStar can be installed (its
 * beforeinstallprompt event, which never comes once it is installed), so it never shows where it
 * can't work; the written steps on /home-screen stay for everyone else. Never a persimmon button: a
 * quiet link (`variant` "link") or a secondary button.
 *
 * The tap (installFromTap) uses navigator.install() where the browser has it, and else Chrome's kept
 * beforeinstallprompt event, whose prompt() works once and only from a tap. `lead` goes before the
 * button, only while it shows.
 */
export function InstallButton({ variant = "link", lead, className = "" }: { variant?: "link" | "secondary"; lead?: ReactNode; className?: string }) {
  const offer = useSyncExternalStore(subscribe, offerNow, never);

  const install = () => {
    const w = window as InstallWindow;
    installFromTap({
      install: (navigator as InstallNavigator).install?.bind(navigator),
      saved: w[INSTALL_PROMPT_KEY] ?? null,
      forget: () => {
        w[INSTALL_PROMPT_KEY] = null;
      },
      done: changed,
    });
  };

  if (!offer) return null;
  const button = (
    <button type="button" onClick={install} className={variant === "secondary" ? "ss-btn ss-btn--secondary ss-btn--sm" : "ss-link inline-flex min-h-11 items-center"} data-testid="install-app">
      Install StoryStar
    </button>
  );
  if (!lead) return className ? <span className={className}>{button}</span> : button;
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 ${className}`} data-testid="install-app-offer">
      {lead}
      {button}
    </div>
  );
}
