declare module "heic-decode" {
  interface HeicImage {
    width: number;
    height: number;
    /** Decodes the pixels (allocates width x height x 4 bytes). */
    decode(): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  }
  /** Reads every image's size from the header without decoding the pixels. */
  export function all(options: { buffer: Buffer | ArrayBuffer }): Promise<HeicImage[] & { dispose(): void }>;
  const decode: (options: { buffer: Buffer | ArrayBuffer }) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  export default decode;
}
