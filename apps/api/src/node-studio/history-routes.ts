// HIS: per-node generation history for the selectable history strip.
// workflowRuns returns latest-per-node only; this route lists a node's recent
// succeeded runs (newest first) so the editor can offer previous generations
// and the user can pin one. Self-contained DTO: signs fresh asset URLs and
// marks non-current runs stale via the shared currency check - runDto itself
// stays untouched (FMT/other lanes own routes.ts internals).
import type { FastifyInstance, FastifyReply } from "fastify";
import { count, and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns } from "../db/node-studio-schema.js";
import { accessError, accessFor, canRun, isAdminUser, loadWorkflow, requireUser } from "./access.js";
import { unimplementedBilling, type BillingService } from "./billing-service.js";
import { runCurrentForNode } from "./execution.js";
import { assetMediaMetadata } from "./media-metadata.js";
import { signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody, type StudioGraph } from "./types.js";

export function registerNodeHistoryRoutes(app: FastifyInstance, deps: { billing?: BillingService } = {}) {
  const billing = deps.billing ?? unimplementedBilling;
  app.get("/api/studio/workflows/:id/nodes/:nodeId/runs", async (req: any, reply: FastifyReply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      // Same access bar as the workflow runs list: outputs are run-gated.
      if (workflow.ownerId !== user.id && !isAdminUser(user)) throw new StudioError(403, "import_required", "公開版をコピーしてから実行してください。");
      const access = await accessFor(user, workflow, billing);
      if (!canRun(access)) throw accessError(access);
      const scoped = isAdminUser(user);
      const graph = workflow.graph as StudioGraph;
      const node = (graph.nodes ?? []).find((n) => n.id === req.params.nodeId);
      if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
      // Stable version numbers: chronological rank among this node's succeeded,
      // kind-matching, caller-scoped runs. Newest = vTotal; older runs keep their
      // number as new runs arrive (never renumbered by display order).
      const countWhere = scoped
        ? and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.nodeId, node.id), eq(studioNodeRuns.status, "succeeded"), eq(studioNodeRuns.nodeType, node.data.kind))
        : and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.nodeId, node.id), eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.status, "succeeded"), eq(studioNodeRuns.nodeType, node.data.kind));
      const [{ c: totalSucceeded }] = await db.select({ c: count() }).from(studioNodeRuns).where(countWhere);
      const rows = await db.select().from(studioNodeRuns)
        .where(scoped
          ? and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.nodeId, node.id))
          : and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.nodeId, node.id), eq(studioNodeRuns.userId, user.id)))
        .orderBy(desc(studioNodeRuns.createdAt)).limit(24);
      const runIds = rows.map((r) => r.id);
      const assetRows = runIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds)) : [];
      const assetsByRun = new Map<string, typeof assetRows>();
      for (const a of assetRows) {
        if (!a.runId) continue;
        const list = assetsByRun.get(a.runId) ?? [];
        list.push(a);
        assetsByRun.set(a.runId, list);
      }
      const runs = [];
      let versionCounter = totalSucceeded;
      for (const run of rows) {
        // A reused node id whose kind changed must never restore old output.
        if (run.nodeType !== node.data.kind) continue;
        if (run.status !== "succeeded") continue;
        const current = runCurrentForNode(graph, node, run);
        const out = (run.output ?? {}) as Record<string, unknown>;
        const text = typeof out.text === "string" && out.text.trim() ? out.text : undefined;
        const assets = [];
        for (const a of assetsByRun.get(run.id) ?? []) {
          assets.push({
            id: a.id, kind: a.kind, mimeType: a.contentType, sizeBytes: a.sizeBytes,
            mediaMetadata: assetMediaMetadata(a),
            stale: a.stale || !current,
            url: await signedGetUrl(a.objectKey, 3600),
            expiresAt: a.expiresAt?.toISOString() ?? null,
          });
        }
        if (!text && !assets.length) continue;
        runs.push({
          id: run.id, workflowId: run.workflowId, nodeId: run.nodeId, status: run.status,
          version: versionCounter--,
          stale: !current,
          output: { ...(text ? { text } : {}), ...(assets.length ? { assets } : {}) },
          creditsCharged: run.creditsCharged,
          createdAt: run.createdAt.toISOString(), modelId: run.modelId,
        });
      }
      return { runs };
    } catch (e) {
      if (e instanceof StudioError) return reply.code(e.statusCode).send(studioErrorBody(e));
      throw e;
    }
  });
}
