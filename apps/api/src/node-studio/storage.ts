import { isDownloadOnlyKey } from "./media-formats.js";
import { Readable } from "node:stream";
// R2 storage for node-studio assets. Standalone module built from the same R2
// env the rest of the API uses (same pattern as image-generation.ts storage()).
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let cached: { s3: S3Client; bucket: string } | null = null;

export function studioStorage(): { s3: S3Client; bucket: string } | null {
  if (cached) return cached;
  const endpoint = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET;
  if (!endpoint || !bucket) return null;
  cached = {
    s3: new S3Client({
      region: "auto",
      endpoint,
      credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    }),
    bucket,
  };
  return cached;
}

export async function signedGetUrl(objectKey: string, expiresInSeconds = 3600, downloadName?: string): Promise<string> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  // SVG is active content and signed storage URLs cannot carry a CSP: every
  // signed URL for an .svg key is forced to an opaque attachment. Rendering goes
  // through the same-origin media route (sandboxed), see previewUrlFor.
  const svg = /\.svg$/i.test(objectKey);
  const dlOnly = isDownloadOnlyKey(objectKey);
  return getSignedUrl(
    st.s3,
    new GetObjectCommand({
      Bucket: st.bucket,
      Key: objectKey,
      ...(svg ? { ResponseContentType: "application/octet-stream" } : {}),
      ...(!svg && dlOnly && !downloadName ? { ResponseContentDisposition: 'attachment; filename="download"' } : {}),
      ...(svg && !downloadName ? { ResponseContentDisposition: 'attachment; filename="download.svg"' } : {}),
      ...(downloadName
        ? {
            ResponseContentDisposition: `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(downloadName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
          }
        : {}),
    }),
    { expiresIn: expiresInSeconds },
  );
}

export async function putBytes(
  objectKey: string,
  body: Buffer,
  contentType: string,
  signal?: AbortSignal,
): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  // Cancellation limits this caller only. A paused/in-flight writer may still
  // complete later; token keys and the durable manifest own reconciliation.
  await st.s3.send(new PutObjectCommand({ Bucket: st.bucket, Key: objectKey, Body: body, ContentType: contentType }), {
    abortSignal: signal,
  });
}

export async function deleteObject(objectKey: string, signal?: AbortSignal): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("storage unavailable: R2 not configured"); // never a silent no-op "success" (lead24)
  await st.s3.send(new DeleteObjectCommand({ Bucket: st.bucket, Key: objectKey }), { abortSignal: signal });
}

export async function copyObject(sourceKey: string, destKey: string): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  await st.s3.send(
    new CopyObjectCommand({
      Bucket: st.bucket,
      Key: destKey,
      CopySource: `${st.bucket}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
    }),
  );
}

export async function objectAbsent(objectKey: string, signal?: AbortSignal): Promise<boolean> {
  const st = studioStorage();
  if (!st) throw new Error("storage unavailable");
  try {
    await st.s3.send(new HeadObjectCommand({ Bucket: st.bucket, Key: objectKey }), { abortSignal: signal });
    return false;
  } catch (error: any) {
    if (error?.$metadata?.httpStatusCode === 404) return true;
    throw error;
  }
}

let composePutClient: S3Client | null = null;

// Only compose writes have a one-wire-attempt budget; leave all other storage
// clients and SDK retry behavior unchanged.
export async function putComposeBytes(
  objectKey: string,
  body: Buffer,
  contentType: string,
  signal?: AbortSignal,
): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("storage unavailable");
  composePutClient ??= new S3Client({
    maxAttempts: 1,
    region: "auto",
    endpoint: process.env.R2_ENDPOINT,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
  });
  await composePutClient.send(
    new PutObjectCommand({ Bucket: st.bucket, Key: objectKey, Body: body, ContentType: contentType }),
    { abortSignal: signal },
  );
}

// Compose-only one-wire-attempt file stream. Same owner manifest/budget caller.
export async function putComposeFile(
  objectKey: string,
  file: { byteLength: number; sha256: string; chunks(signal: AbortSignal): AsyncIterable<Buffer> },
  contentType: string,
  signal: AbortSignal,
): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("storage unavailable");
  composePutClient ??= new S3Client({
    maxAttempts: 1,
    region: "auto",
    endpoint: process.env.R2_ENDPOINT,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
  });
  const body = Readable.from(file.chunks(signal));
  try {
    await composePutClient.send(
      new PutObjectCommand({
        Bucket: st.bucket,
        Key: objectKey,
        Body: body,
        ContentLength: file.byteLength,
        ChecksumSHA256: Buffer.from(file.sha256, "hex").toString("base64"),
        ContentType: contentType,
      }),
      { abortSignal: signal },
    );
  } finally {
    body.destroy();
  }
}

/** Streaming upload (HIS v10 point 10): the render worker's output spool is
 *  a disk file, not a Buffer - S3/R2 accepts a readable body with an
 *  explicit ContentLength, so a 1GiB output never lives in worker memory. */
export async function putStream(
  objectKey: string,
  body: import("node:stream").Readable,
  contentLength: number,
  contentType: string,
  signal?: AbortSignal,
): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  try {
    await st.s3.send(
      new PutObjectCommand({
        Bucket: st.bucket,
        Key: objectKey,
        Body: body,
        ContentLength: contentLength,
        ContentType: contentType,
      }),
      { abortSignal: signal },
    );
  } finally {
    body.destroy();
  }
}
