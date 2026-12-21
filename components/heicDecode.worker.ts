/**
 * Reads a HEIC photo in the browser, for browsers that can't show one (Chrome and Firefox away
 * from Apple devices), so it goes up as a JPEG like any other photo instead of being converted on
 * the server. Runs in its own worker (components/PhotoCropper.tsx openHeic), ended after one
 * photo: decoding takes a second or more, which the page's thread would spend frozen, and the
 * decoder's memory goes with the worker.
 *
 * The decoder is libheif-js (libheif built to WebAssembly, LGPL-3.0, about 0.7 MB gzipped). It is
 * loaded only here, unmodified and in its own file, and only when a photo needs it.
 */
import { heicSize } from "@/lib/images/heicSize";

type Ask = { bytes: Uint8Array; maxPixels: number; maxSide: number };
type Answer = { bitmap: ImageBitmap } | { error: string };

const scope = self as unknown as { onmessage: ((e: MessageEvent<Ask>) => void) | null; postMessage(answer: Answer, transfer?: Transferable[]): void };

async function read({ bytes, maxPixels, maxSide }: Ask): Promise<ImageBitmap> {
  // Too big to decode is known from the header, before the decoder is even loaded.
  const size = heicSize(bytes);
  if (size && size.width * size.height > maxPixels) throw new Error("This photo is too large to read here");
  const { default: libheif } = await import("libheif-js/libheif-wasm/libheif-bundle.mjs");
  const lib = libheif();
  const decoder = new lib.HeifDecoder();
  const images = decoder.decode(bytes);
  try {
    const image = images[0];
    if (!image) throw new Error("No picture in this HEIC file");
    const width = image.get_width();
    const height = image.get_height();
    if (width * height > maxPixels) throw new Error("This photo is too large to read here");
    const data = new Uint8ClampedArray(width * height * 4);
    await new Promise<void>((resolve, reject) => image.display({ data, width, height }, (r) => (r ? resolve() : reject(new Error("The HEIC photo couldn't be read")))));
    // Shrunk here to what the page uses (MAX_SIDE), so a small picture goes back to it.
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const pixels = new ImageData(data, width, height);
    return scale < 1 ? createImageBitmap(pixels, { resizeWidth: Math.round(width * scale), resizeHeight: Math.round(height * scale), resizeQuality: "high" }) : createImageBitmap(pixels);
  } finally {
    for (const image of images) image.free();
    decoder.decoder.delete();
  }
}

scope.onmessage = (e) => {
  read(e.data).then(
    (bitmap) => scope.postMessage({ bitmap }, [bitmap]),
    (err) => scope.postMessage({ error: String((err as Error)?.message ?? err) }),
  );
};
