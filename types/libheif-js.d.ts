// The parts of libheif-js's browser build (WebAssembly built into the module) that
// components/heicDecode.worker.ts uses. The package ships types only for its other builds.
declare module "libheif-js/libheif-wasm/libheif-bundle.mjs" {
  interface HeifImage {
    get_width(): number;
    get_height(): number;
    /** Writes the picture's RGBA pixels into target.data (upright), then calls done with it, or with null when it can't. */
    display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (result: { data: Uint8ClampedArray } | null) => void): void;
    free(): void;
  }
  interface LibHeif {
    HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[]; decoder: { delete(): void } };
  }
  /** Starts the decoder (the Emscripten module). */
  export default function libheif(options?: object): LibHeif;
}
