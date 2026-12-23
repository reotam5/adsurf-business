import { fenceVedAccountMutation } from "./ved-account-deletion-fence.js";
// ved-render-authorization.ts - ONE complete VED render authorization guard
// (HIS v9 point 6), shared by the API (enqueue) and the worker (claim and
// publish). The caller holds the house entity fence (user advisory + sorted
// workflow locks via lockGraphAssetReferences); every check below is derived
// from rows locked inside the caller's transaction, never pre-tx reads.
//
// Verified:
//   - principal not suspended + app subscription (billing-backed)
//   - workflow exists, is ACTIVE, and is OWNED by the render principal
//     (render is an owner-only surface, mirroring saveWorkflow's write gate)
//   - entitlement license (imported workflow) still purchased, under the
//     entitlement advisory fence (same discipline as editVideoEdit)
//   - the node still exists as a video_edit node in the LOCKED graph
//   - every referenced input asset exists, is neither stale nor expired, and
//     (generated) is still current for its owner - the same
//     guardOwnedAssetReferences the save path runs
//
// Subscription/purchase go through the billing service both sides hold;
// everything else is DB-only, so the worker runs the identical guard.
import { eq, inArray, sql } from "drizzle-orm";
import { studioAssets, studioWorkflows } from "../db/node-studio-schema.js";
import { accessError, requireNotSuspended } from "./access.js";
import type { BillingService } from "./billing-service.js";
import { guardOwnedAssetReferences } from "./asset-reference-guard.js";
import { currentGeneratedReferences, lockGraphAssetReferences } from "./graph-asset-references.js";
import { requireAppSubscription } from "./subscription-access.js";
import { StudioError, type StudioGraph } from "./types.js";

export const VED_RENDER_NODE_KIND = "video_edit";

export async function assertVedRenderAuthorized(
  tx: any,
  deps: { billing: BillingService },
  args: { userId: string; workflowId: string; nodeId: string; assetIds: string[] },
  expectedEntitlement: string | null = null,
): Promise<void> {
  const { userId, workflowId, nodeId, assetIds } = args;
  await requireNotSuspended(userId);
  await requireAppSubscription(deps.billing, userId);
  // Locked workflow row (the entity fence already serialized this workflow):
  // owner, status, entitlement and node kind all come from THIS row.
  const [wf] = await tx
    .select({
      ownerId: studioWorkflows.ownerId,
      status: studioWorkflows.status,
      entitlementWorkflowId: studioWorkflows.entitlementWorkflowId,
      graph: studioWorkflows.graph,
    })
    .from(studioWorkflows)
    .where(eq(studioWorkflows.id, workflowId))
    .for("update");
  if (!wf) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (wf.ownerId !== userId) throw new StudioError(403, "forbidden", "自分のワークフローのみレンダリングできます。");
  if (wf.status !== "active")
    throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  if (wf.entitlementWorkflowId !== expectedEntitlement) {
    // The caller took the license advisory on the PRE-READ entitlement (the
    // global order forbids taking it after the user/workflow locks). A
    // changed entitlement means the pre-read was stale: conflict-and-retry,
    // never lock out of order.
    throw new StudioError(
      409,
      "entitlement_changed",
      "Entitlement changed during render authorization; retry the fenced operation.",
    );
  }

  if (wf.entitlementWorkflowId) {
    // Purchase recheck under the LOCKED row (the license advisory itself was
    // already taken by fencedVedRenderAuthorization BEFORE the user/workflow
    // locks - the house global order).
    if (!(await deps.billing.hasWorkflowPurchase(userId, wf.entitlementWorkflowId))) throw accessError("none");
  }

  const node = ((wf.graph as StudioGraph | null)?.nodes ?? []).find((n) => n.id === nodeId);
  if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
  if (node.data?.kind !== VED_RENDER_NODE_KIND)
    throw new StudioError(400, "invalid_request", "このノードは動画編集ノードではありません。");
  if (assetIds.length) {
    const assets = await tx.select().from(studioAssets).where(inArray(studioAssets.id, assetIds));
    if (assets.length !== new Set(assetIds).size) {
      throw new StudioError(409, "asset_unavailable", "参照されているメディアの一部が見つかりません。");
    }

    await guardOwnedAssetReferences(userId, assetIds, {
      loadAssets: async () => assets,
      generatedCurrent: (gen: Parameters<typeof currentGeneratedReferences>[2]) =>
        currentGeneratedReferences(tx, userId, gen, workflowId, false),
    });
  }
}

