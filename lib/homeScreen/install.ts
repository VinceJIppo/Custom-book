import { deviceFrom } from "./device";

/**
 * When the "Install StoryStar" button (components/homeScreen/InstallButton.tsx) shows. Plain code
 * with no browser objects, so it can be tested; the button reads these facts from the page.
 */
export interface InstallFacts {
  /** The browser's name (navigator.userAgent). */
  userAgent: string;
  /** navigator.maxTouchPoints: iPad's Safari names itself as a Mac, and only its touch screen gives it away. */
  touchPoints: number;
  /** <html data-app="installed">: this is the installed app, or StoryStar was just installed from this tab. */
  installed: boolean;
  /** Chrome's beforeinstallprompt event is kept, unused (components/brand/installedApp.ts). */
  savedPrompt: boolean;
  /**
   * typeof navigator.install === "function" (Chrome and Edge 158 and later; it needs the manifest's id).
   * Never enough on its own: Chrome has it on every secure page, installable or not and installed or
   * not. The tap uses it when there (installFromTap).
   */
  installMethod: boolean;
}

/**
 * Only on an Android phone or tablet, only once Chrome has said StoryStar can be installed (the kept
 * beforeinstallprompt event, which Chrome sends only while the site is installable and not installed
 * yet), and never once it is installed. navigator.install alone never shows it: Chrome has it in
 * every tab, including for a parent who already installed StoryStar or where Chrome would refuse.
 * Never on an iPhone or iPad, where no website can add itself, and never on a computer, where the
 * card and the help page are about the phone. Firefox on Android sends no signal, so it keeps the
 * written steps on /home-screen.
 */
export function canOfferInstall(f: InstallFacts): boolean {
  if (f.installed) return false;
  if (deviceFrom(f.userAgent, f.touchPoints) !== "android") return false;
  return f.savedPrompt;
}

/** Chrome's beforeinstallprompt event, kept by the head script (components/brand/installedApp.ts). */
export interface InstallPrompt {
  prompt: () => Promise<unknown> | void;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * What one tap on "Install StoryStar" does. `install` is navigator.install where the browser has it
 * (it needs the manifest's id): it opens the install sheet, and the parent closing it (AbortError)
 * ends there. Without it, or when it fails another way, the kept beforeinstallprompt event's prompt()
 * opens Chrome's sheet: it works once and only from a tap, so it is called before anything is waited
 * for, and `forget` drops the event first. `done` runs once the sheet has closed.
 */
export function installFromTap(t: { install?: (() => Promise<unknown>) | null; saved: InstallPrompt | null; forget: () => void; done: () => void }): "install" | "prompt" | "nothing" {
  const prompt = () => {
    const saved = t.saved;
    if (!saved) {
      t.done();
      return "nothing" as const;
    }
    t.forget();
    try {
      void Promise.resolve(saved.prompt())
        .then(() => saved.userChoice)
        .catch(() => undefined)
        .finally(t.done);
    } catch {
      t.done();
    }
    return "prompt" as const;
  };
  if (typeof t.install !== "function") return prompt();
  let asked: Promise<unknown>;
  try {
    asked = Promise.resolve(t.install());
  } catch {
    return prompt();
  }
  void asked.then(t.done, (err: unknown) => {
    if ((err as { name?: string } | null)?.name === "AbortError") t.done();
    else prompt();
  });
  return "install";
}
