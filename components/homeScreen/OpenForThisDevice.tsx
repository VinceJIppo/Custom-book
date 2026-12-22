"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { deviceFrom } from "@/lib/homeScreen/device";

/**
 * Holds the help page's steps (one <details data-device> each) and, once the page has loaded, opens
 * the visitor's own: the one named in the address (/home-screen#android), else the one for this
 * device. The server already opened it when the browser's name was clear (an iPhone or Android
 * phone, a Windows computer), so most visitors see nothing move. A Mac is the exception: iPad's
 * Safari names itself as a Mac, and only here can the touch screen tell them apart. A link to other
 * steps on the page opens them too. A section the visitor opened or closed stays as they left it.
 */
export function OpenForThisDevice({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sections = [...(box.current?.querySelectorAll<HTMLDetailsElement>("details[data-device]") ?? [])];
    const named = () => {
      try {
        const hash = decodeURIComponent(location.hash.slice(1));
        return sections.find((d) => d.id === hash) ?? null;
      } catch {
        return null;
      }
    };
    const open = (d: HTMLDetailsElement | null | undefined) => {
      if (d && !d.open) d.open = true;
    };
    let device: string | null = null;
    try {
      device = deviceFrom(navigator.userAgent, navigator.maxTouchPoints ?? 0);
    } catch {}
    open(named() ?? sections.find((d) => d.dataset.device === device));
    // A link to other steps on this page (#android) opens them too.
    const onHash = () => open(named());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return (
    <div ref={box} className="space-y-4">
      {children}
    </div>
  );
}