/** ONE lock+check protocol for enqueue, claim AND publish (HIS v10 point
 *  5): the house entity fence (user advisory + sorted source/target
 *  workflow locks, with lockGraphAssetReferences' rediscovery guard) runs
 *  FIRST, then the complete authorization guard. Every job-row lock or
 *  insert happens after this fence at every call site, so the lock order is
 *  identical everywhere: user advisory -> workflows (sorted) -> job row.
 *  A reference_changed 409 from the fence means the ref set moved during
 *  discovery - the caller abandons/retries the WHOLE transaction (stable
 *  discovery/retry discipline); it never extends a held fence, which could
 *  invert the sorted order. */
export async function fencedVedRenderAuthorization(
  tx: any,
  deps: { billing: BillingService },
  args: { userId: string; workflowId: string; nodeId: string; assetIds: string[] },
  prelocked?: { entitlement: string | null },
): Promise<void> {
  const expectedEntitlement = prelocked ? prelocked.entitlement : await lockVedRenderEntitlement(tx, deps, args);
  await lockGraphAssetReferences(tx, args.userId, args.workflowId, args.assetIds);
  await assertVedRenderAuthorized(tx, deps, args, expectedEntitlement);
}

/** Shared prerequisite for wrappers which take a quota/user lock before
 * invoking their callback. They must acquire this license lock first and pass
 * the exact pre-read entitlement into the later fenced recheck. */
export async function lockVedRenderEntitlement(
  tx: any,
  deps: { billing: BillingService },
  args: { userId: string; workflowId: string },
): Promise<string | null> {
  // Account admission precedes entitlement, quota, workflow and job locks.
  await fenceVedAccountMutation(tx, args.userId);
  // Global lock order (HIS v11 area 7), identical to editVideoEdit /
  // saveWorkflow: LICENSE advisory first, then the per-user advisory and the
  // sorted workflow locks. The license key comes from an unlocked pre-read
  // (same idiom as copyWorkflow); assertVedRenderAuthorized re-derives the
  // entitlement from the LOCKED row and conflicts out on a stale pre-read,
  // so no path ever takes the license lock after the entity fence.
  const [pre] = await tx
    .select({ entitlementWorkflowId: studioWorkflows.entitlementWorkflowId })
    .from(studioWorkflows)
    .where(eq(studioWorkflows.id, args.workflowId));
  const expectedEntitlement = (pre?.entitlementWorkflowId as string | null) ?? null;
  if (expectedEntitlement) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${args.userId + ":" + expectedEntitlement},0))`);
    if (!(await deps.billing.hasWorkflowPurchase(args.userId, expectedEntitlement))) throw accessError("none");
  }

  return expectedEntitlement;
}

/** Snapshot asset ids from a pinned render inputSnapshot (worker side: the
 *  document's refs were fenced at enqueue; the snapshot is the authoritative
 *  input set for claim/publish rechecks). */
export function vedSnapshotAssetIdsOf(snapshot: unknown): string[] {
  const assets = (snapshot as { assets?: Array<{ assetId?: unknown }> } | null)?.assets;
  return [
    ...new Set((assets ?? []).map((a) => a?.assetId).filter((v): v is string => typeof v === "string" && v.length > 0)),
  ];
}

// --- Resource bounds (HIS v9 point 9, v10 point 1): SINGLE-SOURCED in ---
// opencut-core/platform/ved-render-bounds.ts so the API, the worker, and
// the headless render page share the exact numbers and pure checks.
// Re-exported here for the existing API/worker import sites.
export {
  VED_MAX_MEDIA_BYTES,
  VED_MAX_OUTPUT_BYTES,
  VED_MAX_DOCUMENT_SECONDS,
  VED_MAX_INPUT_ASSETS,
  VED_MAX_TOTAL_INPUT_BYTES,
  VED_MAX_EXPORT_PIXELS,
  VED_MAX_RENDER_FRAMES,
  eachSceneTrack,
  vedDocumentDurationSeconds,
  vedRenderBoundViolation,
  vedEffectiveFpsOf,
  normalizeVedDocumentFps,
} from "opencut-core/platform/ved-render-bounds";

export type { VedRenderBoundViolation } from "opencut-core/platform/ved-render-bounds";
