// Shared run DTO for BOTH interfaces (browser HTTP routes and the MCP
// endpoint). Body MOVED VERBATIM from the CURRENT routes.ts:143-195 (matrix
// tree int2339, routes.ts sha256 fab9f0e1ea2c092c93da6b6b5f83c1f31b3892c8c833d4b552ae15d1d3bd10e8),
// replacing the stale 1558-regular-lineage copy previously here. The old copy
// predated the capability framework and had diverged from the route: it lacked
// resultActions, the capabilityVersion:2 output annotation,
// capabilityMediaResultIdentity/publicCapabilityAsset asset shaping,
// previewUrlFor signing, the free_action_recovery_required finalization
// condition, and the entitlement/access recheck. C16 live-pair evidence:
// HTTP carried resultActions, MCP did not. routes.ts now delegates here; the
// signature keeps (run, user, billing, retainedPreview) so the entitlement
// suspension/access recheck applies identically on both surfaces.
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { studioAssets, studioNodeRuns } from "../../db/node-studio-schema.js";
import { accessError, accessFor, canView, isAdminUser, loadWorkflow, type SessionUser } from "../access.js";
import type { BillingService } from "../billing-service.js";
import { assetOutputIndex, runCurrentForNode } from "../execution.js";
import { assetMediaMetadata } from "../media-metadata.js";
import { orderedOutputAssets } from "../output-assets.js";
import { signedGetUrl } from "../storage.js";
import { availableResultActions } from "../result-actions.js";
import { capabilityMediaResultIdentity, publicCapabilityOutput } from "../capability-results.js";
import { publicCapabilityAsset } from "../capability-asset-view.js";
import { extForMime } from "../media-formats.js";
import { previewUrlFor } from "../media-admission.js";
import { StudioError, type RunDto, type StudioGraph } from "../types.js";

export async function runDto(
  run: typeof studioNodeRuns.$inferSelect,
  user: SessionUser,
  billing: BillingService,
  retainedPreview = false,
): Promise<RunDto> {
  // Poll/start may hold a pre-save row; re-read durable invalidation so a
  // concurrent edit/revert cannot mask the monotonic invalidated flag.
  const [persisted] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).limit(1);
  if (persisted) run = persisted;
  const workflow = await loadWorkflow(run.workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  // Recheck at projection, not only before async start/list work. Imported
  // license loss must not expose retained text or mint asset URLs via polling.
  // Ordinary suspended owners retain existing read-own behavior; admins keep
  // moderation access. Nothing here changes paid settlement or retained bytes.
  if (!isAdminUser(user) && workflow.entitlementWorkflowId && workflow.status !== "active")
    throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const access = await accessFor(user, workflow, billing);
  if (!canView(access)) throw accessError(access);
  const graph = workflow.graph as StudioGraph | undefined;
  const current =
    !!graph &&
    runCurrentForNode(
      graph,
      graph.nodes.find((n) => n.id === run.nodeId),
      run,
    );
  let output: unknown = run.output ? publicCapabilityOutput(run.output) : undefined;
  if (output && typeof output === "object") {
    // internal reconciliation markers never leak to the client
    const { composeSweepDone, composeSweepCheckedAt, composeHost, composePid, composeWorkDir, ...rest } =
      output as Record<string, unknown>;
    output = rest;
  }

  // Retained media requires a surviving, unexpired asset row. Never resurrect
  // swept media from legacy output JSON after its asset row was removed.
  if (retainedPreview && output && typeof output === "object") {
    const { assets, ...rest } = output as Record<string, unknown>;
    output = rest;
  }

  const rows = orderedOutputAssets(await db.select().from(studioAssets).where(eq(studioAssets.runId, run.id)));
  if (rows.length) {
    const assets = [];
    for (const a of rows) {
      if (a.stale || (a.expiresAt && a.expiresAt.getTime() <= Date.now())) {
        // Keep an unavailable primary in slot zero. Dropping it would promote a
        // secondary image that the socket binding did not select. Do not sign it.
        if (a.id === rows[0].id)
          assets.push({
            id: a.id,
            kind: a.kind,
            index: assetOutputIndex(a),
            ...capabilityMediaResultIdentity(run.output, assetOutputIndex(a)),
            name: a.fileName,
            mimeType: a.contentType,
            sizeBytes: a.sizeBytes,
            mediaMetadata: assetMediaMetadata(a),
            capabilityAsset: publicCapabilityAsset(a),
            stale: true,
            url: "",
            downloadUrl: null,
            expiresAt: a.expiresAt?.toISOString() ?? null,
          });
        continue;
      }

      assets.push({
        id: a.id,
        kind: a.kind,
        index: assetOutputIndex(a),
        ...capabilityMediaResultIdentity(run.output, assetOutputIndex(a)),
        name: a.fileName,
        mimeType: a.contentType,
        sizeBytes: a.sizeBytes,
        mediaMetadata: assetMediaMetadata(a),
        capabilityAsset: publicCapabilityAsset(a),
        stale: a.stale || !current,
        url: previewUrlFor(a, await signedGetUrl(a.objectKey, 3600), run.workflowId),
        mediaUrl: `/api/studio/media/${a.objectKey}?workflow=${run.workflowId}`,
        downloadUrl: await signedGetUrl(a.objectKey, 3600, `asset-${a.id.slice(0, 8)}.${extForMime(a.contentType)}`),
        expiresAt: a.expiresAt?.toISOString() ?? null,
      });
    }

    output = { ...(typeof output === "object" && output ? (output as object) : {}), assets };
  }

  if (
    (run.requestSnapshot as any)?.capability?.version === 2 &&
    (run.requestSnapshot as any)?.capability?.catalogModel === run.modelId
  )
    output = { ...((output as Record<string, unknown>) ?? {}), capabilityVersion: 2 };
  const finalizationBlocked =
    !!run.reconcileBlocked &&
    ((run.nodeType === "llm" && !!run.reconcileReason?.startsWith("llm_finalization_blocked:")) ||
      run.reconcileReason === "free_action_recovery_required");
  // Internal running preserves recoverability, not an endless UI spinner.
  // No succeeded output or refund/charge is inferred from a blocked receipt.
  const receiptRetained =
    (run.output as any)?.providerTerminalState === "success" && typeof (run.output as any)?.text === "string";
  const blockedError =
    (receiptRetained
      ? "処理を完了できませんでした。受信済みの結果は保持しています。"
      : "処理を完了できませんでした。実行結果の確認が必要です。") +
    "料金の状態を確認する必要があります。自動で再生成はしません。再実行すると別の生成になり、料金がかかる場合があります。";
  return {
    resultActions: availableResultActions(run).map((a) => ({ id: a.id, label: a.label })),
    id: run.id,
    workflowId: run.workflowId,
    nodeId: run.nodeId,
    status: finalizationBlocked ? "recovery_required" : (run.status as RunDto["status"]),
    stale: !current,
    output,
    error: finalizationBlocked ? blockedError : (run.errorMessage ?? undefined),
    creditsCharged: run.creditsCharged,
    createdAt: run.createdAt.toISOString(),
    modelId: run.modelId,
    usagePending: run.usagePending,
    providerCreditsProvenance: run.kieCreditsProvenance ?? null,
    billingStatus: run.billingStatus,
    storageBlocked: run.storageBlocked,
    composePaused: run.composePaused,
  };
}
