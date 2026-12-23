import { availableResultActions } from "./result-actions.js";
import { capabilityMediaResultIdentity, publicCapabilityOutput } from "./capability-results.js";
import { orderedOutputAssets, canonicalPrimaryMissing } from "./output-assets.js";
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
import { assetOutputIndex, runCurrentForNode } from "./execution.js";
import { assetMediaMetadata } from "./media-metadata.js";
import { publicCapabilityAsset } from "./capability-asset-view.js";
import { signedGetUrl } from "./storage.js";
import { previewUrlFor } from "./media-admission.js";
import { StudioError, studioErrorBody, type StudioGraph } from "./types.js";

// HST: validate a stored per-run config snapshot before exposing it.
// Allowlisted keys only, kind must match the node's CURRENT kind (a reused node
// id whose kind changed must never restore old config, same rule as outputs),
// graph-save-compatible caps (prompt <= 20480 like graph.ts; modelId length cap)
// and a defensive parameters size cap. Snapshots are written only from the user's
// own graph-persisted node data (graph.ts nodeConfigSnapshot) - never from the
// provider payload - so no signed URLs or provider secrets can appear here.
// Malformed or legacy (NULL) snapshots return null: the client then keeps
// pin-only behavior and shows an honest notice instead of fabricating values.
const CONFIG_MODEL_ID_MAX = 200;
const CONFIG_PROMPT_MAX = 20480;
const CONFIG_PARAMETERS_MAX_BYTES = 65536;

export type RunConfigDto = {
  kind: string;
  modelId: string | null;
  prompt: string;
  parameters?: Record<string, unknown>;
  promptReferences?: unknown;
};

export function runConfigSnapshotDto(raw: unknown, kind: string): RunConfigDto | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.kind !== kind) return null;
  if (o.modelId !== null && typeof o.modelId !== "string") return null;
  if (typeof o.modelId === "string" && o.modelId.length > CONFIG_MODEL_ID_MAX) return null;
  if (typeof o.prompt !== "string" || o.prompt.length > CONFIG_PROMPT_MAX) return null;
  const out: RunConfigDto = { kind, modelId: (o.modelId as string | null) ?? null, prompt: o.prompt };
  if (o.parameters !== undefined) {
    if (!o.parameters || typeof o.parameters !== "object" || Array.isArray(o.parameters)) return null;
    try {
      if (JSON.stringify(o.parameters).length > CONFIG_PARAMETERS_MAX_BYTES) return null;
    } catch {
      return null;
    }

    out.parameters = o.parameters as Record<string, unknown>;
  }

  if (o.promptReferences !== undefined) out.promptReferences = o.promptReferences;
  return out;
}

export function registerNodeHistoryRoutes(app: FastifyInstance, deps: { billing?: BillingService } = {}) {
  const billing = deps.billing ?? unimplementedBilling;
  app.get("/api/studio/workflows/:id/nodes/:nodeId/runs", async (req: any, reply: FastifyReply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      // Same access bar as the workflow runs list: outputs are run-gated.
      if (workflow.ownerId !== user.id && !isAdminUser(user))
        throw new StudioError(403, "import_required", "公開版をコピーしてから実行してください。");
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
        ? and(
            eq(studioNodeRuns.workflowId, workflow.id),
            eq(studioNodeRuns.nodeId, node.id),
            eq(studioNodeRuns.status, "succeeded"),
            eq(studioNodeRuns.nodeType, node.data.kind),
          )
        : and(
            eq(studioNodeRuns.workflowId, workflow.id),
            eq(studioNodeRuns.nodeId, node.id),
            eq(studioNodeRuns.userId, user.id),
            eq(studioNodeRuns.status, "succeeded"),
            eq(studioNodeRuns.nodeType, node.data.kind),
          );
      const [{ c: totalSucceeded }] = await db.select({ c: count() }).from(studioNodeRuns).where(countWhere);
      const rows = await db
        .select()
        .from(studioNodeRuns)
        .where(
          scoped
            ? and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.nodeId, node.id))
            : and(
                eq(studioNodeRuns.workflowId, workflow.id),
                eq(studioNodeRuns.nodeId, node.id),
                eq(studioNodeRuns.userId, user.id),
              ),
        )
        .orderBy(desc(studioNodeRuns.createdAt))
        .limit(24);
      const runIds = rows.map((r) => r.id);
      const assetRows = runIds.length
        ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds))
        : [];
      const assetsByRun = new Map<string, typeof assetRows>();
      for (const a of orderedOutputAssets(assetRows)) {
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
        const out = publicCapabilityOutput(run.output);
        const typedResults = Array.isArray(out.typedResults) ? out.typedResults : [];
        const text = typeof out.text === "string" && out.text.trim() ? out.text : undefined;
        const assets = [];
        for (const a of canonicalPrimaryMissing(assetsByRun.get(run.id) ?? []) ? [] : (assetsByRun.get(run.id) ?? [])) {
          const unavailable = a.stale || !!(a.expiresAt && a.expiresAt.getTime() <= Date.now());
          assets.push({
            id: a.id,
            kind: a.kind,
            index: assetOutputIndex(a),
            ...capabilityMediaResultIdentity(run.output, assetOutputIndex(a)),
            mimeType: a.contentType,
            sizeBytes: a.sizeBytes,
            mediaMetadata: assetMediaMetadata(a),
            capabilityAsset: publicCapabilityAsset(a),
            stale: unavailable || !current,
            url: unavailable ? "" : previewUrlFor(a, await signedGetUrl(a.objectKey, 3600)),
            mediaUrl: unavailable ? "" : `/api/studio/media/${a.objectKey}?workflow=${workflow.id}`,
            expiresAt: a.expiresAt?.toISOString() ?? null,
          });
        }

        if (!text && !assets.length && !typedResults.length) continue;
        runs.push({
          id: run.id,
          workflowId: run.workflowId,
          nodeId: run.nodeId,
          status: run.status,
          version: versionCounter--,
          stale: !current,
          output: {
            ...((run.requestSnapshot as any)?.capability?.version === 2 &&
            (run.requestSnapshot as any)?.capability?.catalogModel === run.modelId
              ? { capabilityVersion: 2 }
              : {}),
            ...(text ? { text } : {}),
            ...(assets.length ? { assets } : {}),
            ...(typedResults.length ? { typedResults } : {}),
          },
          creditsCharged: run.creditsCharged,
          createdAt: run.createdAt.toISOString(),
          modelId: run.modelId,
          // HST: verbatim generation config when the run row carries a valid
          // snapshot; null for legacy/malformed rows (client: pin-only + notice).
          config: runConfigSnapshotDto(run.configSnapshot, node.data.kind),
          resultActions: availableResultActions(run).map((a) => ({ id: a.id, label: a.label })),
        });
      }

      return { runs };
    } catch (e) {
      if (e instanceof StudioError) return reply.code(e.statusCode).send(studioErrorBody(e));
      throw e;
    }
  });
}
