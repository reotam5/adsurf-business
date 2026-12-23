import { filesGeneratedOnly } from "./files-gates.js";
import { libraryAcquisitionScope } from "./asset-provenance-query.js";
import type { FastifyInstance } from "fastify";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioWorkflows } from "../db/node-studio-schema.js";
import { graphAssetIds, vedOwnerAssetIdsByWorkflow } from "./graph-asset-references.js";
import type { StudioGraph } from "./types.js";
import { requireNotSuspended, requireUser } from "./access.js";
import { signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody } from "./types.js";
import { currentLibraryGeneratedAssets } from "./asset-library-currency.js";
import { ASSET_LIBRARY_PAGE_SIZE, LIBRARY_KINDS, assetLibraryPage, parseAssetLibraryQuery } from "./asset-library.js";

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

export function registerAssetLibraryRoutes(app: FastifyInstance): void {
  app.get("/api/studio/assets", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", "Cookie");
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      if (process.env.STUDIO_FILES_LIBRARY_ENABLED !== "1")
        throw new StudioError(503, "files_library_disabled", "ファイル一覧は現在確認中です。");
      if (!readAllowed(user.id))
        throw new StudioError(429, "too_many_requests", "しばらく待ってからファイル一覧を更新してください。");
      const query = parseAssetLibraryQuery(req.query ?? {});
      const now = new Date();
      // UUID cursor resolves through the SAME owner + source + lifetime scope.
      // Compare DB timestamps directly: JS millisecond truncation must not skip
      // same-millisecond records whose DB creation times have microseconds.
      const scope = and(
        libraryAcquisitionScope(filesGeneratedOnly()),
        eq(studioAssets.userId, user.id),
        inArray(studioAssets.kind, [...LIBRARY_KINDS]),
        inArray(studioAssets.source, ["upload", "generated"]),
        or(isNull(studioAssets.expiresAt), gt(studioAssets.expiresAt, now)),
        isNull(studioAssets.normalizedFromAssetId),
        query.source ? eq(studioAssets.source, query.source) : undefined,
      );
      if (query.cursor) {
        const [cursor] = await db
          .select({ id: studioAssets.id })
          .from(studioAssets)
          .where(and(scope, eq(studioAssets.id, query.cursor)))
          .limit(1);
        if (!cursor) throw new StudioError(400, "invalid_asset_query", "ファイル一覧を更新してください。");
      }

      const rows = await db
        .select({
          acquisitionKind: studioAssets.acquisitionKind,
          acquisitionRecordedAt: studioAssets.acquisitionRecordedAt,
          copiedFromAssetId: studioAssets.copiedFromAssetId,
          copiedViaWorkflowId: studioAssets.copiedViaWorkflowId,
          runId: studioAssets.runId,
          workflowId: studioAssets.workflowId,
          uploadedViaWorkflowId: studioAssets.uploadedViaWorkflowId,
          id: studioAssets.id,
          userId: studioAssets.userId,
          kind: studioAssets.kind,
          source: studioAssets.source,
          objectKey: studioAssets.objectKey,
          fileName: studioAssets.fileName,
          contentType: studioAssets.contentType,
          sizeBytes: studioAssets.sizeBytes,
          contentSha256: studioAssets.contentSha256,
          mediaMetadata: studioAssets.mediaMetadata,
          stale: studioAssets.stale,
          createdAt: studioAssets.createdAt,
          expiresAt: studioAssets.expiresAt,
        })
        .from(studioAssets)
        .where(
          and(
            scope,
            query.cursor
              ? sql`(${studioAssets.createdAt}, ${studioAssets.id}) < (select created_at, id from studio_assets where id = ${query.cursor}::uuid and user_id = ${user.id})`
              : undefined,
          ),
        )
        .orderBy(desc(studioAssets.createdAt), desc(studioAssets.id))
        .limit(ASSET_LIBRARY_PAGE_SIZE + 1);
      const current = await currentLibraryGeneratedAssets(
        user.id,
        rows
          .slice(0, ASSET_LIBRARY_PAGE_SIZE)
          .filter((r) => r.source === "generated")
          .map((r) => r.id),
      );
      // FIL: an upload row without an owning workflow id groups under a workflow
      // ONLY when exactly one active owner workflow actually references it. Zero or
      // multiple references stay unfiled - a shared file's origin is never guessed.
      const unfiledUploads = new Set(
        rows
          .slice(0, ASSET_LIBRARY_PAGE_SIZE)
          .filter((r) => r.source === "upload" && !r.workflowId && !r.uploadedViaWorkflowId)
          .map((r) => r.id),
      );
      const referencedFolder = new Map<string, string>();
      if (unfiledUploads.size) {
        const referencing = new Map<string, string[]>();
        const workflows = await db
          .select({ id: studioWorkflows.id, graph: studioWorkflows.graph })
          .from(studioWorkflows)
          .where(and(eq(studioWorkflows.ownerId, user.id), eq(studioWorkflows.status, "active")));
        for (const w of workflows)
          for (const assetId of graphAssetIds(w.graph as StudioGraph)) {
            if (unfiledUploads.has(assetId)) referencing.set(assetId, [...(referencing.get(assetId) ?? []), w.id]);
          }
        // VED document references count as filing too: an asset bound only in
        // a video-edit document belongs to that workflow's folder.
        const vedRefs = await vedOwnerAssetIdsByWorkflow(db, user.id);
        for (const [wid, ids] of vedRefs)
          for (const assetId of ids) {
            if (unfiledUploads.has(assetId)) referencing.set(assetId, [...(referencing.get(assetId) ?? []), wid]);
          }
        for (const [assetId, workflowIds] of referencing)
          if (workflowIds.length === 1) referencedFolder.set(assetId, workflowIds[0]);
      }

      return await assetLibraryPage(
        rows,
        user.id,
        now,
        signedGetUrl,
        async (id) => current.has(id),
        undefined,
        (id) => referencedFolder.get(id) ?? null,
      );
    } catch (error) {
      if (error instanceof StudioError) return reply.code(error.statusCode).send(studioErrorBody(error));
      throw error;
    }
  });
}
