// FIL asset deletion (user request 2026-11-08): owner-scoped reference check and
// delete for Files-panel assets. A referenced file is never deleted - the caller
// gets the referencing workflow list instead, so no saved graph is left pointing
// at a missing asset. Rows go first (one transaction, under the same per-user
// advisory lock the graph-save path takes); storage objects are removed after,
// best effort, so a storage hiccup can only leave an orphan object, never a
// listed file whose bytes are gone.
import type { FastifyInstance } from "fastify";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioWorkflows } from "../db/node-studio-schema.js";
import { requireNotSuspended, requireUser } from "./access.js";
import { graphAssetIds, vedOwnerAssetIdsByWorkflow } from "./graph-asset-references.js";
import { deleteObject, signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody } from "./types.js";
import type { StudioGraph } from "./types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Per-user read limiter for downloads, same shape as the library read limiter.
const readHits = new Map<string, number[]>();

function readAllowed(key: string): boolean {
  const now = Date.now();
  const hits = (readHits.get(key) ?? []).filter((t) => now - t < 60000);
  if (hits.length >= 30) {
    readHits.set(key, hits);
    return false;
  }

  if (readHits.size > 10000) for (const [k, v] of readHits) if (!v.some((t) => now - t < 60000)) readHits.delete(k);
  readHits.set(key, [...hits, now]);
  return true;
}

// Per-user write limiter, same shape as the library read limiter.
const writeHits = new Map<string, number[]>();

function writeAllowed(key: string): boolean {
  const now = Date.now();
  const hits = (writeHits.get(key) ?? []).filter((t) => now - t < 60000);
  if (hits.length >= 10) {
    writeHits.set(key, hits);
    return false;
  }

  if (writeHits.size > 10000) for (const [k, v] of writeHits) if (!v.some((t) => now - t < 60000)) writeHits.delete(k);
  writeHits.set(key, [...hits, now]);
  return true;
}

type AssetRow = typeof studioAssets.$inferSelect;

type Querier = { select: typeof db.select };

// The asset plus its internal upload-normalization derivatives (hidden from the
// library on their own; they share the original's upload context).
async function loadWithDerivatives(q: Querier, userId: string, assetId: string): Promise<AssetRow[]> {
  return q
    .select()
    .from(studioAssets)
    .where(
      and(
        eq(studioAssets.userId, userId),
        or(eq(studioAssets.id, assetId), eq(studioAssets.normalizedFromAssetId, assetId)),
      ),
    );
}

// Owner-scoped, ACTIVE workflows whose saved graph references any of the ids.
// Actual references only; never used to claim an upload's origin.
async function referencingWorkflows(
  q: Querier,
  userId: string,
  assetIds: string[],
): Promise<{ workflowId: string; name: string }[]> {
  if (!assetIds.length) return [];
  const wanted = new Set(assetIds);
  const workflows = await q
    .select({ id: studioWorkflows.id, name: studioWorkflows.name, graph: studioWorkflows.graph })
    .from(studioWorkflows)
    .where(and(eq(studioWorkflows.ownerId, userId), eq(studioWorkflows.status, "active")));
  const vedRefs = await vedOwnerAssetIdsByWorkflow(q, userId);
  return workflows
    .filter(
      (w) =>
        graphAssetIds(w.graph as StudioGraph).some((id) => wanted.has(id)) ||
        [...(vedRefs.get(w.id) ?? [])].some((id) => wanted.has(id)),
    )
    .map((w) => ({ workflowId: w.id, name: w.name }));
}

function loadOwned(rows: AssetRow[], assetId: string): AssetRow {
  const asset = rows.find((r) => r.id === assetId);
  if (
    !asset ||
    asset.normalizedFromAssetId ||
    !["image", "video", "audio", "document"].includes(asset.kind) ||
    !["upload", "generated"].includes(asset.source)
  )
    throw new StudioError(404, "not_found", "ファイルが見つかりません。");
  return asset;
}

export function registerAssetDeleteRoutes(app: FastifyInstance): void {
  app.get("/api/studio/assets/:id/references", async (req: any, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", "Cookie");
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      if (!UUID.test(req.params.id)) throw new StudioError(404, "not_found", "ファイルが見つかりません。");
      const rows = await loadWithDerivatives(db, user.id, req.params.id);
      loadOwned(rows, req.params.id);
      return {
        references: await referencingWorkflows(
          db,
          user.id,
          rows.map((r) => r.id),
        ),
      };
    } catch (error) {
      if (error instanceof StudioError) return reply.code(error.statusCode).send(studioErrorBody(error));
      throw error;
    }
  });

  // Download (user request 2026-11-08): owner's own file via a short-lived
  // signed URL carrying an attachment disposition with the real file name.
  app.get("/api/studio/assets/:id/download", async (req: any, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", "Cookie");
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      if (!UUID.test(req.params.id)) throw new StudioError(404, "not_found", "ファイルが見つかりません。");
      if (!readAllowed(user.id)) throw new StudioError(429, "too_many_requests", "しばらく待ってからお試しください。");
      const rows = await loadWithDerivatives(db, user.id, req.params.id);
      const asset = loadOwned(rows, req.params.id);
      if (asset.stale || (asset.expiresAt && asset.expiresAt.getTime() <= Date.now()))
        throw new StudioError(404, "not_found", "ファイルが見つかりません。");
      const url = await signedGetUrl(asset.objectKey, 300, asset.fileName);
      return reply.redirect(url, 302);
    } catch (error) {
      if (error instanceof StudioError) return reply.code(error.statusCode).send(studioErrorBody(error));
      throw error;
    }
  });

  app.delete("/api/studio/assets/:id", async (req: any, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", "Cookie");
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      if (!UUID.test(req.params.id)) throw new StudioError(404, "not_found", "ファイルが見つかりません。");
      if (!writeAllowed(user.id)) throw new StudioError(429, "too_many_requests", "しばらく待ってからお試しください。");
      const rows = await loadWithDerivatives(db, user.id, req.params.id);
      loadOwned(rows, req.params.id);
      const ids = rows.map((r) => r.id);
      const keys = rows.map((r) => r.objectKey);
      await db.transaction(async (tx) => {
        // Same lock ordering as the graph-save path, then the reference scan is
        // re-checked under it so a concurrent save cannot slip a reference in.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
        const references = await referencingWorkflows(tx as unknown as Querier, user.id, ids);
        if (references.length)
          throw new StudioError(
            409,
            "asset_in_use",
            "このファイルはワークフローで使用されているため削除できません。先にワークフロー内のノードから削除してください。",
          );
        await tx.delete(studioAssets).where(inArray(studioAssets.id, ids));
      });
      const results = await Promise.allSettled(keys.map((k) => deleteObject(k)));
      const storageFailures = results.filter((r) => r.status === "rejected").length;
      return { ok: true, deleted: ids, ...(storageFailures ? { storageFailures } : {}) };
    } catch (error) {
      if (error instanceof StudioError) return reply.code(error.statusCode).send(studioErrorBody(error));
      throw error;
    }
  });
}
