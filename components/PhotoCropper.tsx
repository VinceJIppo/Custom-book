"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isHeic } from "@/lib/images/heicSize";

/** A box in fractions (0 to 1) of the image's width and height. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Longest side of the photo we send. Plenty for drawing a character, and keeps uploads small. */
export const MAX_SIDE = 2400;
/** How long making the JPEG to send may take before the photo counts as unreadable. */
const CROP_LIMIT_MS = 20_000;
const MIN = 0.08;

/** Largest HEIC photo the browser reads itself (a 48 MP phone photo fits). A bigger one goes as it is, and the server explains. */
export const HEIC_MAX_PIXELS = 50_000_000;
/** How long reading a HEIC photo here may take (loading the reader included) before it goes as it is. */
const HEIC_LIMIT_MS = 30_000;

/**
 * Reads a HEIC photo this browser can't show, in a worker (components/heicDecode.worker.ts), upright
 * and no bigger than MAX_SIDE. Null when it isn't HEIC or can't be read here: then the original goes
 * up, and the server converts it.
 */
export async function openHeic(file: File): Promise<ImageBitmap | null> {
  if (typeof Worker === "undefined" || !isHeic(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const worker = new Worker(new URL("./heicDecode.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<ImageBitmap | null>((resolve) => {
      const late = setTimeout(() => resolve(null), HEIC_LIMIT_MS);
      worker.onmessage = (e: MessageEvent<{ bitmap?: ImageBitmap }>) => {
        clearTimeout(late);
        resolve(e.data.bitmap ?? null);
      };
      worker.onerror = () => {
        clearTimeout(late);
        resolve(null);
      };
      worker.postMessage({ bytes, maxPixels: HEIC_MAX_PIXELS, maxSide: MAX_SIDE }, [bytes.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

/**
 * Opens a photo the browser can decode, upright (phone rotation applied), no bigger than MAX_SIDE:
 * a 12-megapixel phone photo held at full size takes about 47 MB, and a few of them can make a
 * phone reload the page. A HEIC photo the browser can't show is read by openHeic, so it is
 * cropped and sent as a JPEG like the rest. Null for anything else it can't read. A browser that
 * rejects the rotation option gets a second try without it.
 */
export async function openPhoto(file: File): Promise<ImageBitmap | null> {
  let full: ImageBitmap;
  try {
    full = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    try {
      full = await createImageBitmap(file);
    } catch {
      return openHeic(file).catch(() => null);
    }
  }
  const scale = MAX_SIDE / Math.max(full.width, full.height);
  if (scale >= 1) return full;
  try {
    const small = await createImageBitmap(full, { resizeWidth: Math.round(full.width * scale), resizeHeight: Math.round(full.height * scale), resizeQuality: "high" });
    full.close();
    return small;
  } catch {
    return full;
  }
}

/** Cuts the box out of the photo and returns a JPEG no bigger than MAX_SIDE. */
export async function cropToJpeg(bitmap: ImageBitmap, box: Box, name: string): Promise<File> {
  const sx = Math.round(box.left * bitmap.width);
  const sy = Math.round(box.top * bitmap.height);
  const sw = Math.max(1, Math.round(box.width * bitmap.width));
  const sh = Math.max(1, Math.round(box.height * bitmap.height));
  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  canvas.getContext("2d")!.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  // Some phones never answer when short of memory: give up after a while so Save doesn't stay on "Saving...".
  const blob = await new Promise<Blob>((res, rej) => {
    const late = setTimeout(() => rej(new Error("Making the photo took too long")), CROP_LIMIT_MS);
    canvas.toBlob(
      (b) => {
        clearTimeout(late);
        if (b) res(b);
        else rej(new Error("Could not make the photo"));
      },
      "image/jpeg",
      0.92,
    );
  });
  return new File([blob], name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
}

/** Head and shoulders around a face box, kept inside the photo. */
export function headAndShoulders(face: Box, aspect: number): Box {
  // Work in pixels-ish units so the crop is roughly square on screen.
  const cx = face.left + face.width / 2;
  const cy = face.top + face.height / 2 + face.height * 0.35;
  const sizeY = Math.min(1, face.height * 2.8);
  const sizeX = Math.min(1, (sizeY / aspect) * 1);
  const left = Math.min(Math.max(cx - sizeX / 2, 0), 1 - sizeX);
  const top = Math.min(Math.max(cy - sizeY / 2, 0), 1 - sizeY);
  return { left, top, width: sizeX, height: sizeY };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** A pet: the whole animal with a little room around it (about 1.15 times its box), kept inside the photo. */
export function padBox(box: Box, factor = 1.15): Box {
  const width = Math.min(1, box.width * factor);
  const height = Math.min(1, box.height * factor);
  const left = clamp(box.left + box.width / 2 - width / 2, 0, 1 - width);
  const top = clamp(box.top + box.height / 2 - height / 2, 0, 1 - height);
  return { left, top, width, height };
}

type Drag = { mode: "move" | "nw" | "ne" | "sw" | "se"; x: number; y: number; start: Box } | null;

/**
 * Shows the photo with a box the parent can drag and resize.
 * onDone gets the chosen box (or null for "use the whole photo").
 */
export function PhotoCropper({
  bitmap,
  initial,
  title,
  hint,
  onDone,
  onCancel,
  primary = true,
}: {
  bitmap: ImageBitmap;
  initial: Box | null;
  title: string;
  hint: string;
  onDone: (box: Box | null) => void;
  onCancel: () => void;
  /** False when the page already shows its main (persimmon) action. */
  primary?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box>(initial ?? { left: 0.1, top: 0.1, width: 0.8, height: 0.8 });
  const drag = useRef<Drag>(null);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
    c.width = Math.round(bitmap.width * scale);
    c.height = Math.round(bitmap.height * scale);
    c.getContext("2d")!.drawImage(bitmap, 0, 0, c.width, c.height);
  }, [bitmap]);

  const onPointerMove = useCallback((e: PointerEvent) => {
    const d = drag.current;
    const wrap = wrapRef.current;
    if (!d || !wrap) return;
    const r = wrap.getBoundingClientRect();
    const dx = (e.clientX - d.x) / r.width;
    const dy = (e.clientY - d.y) / r.height;
    const s = d.start;
    let { left, top, width, height } = s;
    if (d.mode === "move") {
      left = clamp(s.left + dx, 0, 1 - s.width);
      top = clamp(s.top + dy, 0, 1 - s.height);
    } else {
      const right = s.left + s.width;
      const bottom = s.top + s.height;
      if (d.mode.includes("w")) left = clamp(s.left + dx, 0, right - MIN);
      if (d.mode.includes("n")) top = clamp(s.top + dy, 0, bottom - MIN);
      const newRight = d.mode.includes("e") ? clamp(right + dx, left + MIN, 1) : right;
      const newBottom = d.mode.includes("s") ? clamp(bottom + dy, top + MIN, 1) : bottom;
      width = newRight - left;
      height = newBottom - top;
    }
    setBox({ left, top, width, height });
  }, []);

  useEffect(() => {
    const up = () => (drag.current = null);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", up);
    };
  }, [onPointerMove]);

  const begin = (mode: NonNullable<Drag>["mode"], e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    drag.current = { mode, x: e.clientX, y: e.clientY, start: box };
  };

  const pct = (n: number) => `${n * 100}%`;
  // 20px dot, with an invisible 44px hit area around it for fingers.
  const handle = "absolute size-5 rounded-full border-2 border-on-delft bg-delft shadow-lift touch-none before:absolute before:-inset-3 before:content-['']";

  return (
    <div className="ss-card ss-card--sunk space-y-3" data-testid="photo-cropper">
      <div>
        <p className="label">{title}</p>
        <p className="body-s mt-1 text-ink-muted">{hint}</p>
      </div>
      <div ref={wrapRef} className="relative mx-auto w-fit max-w-full touch-none select-none">
        <canvas ref={canvasRef} className="block max-h-[60vh] max-w-full" />
        {/* Dim the photo outside the box (clipped to the photo). */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute" style={{ left: pct(box.left), top: pct(box.top), width: pct(box.width), height: pct(box.height), boxShadow: "0 0 0 9999px rgba(20,20,40,0.55)" }} />
        </div>
        <div
          className="absolute cursor-move ring-2 ring-on-ceiling"
          style={{ left: pct(box.left), top: pct(box.top), width: pct(box.width), height: pct(box.height) }}
          onPointerDown={(e) => begin("move", e)}
          data-testid="crop-box"
        >
          <span className={`${handle} -left-2.5 -top-2.5 cursor-nwse-resize`} onPointerDown={(e) => begin("nw", e)} />
          <span className={`${handle} -right-2.5 -top-2.5 cursor-nesw-resize`} onPointerDown={(e) => begin("ne", e)} />
          <span className={`${handle} -bottom-2.5 -left-2.5 cursor-nesw-resize`} onPointerDown={(e) => begin("sw", e)} />
          <span className={`${handle} -bottom-2.5 -right-2.5 cursor-nwse-resize`} onPointerDown={(e) => begin("se", e)} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary ? "ss-btn ss-btn--primary" : "ss-btn ss-btn--secondary"} onClick={() => onDone(box)} data-testid="use-crop">
          Use this crop
        </button>
        <button type="button" className="ss-btn ss-btn--secondary" onClick={() => onDone(null)}>
          Use the whole photo
        </button>
        <button type="button" className="ss-btn ss-btn--secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
