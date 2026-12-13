"use client";

import { useEffect, useRef, useState } from "react";

/** A photo the photo screens take: JPG, PNG or HEIC (some systems give HEIC no type, so the name counts too). */
export function isPhotoFile(f: File): boolean {
  return /^image\/(jpeg|png|heic|heif)$/i.test(f.type) || /\.(jpe?g|png|heic|heif)$/i.test(f.name);
}

const hasFiles = (e: DragEvent | React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Drag and drop for photos: spread `zone` on the element photos can be dropped on; `dragging` is
 * true while photos are held over it. While a screen with a drop zone is open, a photo dropped
 * anywhere else on the page is ignored instead of making the browser open it (which would leave
 * the page and lose what was typed). Dropping is an extra: the "Add a photo" buttons still work.
 */
export function usePhotoDrop(onPhotos: (files: File[]) => void, enabled = true) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const latest = useRef(onPhotos);
  useEffect(() => {
    latest.current = onPhotos;
  });

  // A photo dropped anywhere else is ignored while this screen is open, even when this zone is full or off.
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  const zone = enabled
    ? {
        onDragEnter: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          depth.current += 1;
          setDragging(true);
        },
        onDragOver: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: () => {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDragging(false);
        },
        onDrop: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.stopPropagation();
          depth.current = 0;
          setDragging(false);
          const photos = Array.from(e.dataTransfer.files).filter(isPhotoFile);
          if (photos.length) latest.current(photos);
        },
      }
    : {};
  return { dragging, zone };
}

/**
 * An area photos can be dropped on. Its dashed outline shows only where a mouse can drag (never on
 * phones), and turns delft while photos are held over it.
 */
export function PhotoDropZone({
  onPhotos,
  enabled = true,
  className = "",
  children,
  testId,
}: {
  onPhotos: (files: File[]) => void;
  enabled?: boolean;
  className?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  const { dragging, zone } = usePhotoDrop(onPhotos, enabled);
  return (
    <div
      {...zone}
      data-testid={testId}
      data-dragging={dragging || undefined}
      className={`rounded-[var(--radius-md)] border-2 border-dashed transition-colors ${dragging ? "border-delft bg-paper-sunk" : enabled ? "border-transparent pointer-fine:border-line" : "border-transparent"} ${className}`}
    >
      {children}
    </div>
  );
}
