// Ephemeral "still" of an animated or vector image for annotation and
// comparison. The bytes come from the contained converter's image-png target
// (first frame for animated images, bounded rasterization for SVG), so the
// first-frame claim rests on the worker, not on a browser decoding the GIF.
// Nothing is stored and no asset row is written: the original is untouched and
// this PNG can never become a model-facing derivative (normalizedFromAssetId is
// deliberately not used). Access rules are the media route's.
import type { FastifyInstance } from "fastify";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { studioStorage } from "./storage.js";
import { requireNotSuspended, requireUser } from "./access.js";
import { GENERATED_KEY, UPLOAD_KEY, canReadKey } from "./asset-media-route.js";
import { convertMediaBytes, type ContainedMediaConverter } from "./media-convert.js";
import { formatFor, rasterMeaningChange } from "./media-formats.js";
import { db } from "../db/index.js";
import { studioAssets } from "../db/node-studio-schema.js";
import { eq } from "drizzle-orm";
import { assetMediaMetadata, type ContainedMediaProbe } from "./media-metadata.js";
import { inspectAssetBytes } from "./media-admission.js";

const MAX_INPUT = 30_000_000;
// Per-user admission: at most 12 stills a minute and 1 in flight. The converter
// is one slot per process, so without this one user could keep everyone else on 503.
const hits = new Map<string, number[]>();
const inflight = new Set<string>();

function admit(userId: string): boolean {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 12 || inflight.has(userId)) {
    hits.set(userId, recent);
    return false;
  }

  hits.set(userId, [...recent, now]);
  return true;
}

// Probing unknown legacy assets is the expensive part of media-info: 6 a minute and 1 in flight per user. Over the limit we skip the probe and report "unknown" honestly.
const phits = new Map<string, number[]>();
const pinflight = new Set<string>();

function admitProbe(userId: string): boolean {
  const now = Date.now();
  const recent = (phits.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 6 || pinflight.has(userId)) {
    phits.set(userId, recent);
    return false;
  }

  phits.set(userId, [...recent, now]);
  return true;
}

