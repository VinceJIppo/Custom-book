"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * A character drawing that says so when it doesn't load, instead of showing the browser's broken
 * picture. Try again asks the page for a fresh signed link (they last a few minutes) and loads it
 * again. A drawing whose file is missing from storage is shown by the page itself (missing).
 */
export function DrawingImage({ src, alt, className, missing = false }: { src: string; alt: string; className?: string; missing?: boolean }) {
  const router = useRouter();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // A fresh link (after Try again, or the page's own refresh) is a new chance to load.
  const failed = missing || failedSrc === src;
  if (failed) {
    return (
      <div className={`${className ?? ""} flex aspect-[3/2] flex-col items-center justify-center gap-3 p-4 text-center`} role="status" data-testid="drawing-missing">
        <p className="body-s text-ink-muted">{missing ? "We couldn't find the picture for this drawing." : "This picture didn't load."}</p>
        {!missing && (
          <button type="button" className="ss-btn ss-btn--secondary ss-btn--sm" onClick={() => router.refresh()}>
            Try again
          </button>
        )}
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} onError={() => setFailedSrc(src)} />;
}
