/**
 * S3-compatible storage for production: Cloudflare R2 (recommended) or AWS S3.
 * Checked against Cloudflare's R2 docs on 2026-11-21:
 * - @aws-sdk/client-s3 with region "auto" and endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com
 * - Presigned GET URLs for private objects, valid 1 second to 7 days.
 * - R2 encrypts every object at rest itself and does not accept the
 *   x-amz-server-side-encryption header, so none is sent.
 *
 * The bucket stays private (no public access, no r2.dev URL). Browsers and the
 * printer only ever get short-lived presigned links.
 */
import { CopyObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertSafeKey, type SignedUrlOptions, type Storage, type StoredObjectMeta } from "./types";

/** R2 and S3 allow presigned links for at most 7 days. */
export const MAX_PRESIGN_SECONDS = 7 * 86400;

export interface S3Options {
  endpoint?: string;
  region?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  defaultTtlSeconds: number;
  /** For tests. */
  client?: Pick<S3Client, "send">;
  presign?: (key: string, ttl: number, opts: SignedUrlOptions) => Promise<string>;
}

function isNotFound(err: unknown) {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === "NoSuchKey" || e?.name === "NotFound" || e?.$metadata?.httpStatusCode === 404;
}

/**
 * Time limits on every storage request (R2 itself, and our side of the network, can stall: a check
 * that never got an answer was still waiting after 135 seconds, while the page that asked waited
 * too). connectionTimeout: to connect. requestTimeout: from sending the request to the start of the
 * answer, which for an upload includes sending the file, so puts get REQUEST_PER_MB_MS more for
 * each MB. socketTimeout: a download whose answer stops coming in. Two tries at most.
 */
export const S3_LIMITS = { maxAttempts: 2, connectionTimeout: 3000, requestTimeout: 8000, socketTimeout: 30_000 };
const REQUEST_PER_MB_MS = 1000;
/** A copy is made by the storage service before it answers, and may be a large file. */
const COPY_TIMEOUT_MS = 120_000;

/** The S3 client's settings: where, who, and the limits above. */
export function s3ClientConfig(opts: Pick<S3Options, "endpoint" | "region" | "accessKeyId" | "secretAccessKey">, limits = S3_LIMITS): S3ClientConfig {
  return {
    region: opts.region || "auto",
    endpoint: opts.endpoint || undefined,
    credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    maxAttempts: limits.maxAttempts,
    // NodeHttpHandler's options (@smithy/node-http-handler 4.14): without throwOnRequestTimeout a late answer only logs a warning.
    requestHandler: { connectionTimeout: limits.connectionTimeout, requestTimeout: limits.requestTimeout, throwOnRequestTimeout: true, socketTimeout: limits.socketTimeout },
  };
}

/** How long a put may take to be answered: the usual limit, plus time to send the file. */
export const putTimeoutMs = (bytes: number, limits = S3_LIMITS) => limits.requestTimeout + Math.ceil(bytes / 1_000_000) * REQUEST_PER_MB_MS;

const STEP_SECONDS = 300;
function stepStart() {
  return new Date(Math.floor(Date.now() / 1000 / STEP_SECONDS) * STEP_SECONDS * 1000);
}

export class S3Storage implements Storage {
  readonly driver = "s3";
  private readonly client: Pick<S3Client, "send">;
  private readonly realClient: S3Client | null;

  constructor(private readonly opts: S3Options) {
    this.realClient = opts.client ? null : new S3Client(s3ClientConfig(opts));
    this.client = opts.client ?? this.realClient!;
  }

