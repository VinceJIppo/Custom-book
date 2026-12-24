import { getConfig } from "../config";
import { LocalStorage } from "./local";
import { S3Storage } from "./s3";
import type { Storage } from "./types";

let instance: Storage | null = null;

function need(name: string, v: string | undefined) {
  if (!v) throw new Error(`STORAGE_DRIVER=s3 needs ${name} in the environment.`);
  return v;
}

export function getStorage(): Storage {
  if (instance) return instance;
  const c = getConfig();
  instance =
    c.STORAGE_DRIVER === "s3"
      ? new S3Storage({
          endpoint: c.S3_ENDPOINT,
          region: c.S3_REGION,
          bucket: need("S3_BUCKET", c.S3_BUCKET),
          accessKeyId: need("S3_ACCESS_KEY_ID", c.S3_ACCESS_KEY_ID),
          secretAccessKey: need("S3_SECRET_ACCESS_KEY", c.S3_SECRET_ACCESS_KEY),
          defaultTtlSeconds: c.SIGNED_URL_TTL_SECONDS,
        })
      : new LocalStorage(c.STORAGE_LOCAL_DIR, c.storageSigningSecret, c.storageEncryptionKey, "", c.SIGNED_URL_TTL_SECONDS, c.PUBLIC_BASE_URL ?? c.APP_URL);
  return instance;
}

/**
 * Whether an object exists, asked while a page waits: null when storage hasn't answered (or failed)
 * within `limitMs`, so the page can carry on as if it does. The question itself isn't stopped.
 */
export async function existsWithin(key: string, limitMs = 2000): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    getStorage()
      .exists(key)
      .catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), limitMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Storage key helpers. Everything about a child lives under one prefix. */
export const keys = {
  childPrefix: (userId: string, childId: string) => `users/${userId}/children/${childId}/`,
  bookPrefix: (userId: string, childId: string, bookId: string) => `users/${userId}/children/${childId}/books/${bookId}/`,
  pageImage: (userId: string, childId: string, bookId: string, pageId: string, version: number, ext: string) =>
    `users/${userId}/children/${childId}/books/${bookId}/pages/${pageId}-v${version}.${ext}`,
  photo: (userId: string, childId: string, photoId: string) => `users/${userId}/children/${childId}/photos/${photoId}.jpg`,
  sheetImage: (userId: string, childId: string, sheetId: string, i: number, ext: string) => `users/${userId}/children/${childId}/sheets/${sheetId}-${i}.${ext}`,
  pageWorking: (userId: string, childId: string, bookId: string, pageId: string, version: number, ext: string) =>
    `users/${userId}/children/${childId}/books/${bookId}/pages/${pageId}-v${version}-work.${ext}`,
  exportFile: (userId: string, childId: string, bookId: string, exportId: string, name: "interior" | "cover" | "booklet" | "home-large" | "home-small") =>
    `users/${userId}/children/${childId}/books/${bookId}/exports/${exportId}-${name}.pdf`,
  /** Frozen copy of the exact PDFs sent to the printer for an order (n = send attempt). */
  orderFile: (userId: string, childId: string, bookId: string, orderId: string, name: "interior" | "cover", n: number) =>
    `users/${userId}/children/${childId}/books/${bookId}/orders/${orderId}-${n}-${name}.pdf`,
  coverImage: (userId: string, childId: string, bookId: string, version: number, ext: string) =>
    `users/${userId}/children/${childId}/books/${bookId}/cover-v${version}.${ext}`,
  /** Everything one "Add your family from photos" run keeps until Make (under the user's prefix, so account deletion removes it). */
  familyRun: (userId: string, runId: string) => `users/${userId}/family/${runId}/`,
  familyCrop: (userId: string, runId: string, cropId: string) => `users/${userId}/family/${runId}/${cropId}.jpg`,
};

export type { Storage } from "./types";