export function registerAssetRasterRoutes(
  app: FastifyInstance,
  billing: any,
  getConverter: () => ContainedMediaConverter | undefined,
  getProbe?: () => ContainedMediaProbe | undefined,
): void {
  // Truthful raster-meaning facts from the stored row (verified probe metadata + format table), same ACL as the media route.
  app.get("/api/studio/media-info/*", async (req: any, reply: any) => {
    const user = await requireUser(req);
    await requireNotSuspended(user.id);
    const key = String(req.params?.["*"] ?? "");
    if (!UPLOAD_KEY.test(key) && !GENERATED_KEY.test(key))
      return reply.code(400).send({ error: { code: "invalid_request", message: "不正なメディアキーです。" } });
    const via = typeof req.query?.workflow === "string" ? req.query.workflow : undefined;
    if (!(await canReadKey(user, billing, key, via)))
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    const [row] = await db.select().from(studioAssets).where(eq(studioAssets.objectKey, key)).limit(1);
    if (!row) return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    let md: any = assetMediaMetadata(row);
    let probed = false;
    // Animation-capable PNG/GIF/WebP with no verified fact (legacy rows): ask the contained probe on the stored bytes (bounded). No verdict = honest "unknown".
    const fm = formatFor(row.contentType);
    if (
      fm?.animatedCapable &&
      !fm.vector &&
      md?.status !== "verified" &&
      getProbe?.() &&
      (row.sizeBytes ?? 0) <= MAX_INPUT &&
      admitProbe(user.id)
    ) {
      pinflight.add(user.id);
      try {
        const st = studioStorage();
        if (st) {
          const obj: any = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: key }));
          const chunks: Buffer[] = [];
          let total = 0;
          for await (const c of obj.Body as AsyncIterable<Buffer>) {
            total += c.length;
            if (total > MAX_INPUT) {
              (obj.Body as any).destroy?.();
              throw new Error("too_large");
            }

            chunks.push(c);
          }

          md = await inspectAssetBytes(Buffer.concat(chunks), row.contentType, "image", getProbe());
          probed = true;
        }
      } catch {
        md = null;
      } finally {
        pinflight.delete(user.id);
      }
    }

    const meaning = rasterMeaningChange({ contentType: row.contentType, mediaMetadata: md });
    // PNG with no verified fact and no probe verdict: unknown. Surface honestly instead of treating it as a still.
    const unknownPng = fm?.ext === "png" && md?.status !== "verified";
    // Per-user, ACL-checked response: private, keyed by cookie. Unprobed unknowns are not cached.
    reply.header("Cache-Control", unknownPng && !probed ? "private, no-store" : "private, max-age=60");
    reply.header("Vary", "Cookie");
    return {
      contentType: row.contentType,
      format: fm?.ext ?? null,
      meaning: meaning ?? (unknownPng ? "unverified" : null),
      probed,
    };
  });
  app.get("/api/studio/media-raster/*", async (req: any, reply: any) => {
    const user = await requireUser(req);
    await requireNotSuspended(user.id);
    if (!admit(user.id))
      return reply.code(429).send({ error: { code: "rate_limited", message: "しばらく待ってからお試しください。" } });
    inflight.add(user.id);
    try {
      const key = String(req.params?.["*"] ?? "");
      if (!UPLOAD_KEY.test(key) && !GENERATED_KEY.test(key))
        return reply.code(400).send({ error: { code: "invalid_request", message: "不正なメディアキーです。" } });
      const via = typeof req.query?.workflow === "string" ? req.query.workflow : undefined;
      if (!(await canReadKey(user, billing, key, via)))
        return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
      const st = studioStorage();
      if (!st)
        return reply
          .code(503)
          .send({ error: { code: "storage_unavailable", message: "ストレージが設定されていません。" } });
      let obj: any;
      try {
        obj = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: key }));
      } catch (err: any) {
        if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404)
          return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
        throw err;
      }

      const f = formatFor(String(obj.ContentType ?? ""));
      // Only formats whose raster changes meaning go through here; ordinary stills are served by the media route.
      if (!f || !(f.vector || f.animatedCapable) || f.kind !== "image")
        return reply
          .code(400)
          .send({ error: { code: "unsupported_type", message: "この形式は静止画変換の対象外です。" } });
      if (typeof obj.ContentLength === "number" && obj.ContentLength > MAX_INPUT)
        return reply
          .code(400)
          .send({ error: { code: "file_too_large", message: "ファイルサイズが上限を超えています。" } });
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        for await (const c of obj.Body as AsyncIterable<Buffer>) {
          total += c.length;
          if (total > MAX_INPUT) {
            (obj.Body as any).destroy?.();
            return reply
              .code(400)
              .send({ error: { code: "file_too_large", message: "ファイルサイズが上限を超えています。" } });
          }

          chunks.push(c);
        }
      } catch {
        (obj.Body as any).destroy?.();
        return reply
          .code(502)
          .send({ error: { code: "storage_read_failed", message: "メディアを読み込めませんでした。" } });
      }

      let body = Buffer.concat(chunks);
      if (f.ext === "png") {
        // Resolve the source first: ordinary verified PNG is already a still (serve the original bytes, no conversion);
        // verification unavailable is reported before any conversion is promised.
        const [row] = await db.select().from(studioAssets).where(eq(studioAssets.objectKey, key)).limit(1);
        let md: any = row ? assetMediaMetadata(row) : null;
        if (md?.status !== "verified") {
          const pr = getProbe?.();
          if (!pr || !admitProbe(user.id))
            return reply.code(503).send({
              error: {
                code: "verification_unavailable",
                message: "アニメーションの有無を確認できませんでした。しばらくしてからもう一度お試しください。",
              },
            });
          pinflight.add(user.id);
          try {
            md = await inspectAssetBytes(body, row?.contentType ?? "image/png", "image", pr);
          } finally {
            pinflight.delete(user.id);
          }

          if (md?.status !== "verified")
            return reply.code(503).send({
              error: {
                code: "verification_unavailable",
                message: "アニメーションの有無を確認できませんでした。しばらくしてからもう一度お試しください。",
              },
            });
        }

        if (md.animation && md.animation.animated === false) {
          reply.header("Content-Type", "image/png");
          reply.header("X-Content-Type-Options", "nosniff");
          reply.header("Cache-Control", "private, max-age=300");
          return reply.send(body);
        }
      }

      const conv = await convertMediaBytes(body, "image-png", getConverter());
      if (conv.status !== "converted")
        return reply.code(conv.status === "rejected" ? 400 : 503).send({
          error: {
            code: conv.status === "rejected" ? "media_convert_rejected" : "media_convert_unavailable",
            message: "静止画への変換を完了できませんでした。",
          },
        });
      reply.header("Content-Type", "image/png");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Cache-Control", "private, max-age=300");
      return reply.send(conv.bytes);
    } finally {
      inflight.delete(user.id);
    }
  });
}
