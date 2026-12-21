/**
 * Decodes a HEIC photo off the website's main thread. The decoder (heic-decode, a WebAssembly
 * build of libheif) is slow JavaScript: on the main thread a 12 MP photo stopped every other
 * request for 2 to 3 seconds and a 24 MP one for 4 to 5, and the memory it grew to was never
 * given back. Here each photo gets its own short-lived worker thread, ended as soon as it answers,
 * so the website keeps answering meanwhile and the decoder's memory goes with the thread.
 */
import { Worker } from "node:worker_threads";

/**
 * The worker's code. It runs as plain CommonJS, outside the bundle, so heic-decode is found the
 * usual way from the app's folder (the website and the tests both run from it). The pixels go
 * back transferred, not copied. A photo larger than maxPixels is refused from its header before
 * anything is decoded: decoding allocates width x height x 4 bytes up front.
 */
const SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const { all } = require("heic-decode");
  const images = await all({ buffer: workerData.input });
  try {
    const first = images[0];
    if (!first) throw new Error("No picture in this HEIC file");
    if (first.width * first.height > workerData.maxPixels) {
      parentPort.postMessage({ tooBig: { width: first.width, height: first.height } });
      return;
    }
    const { width, height, data } = await first.decode();
    parentPort.postMessage({ width, height, data }, [data.buffer]);
  } finally {
    images.dispose();
  }
})().catch((err) => parentPort.postMessage({ error: String((err && err.message) || err) }));
`;

/** Raw RGBA pixels, 4 bytes each. */
export type HeicPixels = { width: number; height: number; data: Buffer };

/** The photo's pixels, or the size it has when that is over maxPixels. Throws when it can't be read. */
export function decodeHeic(input: Buffer, maxPixels: number, limitMs = 60_000): Promise<HeicPixels | { tooBig: { width: number; height: number } }> {
  // A copy the worker can own (the caller's buffer may share memory with other data).
  const copy = new Uint8Array(input);
  return new Promise((resolve, reject) => {
    const worker = new Worker(SOURCE, { eval: true, workerData: { input: copy, maxPixels }, transferList: [copy.buffer] });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(late);
      void worker.terminate();
      fn();
    };
    const late = setTimeout(() => finish(() => reject(new Error(`Reading the HEIC photo took longer than ${limitMs / 1000} seconds`))), limitMs);
    worker.on("message", (m: { width?: number; height?: number; data?: Uint8ClampedArray; tooBig?: { width: number; height: number }; error?: string }) =>
      finish(() => {
        if (m.tooBig) resolve({ tooBig: m.tooBig });
        else if (m.data && m.width && m.height) resolve({ width: m.width, height: m.height, data: Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength) });
        else reject(new Error(m.error ?? "The HEIC photo couldn't be read"));
      }),
    );
    worker.on("error", (err) => finish(() => reject(err)));
    worker.on("exit", (code) => finish(() => reject(new Error(`The HEIC reader stopped (exit code ${code})`))));
  });
}