  async put(key: string, data: Buffer, contentType: string) {
    assertSafeKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.opts.bucket, Key: key, Body: data, ContentType: contentType }), { requestTimeout: putTimeoutMs(data.length) });
  }

  async get(key: string): Promise<{ data: Buffer; meta: StoredObjectMeta } | null> {
    assertSafeKey(key);
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.opts.bucket, Key: key }));
      const bytes = await r.Body!.transformToByteArray();
      return { data: Buffer.from(bytes), meta: { contentType: r.ContentType ?? "application/octet-stream", size: bytes.length } };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async exists(key: string) {
    assertSafeKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.opts.bucket, Key: key }));
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async delete(key: string) {
    assertSafeKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.opts.bucket, Key: key }));
  }

  /**
   * Removes every object under a prefix (deleting a child, or a whole account). Copies
   * saved under the misplaced "<bucket>/" folder (see countMisplaced) go too.
   */
  async deletePrefix(prefix: string) {
    assertSafeKey(prefix);
    if (!prefix.endsWith("/")) throw new Error("deletePrefix needs a folder-style prefix ending in /");
    return (await this.deleteUnder(prefix)) + (await this.deleteUnder(`${this.opts.bucket}/${prefix}`));
  }

  private async deleteUnder(prefix: string) {
    let deleted = 0;
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.opts.bucket, Prefix: prefix, ContinuationToken: token }));
      const keys = (page.Contents ?? []).map((o) => o.Key).filter((k): k is string => !!k);
      if (keys.length) {
        const r = await this.client.send(new DeleteObjectsCommand({ Bucket: this.opts.bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }));
        if (r.Errors?.length) throw new Error(`Could not delete ${r.Errors.length} file(s) under ${prefix}`);
        deleted += keys.length;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return deleted;
  }

  /**
   * Files saved while S3_ENDPOINT wrongly ended in "/<bucket>" landed under an extra
   * "<bucket>/" folder. Counts them (up to `limit`).
   */
  async countMisplaced(limit = 1000) {
    const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.opts.bucket, Prefix: `${this.opts.bucket}/`, MaxKeys: limit }));
    return { count: page.KeyCount ?? (page.Contents ?? []).length, more: !!page.IsTruncated };
  }

  /** Moves those files back to where the app looks for them. Never overwrites a newer file. */
  async moveMisplaced() {
    const prefix = `${this.opts.bucket}/`;
    let moved = 0;
    let skipped = 0;
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.opts.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of page.Contents ?? []) {
        if (!o.Key) continue;
        const target = o.Key.slice(prefix.length);
        if (!target) continue;
        if (await this.exists(target)) {
          skipped++;
        } else {
          await this.client.send(new CopyObjectCommand({ Bucket: this.opts.bucket, Key: target, CopySource: `${this.opts.bucket}/${o.Key.split("/").map(encodeURIComponent).join("/")}` }), { requestTimeout: COPY_TIMEOUT_MS });
          moved++;
        }
        await this.client.send(new DeleteObjectCommand({ Bucket: this.opts.bucket, Key: o.Key }));
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return { moved, skipped };
  }

  /** A presigned link (always absolute). downloadName makes the browser save the file. */
  async signedUrl(key: string, ttlSeconds?: number, opts: SignedUrlOptions = {}) {
    assertSafeKey(key);
    const ttl = Math.max(1, Math.min(MAX_PRESIGN_SECONDS, ttlSeconds ?? this.opts.defaultTtlSeconds));
    if (this.opts.presign) return this.opts.presign(key, ttl, opts);
    const name = opts.downloadName?.replace(/[^A-Za-z0-9 ._-]/g, "");
    return getSignedUrl(
      this.realClient!,
      new GetObjectCommand({ Bucket: this.opts.bucket, Key: key, ...(name ? { ResponseContentDisposition: `attachment; filename="${name}"` } : {}) }),
      // Sign as of the start of the current 5-minute step with a fixed lifetime, so every request in
      // the step gets the same link and browsers reuse the download: a page that refreshes every
      // few seconds while a drawing is made never reloads (and flickers) its pictures. The extra step
      // keeps at least ttl seconds left. expiresIn is part of the link, so it must never change by the second.
      { expiresIn: Math.min(MAX_PRESIGN_SECONDS, ttl + STEP_SECONDS), signingDate: stepStart() },
    );
  }
}
