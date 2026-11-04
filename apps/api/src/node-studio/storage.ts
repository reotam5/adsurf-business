// R2 storage for node-studio assets. Standalone module built from the same R2
// env the rest of the API uses (same pattern as image-generation.ts storage()).
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let cached: { s3: S3Client; bucket: string } | null = null;

export function studioStorage(): { s3: S3Client; bucket: string } | null {
  if (cached) return cached;
  const endpoint = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET;
  if (!endpoint || !bucket) return null;
  cached = {
    s3: new S3Client({ region: "auto", endpoint, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } }),
    bucket,
  };
  return cached;
}

export async function signedGetUrl(objectKey: string, expiresInSeconds = 3600): Promise<string> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  return getSignedUrl(st.s3, new GetObjectCommand({ Bucket: st.bucket, Key: objectKey }), { expiresIn: expiresInSeconds });
}

export async function putBytes(objectKey: string, body: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  // The abort signal cancels the actual request (PutObject is atomic), so a
  // timed-out/fenced upload can never complete AFTER the cleanup delete.
  await st.s3.send(new PutObjectCommand({ Bucket: st.bucket, Key: objectKey, Body: body, ContentType: contentType }), { abortSignal: signal });
}

export async function deleteObject(objectKey: string, signal?: AbortSignal): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("storage unavailable: R2 not configured"); // never a silent no-op "success" (lead24)
  await st.s3.send(new DeleteObjectCommand({ Bucket: st.bucket, Key: objectKey }), { abortSignal: signal });
}

export async function copyObject(sourceKey: string, destKey: string): Promise<void> {
  const st = studioStorage();
  if (!st) throw new Error("ファイルストレージが未設定です");
  await st.s3.send(new CopyObjectCommand({ Bucket: st.bucket, Key: destKey, CopySource: `${st.bucket}/${sourceKey.split("/").map(encodeURIComponent).join("/")}` }));
}
