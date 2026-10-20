import { DeleteObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const bucket = process.env.R2_BUCKET;
const endpoint = process.env.R2_ENDPOINT;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const key = process.argv[2];
const contentLength = Number(process.argv[3]);

if (!bucket || !endpoint || !accessKeyId || !secretAccessKey || !key || !Number.isSafeInteger(contentLength) || contentLength < 1) {
  throw new Error("R2 backup configuration or input length is invalid");
}

const s3 = new S3Client({ region: "auto", endpoint, credentials: { accessKeyId, secretAccessKey } });

await s3.send(new PutObjectCommand({
  Bucket: bucket,
  Key: key,
  Body: process.stdin,
  ContentLength: contentLength,
  ContentType: "application/vnd.postgresql.custom",
}));

const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
let continuationToken: string | undefined;
let deleted = 0;
do {
  const page = await s3.send(new ListObjectsV2Command({
    Bucket: bucket,
    Prefix: "system-backups/postgres/",
    ContinuationToken: continuationToken,
  }));
  for (const item of page.Contents ?? []) {
    if (item.Key && item.Key !== key && item.LastModified && item.LastModified.getTime() < cutoff) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: item.Key }));
      deleted++;
    }
  }
  continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
} while (continuationToken);

console.log(JSON.stringify({ uploaded: true, key, bytes: contentLength, expiredBackupsDeleted: deleted }));
await s3.destroy();
