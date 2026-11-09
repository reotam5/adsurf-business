// PRV: same-origin proxy for studio media objects. Browsers can play presigned R2 URLs
// directly (<img>/<video>/<audio> need no CORS), but fetch() - used by the audio
// waveform decoder - is blocked because the bucket sends no CORS headers. This route
// streams the same objects through the API for signed-in users. Keys are strictly
// validated against known storage prefixes, so access is not broadened beyond the
// existing presigned-URL sharing model.
import type { FastifyInstance } from "fastify";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { studioStorage } from "./storage.js";
import { requireUser } from "./access.js";

const KEY_PATTERN = /^studio-(uploads|publications)\/[A-Za-z0-9_-]+\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function registerAssetMediaRoutes(app: FastifyInstance): void {
  app.get("/api/studio/media/*", async (req: any, reply: any) => {
    await requireUser(req);
    const key = String(req.params?.["*"] ?? "");
    if (!KEY_PATTERN.test(key)) {
      return reply.code(400).send({ error: { code: "invalid_request", message: "不正なメディアキーです。" } });
    }
    const st = studioStorage();
    if (!st) {
      return reply.code(503).send({ error: { code: "storage_unavailable", message: "ストレージが設定されていません。" } });
    }
    let obj: any;
    try {
      obj = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: key }));
    } catch (err: any) {
      if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
        return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
      }
      throw err;
    }
    reply.header("Cache-Control", "private, max-age=300");
    if (obj.ContentType) reply.header("Content-Type", obj.ContentType);
    if (typeof obj.ContentLength === "number") reply.header("Content-Length", String(obj.ContentLength));
    return reply.send(obj.Body);
  });
}
