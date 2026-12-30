/* eslint-disable @next/next/no-img-element */
"use client";

import { useEffect, useRef, useState } from "react";

/** A picture as it was when some feedback was sent. It may have been painted again or deleted since; then it says so. */
export function RecordPicture({ url, alt, className = "" }: { url: string | null; alt: string; className?: string }) {
  const [gone, setGone] = useState(!url);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    // It may have failed before this code was running.
    if (img.current?.complete && !img.current.naturalWidth) setGone(true);
  }, []);
  if (gone || !url) {
    return <span className={`body-s flex aspect-square items-center justify-center rounded-[var(--radius-sm)] bg-paper-sunk p-3 text-center text-ink-muted ${className}`}>{url ? "This picture has been replaced or deleted since." : "No picture yet"}</span>;
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className={`block ${className}`}>
      <img ref={img} src={url} alt={alt} loading="lazy" onError={() => setGone(true)} className="w-full rounded-[var(--radius-sm)] bg-paper-sunk object-contain" />
    </a>
  );
}
