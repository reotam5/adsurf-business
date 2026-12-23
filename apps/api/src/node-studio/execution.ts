import { recoveryContext } from "../recovery-context.js";
import { GenerationLimitError, limitGenerationStart } from "../node-billing/generation-limits.js";
import { evictStorageForQuota, retryValueStorageDeletions } from "./value-storage-eviction.js";
import { sweepVedFontPinRetention } from "./ved-font-retention.js";
import { planValueEnabled } from "../node-billing/plan-value.js";
import { assertAllowanceAdmission, releaseUnstartedAllowance } from "../node-billing/plan-value.js";
import { requireModelEnabled } from "./admin-state.js";
import { requireAppSubscription } from "./subscription-access.js";
import { nativeFunctionRoute, nativeFunctionDescriptor, nativeSnapshotMatches } from "../llm-native-functions.js";
import { validateReturnedLlmCalls, hasCompletedLlmPayload } from "./llm-tool-results.js";
import { downloadProviderFile } from "./providers/kie.js";
import { buildSfxInput } from "./sfx-input.js";
import { CapabilityEnvelopeError } from "./capability-envelope.js";
import { registeredResultName } from "./registered-result.js";
import { ownedStudioWork } from "./owned-work.js";
import {
  CapabilityFenceRecoveryRequired,
  withCapabilityFinalizationFence,
  checkCapabilityFinalizationFence,
} from "./capability-finalization-fence.js";
import { llmDrainTimeoutMs } from "./llm-execution-policy.js";
import { ProviderCompletedNonpublishable } from "./providers/provider.js";
import { primaryOutputAssetsByRun } from "./output-assets.js";
import { generationAcquisition } from "./asset-provenance.js";
import {
  compileOwnPrompt,
  hasPromptReferences,
  MentionContractError,
  type ResolvedReference,
} from "./reference-mentions.js";
import { guardAdmissionAssets, currentGeneratedReferences } from "./graph-asset-references.js";
import { guardOwnedAssetReferences } from "./asset-reference-guard.js";
import { publicCapabilityAsset } from "./capability-asset-view.js";
import {
  activeCapabilityContract,
  bindCapabilityContext,
  validateBoundCapability,
  assertCapabilitySourceIdentity,
} from "./capability-binding.js";
import { inspectStoredCapabilityInputs } from "./capability-inputs.js";
import { resolveSelectedCapabilityResult, mapCapabilityResultInputError } from "./capability-results.js";
import { buildCapabilityRequest, effectiveCapabilityMode, resolveCapabilityMode } from "./capability-evaluator.js";
import { COMMON_TASK_TRANSPORT } from "./declarative-operation-contracts.js";
import {
  freeProviderActionPolicy,
  admitFreeProviderAction,
  executeFreeProviderAction,
  freeProviderActionQuote,
} from "./free-provider-action.js";
import { dispatchCapabilityTransport, pollCapabilityTransport } from "./capability-transport-runtime.js";
import type { CapabilityTransport, CapabilityTransportReceipt } from "./capability-transport.js";
import { makeCapabilityReceipt, CAPABILITY_RECEIPT_KEY, readCapabilityReceipt } from "./capability-results.js";
import { parseNamedOutputHandle, namedOutputPosition, type NamedOutputHandle } from "./named-output.js";
import type { CapabilityAsset, CapabilityContext, CapabilityLineage, CapabilityResult } from "./capability-contract.js";
import { openComposeFile } from "./compose-file.js";
// Node run lifecycle: quote binding -> authorize (no holds; Reo 2026-11-02
// actual-usage rule) -> atomic run claim -> KIE dispatch -> polling ->
// settlement -> output storage -> downstream staleness -> retention.
//
// v2 security-review conventions:
// - settlement happens BEFORE a run goes terminal; a run reaches a terminal
//   state only when billing reached a clear state (settled/refunded/
//   pending_usage). If settle itself fails, billingStatus='reconcile' persists
//   and the runner retries - durable follow-through, never a lost charge.
// - unknown provider acceptance/usage is flagged for reconciliation, never
//   resent, never guessed into a bill (settle -> pending_usage).
// - the idempotency winner alone dispatches to the provider; a concurrent
//   loser returns the existing run and never creates a second paid task.
// - /run passes workflowId/nodeId/modelId/parametersHash from server-side
//   context; payments enforces quote_mismatch (v3 contract).
// - provider output downloads go through SSRF/DoS guards (providers/kie.ts).
// - STUDIO_RUNS_ENABLED gates every paid dispatch path (HTTP start AND the
//   LLM queue). Reconciliation/retention sweeps are read-only on billing and
//   keep running while dispatch is disabled.
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  studioComposeObjectAttempts,
  studioAssets,
  studioNodeRuns,
  studioUserSuspensions,
  studioWorkflows,
} from "../db/node-studio-schema.js";
import { imageModelDef, buildImageTask, validateImageRequest, type ImageRequest } from "../image-models.js";
import {
  VIDEO_MODELS,
  videoModelDef,
  validateVideoRequest,
  buildVideoTask,
  type VideoRequest,
} from "../video-models.js";
import {
  seedanceReferenceIssues,
  assetMediaMetadata,
  inspectMediaBytes,
  inspectMediaFile,
  type ContainedMediaProbe,
  type MediaMetadata,
} from "./media-metadata.js";
import { extForMime } from "./media-formats.js";
import { inspectAssetBytes } from "./media-admission.js";
import { NORMALIZATION_TARGETS, normalizedDerivativeFor } from "./media-normalization.js";
import {
  ComposeSupervisorClient,
  SupervisorNotAdmittedError,
  supervisorSocketFromEnv,
} from "./compose-supervisor-client.js";
import {
  CHAT_MODELS,
  chatModel,
  llmRatesCurrent,
  llmUsesTools,
  validateLlmParameters,
  type LlmMediaInputKind,
  type LlmRunSettings,
} from "../chat-models.js";

// LLM media-role derivation shared by MEDIA_RULES and buildProviderTask: one
// stable mapping from registry media kind to socket role and its app-policy
// media rule. maxBytes null = format check only, no invented provider bound.
const LLM_MEDIA_ROLE_BY_KIND: Record<LlmMediaInputKind, string> = {
  image: "images",
  video: "videos",
  audio: "audios",
  document: "documents",
};

const LLM_MEDIA_RULE_BY_KIND: Record<LlmMediaInputKind, { types: string[]; maxBytes: number | null; label: string }> = {
  image: { types: ["image/jpeg", "image/png", "image/webp", "image/gif"], maxBytes: 33_554_432, label: "参照画像" },
  video: { types: ["video/mp4", "video/quicktime", "video/x-matroska"], maxBytes: null, label: "参照動画" },
  audio: {
    types: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/aac", "audio/ogg", "audio/mp4"],
    maxBytes: null,
    label: "参照音声",
  },
  document: { types: ["application/pdf"], maxBytes: null, label: "ドキュメント" },
};
import type { BillingService } from "./billing-service.js";
import { nodeTypeDef, normalizeNode, studioModel } from "./catalog.js";
import { nodeConfigSnapshot, nodeSemanticHash, parametersHash, upstreamNodeIds } from "./graph.js";
import { quoteBindingHash } from "./quote-hash.js";
import {
  MODEL_CAPABILITIES,
  llmCapabilitiesFor,
  legacyRoleFor,
  type WireType,
  type ModelCapabilities,
  type ModelInputRole,
} from "./capabilities.js";
import {
  isOperationModel,
  validateOperationMedia,
  buildOperationInput,
  type OperationMediaInfo,
} from "./operations.js";
import { providerFor, studioRunsEnabled } from "./providers/registry.js";
import {
  withComposeOwner,
  validateComposeDirectUrl,
  COMPOSE_RECOVERY_GRACE_SECONDS,
  type ComposeOwner,
} from "./compose-ownership.js";
import { hostname } from "node:os";
import postgres from "postgres";
import { deleteObject, objectAbsent, putBytes, putComposeFile, signedGetUrl, studioStorage } from "./storage.js";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";
import {
  COMPOSE_LIMITS,
  COMPOSE_PER_USER_INFLIGHT,
  cleanupComposeWorkDir,
  composeEnabled,
  makeComposeWorkDir,
  sweepComposeOrphans,
  type ComposePlan,
} from "./compose.js";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import {
  requireComposeWorkspace,
  composeWorkspaceError,
  composeAdditionalDiskBytes,
  composeWorkspaceBase,
} from "./compose-workspace.js";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isAdminUser, type SessionUser, type WorkflowRow } from "./access.js";

import { admissionSnapshotCurrent, runCurrentForNode } from "./output-currency.js";
export { runCurrentForNode } from "./output-currency.js";

type RunRow = typeof studioNodeRuns.$inferSelect;

type AssetRow = typeof studioAssets.$inferSelect;

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // free/credit-only users: 30-day media retention (PRD 6.4)

export function assetKindFor(nodeKind: string): string {
  if (nodeKind === "image") return "image";
  if (nodeKind === "video") return "video";
  if (nodeKind === "voice" || nodeKind === "sfx" || nodeKind === "bgm") return "audio";
  return "file";
}

// quoteBindingHash lives in the pure quote-hash module (single implementation
// shared with graph.js); re-export so existing execution.js import sites are unchanged.
export { quoteBindingHash } from "./quote-hash.js";

// Lock order shared with workflow PUT: workflow first, then run. Hold through
// asset insertion, after all remote download/upload waits have completed.
export async function lockWorkflowForOutput(tx: any, workflowId: string): Promise<StudioGraph | null> {
  const res: any = await tx.execute(sql`SELECT graph FROM studio_workflows WHERE id = ${workflowId} FOR UPDATE`);
  const row = Array.isArray(res) ? res[0] : res?.rows?.[0];
  return (row?.graph as StudioGraph) ?? null;
}

export async function outputStaleInTransaction(
  tx: any,
  workflowId: string,
  runId: string,
  graph: StudioGraph | null,
): Promise<boolean> {
  const [run] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, runId)).limit(1);
  return (
    !run ||
    !graph ||
    !runCurrentForNode(
      graph,
      graph.nodes.find((n) => n.id === run.nodeId),
      run,
    )
  );
}

// Admission after any async input/billing work must not race a save (including
// edit/revert). An unused authorized ticket has no hold/charge; no provider is
// dispatched if the saved version changed. User retries from current state.
async function lockRunLicense(tx: any, workflow: WorkflowRow, userId: string): Promise<void> {
  if (!workflow.entitlementWorkflowId) return;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId + ":" + workflow.entitlementWorkflowId},0))`,
  );
  if (!billingRef || !(await billingRef.hasWorkflowPurchase(userId, workflow.entitlementWorkflowId)))
    throw new StudioError(403, "import_license_revoked", "購入のアクセス権がありません。");
}

// Serialize the irreversible provider admission against refund. A job already
// accepted by a provider cannot be recalled; later reads stay access-checked.
export async function withRunLicenseDispatch<T>(
  run: RunRow,
  billing: BillingService,
  fn: () => Promise<T>,
): Promise<T> {
  await requireAppSubscription(billing, run.userId);
  if (run.modelId) await requireModelEnabled(run.modelId, run.userId);
  const [workflow] = await db.select().from(studioWorkflows).where(eq(studioWorkflows.id, run.workflowId)).limit(1);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (!workflow.entitlementWorkflowId) return fn();
  return db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, run.userId);
    const [current] = await tx
      .select({ status: studioWorkflows.status })
      .from(studioWorkflows)
      .where(eq(studioWorkflows.id, workflow.id))
      .for("share");
    if (current?.status !== "active")
      throw new StudioError(403, "import_license_revoked", "購入のアクセス権がありません。");
    return fn();
  });
}

async function assertRunWorkflowVersion(tx: any, workflow: WorkflowRow, user: SessionUser): Promise<void> {
  const res: any = await tx.execute(
    sql`SELECT version, output_epoch, status FROM studio_workflows WHERE id = ${workflow.id} FOR UPDATE`,
  );
  const row = Array.isArray(res) ? res[0] : res?.rows?.[0];
  // guardAdmissionAssets already holds the caller advisory lock, shared with
  // admin suspension. Recheck after async work before any run row is claimed.
  const [suspended] = await tx
    .select({ userId: studioUserSuspensions.userId })
    .from(studioUserSuspensions)
    .where(eq(studioUserSuspensions.userId, user.id))
    .limit(1);
  if (suspended) throw new StudioError(403, "account_suspended", "このアカウントは停止されています。");
  if (row?.status !== "active" && !isAdminUser(user))
    throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  if (!admissionSnapshotCurrent(workflow, row))
    throw new StudioError(
      409,
      "workflow_changed",
      "ワークフローが更新されました。再読み込みしてから実行してください。",
    );
}

// Inputs for one node execution. v2 fixes:
// - upstream runs are scoped to the CALLER (a buyer running a shared workflow
//   never reads another user's run outputs or private inputs);
// - static upload nodes feed downstream: the referenced asset must belong to
//   the caller or to the workflow owner (purchased workflows carry their
//   canned inputs);
// - upstream text nodes and the caller's own upstream LLM outputs propagate
//   as text context.
async function resolveInputs(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<{ assets: AssetRow[]; texts: string[] }> {
  const directMediaSources = new Set(
    graph.edges
      .filter((e) => e.target === node.id && explicitMediaTarget(e) && e.targetHandle !== "structured_context")
      .map((e) => e.source),
  );
  const directPromptSources = new Set(
    graph.edges.filter((e) => e.target === node.id && !explicitMediaTarget(e)).map((e) => e.source),
  );
  const mediaOnlySource = (id: string) => directMediaSources.has(id) && !directPromptSources.has(id);
  const upstream = [...new Set(upstreamNodeIds(graph, node.id))];
  const assets: AssetRow[] = [];
  const texts: string[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Seller assets are consumable ONLY when the exact asset id is referenced by
  // an upload node inside this authorized graph - never any seller-owned UUID.
  const graphUploadRefs = new Set(
    graph.nodes
      .filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string")
      .map((n) => n.data.assetId as string),
  );

  if (upstream.length) {
    // Caller-scoped upstream runs only.
    const runs = await db
      .select()
      .from(studioNodeRuns)
      .where(
        and(
          eq(studioNodeRuns.workflowId, workflow.id),
          inArray(studioNodeRuns.nodeId, upstream),
          eq(studioNodeRuns.userId, user.id),
          eq(studioNodeRuns.status, "succeeded"),
        ),
      )
      .orderBy(desc(studioNodeRuns.createdAt), desc(studioNodeRuns.id));
    const latestByNode = new Map<string, RunRow>();
    for (const run of runs) if (!latestByNode.has(run.nodeId)) latestByNode.set(run.nodeId, run);
    // HIS: pinned history run wins over latest; a pin naming a run outside
    // the succeeded caller-scoped set fails closed (no silent latest fallback).
    const pinnedNodes = new Set<string>();
    for (const up of upstream) {
      const sel = (byId.get(up)?.data as { selectedRunId?: unknown } | undefined)?.selectedRunId;
      if (typeof sel !== "string" || !sel) continue;
      pinnedNodes.add(up);
      const pick = runs.find((r) => r.nodeId === up && r.id === sel);
      // User-ruled (2026-11-08): an explicit history selection that is missing,
      // unauthorized or not succeeded REJECTS the run with a clear reselect
      // error - silently omitting a connected input can produce wrong paid
      // output, and silent latest fallback is likewise forbidden. No provider
      // request or charge may happen on a wrongly-bound input.
      if (!pick)
        throw new StudioError(
          400,
          "selected_run_unavailable",
          "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。",
        );
      latestByNode.set(up, pick);
    }

    // User-ruled semantics (2026-11-08): an edited node's existing output
    // stays usable downstream until a newer run supersedes it. Only durable
    // invalidation (license revocation / safety) excludes a run here.
    for (const [nodeId, run] of latestByNode) if (run.outputInvalidated) latestByNode.delete(nodeId);
    // A durably-invalidated pinned run rejects the same way: explicit selection
    // must never degrade into a silently unbound connected input.
    for (const up of pinnedNodes)
      if (!latestByNode.has(up))
        throw new StudioError(
          400,
          "selected_run_unavailable",
          "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。",
        );
    const runIds = [...latestByNode.values()].map((r) => r.id);
    if (runIds.length) {
      const rows = await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds));
      for (const [up, run] of latestByNode) {
        const source = byId.get(up);
        if (!source || (["text", "llm"].includes(source.data.kind) && !directMediaSources.has(up))) continue;
        const ordered = orderRunAssets(rows.filter((a) => a.runId === run.id));
        // Named-output edges bind their exact persisted output per edge, so a
        // producer feeding different outputs into this node contributes each
        // edge's actual asset to quote/admission. A source reached ONLY by
        // named edges contributes no legacy selected asset; a mix of named
        // and legacy edges contributes both. Sources with no direct edge
        // (transitive upstream) keep the legacy single-asset behavior.
        const directEdges = graph.edges.filter((e2) => e2.target === node.id && e2.source === up);
        const namedEdges = directEdges.filter((e2) => parseNamedOutputHandle(e2.sourceHandle));
        const picked = new Map<string, AssetRow>();
        if (namedEdges.length === 0) {
          const a = bindableRunAsset(source, run, ordered);
          if (a) picked.set(a.id, a);
        } else {
          for (const e2 of namedEdges) {
            if (registeredResultName(nodeCapabilityContract(node), e2.targetHandle ?? "")) continue;
            const a = bindableNamedRunAsset(run, ordered, parseNamedOutputHandle(e2.sourceHandle)!);
            picked.set(a.id, a);
          }

          if (namedEdges.length < directEdges.length) {
            const a = bindableRunAsset(source, run, ordered);
            if (a) picked.set(a.id, a);
          }
        }

        for (const a of picked.values())
          if (!a.stale && !assetRowExpired(a) && a.userId === user.id) {
            if (["text", "llm"].includes(source.data.kind)) assertProducedMediaIdentity(run, a);
            assets.push(a);
          }
      }
    }

    // Text propagation: upstream LLM outputs (caller-scoped) + static text nodes.
    // TXT (user report 2026-11-11): connected text REPLACES the target node's
    // own prompt (effectiveNodePrompt), and the editor hides the manual
    // textarea while connected, so a connected source with no usable text must
    // fail closed for EVERY target kind - silently falling back to the hidden
    // saved prompt would send text the UI says is not in effect, and silently
    // omitting a connected input can produce wrong paid output. Same error
    // contract the voice path already used; the voice-only special case is
    // removed (per-source problems surface as validation on run attempt).
    // mediaOnlySource exclusions (explicit media sockets) are preserved: a
    // text/llm node wired ONLY to a media socket is not a text connection.
    for (const up of upstream) {
      const upNode = byId.get(up);
      if (upNode?.data.kind === "text" && !mediaOnlySource(up)) {
        const t = String(upNode.data.prompt ?? upNode.data.parameters?.text ?? "").trim();
        if (!t)
          throw new StudioError(
            400,
            "upstream_output_unavailable",
            "接続元のテキストが空です。接続元ノードにテキストを入力してください。",
          );
        texts.push(t);
      }

      const upRun = latestByNode.get(up);
      const structuredEdges = graph.edges.filter(
        (e) => e.source === up && e.target === node.id && e.targetHandle === "structured_context",
      );
      if (structuredEdges.length) {
        if (node.data.kind !== "llm" || upNode?.data.kind !== "llm" || !upRun)
          throw new StudioError(400, "bad_reference", "構造化された関数リクエストが利用できません。");
        for (const edge of structuredEdges) {
          const named = parseNamedOutputHandle(edge.sourceHandle);
          if (named?.name !== "function_calls" || named.index !== 0)
            throw new StudioError(400, "bad_reference", "関数リクエストの出力ソケットを選び直してください。");
          const selected = await resolveSelectedCapabilityResult(
            { runId: upRun.id, name: named.name, index: named.index },
            { workflowId: workflow.id, userId: user.id },
            { run: async (id) => (id === upRun.id ? upRun : null), current: () => !upRun.outputInvalidated },
          ).catch(mapCapabilityResultInputError);
          texts.push(JSON.stringify(selected.value));
        }
      }

      const directTextEdge = graph.edges.some(
        (e) =>
          e.source === up && e.target === node.id && e.targetHandle !== "structured_context" && !explicitMediaTarget(e),
      );
      if (upNode?.data.kind === "llm" && !mediaOnlySource(up) && (!structuredEdges.length || directTextEdge)) {
        const out = upRun?.output as { text?: unknown } | null;
        const t = upRun?.nodeType === "llm" && typeof out?.text === "string" ? out.text.trim() : "";
        if (!t) {
          throw new StudioError(
            400,
            "upstream_output_unavailable",
            "接続元のテキスト出力がまだありません。先に接続元ノードを実行してください。",
          );
        }

        texts.push(t);
      }

      // Static upload nodes upstream: resolve their referenced asset.
      if (upNode?.data.kind === "upload" && upNode.data.assetId) {
        const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, upNode.data.assetId)).limit(1);
        if (asset && (asset.userId === user.id || (asset.userId === workflow.ownerId && graphUploadRefs.has(asset.id))))
          assets.push(asset);
      }
    }
  }

  // Direct reference on the node itself (upload nodes): caller or workflow owner.
  if (node.data.assetId) {
    if (!/^[0-9a-f-]{36}$/i.test(node.data.assetId))
      throw new StudioError(400, "bad_reference", "参照アセットIDが不正です。");
    const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, node.data.assetId)).limit(1);
    const callerOwned = asset?.userId === user.id;
    const graphReferencedSellerAsset = !!asset && asset.userId === workflow.ownerId && graphUploadRefs.has(asset.id);
    if (!asset || (!callerOwned && !graphReferencedSellerAsset))
      throw new StudioError(400, "bad_reference", "参照アセットが見つかりません。");
    assets.push(asset);
  }

  return { assets, texts };
}

// Provider media constraints from the official Seedance schema
// (docs.kie.ai/market/bytedance/seedance-2-5, fetched 2026-11-04). The docs
// say "MB"; we use the CONSERVATIVE decimal reading (1 MB = 1,000,000 bytes,
// the smaller bound) rather than silently promising a MiB conversion.
// Validated against recorded asset metadata (contentType/sizeBytes NOT NULL).
// Per-TARGET-MODEL rules; never shared across models. Sources:
// - Seedance: docs.kie.ai/market/bytedance/seedance-2-5 (fetched 2026-11-04).
// - Grok: docs.kie.ai/market/grok-imagine/image-to-image - image_urls
//   jpeg/png/webp, max 10MB per image (fetched 2026-11-04).
// - gpt-4o: docs.kie.ai/4o-image-api/generate-4-o-image - files_url
//   jfif/pjpeg/jpeg/pjp/jpg/png/webp, NO documented size limit: format check
//   only, no invented byte bound (fetched 2026-11-04).
const MEDIA_RULES: Record<string, Record<string, { types: string[]; maxBytes: number | null; label: string }>> = {
  "bytedance/seedance-2-5": {
    first_frame: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 30_000_000, label: "フレーム画像" },
    last_frame: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 30_000_000, label: "フレーム画像" },
    reference_images: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 30_000_000, label: "参照画像" },
    reference_videos: {
      types: ["video/mp4", "video/quicktime", "video/x-matroska"],
      maxBytes: 200_000_000,
      label: "参照動画",
    },
    reference_audios: {
      types: ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/aac", "audio/ogg"],
      maxBytes: 15_000_000,
      label: "参照音声",
    },
  },
  "grok-imagine-image-to-image": {
    reference_images: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10_000_000, label: "参照画像" },
  },
  "gpt-4o-image": {
    reference_images: {
      types: ["image/jpeg", "image/pjpeg", "image/jfif", "image/png", "image/webp"],
      maxBytes: null,
      label: "参照画像",
    },
  },
  // Operation models (docs 2026-11-05; see operations.ts). mime/size here;
  // dimension/duration/fps/bitrate constraints run in validateOperationMedia.
  "topaz/image-upscale": {
    source_image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10_000_000, label: "元画像" },
  },
  "topaz/video-upscale": {
    source_video: {
      types: ["video/mp4", "video/quicktime", "video/x-matroska"],
      maxBytes: 50_000_000,
      label: "元動画",
    },
  },
  "volcengine/video-to-video-lip-sync": {
    source_video: {
      types: ["video/mp4", "video/quicktime", "video/x-matroska"],
      maxBytes: 500_000_000,
      label: "元動画",
    },
    speech_audio: {
      types: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/aac", "audio/mp4", "audio/ogg"],
      maxBytes: 10_000_000,
      label: "音声",
    },
  },
  "infinitalk/from-audio": {
    source_image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10_000_000, label: "元画像" },
    speech_audio: {
      types: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/aac", "audio/mp4", "audio/ogg"],
      maxBytes: 10_000_000,
      label: "音声",
    },
  },
  // LLM media roles (one entry per registry chat model, derived generically
  // from chat-models.ts mediaInputs - never a per-model branch). Rule values
  // are APP policy, not provider claims: the exact-endpoint docs state no
  // per-kind format/byte limits, so app bounds apply uniformly.
  //  - images: jpeg/png/webp/gif <=32MiB each (docs.kie.ai/market/
  //    deepseek-v4-1-flash + api-docs.deepseek.com/guides/vision.md for
  //    deepseek; the same app-policy bound now applies to every
  //    image-capable LLM so the socket contract is uniform).
  //  - videos/audios/documents: format check only (maxBytes null = no
  //    invented byte bound); the upload pipeline's own per-kind caps still
  //    apply upstream. document = application/pdf (the documented document
  //    type on the gemini endpoints).
  ...Object.fromEntries(
    CHAT_MODELS.filter((d) => d.mediaInputs.length > 0).map((d) => [
      d.id,
      Object.fromEntries(d.mediaInputs.map((kind) => [LLM_MEDIA_ROLE_BY_KIND[kind], LLM_MEDIA_RULE_BY_KIND[kind]])),
    ]),
  ),
  "wan/2-7-videoedit": {
    source_video: { types: ["video/mp4", "video/quicktime"], maxBytes: 100_000_000, label: "元動画" },
    reference_image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: null, label: "参照画像" },
  },
  // Registry video models (except Seedance, kept explicit above): role media
  // rules derive from the registry def's docs-verified media constraints
  // (types + conservative decimal maxBytes; null = format check only, no
  // invented byte bound). Primary reference_images roles take the same
  // jpeg/png/webp format check the docs state for image inputs.
  ...Object.fromEntries(
    VIDEO_MODELS.filter((d) => d.id !== "bytedance/seedance-2-5").map((d) => [
      d.id,
      Object.fromEntries([
        ...(d.maxRefs > 0 && d.refField
          ? [
              [
                "reference_images",
                { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: null, label: d.refLabel ?? "参照画像" },
              ],
            ]
          : []),
        ...(d.extraRefRoles ?? [])
          .filter((r) => r.media)
          .map((r) => [r.role, { types: [...r.media!.types], maxBytes: r.media!.maxBytes ?? null, label: r.label }]),
      ]),
    ]),
  ),
};

function modelCapabilitiesFor(node: StudioNode): ModelCapabilities | null {
  if (node.data.kind === "llm") return llmCapabilitiesFor(node.data.modelId ?? "");
  const modelId = node.data.modelId ?? "";
  return studioModel(modelId)?.capabilities ?? MODEL_CAPABILITIES[modelId] ?? null;
}

// Role-keyed input resolution (capabilities contract v1) for DIRECT incoming
// edges, shared by every model branch. Rules:
// - A DECLARED targetHandle must name a real role on the target model;
//   a declared-but-unknown role is rejected, never legacy-fallback.
// - A declared sourceHandle must match the ACTUAL resolved asset kind.
// - Wire type is the ACTUAL asset kind, not the source node category.
// - A role marked enabled:false is rejected at run (gated, not submitted).
// - Handleless edges use the deterministic legacy rule; null = previously
//   unsupported input, fails closed with a reconnect message.
// - Text/llm sources only ever bind prompt_context.
// Returns role -> resolved assets. Throws StudioError on any violation.
type BoundReferences = {
  assets: Record<string, AssetRow[]>;
  descriptors: ResolvedReference[];
  capability?: CapabilityContext;
  capabilityAssets?: AssetRow[];
  capabilityResultRuns?: RunRow[];
};

function nodeCapabilityContract(node: StudioNode) {
  try {
    return activeCapabilityContract(modelCapabilitiesFor(node)?.contract, node.data.parameters ?? {});
  } catch (error) {
    throw new StudioError(400, "capability_migration_required", String((error as Error).message));
  }
}

async function guardCapabilityResultAdmission(
  tx: any,
  user: SessionUser,
  workflow: WorkflowRow,
  bound: BoundReferences | null | undefined,
): Promise<void> {
  const expected = bound?.capabilityResultRuns ?? [];
  if (!expected.length) return;
  const rows: RunRow[] = await tx
    .select()
    .from(studioNodeRuns)
    .where(
      inArray(
        studioNodeRuns.id,
        expected.map((r) => r.id),
      ),
    )
    .orderBy(studioNodeRuns.id)
    .for("share");
  for (const prior of expected) {
    const current = rows.find((r) => r.id === prior.id);
    if (
      !current ||
      current.userId !== user.id ||
      current.status !== "succeeded" ||
      current.outputInvalidated ||
      current.kieTaskId !== prior.kieTaskId ||
      current.modelId !== prior.modelId ||
      current.nodeSigHash !== prior.nodeSigHash ||
      JSON.stringify(current.output) !== JSON.stringify(prior.output) ||
      JSON.stringify(current.requestSnapshot) !== JSON.stringify(prior.requestSnapshot)
    )
      throw new StudioError(409, "capability_result_changed", "The selected result changed; choose it again");
  }
}

function capabilityIdentity(bound: BoundReferences) {
  return {
    assets: [...(bound.capabilityAssets ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((a) => ({
        id: a.id,
        runId: a.runId,
        objectKey: a.objectKey,
        sha256: a.contentSha256,
        sizeBytes: a.sizeBytes,
        metadata: assetMediaMetadata(a),
      })),
    results: [...(bound.capabilityResultRuns ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, modelId: r.modelId, taskId: r.kieTaskId, output: r.output })),
  };
}

async function attachCapabilityBindings(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
  bound: BoundReferences,
  sign = false,
): Promise<void> {
  const contract = nodeCapabilityContract(node);
  if (!contract) return;
  const loadedAssets = new Map<string, AssetRow>((bound.capabilityAssets ?? []).map((a) => [a.id, a]));
  const loadedRuns = new Map<string, RunRow>((bound.capabilityResultRuns ?? []).map((r) => [r.id, r]));
  const loadRun = async (id: string) => {
    if (loadedRuns.has(id)) return loadedRuns.get(id)!;
    const [run] = await db
      .select()
      .from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.id, id), eq(studioNodeRuns.userId, user.id)))
      .limit(1);
    if (run) loadedRuns.set(id, run);
    return run ?? null;
  };
  const view = async (a: AssetRow): Promise<CapabilityAsset> => {
    const value: CapabilityAsset = publicCapabilityAsset(a);
    value.url = sign ? await signedGetUrl(a.objectKey, 3600) : `asset://${a.id}`;
    if (a.source === "generated" && a.runId) {
      const run = await loadRun(a.runId);
      if (run && run.id === a.runId && run.status === "succeeded" && run.kieTaskId) {
        const snapshot = run.requestSnapshot as Record<string, unknown> | null;
        const provider =
          typeof snapshot?.provider === "string"
            ? snapshot.provider
            : snapshot?.mode === "kie-task"
              ? "kie"
              : undefined;
        const receipt = readCapabilityReceipt(run.output);
        const selected = receipt?.results.filter((r) => Object.hasOwn(r, "url"))[assetOutputIndex(a)];
        if ((snapshot?.capability as any)?.version === 2 && !selected)
          throw new Error("Selected capability media has no authoritative producer output identity");
        if (provider && typeof snapshot?.model === "string")
          value.lineage = {
            ...(selected
              ? { outputName: selected.name, outputIndex: selected.index }
              : { outputIndex: assetOutputIndex(a) }),
            provider,
            model: run.modelId ?? "",
            providerModel: snapshot.model,
            taskId: run.kieTaskId,
            status: "succeeded",
            createdAt: run.createdAt.toISOString(),
            ageSeconds: Math.max(0, (Date.now() - run.createdAt.getTime()) / 1000),
            ...(snapshot.input && typeof snapshot.input === "object"
              ? { request: snapshot.input as Record<string, unknown> }
              : {}),
          };
      }
    }

    return value;
  };
  let selectorFailure: unknown;
  try {
    const roles: Record<string, any[]> = {};
    for (const [role, rows] of Object.entries(bound.assets)) roles[role] = await Promise.all(rows.map(view));
    const resolveResult = async (ref: { runId: string; name: string; index: number }) => {
      const selected = await resolveSelectedCapabilityResult(
        ref,
        { workflowId: workflow.id, userId: user.id },
        {
          run: loadRun,
          current: (run) => {
            const actual = loadedRuns.get(run.id);
            return (
              !!actual &&
              runCurrentForNode(
                graph,
                graph.nodes.find((n) => n.id === actual.nodeId),
                actual,
              )
            );
          },
        },
      ).catch((error) => {
        try {
          mapCapabilityResultInputError(error);
        } catch (mapped) {
          selectorFailure = mapped;
          throw mapped;
        }
      });
      return {
        value: selected.value,
        result: selected.identity,
        lineage: {
          outputName: selected.identity.name,
          outputIndex: selected.identity.index,
          provider: selected.producer.provider,
          model: selected.producer.model,
          providerModel: selected.producer.providerModel,
          taskId: selected.producer.taskId ?? "",
          status: "succeeded",
          ...(selected.producer.imageSlotCount
            ? { request: { imageSlotCount: selected.producer.imageSlotCount } }
            : {}),
        } as CapabilityLineage,
      };
    };
    for (const edge of graph.edges.filter(
      (e) => e.target === node.id && registeredResultName(contract, e.targetHandle ?? ""),
    )) {
      const role = edge.targetHandle!,
        expected = registeredResultName(contract, role),
        named = parseNamedOutputHandle(edge.sourceHandle),
        source = graph.nodes.find((n) => n.id === edge.source);
      if (
        !source ||
        !named ||
        named.name !== expected ||
        !nodeCapabilityContract(source)?.outputs?.some((o) => o.name === named.name && o.kind === "structured")
      )
        throw new StudioError(400, "unsupported_connection", "Connect a compatible registered result output");
      const selected = (source.data as any).selectedRunId;
      let run: RunRow | null = null;
      if (typeof selected === "string" && selected) run = await loadRun(selected);
      else {
        const rows = await db
          .select()
          .from(studioNodeRuns)
          .where(
            and(
              eq(studioNodeRuns.userId, user.id),
              eq(studioNodeRuns.workflowId, workflow.id),
              eq(studioNodeRuns.nodeId, source.id),
              eq(studioNodeRuns.status, "succeeded"),
            ),
          )
          .orderBy(desc(studioNodeRuns.createdAt), desc(studioNodeRuns.id))
          .limit(1);
        run = rows[0] ?? null;
        if (run) loadedRuns.set(run.id, run);
      }

      if (!run || run.nodeId !== source.id)
        throw new StudioError(400, "selected_run_unavailable", "Connected registration result is unavailable");
      (roles[role] ??= []).push(await resolveResult({ runId: run.id, name: named.name, index: named.index }));
    }

    const refs = inspectStoredCapabilityInputs((node.data.parameters ?? {}).capabilityInputs);
    if (refs.assetIds.length) {
      const rows = await db
        .select()
        .from(studioAssets)
        .where(and(eq(studioAssets.userId, user.id), inArray(studioAssets.id, refs.assetIds)));
      for (const a of rows) loadedAssets.set(a.id, a);
      await guardOwnedAssetReferences(user.id, refs.assetIds, {
        loadAssets: async (ids) => ids.flatMap((id) => (loadedAssets.has(id) ? [loadedAssets.get(id)!] : [])),
        generatedCurrent: (assets) => currentGeneratedReferences(db, user.id, assets, workflow.id, isAdminUser(user)),
      });
    }

    bound.capability = await bindCapabilityContext(
      contract,
      node.data.parameters ?? {},
      roles,
      (node.data.prompt ?? "").trim(),
      {
        asset: async (id) => {
          const row = loadedAssets.get(id);
          if (!row) throw new Error("Selected structured media is unavailable");
          return view(row);
        },
        result: resolveResult,
      },
    );
    if (resolveCapabilityMode(contract, bound.capability).conflict)
      throw new StudioError(
        400,
        "input_mode_conflict",
        "These inputs cannot be used together. Disconnect a conflicting input or change its settings.",
      );
    try {
      assertCapabilitySourceIdentity(contract, bound.capability);
    } catch {
      throw new StudioError(
        400,
        "source_result_identity_mismatch",
        "Connect the declared source output for this operation",
      );
    }

    bound.capabilityAssets = [...loadedAssets.values()];
    bound.capabilityResultRuns = [...loadedRuns.values()];
    if (contract.execution === "constraints")
      validateBoundCapability(contract, bound.capability, bound.capability.prompt ?? "");
  } catch (error) {
    if (error === selectorFailure || error instanceof StudioError) throw error;
    throw new StudioError(400, "invalid_capability_inputs", String((error as Error).message));
  }
}

// Multi-output contract (IMG): a run may produce several assets (numImages>1).
// The output index is encoded in the stored objectKey (.../<n>.<ext>) by
// storeOutputAsset; this is the ONE deterministic ordering every consumer
// (run DTO, role binding, compose snapshots) shares - never unordered
// "last DB row wins".
export function assetOutputIndex(a: { objectKey: string }): number {
  const m = /\/(\d+)\.[a-z0-9]+$/.exec(a.objectKey);
  return m ? Number(m[1]) : 0;
}

export function orderRunAssets(rows: AssetRow[]): AssetRow[] {
  return [...rows].sort((x, y) => assetOutputIndex(x) - assetOutputIndex(y) || x.id.localeCompare(y.id));
}

// The output a node binds downstream: its explicitly selected asset when the
// selection names a row of this run (fail closed on a foreign selection, same
// semantics as the selectedRunId pin - never silently re-bind another output
// behind the user's back), else the canonical row = index 0 STRICTLY (reviewer
// ruling: preserve installed primary semantics - NO silent promotion to a later
// sibling when index 0 is expired; the caller-side expiry guards below fail
// closed instead, and the client shows clearly-unavailable + explicit reselect).
// Stale handling is deliberately NOT added here: the role-binding caller's
// pre-existing !a.stale guard owns that rule, and compose keeps its prior
// behavior. Expiry is guarded at every caller so compose and role binding
// share one expiry rule.
// Only an explicit non-prompt target reclassifies a prompt-capable source.
// Handleless and prompt_context edges keep their existing text semantics.
function explicitMediaTarget(edge: { targetHandle?: string }): boolean {
  return (
    typeof edge.targetHandle === "string" &&
    edge.targetHandle !== "prompt_context" &&
    edge.targetHandle !== "structured_context" &&
    edge.targetHandle.length > 0
  );
}

function assertProducedMediaIdentity(run: RunRow, asset: AssetRow): void {
  const snapshot = run.requestSnapshot as any;
  if (snapshot?.capability?.version !== 2)
    throw new StudioError(
      400,
      "unsupported_connection",
      "Explicit media from a prompt node requires an adopted capability output",
    );
  const receipt = readCapabilityReceipt(run.output),
    result = receipt?.results.filter((r) => Object.hasOwn(r, "url"))[assetOutputIndex(asset)];
  if (
    snapshot.mode !== "kie-task" ||
    snapshot.capability.catalogModel !== run.modelId ||
    !receipt ||
    receipt.producer.runId !== run.id ||
    receipt.producer.model !== run.modelId ||
    receipt.producer.provider !== snapshot.provider ||
    receipt.producer.providerModel !== snapshot.model ||
    receipt.producer.taskId !== run.kieTaskId ||
    !result ||
    result.kind !== asset.kind ||
    !snapshot.capability.outputs?.some((o: any) => o.name === result.name && o.kind === result.kind)
  )
    throw new StudioError(
      400,
      "selected_asset_unavailable",
      "Selected media does not match its retained producer output",
    );
}

function assetRowExpired(a: AssetRow): boolean {
  return a.expiresAt != null && a.expiresAt.getTime() <= Date.now();
}

export function bindableRunAsset(srcNode: StudioNode, run: RunRow, runAssets: AssetRow[]): AssetRow | undefined {
  const sel = (srcNode.data as { selectedAssetId?: unknown }).selectedAssetId;
  if (typeof sel === "string" && sel) {
    const selected = runAssets.find((a) => a.id === sel);
    if (!selected || selected.userId !== run.userId || selected.stale || assetRowExpired(selected))
      throw new StudioError(
        400,
        "selected_asset_unavailable",
        "選択した出力は利用できません。ノードの出力を選び直してください。",
      );
    return selected;
  }

  return runAssets.find((a) => assetOutputIndex(a) === 0);
}

// Named-output edges (result:<name>:<index>): bind the PERSISTED capability
// receipt output with that exact name/index, never the node's preview
// selection. Same fail-closed semantics as an explicit asset/history pin: an
// unresolvable named output rejects with a clear reselect error - no silent
// fallback to selectedAssetId or index 0, no silent omission of a connected
// input. Ownership/stale/expiry guards mirror bindableRunAsset's explicit-
// selection branch; kind is pinned to the persisted receipt result kind.
export function bindableNamedRunAsset(run: RunRow, runAssets: AssetRow[], named: NamedOutputHandle): AssetRow {
  const receipt = readCapabilityReceipt(run.output);
  const urlResults = receipt?.results.filter((r) => Object.hasOwn(r, "url"));
  if (!receipt || !urlResults)
    throw new StudioError(
      400,
      "selected_asset_unavailable",
      "指定された出力は利用できません。接続元ノードを実行し直すか、接続を選び直してください。",
    );
  const pos = namedOutputPosition(urlResults, named.name, named.index);
  if (pos === null)
    throw new StudioError(
      400,
      "selected_asset_unavailable",
      "指定された出力は利用できません。接続元ノードを実行し直すか、接続を選び直してください。",
    );
  const asset = runAssets.find((a) => assetOutputIndex(a) === pos);
  const result = urlResults[pos] as { kind?: unknown };
  if (!asset || asset.userId !== run.userId || asset.stale || assetRowExpired(asset) || asset.kind !== result.kind)
    throw new StudioError(
      400,
      "selected_asset_unavailable",
      "指定された出力は利用できません。接続元ノードを実行し直すか、接続を選び直してください。",
    );
  assertProducedMediaIdentity(run, asset);
  return asset;
}

async function resolveRoleBoundAssets(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<BoundReferences> {
  const modelId = node.data.modelId ?? "";
  const baseCaps = modelCapabilitiesFor(node);
  const contract = nodeCapabilityContract(node);
  const caps: ModelCapabilities | null =
    contract && contract.execution !== "constraints" && baseCaps
      ? {
          ...baseCaps,
          inputs: contract.roles
            .filter((r) => r.kind !== "structured" && r.kind !== "text")
            .map(
              (r) =>
                ({
                  role: r.role,
                  accepts: [r.kind] as WireType[],
                  min: 0,
                  max: null,
                  required: false,
                  mapping: { kind: "field" as const, field: r.role },
                  doc: r.label,
                }) as ModelInputRole,
            ),
        }
      : baseCaps;
  if (!caps) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const directEdges = graph.edges.filter((e) => e.target === node.id);
  const graphUploadRefs = new Set(
    graph.nodes
      .filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string")
      .map((n) => n.data.assetId as string),
  );
  const mediaEdges = directEdges
    .map((e) => ({ edge: e, src: byId.get(e.source) }))
    .filter(
      (x) =>
        x.src &&
        !registeredResultName(contract, x.edge.targetHandle ?? "") &&
        x.edge.targetHandle !== "structured_context" &&
        (!["text", "llm"].includes(x.src!.data.kind) || explicitMediaTarget(x.edge)),
    );
  const textEdges = directEdges
    .map((e) => ({ edge: e, src: byId.get(e.source) }))
    .filter((x) => x.src && ["text", "llm"].includes(x.src!.data.kind) && !explicitMediaTarget(x.edge));
  // Text/llm edges: prompt_context only, whether declared or legacy.
  for (const { edge, src } of textEdges) {
    if (edge.targetHandle === "structured_context") {
      const named = parseNamedOutputHandle(edge.sourceHandle);
      if (node.data.kind !== "llm" || src?.data.kind !== "llm" || named?.name !== "function_calls" || named.index !== 0)
        throw new StudioError(400, "unsupported_connection", "関数リクエストの構造化出力を接続してください。");
      continue;
    }

    if (edge.targetHandle && edge.targetHandle !== "prompt_context")
      throw new StudioError(
        400,
        "unsupported_connection",
        `テキスト出力は '${edge.targetHandle}' ソケットに接続できません。`,
      );
    if (edge.sourceHandle && edge.sourceHandle !== "text")
      throw new StudioError(400, "unsupported_connection", "sourceHandleが実際の出力種別と一致しません。");
  }

  const genIds = mediaEdges.map((x) => x.src!.id);
  const runs = genIds.length
    ? await db
        .select()
        .from(studioNodeRuns)
        .where(
          and(
            eq(studioNodeRuns.userId, user.id),
            eq(studioNodeRuns.workflowId, workflow.id),
            eq(studioNodeRuns.status, "succeeded"),
            inArray(studioNodeRuns.nodeId, genIds),
          ),
        )
        // HIS: "latest succeeded" means most recently CREATED, with an id
        // tiebreak - updatedAt is bumped by later lifecycle writes (sweeps,
        // billing) and ties make the pick nondeterministic, which bound the
        // wrong (older) output after an upstream config edit.
        .orderBy(desc(studioNodeRuns.createdAt), desc(studioNodeRuns.id))
    : [];
  const latestByNode = new Map<string, RunRow>();
  for (const r of runs) if (!latestByNode.has(r.nodeId)) latestByNode.set(r.nodeId, r);
  // HIS: an explicitly pinned history run binds instead of the latest. Fail
  // closed when the pin names a run outside the succeeded caller-scoped set -
  // never silently fall back to latest behind the user's back. The durable
  // outputInvalidated filter below still excludes an invalidated pin.
  const pinnedNodes = new Set<string>();
  for (const { src } of mediaEdges) {
    const sel = (src!.data as { selectedRunId?: unknown }).selectedRunId;
    if (typeof sel !== "string" || !sel) continue;
    pinnedNodes.add(src!.id);
    const pick = runs.find((r) => r.nodeId === src!.id && r.id === sel);
    // Same user-ruled fail-closed as resolveInputs: an invalid explicit pin
    // rejects with a clear reselect error - no silent omission, no latest
    // fallback, no provider request or charge on a wrongly-bound input.
    if (!pick)
      throw new StudioError(
        400,
        "selected_run_unavailable",
        "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。",
      );
    latestByNode.set(src!.id, pick);
  }

  // Same user-ruled semantics as resolveInputs: an edited source node's
  // latest succeeded output remains bindable until superseded; only durable
  // invalidation excludes it.
  for (const [nodeId, run] of latestByNode) if (run.outputInvalidated) latestByNode.delete(nodeId);
  // A durably-invalidated pinned run rejects the same way as in resolveInputs.
  for (const up of pinnedNodes)
    if (!latestByNode.has(up))
      throw new StudioError(
        400,
        "selected_run_unavailable",
        "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。",
      );
  const runIds = [...latestByNode.values()].map((r) => r.id);
  const assetRows = runIds.length
    ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds))
    : [];
  const assetsByRunId = new Map<string | null, AssetRow[]>();
  for (const a of assetRows) {
    const l = assetsByRunId.get(a.runId) ?? [];
    l.push(a);
    assetsByRunId.set(a.runId, l);
  }

  for (const l of assetsByRunId.values())
    l.sort((x, y) => assetOutputIndex(x) - assetOutputIndex(y) || x.id.localeCompare(y.id));

  const pending: {
    edgeId: string;
    sourceId: string;
    handle?: string;
    sourceHandle?: string;
    asset: AssetRow | null;
  }[] = [];
  for (const { edge, src } of mediaEdges) {
    const s = src!;
    let asset: AssetRow | null = null;
    if (s.data.kind === "upload") {
      if (typeof s.data.assetId === "string" && s.data.assetId) {
        const [a] = await db.select().from(studioAssets).where(eq(studioAssets.id, s.data.assetId)).limit(1);
        if (a && !a.stale && (a.userId === user.id || (a.userId === workflow.ownerId && graphUploadRefs.has(a.id))))
          asset = a;
      }
    } else {
      const r = latestByNode.get(s.id);
      const named = parseNamedOutputHandle(edge.sourceHandle);
      // Named-output edge: bind the persisted receipt output for THIS edge,
      // independent of the node's preview selection. The binder fails closed
      // on unresolvable/unusable named outputs (explicit pin semantics).
      const a = r
        ? named
          ? bindableNamedRunAsset(r, assetsByRunId.get(r.id) ?? [], named)
          : bindableRunAsset(s, r, assetsByRunId.get(r.id) ?? [])
        : undefined;
      if (a && !a.stale && !assetRowExpired(a) && a.userId === user.id) {
        if (["text", "llm"].includes(s.data.kind)) assertProducedMediaIdentity(r!, a);
        asset = a;
      }
    }

    pending.push({
      edgeId: edge.id,
      sourceId: edge.source,
      handle: edge.targetHandle,
      sourceHandle: edge.sourceHandle,
      asset,
    });
  }

  // Legacy Seedance image mode key: the pre-contract adapter chose
  // first_frame vs reference_image_urls by the RESOLVED image count
  // (imageUrls.length), not edge count.
  const legacyImageAssetCount = pending.filter((p) => !p.handle && p.asset?.kind === "image").length;
  const roleAssets: Record<string, AssetRow[]> = {};
  const descriptors: ResolvedReference[] = [];
  for (const p of pending) {
    // Declared-handle validation comes FIRST (lead v4): an explicit binding
    // to an unknown or gated role is invalid intent even while its source has
    // no resolved asset yet - never silently ignored into a text-only task.
    let roleDef = p.handle !== undefined ? caps.inputs.find((r) => r.role === p.handle) : undefined;
    if (p.handle !== undefined) {
      if (!roleDef)
        throw new StudioError(400, "unsupported_connection", `このモデルに入力ソケット '${p.handle}' はありません。`);
      if (roleDef.enabled === false)
        throw new StudioError(
          400,
          "capability_unavailable",
          roleDef.disabledReason ?? "この入力は現在利用できません。",
        );
    }

    if (!p.asset) {
      // EXPLICIT intent cannot be silently omitted (lead v5): a declared
      // media binding whose source has no usable asset fails closed - e.g.
      // first_frame+last_frame both unresolved must NOT degrade to a
      // text-only submit, and resolved-first+unresolved-last must NOT
      // degrade to first-only. Legacy handleless edges keep the pre-contract
      // "contributes nothing" behavior.
      if (p.handle !== undefined)
        throw new StudioError(
          400,
          "upstream_output_unavailable",
          "接続元の出力がまだありません。先に接続元ノードを実行してください。",
        );
      continue;
    }

    const wire = p.asset.kind; // ACTUAL asset kind, never the node category
    if (!["image", "video", "audio", "document", "midi"].includes(wire)) continue; // text/file assets are not media inputs
    // Named-output handles carry no wire kind to string-compare: the named
    // binder already pinned the resolved asset kind to the persisted receipt
    // result kind, and role admission below uses that ACTUAL asset kind.
    if (p.sourceHandle && p.sourceHandle !== wire && !parseNamedOutputHandle(p.sourceHandle))
      throw new StudioError(400, "unsupported_connection", "sourceHandleが実際のアセット種別と一致しません。");
    let role: string | null;
    if (roleDef) {
      role = roleDef.role;
    } else {
      role = legacyRoleFor(modelId, wire as WireType, legacyImageAssetCount);
      if (!role)
        throw new StudioError(
          400,
          "unsupported_connection",
          "この接続は以前のバージョンでは送信されていなかった入力です。明示的なソケットで接続し直してください。",
        );
      roleDef = caps.inputs.find((r) => r.role === role)!;
      if (!roleDef) throw new StudioError(400, "unsupported_connection", "Reconnect this input to a supported role");
      if (roleDef.enabled === false)
        throw new StudioError(
          400,
          "capability_unavailable",
          roleDef.disabledReason ?? "この入力は現在利用できません。",
        );
    }

    if (!roleDef.accepts.includes(wire as WireType))
      throw new StudioError(400, "unsupported_connection", `${role} は ${wire} 入力を受け付けません。`);
    if (!p.asset) throw new StudioError(400, "bad_reference", "Selected media is unavailable");
    const declaredRole = contract?.roles.find((r) => r.role === role);
    if (
      contract?.execution !== "constraints" &&
      declaredRole?.conversionPolicy === "automatic-safe" &&
      declaredRole.acceptedFormats &&
      !declaredRole.acceptedFormats.includes(p.asset.contentType)
    ) {
      const original = p.asset;
      const derivative = await normalizedDerivativeFor(original, [...declaredRole.acceptedFormats]);
      p.asset = derivative ?? original;
    }

    const rule = contract && contract.execution !== "constraints" ? undefined : MEDIA_RULES[modelId]?.[role];
    if (rule && !rule.types.includes(p.asset.contentType) && NORMALIZATION_TARGETS[p.asset.contentType]) {
      // Behind-the-scenes normalization: bind the probe-verified derivative
      // created at upload when the original container is not model-consumable.
      // The derivative row carries its own verified metadata, so every check
      // below (mime/size/duration/fps/geometry) applies to the bytes the model
      // actually receives. Originals are never modified or substituted in the
      // library; this swap is dispatch-only.
      const normalized = await normalizedDerivativeFor(p.asset, rule.types);
      if (normalized) p.asset = normalized;
    }

    const rows = (roleAssets[role] ??= []);
    descriptors.push({ edgeId: p.edgeId, sourceId: p.sourceId, role, assetId: p.asset.id, index: rows.length });
    rows.push(p.asset);
  }

  // Reference timing and geometry bind to immutable stored bytes, not self-reported JSON.

  // Role caps enforced here too (the pure builders re-check for Seedance).

  const bound: BoundReferences = { assets: roleAssets, descriptors };
  await attachCapabilityBindings(user, workflow, node, graph, bound);
  return bound;
}

// One effective-text contract for pre-run quote, admission and payload.
// Preserve persisted incoming-edge order and the existing two-newline separators.
// TXT: one shared predicate for "connected text is in effect": any non-blank entry.
export function connectedTextReplaces(texts: string[]): boolean {
  return texts.some((t) => t.trim().length > 0);
}

export function effectiveNodePrompt(node: StudioNode, texts: string[]): string {
  const ownPrompt = (node.data.prompt ?? "").trim();
  // TXT (user report 2026-11-11): connected text inputs REPLACE the node's own
  // saved prompt while connected - the editor already hides the manual textarea
  // and shows "prompt is input from connected nodes" in this state, so appending
  // the saved prompt contradicted the shown contract. The saved prompt is never
  // modified or deleted here; disconnecting the edge makes it effective again.
  // Multiple upstream texts still combine with each other in persisted edge
  // order (intentional multi-source context, unchanged). Entries are trimmed so
  // a blank entry can never form a whitespace-only "context" that would defeat
  // the empty-prompt guards (final-trim contract preserved).
  const context = texts
    .map((t) => t.trim())
    .filter(Boolean)
    .join("\n\n");
  const prompt = (context ? context : ownPrompt).trim();
  // Full explicit replacement contracts own prompt requirements. A node's
  // presentation kind does not imply TTS (e.g. a structured registration).
  // Resolve activation rather than trusting the caller's version flag; native
  // and constraint-only contracts keep the original TTS limits.
  const contract = node.data.kind === "voice" ? nodeCapabilityContract(node) : undefined;

  return prompt;
}

// TXT: one shared quote/estimate prompt contract for every kind: the SAME
// effective prompt the run will send (connected text replaces the saved
// prompt). The estimate and the binding hash must never be computed from the
// saved prompt while a connection is in effect.
export async function quoteEffectivePrompt(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<string> {
  const inputs = await resolveInputs(user, workflow, node, graph);
  return effectiveNodePrompt(node, inputs.texts);
}

// TXT: the ONE prompt value the quote/run binding hash uses for every kind:
// mention-compiled when own @mentions are in effect, otherwise the shared
// effective prompt. Quote and authorize compute it identically.
export function bindingPromptFor(
  node: StudioNode,
  texts: string[],
  mentionIdentity?: { compiledPrompt: string },
): string {
  return mentionIdentity?.compiledPrompt ?? effectiveNodePrompt(node, texts);
}

function compiledPromptFor(node: StudioNode, texts: string[], descriptors: readonly ResolvedReference[]): string {
  try {
    // TXT: when connected text replaces the own prompt, compiling @mentions out
    // of the unused saved prompt could fail a run on text that is not sent.
    // Skip compilation then; effectiveNodePrompt applies the same replacement.
    if (connectedTextReplaces(texts)) return effectiveNodePrompt(node, texts);
    const own = compileOwnPrompt(
      node.data.prompt ?? "",
      node.data.promptReferences,
      node.data.modelId ?? "",
      descriptors,
    );
    return effectiveNodePrompt({ ...node, data: { ...node.data, prompt: own } }, texts);
  } catch (error) {
    if (error instanceof MentionContractError)
      throw new StudioError(400, error.code, "参照プロンプトを確認してください。モデルと接続を選び直してください。");
    throw error;
  }
}

export async function resolveMentionQuote(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<{ compiledPrompt: string; descriptors: ResolvedReference[] } | undefined> {
  if (!hasPromptReferences(node.data.promptReferences)) return undefined;
  const bound = await resolveRoleBoundAssets(user, workflow, node, graph),
    inputs = await resolveInputs(user, workflow, node, graph);
  const compiledPrompt = compiledPromptFor(node, inputs.texts, bound.descriptors);
  await db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, user.id);
    await guardAdmissionAssets(
      tx,
      user.id,
      workflow.id,
      [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
      isAdminUser(user),
    );
    await assertRunWorkflowVersion(tx, workflow, user);
  });
  // Quote validation is pure after DB resolution: no URL signing or fetch.
  // The same registry validator checks the final expanded prompt/count/options.
  const parameters = node.data.parameters ?? {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const req = {
    model: node.data.modelId ?? "",
    prompt: compiledPrompt,
    referenceCount: bound.assets.reference_images?.length ?? 0,
    aspectRatio: str(parameters.aspectRatio),
    resolution: str(parameters.resolution),
    outputFormat: str(parameters.outputFormat),
  };
  const contract = nodeCapabilityContract(node);
  if (contract && contract.execution !== "constraints")
    validateBoundCapability(contract, bound.capability, compiledPrompt);
  return { compiledPrompt, descriptors: bound.descriptors };
}

// VID: one DB-derived contract shared by quote and execution for EVERY
// registry video model (replaces the Seedance-only pair). Never accepts
// caller durations: referenceVideoSeconds is summed from verified asset
// metadata across the def's video-wire roles, bounded by
// def.maxReferenceVideoSeconds when the docs state one. The identity binds
// every resolved reference asset into the quote-binding hash.
export function videoQuoteContext(workflow: WorkflowRow, node: StudioNode, bound: BoundReferences, texts: string[]) {
  const capability = nodeCapabilityContract(node);
  if (capability && capability.execution !== "constraints") {
    const roles = Object.values(bound.capability?.roles ?? {}).flat();
    const media = roles.filter(
      (v): v is CapabilityAsset => !!v && typeof v === "object" && typeof (v as CapabilityAsset).assetId === "string",
    );
    const seconds = (kind: string) =>
      media
        .filter((a) => a.kind === kind)
        .reduce(
          (sum, a) => sum + (typeof a.metadata?.durationSeconds === "number" ? a.metadata.durationSeconds : 0),
          0,
        );
    return {
      referenceVideoSeconds: seconds("video"),
      referenceAudioSeconds: seconds("audio"),
      estimateContext: {
        referenceVideoSeconds: seconds("video"),
        referenceAudioSeconds: seconds("audio"),
        referenceImageCount: media.filter((a) => a.kind === "image").length,
      },
      identity: {
        outputEpoch: workflow.outputEpoch,
        compiledPrompt: compiledPromptFor(node, texts, bound.descriptors),
        roles: [],
        descriptors: bound.descriptors,
        capabilityIdentity: capabilityIdentity(bound),
      },
    };
  }

  const def = videoModelDef(node.data.modelId ?? "");
  if (!def) throw new StudioError(400, "invalid_model", "未対応の動画モデルです。");
  const roleAssets = Object.entries(bound.assets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, rows]) => ({
      role,
      assets: rows.map((a) => ({
        id: a.id,
        runId: a.runId,
        workflowId: a.workflowId,
        objectKey: a.objectKey,
        sha256: a.contentSha256,
        sizeBytes: a.sizeBytes,
        metadata: assetMediaMetadata(a),
      })),
    }));
  const videoRoles = new Set((def.extraRefRoles ?? []).filter((r) => r.wire === "video").map((r) => r.role));
  let referenceVideoSeconds = 0;
  for (const [role, rows] of Object.entries(bound.assets)) {
    if (!videoRoles.has(role)) continue;
    for (const a of rows) {
      const m = assetMediaMetadata(a);
      if (!m || m.status !== "verified" || m.kind !== "video" || typeof m.durationSeconds !== "number")
        throw new StudioError(400, "unsupported_media", "参照動画の時間を確認できません。");
      referenceVideoSeconds += m.durationSeconds;
    }
  }

  if (!Number.isFinite(referenceVideoSeconds) || referenceVideoSeconds < 0)
    throw new StudioError(400, "unsupported_media", "参照動画の時間を確認できません。");
  // Audio-driven models (avatars/speech): sum verified bound-audio seconds and
  // enforce the documented per-item duration range; the billing estimator uses
  // this total and fails closed without it.
  let referenceAudioSeconds: number | undefined;
  const audioRoles = (def.extraRefRoles ?? []).filter((r) => r.wire === "audio");
  if (audioRoles.length) {
    referenceAudioSeconds = 0;
    const audioRoleNames = new Set(audioRoles.map((r) => r.role));
    for (const [role, rows] of Object.entries(bound.assets)) {
      if (!audioRoleNames.has(role)) continue;
      for (const a of rows) {
        const m = assetMediaMetadata(a);
        if (!m || m.status !== "verified" || m.kind !== "audio" || typeof m.durationSeconds !== "number")
          throw new StudioError(400, "unsupported_media", "参照音声の時間を確認できません。");
        const range = def.audioDurationRange;

        referenceAudioSeconds += m.durationSeconds;
      }
    }
  }

  const compiledPrompt = compiledPromptFor(node, texts, bound.descriptors);
  const referenceImageCount =
    (bound.assets.reference_images?.length ?? 0) +
    (def.extraRefRoles ?? [])
      .filter((r) => r.wire === "image")
      .reduce((n, r) => n + (bound.assets[r.role]?.length ?? 0), 0);
  return {
    referenceVideoSeconds,
    referenceAudioSeconds,
    estimateContext: { referenceVideoSeconds, referenceAudioSeconds, referenceImageCount },
    identity: {
      outputEpoch: workflow.outputEpoch,
      compiledPrompt,
      roles: roleAssets,
      descriptors: bound.descriptors,
      capabilityIdentity: capabilityIdentity(bound),
    },
  };
}

// VID: the ONE VideoRequest builder shared by quote and run (mirrors
// imageRequestFromParameters). Every registry-supported parameter is
// forwarded generically; unknown top-level keys are rejected (never silently
// ignored), and the registry's validateVideoRequest owns per-model support +
// strict advanced-key checks. Quote and run can never disagree about what
// was requested.
const VIDEO_PARAMETER_KEYS = new Set([
  "aspectRatio",
  "resolution",
  "duration",
  "generateAudio",
  "outputFormat",
  "advanced",
]);

function videoRequestFromParameters(
  model: string,
  prompt: string,
  roleCounts: Record<string, number>,
  parameters: Record<string, unknown>,
): VideoRequest {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const adv = parameters.advanced;
  if (adv !== undefined && (typeof adv !== "object" || adv === null || Array.isArray(adv)))
    throw new StudioError(400, "invalid_parameters", "advanced はキーと値のオブジェクトで指定してください");
  return {
    model,
    prompt,
    roleCounts,
    aspectRatio: str(parameters.aspectRatio),
    resolution: str(parameters.resolution),
    duration: parameters.duration !== undefined ? Number(parameters.duration) : undefined,
    generateAudio: typeof parameters.generateAudio === "boolean" ? parameters.generateAudio : undefined,
    outputFormat: str(parameters.outputFormat),
    advanced: adv as Record<string, string | number | boolean> | undefined,
  };
}

// VID: quote-time validation for registry video nodes, mirroring
// validateImageQuoteInput. Media facts come from verified asset metadata,
// never caller-supplied values; license/admission/version guards run inside
// one transaction. Pure validation uses the same registry validator as the
// run path with asset:// bindings standing in for signed URLs.
export async function validateVideoQuoteInput(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
) {
  const bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  const compiledPrompt = compiledPromptFor(node, inputs.texts, bound.descriptors);
  const roleCounts = Object.fromEntries(Object.entries(bound.assets).map(([role, rows]) => [role, rows.length]));
  const req =
    nodeCapabilityContract(node)?.execution !== "constraints" && nodeCapabilityContract(node)
      ? undefined
      : videoRequestFromParameters(node.data.modelId ?? "", compiledPrompt, roleCounts, node.data.parameters ?? {});
  const contract = nodeCapabilityContract(node);
  if (contract && contract.execution !== "constraints")
    validateBoundCapability(contract, bound.capability, compiledPrompt);
  await db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, user.id);
    await guardAdmissionAssets(
      tx,
      user.id,
      workflow.id,
      [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
      isAdminUser(user),
    );
    await assertRunWorkflowVersion(tx, workflow, user);
  });
  return videoQuoteContext(workflow, node, bound, inputs.texts);
}

// IMG: one DB-derived quote contract for image models, mirroring
// videoQuoteContext. The identity binds every resolved reference asset
// (role, id, run, objectKey, sha, size, verified metadata) plus outputEpoch
// into the quote-binding hash: swapping, adding or expiring a reference after
// quote 409s quote_mismatch instead of billing against different inputs.
// referenceImageCount feeds input-count-dependent pricing (refCredits).
export function imageQuoteContext(workflow: WorkflowRow, node: StudioNode, bound: BoundReferences, texts: string[]) {
  const roleAssets = Object.entries(bound.assets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, rows]) => ({
      role,
      assets: rows.map((a) => ({
        id: a.id,
        runId: a.runId,
        workflowId: a.workflowId,
        objectKey: a.objectKey,
        sha256: a.contentSha256,
        sizeBytes: a.sizeBytes,
        metadata: assetMediaMetadata(a),
      })),
    }));
  // TXT: bind the compiled prompt (upstream texts included) exactly like the
  // video identity - an upstream text change after quote must 409 quote_mismatch.
  const compiledPrompt = compiledPromptFor(node, texts, bound.descriptors);
  const referenceImageCount = bound.assets.reference_images?.length ?? 0;
  return {
    referenceImageCount,
    estimateContext: { referenceImageCount },
    identity: {
      outputEpoch: workflow.outputEpoch,
      compiledPrompt,
      roles: roleAssets,
      descriptors: bound.descriptors,
      capabilityIdentity: capabilityIdentity(bound),
    },
  };
}

// IMG: the ONE ImageRequest builder shared by quote and run (v4 mock defect: the
// two call sites hand-built partial requests - quality/numImages/advanced were
// silently dropped, so a quote for n=2 ran with provider default n=1). Every
// registry-supported parameter is forwarded generically here; unknown top-level
// keys are rejected (never silently ignored), and the registry's
// validateImageRequest owns per-model support + strict advanced-key checks.
// Quote and run can never disagree about what was requested.
const IMAGE_PARAMETER_KEYS = new Set(["aspectRatio", "resolution", "outputFormat", "quality", "numImages", "advanced"]);

function imageRequestFromParameters(
  model: string,
  prompt: string,
  referenceCount: number,
  roleCounts: Record<string, number>,
  parameters: Record<string, unknown>,
): ImageRequest {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const adv = parameters.advanced;
  if (adv !== undefined && (typeof adv !== "object" || adv === null || Array.isArray(adv)))
    throw new StudioError(400, "invalid_parameters", "advanced はキーと値のオブジェクトで指定してください");
  return {
    model,
    prompt,
    referenceCount,
    roleCounts,
    aspectRatio: str(parameters.aspectRatio),
    resolution: str(parameters.resolution),
    outputFormat: str(parameters.outputFormat),
    quality: str(parameters.quality),
    numImages: parameters.numImages !== undefined ? Number(parameters.numImages) : undefined,
    advanced: adv as Record<string, string | number | boolean> | undefined,
  };
}

// IMG: quote-time validation for image nodes, mirroring validateVideoQuoteInput.
// Unlike resolveMentionQuote (which early-returns without prompt mentions) this
// ALWAYS resolves bound references for image nodes: pure port-bound refs must be
// validated and bound into the quote hash too. Media facts come from verified
// asset metadata, never caller-supplied values.
export async function validateImageQuoteInput(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
) {
  const bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  const compiledPrompt = compiledPromptFor(node, inputs.texts, bound.descriptors);
  const referenceImageCount = bound.assets.reference_images?.length ?? 0;
  const roleCounts = Object.fromEntries(Object.entries(bound.assets).map(([role, rows]) => [role, rows.length]));
  const contract = nodeCapabilityContract(node);
  if (contract && contract.execution !== "constraints")
    validateBoundCapability(contract, bound.capability, compiledPrompt);
  await db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, user.id);
    await guardAdmissionAssets(
      tx,
      user.id,
      workflow.id,
      [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
      isAdminUser(user),
    );
    await assertRunWorkflowVersion(tx, workflow, user);
  });
  return imageQuoteContext(workflow, node, bound, inputs.texts);
}

// Verified-metadata view of role-bound assets for the operation models
// (operations.ts). Shared by the role-resolution hook, quote and run paths.
function operationMediaInfo(a: AssetRow): OperationMediaInfo {
  const m = assetMediaMetadata(a);
  const verified = m?.status === "verified";
  return {
    kind: a.kind,
    mimeType: a.contentType,
    sizeBytes: a.sizeBytes,
    durationSeconds: verified ? m.durationSeconds : null,
    width: verified ? m.width : null,
    height: verified ? m.height : null,
    fps: verified ? m.fps : null,
    verified,
  };
}

function operationMediaByRole(assets: Record<string, AssetRow[]>): Record<string, OperationMediaInfo[]> {
  return Object.fromEntries(Object.entries(assets).map(([role, rows]) => [role, rows.map(operationMediaInfo)]));
}

// One DB-derived quote contract for the operation models, mirroring
// videoQuoteContext: media facts come from verified asset metadata, never
// from caller-supplied values; identity feeds the quote-binding hash.
export function operationQuoteContext(
  workflow: WorkflowRow,
  node: StudioNode,
  bound: BoundReferences,
  texts: string[],
) {
  const contract = nodeCapabilityContract(node);
  if (contract && contract.execution !== "constraints")
    return {
      identity: {
        outputEpoch: workflow.outputEpoch,
        compiledPrompt: compiledPromptFor(node, texts, bound.descriptors),
        capabilityIdentity: capabilityIdentity(bound),
      },
    };
  const byRole = operationMediaByRole(bound.assets);
  const operationMedia = Object.fromEntries(
    Object.entries(byRole).map(([role, infos]) => {
      const i = infos[0]; // every operation role is max:1 (capabilities contract)
      return [role, i ? { durationSeconds: i.durationSeconds, width: i.width, height: i.height } : undefined];
    }),
  );
  const roleAssets = Object.entries(bound.assets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, rows]) => ({
      role,
      assets: rows.map((a) => ({
        id: a.id,
        runId: a.runId,
        workflowId: a.workflowId,
        objectKey: a.objectKey,
        sha256: a.contentSha256,
        sizeBytes: a.sizeBytes,
        metadata: assetMediaMetadata(a),
      })),
    }));
  const compiledPrompt = compiledPromptFor(node, texts, bound.descriptors);
  return {
    operationMedia,
    identity: { outputEpoch: workflow.outputEpoch, compiledPrompt, roles: roleAssets, descriptors: bound.descriptors },
  };
}

// Quote-time admission for the operation models: same pure validators as the
// run path (asset:// bindings stand in for signed URLs), plus the shared
// license/admission/version guards inside one transaction.
export async function validateOperationQuoteInput(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
) {
  const bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  const prompt = compiledPromptFor(node, inputs.texts, bound.descriptors);
  const roleUrls = Object.fromEntries(
    Object.entries(bound.assets).map(([role, rows]) => [role, rows.map((a) => `asset://${a.id}`)]),
  );
  const contract = nodeCapabilityContract(node);
  if (contract && contract.execution !== "constraints") validateBoundCapability(contract, bound.capability, prompt);
  else buildOperationInput(node.data.modelId ?? "", roleUrls, node.data.parameters ?? {}, prompt);
  await db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, user.id);
    await guardAdmissionAssets(
      tx,
      user.id,
      workflow.id,
      [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
      isAdminUser(user),
    );
    await assertRunWorkflowVersion(tx, workflow, user);
  });
  return operationQuoteContext(workflow, node, bound, inputs.texts);
}

export async function resolveVoiceQuotePrompt(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<string> {
  await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  return effectiveNodePrompt(node, inputs.texts);
}

// Current custom-mode schema: https://docs.kie.ai/suno-api/generate-music
// Keep existing title/prompt mapping and vocal guards; only validate the wired mode.
export function buildSunoCustomInput(node: StudioNode, prompt: string): Record<string, unknown> {
  const parameters = node.data.parameters ?? {};
  const ownPrompt = (node.data.prompt ?? "").trim();
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const sunoModel = str(parameters.sunoModel) ?? "V6";
  const title = (str(parameters.title) ?? ownPrompt.slice(0, 80) ?? "").trim();
  const instrumental = typeof parameters.instrumental === "boolean" ? parameters.instrumental : true;
  const style = str(parameters.style);
  const lyrics = str(parameters.lyrics);
  const negative = str(parameters.negativeTags);
  // V6 prompt-fallback ceiling is not explicit in the docs. Apply the
  // documented lyrics ceiling conservatively to text we send as sung lyrics.
  const input: Record<string, unknown> = {
    custom_mode: true,
    instrumental,
    model: sunoModel,
    title,
    ...(style ? { style } : {}),
    ...(lyrics ? { lyrics } : instrumental || !prompt ? {} : { prompt }),
  };
  const duration = num(parameters.duration);
  if (duration !== undefined) {
    input.duration = duration;
  }

  if (negative) input.negative_tags = negative;
  return input;
}

export async function validateSunoQuoteInput(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<void> {
  await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  buildSunoCustomInput(node, effectiveNodePrompt(node, inputs.texts));
}

// Pure admission validation of already-resolved inputs. No signing, fetch or writes.
// Keep provider construction checks as an independent fresh dispatch guard.
export function validateResolvedAdmission(node: StudioNode, bound: BoundReferences, texts: string[]): void {
  const modelId = node.data.modelId ?? "";
  const model = studioModel(modelId);
  if (!model || model.kind !== node.data.kind)
    throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  if (!model.executable)
    throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
  const prompt = compiledPromptFor(node, texts, bound.descriptors);
  const parameters = node.data.parameters ?? {};
  const contract = nodeCapabilityContract(node);
  if (contract && contract.execution !== "constraints") {
    validateBoundCapability(contract, bound.capability, prompt);
    return;
  }
}

type ProviderTask =
  | { mode: "kie-task"; model: string; input: Record<string, unknown> }
  | {
      mode: "kie-chat";
      modelId: string;
      prompt: string;
      media?: { kind: LlmMediaInputKind; asset: string }[];
      settings?: LlmRunSettings;
    };

async function buildProviderTask(
  node: StudioNode,
  assets: AssetRow[],
  texts: string[],
  ctx?: { user: SessionUser; workflow: WorkflowRow; graph: StudioGraph; bound?: BoundReferences },
): Promise<ProviderTask> {
  const kind = node.data.kind;
  const modelId = node.data.modelId ?? "";
  const model = studioModel(modelId);
  if (!model || model.kind !== kind) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  if (!model.executable)
    throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
  const ownPrompt = (node.data.prompt ?? "").trim();
  const resolved =
    ctx?.bound ?? (ctx ? await resolveRoleBoundAssets(ctx.user, ctx.workflow, node, ctx.graph) : undefined);
  // TXT: the mention descriptor/asset alignment contract guards the own
  // prompt's @mentions; when connected text replaces that prompt it must not
  // fail the run on unused bindings (media admission itself is unaffected).
  if (resolved && hasPromptReferences(node.data.promptReferences) && !connectedTextReplaces(texts)) {
    for (const [role, rows] of Object.entries(resolved.assets)) {
      const descriptors = resolved.descriptors.filter((d) => d.role === role);
      if (descriptors.length !== rows.length || descriptors.some((d, i) => d.index !== i || d.assetId !== rows[i].id))
        throw new StudioError(400, "reference_changed", "参照の順序が更新されました。");
    }
  }

  const prompt = compiledPromptFor(node, texts, resolved?.descriptors ?? []);
  const parameters = node.data.parameters ?? {};
  const capabilityContract = nodeCapabilityContract(node);
  if (capabilityContract && capabilityContract.execution !== "constraints") {
    if (!ctx || !resolved) throw new StudioError(500, "internal", "Capability context is required");
    await attachCapabilityBindings(ctx.user, ctx.workflow, node, ctx.graph, resolved, true);
    validateBoundCapability(capabilityContract, resolved.capability, prompt);
    return { mode: "kie-task", ...buildCapabilityRequest(capabilityContract, resolved.capability!) };
  }

  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  if (isOperationModel(modelId)) {
    // Operation models (upscale / lip sync / talking photo / video edit):
    // media admission re-checked against FRESH DB metadata, then the same pure
    // builder as the quote path assembles the provider input with signed URLs.
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    const bound = resolved!;

    const operationUrls: Record<string, string[]> = {};
    for (const [role, rows] of Object.entries(bound.assets))
      operationUrls[role] = await Promise.all(rows.map((a) => signedGetUrl(a.objectKey, 3600)));
    return { mode: "kie-task", model: modelId, input: buildOperationInput(modelId, operationUrls, parameters, prompt) };
  }

  if (kind === "image") {
    // Role-bound references only (contract v1): explicit handles honored,
    // legacy image edges resolve to reference_images (unchanged set).
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    const bound = resolved!;
    // Every bound role is signed and passed through (reference_images stays the
    // primary refField role; mask / source_image ride extraRefRoles). The
    // registry validates counts and requiredness for all of them.
    const roleUrls: Record<string, string[]> = {};
    for (const [role, rows] of Object.entries(bound.assets))
      roleUrls[role] = await Promise.all(rows.map((a) => signedGetUrl(a.objectKey, 3600)));
    const refUrls = roleUrls["reference_images"] ?? [];
    const roleCounts = Object.fromEntries(Object.entries(roleUrls).map(([r, u]) => [r, u.length]));
    const req = imageRequestFromParameters(modelId, prompt, refUrls.length, roleCounts, parameters);
    return { mode: "kie-task", ...buildImageTask(req, refUrls, roleUrls) };
  }

  if (kind === "video" && videoModelDef(modelId)) {
    // Registry video models: role-keyed contract path (capabilities v1). All
    // mode, count, requiredness and media constraints are validated BEFORE
    // the provider call by the same pure registry validator the quote path
    // uses; role URLs are signed fresh here.
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    const bound = resolved!;
    const roleUrls: Record<string, string[]> = {};
    for (const [role, rows] of Object.entries(bound.assets))
      roleUrls[role] = await Promise.all(rows.map((a) => signedGetUrl(a.objectKey, 3600)));
    const roleCounts = Object.fromEntries(Object.entries(roleUrls).map(([r, u]) => [r, u.length]));
    const req = videoRequestFromParameters(modelId, prompt, roleCounts, parameters);
    return { mode: "kie-task", ...buildVideoTask(req, roleUrls) };
  }

  if (kind === "video") {
    // Video kind but not a registry model and not an operation model: fail
    // closed (no silent fallback to another model).
    throw new StudioError(400, "invalid_model", "この動画モデルは現在選択できません。モデルを選び直してください。");
  }

  if (["voice", "sfx", "bgm"].includes(kind) || model.execution === "kie-chat") {
    // Single execution contract: these models accept prompt_context only;
    // any media edge (declared or legacy) fails closed here.
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    if (!ctx.bound) await resolveRoleBoundAssets(ctx.user, ctx.workflow, node, ctx.graph);
  }

  if (kind === "voice") {
    const voice = str(parameters.voice);
    return { mode: "kie-task", model: modelId, input: { text: prompt, voice } };
  }

  if (kind === "sfx") return { mode: "kie-task", model: modelId, input: buildSfxInput(parameters, prompt) };
  if (kind === "bgm") {
    // Suno via KIE current canonical doc (docs.kie.ai/suno-api/generate-music, read 2026-11-04):
    // unified jobs/createTask, model "ai-music-api/generate", custom_mode always required.
    const input = buildSunoCustomInput(node, prompt);
    return { mode: "kie-task", model: modelId, input };
  }

  if (kind === "llm") {
    const chatDef = chatModel(modelId);
    if (!chatDef) throw new StudioError(400, "invalid_model", "未対応のLLMモデルです。");
    // Typed media bindings (one capabilities role per verified media kind)
    // ride the run snapshot as ordered {kind, asset://id} refs; the queued
    // dispatcher signs FRESH URLs so a replay never depends on an expired
    // signature. Generic over kinds: the registry's mediaInputs is the only
    // support check, and role order (images, videos, audios, documents)
    // fixes the provider message part order.
    const mediaRefs: { kind: LlmMediaInputKind; asset: string }[] = [];
    for (const kind of ["image", "video", "audio", "document"] as const) {
      const rows = resolved?.assets[LLM_MEDIA_ROLE_BY_KIND[kind]] ?? [];
      for (const a of rows) mediaRefs.push({ kind, asset: `asset://${a.id}` });
    }

    // Registry-validated settings (reasoning effort / thinking); unknown keys
    // are rejected, same fail-closed contract as the image/video registries.
    let settings: LlmRunSettings;
    try {
      settings = validateLlmParameters(modelId, node.data.parameters ?? {});
    } catch (e) {
      throw new StudioError(400, "invalid_parameters", String((e as Error)?.message ?? e));
    }

    return {
      mode: "kie-chat",
      modelId,
      prompt,
      ...(mediaRefs.length ? { media: mediaRefs } : {}),
      ...(settings.effort !== undefined || settings.thinking !== undefined || settings.wire !== undefined
        ? { settings }
        : {}),
    };
  }

  throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
}

// Provider request with any signed URLs redacted, stored on the run row for
// debugging and as the replay payload for queued LLM runs.
function redactedSnapshot(task: ProviderTask): Record<string, unknown> {
  const redact = (v: unknown): unknown => {
    if (typeof v === "string" && v.startsWith("https://")) return "<url>";
    if (Array.isArray(v)) return v.map(redact);
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([key, value]) => [key, redact(value)]));
    return v;
  };
  // kie-chat media refs are asset:// URIs (no signed URLs), so they persist
  // verbatim and the dispatcher re-signs at execution - the durable replay
  // record carries the exact ordered media binding the user ran with.
  if (task.mode === "kie-chat")
    return {
      ...(nativeFunctionDescriptor(task.modelId, task.settings)
        ? { nativeFunctionTransport: nativeFunctionDescriptor(task.modelId, task.settings) }
        : {}),
      mode: task.mode,
      modelId: task.modelId,
      prompt: task.prompt,
      ...(task.media?.length ? { media: task.media } : {}),
      ...(task.settings ? { settings: task.settings } : {}),
    };
  const input: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(task.input)) input[k] = redact(v);
  return { mode: task.mode, provider: "kie", model: task.model, input };
}

// Storage quota (lead review): payments supplies the plan quota; accounting is
// ours. Fail CLOSED when the plan state cannot be read (no silent bypass).
// Free users (no plan / quota 0) are uncapped here - free upload policy is
// unresolved and the uploads route is separately gated off by default.
// Runs inside one transaction with a per-user advisory lock so parallel
// writes cannot overshoot.

// Shared storage-usage helper (HIS arch B, media+font): ONE neutral
// aggregate over every durable user-owned stored byte - studio_assets media
// AND studio_ved_fonts owned declared-font binaries - under the SAME
// serialized per-user advisory lock withStorageQuota already takes. Media
// and fonts share the single per-user storage entitlement; callers MUST run
// this inside the advisory-locked transaction (withStorageQuota does) so a
// parallel acquire on either surface cannot overshoot. Font rows are never
// eviction candidates (eviction operates on media lineage only; fonts are
// released only through the guarded font delete route), but their live
// bytes count toward the authoritative aggregate.
export async function computeUserStorageUsage(tx: any, userId: string): Promise<number> {
  const res: any = await tx.execute(sql`SELECT (
      (SELECT COALESCE(SUM(size_bytes),0)::bigint FROM studio_assets WHERE user_id = ${userId})
    + (SELECT COALESCE(SUM(size_bytes),0)::bigint FROM studio_ved_font_contents WHERE user_id = ${userId})
  )::bigint AS total`);
  const row = Array.isArray(res) ? res[0] : res?.rows?.[0]; // postgres-js returns an array-like
  return Number(row?.total ?? 0);
}

export async function withStorageQuota<T>(
  billing: BillingService,
  userId: string,
  additionalBytes: number,
  fn: (tx: any) => Promise<T>,
  options?: { beforeUserLock?: (tx: any) => Promise<void> },
): Promise<T> {
  const plan = await billing.getPlanState(userId); // throw = fail closed
  // No-plan branch (HIS v16 group 3): quota accounting is skipped, but the
  // per-user advisory serialization is NOT optional - acquire/delete/GC
  // fencing assumes EVERY mutation on a user's font/storage state holds
  // hashtext(userId). Same lock order as the plan branch.
  if (!plan || !(plan.storageQuotaBytes > 0))
    return db.transaction(async (tx) => {
      await options?.beforeUserLock?.(tx);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
      return fn(tx);
    });
  return db.transaction(async (tx) => {
    await options?.beforeUserLock?.(tx);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
    const used = await computeUserStorageUsage(tx, userId);
    if (used + additionalBytes > plan.storageQuotaBytes) {
      if (planValueEnabled(userId))
        await evictStorageForQuota(tx, userId, used, additionalBytes, plan.storageQuotaBytes);
      else
        throw new StudioError(
          402,
          "storage_quota_exceeded",
          "ストレージ容量が不足しています。不要なファイルを削除するかプランを確認してください。",
        );
    }

    return fn(tx);
  });
}

// Settle with persisted outcome. On transport failure the caller keeps the run
// non-terminal with billingStatus='reconcile' so the runner retries.
async function safeSettle(
  billing: BillingService,
  input: {
    ticketId: string;
    outcome: "succeeded" | "failed";
    actualKieCredits?: number;
    providerRunId?: string;
    successfulImages?: number;
  },
) {
  return billing.settleGeneration(input);
}

// ---- Preview composition input resolution ----
// Matches the UI v11 CompositionPreview contract: connected upstream nodes map
// to video/image/audio/text tracks; clipOrder (UI-owned, per preview-node
// parameters) is the master order, defaulting to the VISIBLE spatial order
// (top-to-bottom, then left-to-right) - never a hidden creation order.
// Per-clip volume/mute come from clipVolume/clipMuted. All asset access is
// caller-scoped here (start-time ACL) and re-validated at compose time.
type PreviewClipSnapshot = {
  nodeId: string;
  kind: "video" | "image" | "audio" | "text";
  assetId: string | null;
  objectKey: string | null;
  text: string | null;
  durationSeconds: number | null; // image/text only; media probed at compose time
  volume: number;
  muted: boolean;
};

async function resolvePreviewClips(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<PreviewClipSnapshot[]> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Order contract (lead ruling 2026-11-04, consistent API + UI13): explicit
  // clipOrder ranks first; unranked/missing inputs follow the STABLE INCOMING
  // EDGE CONNECTION ORDER (the persisted edges array order into this node),
  // duplicates filtered. Spatial position NEVER changes the composition -
  // moving cards in the editor must not change the export.
  const directIds: string[] = [];
  for (const edge of graph.edges) {
    if (edge.target === node.id && !directIds.includes(edge.source)) directIds.push(edge.source);
  }

  const directSet = new Set(directIds);

  const params = (node.data.parameters ?? {}) as Record<string, unknown>;
  const clipOrder = Array.isArray(params.clipOrder)
    ? params.clipOrder.filter((v): v is string => typeof v === "string")
    : null;
  const seen = new Set<string>();
  const ordered: StudioNode[] = [];
  const push = (id: string) => {
    if (directSet.has(id) && !seen.has(id)) {
      const n = byId.get(id);
      if (n) {
        ordered.push(n);
        seen.add(id);
      }
    }
  };
  if (clipOrder) for (const id of clipOrder) push(id); // ranked entries win; non-inputs ignored
  for (const id of directIds) push(id); // unranked keep stable edge order

  const volumeOf = (id: string): number => {
    const v = (params.clipVolume as Record<string, unknown> | undefined)?.[id];
    return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  };
  const mutedOf = (id: string): boolean => (params.clipMuted as Record<string, unknown> | undefined)?.[id] === true;
  const stillDuration = (key: "imageDurationSeconds" | "textDurationSeconds"): number => {
    const v = params[key];
    return typeof v === "number" && Number.isFinite(v) ? Math.min(60, Math.max(0.5, v)) : 3;
  };

  // Caller-scoped latest succeeded run per upstream generation node.
  const genIds = ordered
    .filter((n) => ["video", "image", "voice", "sfx", "bgm", "llm", "preview"].includes(n.data.kind))
    .map((n) => n.id);
  const runs = genIds.length
    ? await db
        .select()
        .from(studioNodeRuns)
        .where(
          and(
            eq(studioNodeRuns.userId, user.id),
            eq(studioNodeRuns.workflowId, workflow.id),
            eq(studioNodeRuns.status, "succeeded"),
            inArray(studioNodeRuns.nodeId, genIds),
          ),
        )
        .orderBy(desc(studioNodeRuns.createdAt), desc(studioNodeRuns.id))
    : [];
  const latestByNode = new Map<string, RunRow>();
  for (const r of runs) if (!latestByNode.has(r.nodeId)) latestByNode.set(r.nodeId, r);
  const pinnedNodes = new Set<string>();
  for (const source of ordered) {
    const sel = (source.data as { selectedRunId?: unknown }).selectedRunId;
    if (typeof sel !== "string" || !sel) continue;
    pinnedNodes.add(source.id);
    const selected = runs.find((r) => r.id === sel && r.nodeId === source.id && r.nodeType === source.data.kind);
    if (!selected)
      throw new StudioError(
        400,
        "selected_run_unavailable",
        "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。",
      );
    latestByNode.set(source.id, selected);
  }

  // User-ruled 2026-11-08 (settled via main): after ordinary model/param/prompt
  // edits an upstream node's latest SUCCEEDED output stays bound downstream -
  // configuration currency never silently drops a retained input. Only durable
  // exclusions apply: wrong node kind (reused node id), durable invalidation,
  // and non-succeeded runs (excluded by the query above). Expiry/admission and
  // compose-time ACL revalidation are unchanged. Explicit pins still win via
  // the pin resolution in resolveInputs/role binding; invalid pins reject.
  for (const [nodeId, run] of latestByNode) {
    const n = byId.get(nodeId);
    if (!n || run.outputInvalidated || run.nodeType !== n.data.kind) latestByNode.delete(nodeId);
  }

  for (const id of pinnedNodes)
    if (!latestByNode.has(id))
      throw new StudioError(
        400,
        "selected_run_unavailable",
        "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。",
      );
  const runIds = [...latestByNode.values()].map((r) => r.id);
  const assetRows = runIds.length
    ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds))
    : [];
  const assetsByRunId = new Map<string | null, AssetRow[]>();
  for (const a of assetRows) {
    const l = assetsByRunId.get(a.runId) ?? [];
    l.push(a);
    assetsByRunId.set(a.runId, l);
  }

  for (const l of assetsByRunId.values())
    l.sort((x, y) => assetOutputIndex(x) - assetOutputIndex(y) || x.id.localeCompare(y.id));

  const clips: PreviewClipSnapshot[] = [];
  const pushAsset = (n: StudioNode, a: AssetRow, kind: PreviewClipSnapshot["kind"], durationSeconds: number | null) =>
    clips.push({
      nodeId: n.id,
      kind,
      assetId: a.id,
      objectKey: a.objectKey,
      text: null,
      durationSeconds,
      volume: volumeOf(n.id),
      muted: mutedOf(n.id),
    });

  for (const n of ordered) {
    switch (n.data.kind) {
      case "video":
      case "image":
      case "voice":
      case "sfx":
      case "bgm": {
        const r = latestByNode.get(n.id);
        const a = r ? bindableRunAsset(n, r, assetsByRunId.get(r.id) ?? []) : undefined;
        if (r && (!a || a.stale || assetRowExpired(a) || a.userId !== user.id))
          throw new StudioError(
            400,
            "selected_asset_unavailable",
            "接続元の出力は利用できません。出力を選び直してください。",
          );
        if (!a) break; // genuinely absent optional source, not an unavailable selected run
        const v2 = (r?.requestSnapshot as any)?.capability?.version === 2;
        const kind = v2 ? a.kind : n.data.kind === "video" ? "video" : n.data.kind === "image" ? "image" : "audio";
        if (!["video", "image", "audio"].includes(kind))
          throw new StudioError(
            400,
            "unsupported_compose_input",
            "Select an image, video or audio output for composition",
          );
        pushAsset(
          n,
          a,
          kind as "image" | "video" | "audio",
          kind === "image" ? stillDuration("imageDurationSeconds") : null,
        );
        break;
      }
      case "llm": {
        const r = latestByNode.get(n.id);
        if (graph.edges.some((e) => e.source === n.id && e.target === node.id && explicitMediaTarget(e))) {
          const a = r ? bindableRunAsset(n, r, assetsByRunId.get(r.id) ?? []) : undefined;
          if (!r || !a || a.stale || assetRowExpired(a) || a.userId !== user.id)
            throw new StudioError(400, "selected_asset_unavailable", "Select an available media output");
          assertProducedMediaIdentity(r, a);
          if (!["image", "video", "audio"].includes(a.kind))
            throw new StudioError(400, "unsupported_compose_input", "Document output cannot enter composition");
          pushAsset(
            n,
            a,
            a.kind as "image" | "video" | "audio",
            a.kind === "image" ? stillDuration("imageDurationSeconds") : null,
          );
          break;
        }

        const text = typeof (r?.output as any)?.text === "string" ? String((r!.output as any).text) : "";
        if (text.trim())
          clips.push({
            nodeId: n.id,
            kind: "text",
            assetId: null,
            objectKey: null,
            text: text.slice(0, 5000),
            durationSeconds: stillDuration("textDurationSeconds"),
            volume: volumeOf(n.id),
            muted: mutedOf(n.id),
          });
        break;
      }
      case "text": {
        const raw =
          (typeof n.data.prompt === "string" && n.data.prompt) ||
          (typeof (n.data.parameters as any)?.text === "string" ? String((n.data.parameters as any).text) : "");
        if (raw.trim())
          clips.push({
            nodeId: n.id,
            kind: "text",
            assetId: null,
            objectKey: null,
            text: raw.slice(0, 5000),
            durationSeconds: stillDuration("textDurationSeconds"),
            volume: volumeOf(n.id),
            muted: mutedOf(n.id),
          });
        break;
      }
      case "preview": {
        // Nested preview: compose from its latest composed output (video or
        // audio), same caller-scoped latest-run rule as generation nodes.
        const r = latestByNode.get(n.id);
        const a = r ? bindableRunAsset(n, r, assetsByRunId.get(r.id) ?? []) : undefined;
        if (r && (!a || a.stale || assetRowExpired(a) || a.userId !== user.id))
          throw new StudioError(
            400,
            "selected_asset_unavailable",
            "接続元の出力は利用できません。出力を選び直してください。",
          );
        if (!a) break;
        const kind = a.kind === "video" ? "video" : a.kind === "audio" ? "audio" : null;
        if (kind) pushAsset(n, a, kind, null);
        break;
      }
      case "upload": {
        if (typeof n.data.assetId !== "string" || !n.data.assetId) break;
        // Same ACL as resolveInputs: the caller's own asset, or the workflow
        // owner's graph-referenced asset for authorized shared viewers.
        const [a] = await db.select().from(studioAssets).where(eq(studioAssets.id, n.data.assetId)).limit(1);
        if (!a || a.stale) break;
        if (a.userId !== user.id && workflow.ownerId !== a.userId) break;
        const kind = a.kind === "video" ? "video" : a.kind === "image" ? "image" : a.kind === "audio" ? "audio" : null;
        if (kind) pushAsset(n, a, kind, kind === "image" ? stillDuration("imageDurationSeconds") : null);
        break;
      }
      default:
        break; // preview/utility nodes contribute nothing
    }
  }

  return clips;
}

// Shared quote/run input guard: validate explicit pins and graph bindings before a quote ticket is created.
export async function validateQuoteInputs(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
): Promise<void> {
  const inputs = await resolveInputs(user, workflow, node, graph);
  const bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  const contract = nodeCapabilityContract(node);
  if (contract) {
    validateBoundCapability(contract, bound.capability, compiledPromptFor(node, inputs.texts, bound.descriptors));
    await db.transaction(async (tx) => {
      await lockRunLicense(tx, workflow, user.id);
      await guardAdmissionAssets(
        tx,
        user.id,
        workflow.id,
        [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
        isAdminUser(user),
      );
      await guardCapabilityResultAdmission(tx, user, workflow, bound);
      await assertRunWorkflowVersion(tx, workflow, user);
    });
  }
}

export function nodeFreeProviderPolicy(node: StudioNode) {
  const model = studioModel(node.data.modelId ?? "");
  const contract = nodeCapabilityContract(node);
  if (!model || !contract || contract.execution === "constraints") return null;
  const request =
    contract.requestsByMode?.[effectiveCapabilityMode(contract, node.data.parameters?.capabilityMode)] ??
    contract.request;
  return request ? freeProviderActionPolicy(model, request.model, contract.transport) : null;
}

export async function validateCapabilityQuoteInput(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
) {
  const contract = nodeCapabilityContract(node);
  if (!contract || contract.execution === "constraints") return undefined;
  const inputs = await resolveInputs(user, workflow, node, graph),
    bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  validateBoundCapability(contract, bound.capability, compiledPromptFor(node, inputs.texts, bound.descriptors));
  await db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, user.id);
    await guardAdmissionAssets(
      tx,
      user.id,
      workflow.id,
      [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
      isAdminUser(user),
    );
    await guardCapabilityResultAdmission(tx, user, workflow, bound);
    await assertRunWorkflowVersion(tx, workflow, user);
  });
  // Only registry image pricing is adapted here. Other kinds keep their
  // existing context path until their pricing dimensions are qualified.
  const estimateContext =
    node.data.kind === "image" && !isOperationModel(node.data.modelId ?? "") && imageModelDef(node.data.modelId ?? "")
      ? {
          capabilityInput: buildCapabilityRequest(contract, bound.capability!).input,
          referenceImageCount: bound.capability!.roles.reference_images?.length ?? 0,
        }
      : undefined;
  return {
    estimateContext,
    identity: { outputEpoch: workflow.outputEpoch, capabilityIdentity: capabilityIdentity(bound) },
  };
}

export async function quoteFreeProviderAction(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
) {
  const policy = nodeFreeProviderPolicy(node);
  if (!policy) return null;
  await validateQuoteInputs(user, workflow, node, graph);
  await admitFreeProviderAction(policy, {
    requireRunsEnabled: () => {
      if (!studioRunsEnabled()) throw new StudioError(503, "runs_disabled", "Generation is disabled");
    },
    requireWorkflowAccess: () => {
      if (workflow.ownerId !== user.id && !isAdminUser(user))
        throw new StudioError(403, "forbidden", "Workflow access required");
    },
    requireLicenseAndReferenceLocks: () => validateQuoteInputs(user, workflow, node, graph),
  });
  return freeProviderActionQuote(policy);
}

async function startFreeProviderNode(
  billing: BillingService,
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  graph: StudioGraph,
  idempotencyKey: string,
  resultAction?: {
    currency: { graph: StudioGraph; node: StudioNode };
    source: { id: string; runId: string; assetId: string };
  },
): Promise<RunRow> {
  const policy = nodeFreeProviderPolicy(node);
  if (!policy) throw new StudioError(400, "invalid_free_action", "This is not a documented free provider action");
  const inputs = await resolveInputs(user, workflow, node, graph),
    bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  const prompt = compiledPromptFor(node, inputs.texts, bound.descriptors),
    contract = nodeCapabilityContract(node)!;
  validateBoundCapability(contract, bound.capability, prompt);
  const task = await buildProviderTask(node, inputs.assets, inputs.texts, { user, workflow, graph, bound });
  if (task.mode !== "kie-task") throw new Error("Free registration must use a reviewed task transport");
  const snapshot = redactedSnapshot(task);
  if (resultAction) (snapshot as any).resultAction = resultAction.source;
  snapshot.capability = {
    version: 2,
    catalogModel: node.data.modelId,
    transportId: contract.transport!.id,
    transport: contract.transport,
    outputs: contract.outputs ?? [],
    settlement: "documented-free-provider-action",
  };
  const inputHash = parametersHash({
    nodeId: node.id,
    modelId: node.data.modelId,
    parameters: node.data.parameters,
    prompt,
    capabilityIdentity: capabilityIdentity(bound),
    roles: Object.entries(bound.assets).map(([role, rows]) => [role, rows.map((a) => a.id)]),
  });
  const admission = await admitFreeProviderAction(policy, {
    requireRunsEnabled: () => {
      if (!studioRunsEnabled()) throw new StudioError(503, "runs_disabled", "Generation is disabled");
    },
    requireWorkflowAccess: () => {
      if (workflow.ownerId !== user.id && !isAdminUser(user))
        throw new StudioError(403, "forbidden", "Workflow access required");
    },
    requireLicenseAndReferenceLocks: async () => {
      await db.transaction(async (tx) => {
        await lockRunLicense(tx, workflow, user.id);
        await guardAdmissionAssets(
          tx,
          user.id,
          workflow.id,
          [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
          isAdminUser(user),
        );
        await guardCapabilityResultAdmission(tx, user, workflow, bound);
        await assertRunWorkflowVersion(tx, workflow, user);
      });
    },
  });
  let claimed: RunRow | undefined;
  const provider = providerFor(studioModel(node.data.modelId!)!);
  const free = await executeFreeProviderAction(admission, {
    claim: async () =>
      db.transaction(async (tx) => {
        // DEL fence (authority): shared deletion advisory + durable state INSIDE
        // the free-claim transaction, before any lock/insert. Canonical order:
        // deletion advisory < run-license/workflow/admission locks. The "user"
        // row KEY SHARE comes FIRST (the run-row insert takes an implicit FK KEY
        // SHARE on it; the deletion flow locks the user FOR UPDATE before its
        // advisory - without this the orders invert).
        await tx.execute(sql`SELECT id FROM "user" WHERE id = ${user.id} FOR KEY SHARE`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${user.id}))`);
        {
          const del = (await tx.execute(
            sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${user.id}`,
          )) as any[];
          const drow = Array.isArray(del) ? del[0] : (del as any)?.rows?.[0];
          if (drow?.state === "deleting")
            throw new StudioError(
              409,
              "account_deleting",
              "アカウント削除の処理中のため、この操作は現在利用できません。",
            );
          if (drow?.state === "done")
            throw new StudioError(409, "account_already_deleted", "このアカウントは既に削除されています。");
        }
        await lockRunLicense(tx, workflow, user.id);
        await guardAdmissionAssets(
          tx,
          user.id,
          workflow.id,
          [...inputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])],
          isAdminUser(user),
        );
        await guardCapabilityResultAdmission(tx, user, workflow, bound);
        await assertRunWorkflowVersion(tx, workflow, user);
        if (resultAction) {
          const { prepareResultAction } = await import("./result-actions.js");
          await prepareResultAction(user, workflow, resultAction.currency.node, resultAction.source, tx);
        }

        await limitGenerationStart(tx, user.id, idempotencyKey);
        const rows = await tx
          .insert(studioNodeRuns)
          .values({
            workflowId: workflow.id,
            nodeId: node.id,
            userId: user.id,
            nodeType: node.data.kind,
            modelId: node.data.modelId ?? null,
            quoteId: null,
            ticketId: null,
            status: "running",
            billingStatus: "none",
            creditsCharged: 0,
            inputHash,
            nodeSigHash: nodeSemanticHash(graph, node),
            requestSnapshot: snapshot,
            configSnapshot: {
              ...nodeConfigSnapshot(node),
              inputAssetIds: [
                ...inputs.assets,
                ...Object.values(bound.assets).flat(),
                ...(bound.capabilityAssets ?? []),
              ].map((a) => a.id),
            },
            idempotencyKey,
          })
          .onConflictDoNothing({ target: studioNodeRuns.idempotencyKey })
          .returning();
        if (rows.length) {
          claimed = rows[0];
          return { run: claimed!, dispatch: true };
        }

        const [existing] = await tx
          .select()
          .from(studioNodeRuns)
          .where(eq(studioNodeRuns.idempotencyKey, idempotencyKey))
          .limit(1);
        if (
          !existing ||
          existing.userId !== user.id ||
          existing.workflowId !== workflow.id ||
          existing.nodeId !== node.id ||
          existing.inputHash !== inputHash
        )
          throw new StudioError(409, "idempotency_conflict", "This key belongs to different inputs");
        claimed = existing;
        return { run: existing, dispatch: false };
      }),
    dispatch: async () =>
      withRunLicenseDispatch(claimed!, billing, async () => {
        if (!provider.requestCapability)
          throw new StudioError(503, "provider_unavailable", "Capability transport unavailable");
        const receipt = await dispatchCapabilityTransport(
          { transport: contract.transport!, outputs: contract.outputs },
          { model: task.model, input: task.input },
          (route, body) => capturedCapabilityRequest(claimed!, route, body),
        );
        if (receipt.state !== "success") throw new Error("Registration completion is unverified; do not resend");
        return receipt;
      }),
    publish: async (_run, receipt) =>
      withRunFinalization(claimed!, async () => {
        const durable = await retainCapabilityReceipt(claimed!, receipt);
        await finalizeFreeCapabilityRun(durable, billing);
        const [latest] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, durable.id)).limit(1);
        return latest;
      }),
    retainFailure: async (_run, error, definite) => {
      const [current] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, claimed!.id)).limit(1);
      if (
        current?.status === "succeeded" ||
        ["capability_receipt_conflict", "capability_fence_recovery_required"].includes(current?.reconcileReason ?? "")
      )
        return current;
      if (readCapabilityReceipt(current?.output)) definite = false;
      const [updated] = await db
        .update(studioNodeRuns)
        .set({
          status: definite ? ("failed" as const) : ("recovery_required" as const),
          billingStatus: "none",
          creditsCharged: 0,
          reconcileBlocked: !definite,
          reconcileReason: definite ? "free_action_rejected" : "free_action_recovery_required",
          errorMessage: definite
            ? "Registration was refused"
            : "Registration outcome needs recovery; do not run it again",
          updatedAt: new Date(),
        })
        .where(
          and(eq(studioNodeRuns.id, claimed!.id), inArray(studioNodeRuns.status, ["running", "recovery_required"])),
        )
        .returning();
      return updated ?? current;
    },
    isRejection: (error) => provider.isRejection(error) || error instanceof StudioError,
  });
  const [stored] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, free.id)).limit(1);
  return stored!;
}

async function startNodeRunOwnedBody(
  deps: { billing: BillingService },
  opts: {
    user: SessionUser;
    workflow: WorkflowRow;
    graph: StudioGraph;
    node: StudioNode;
    quoteId: string | null;
    idempotencyKey: string;
    resultAction?: {
      currency: { graph: StudioGraph; node: StudioNode };
      source: { id: string; runId: string; assetId: string };
    };
  },
): Promise<RunRow> {
  const { billing } = deps;
  const { user, workflow, graph, node, quoteId, idempotencyKey } = opts;
  await requireAppSubscription(billing, user.id);
  if (node.data.modelId) await requireModelEnabled(node.data.modelId, user.id);
  if (node.data.kind !== "preview" && !studioRunsEnabled())
    throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
  if (!nodeTypeDef(node.data.kind)?.executable)
    throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
  const normNode = normalizeNode(node); // shared defaults: estimate, hash and provider payload all agree
  const isPreview = node.data.kind === "preview";
  if (nodeFreeProviderPolicy(normNode))
    return startFreeProviderNode(billing, user, workflow, normNode, graph, idempotencyKey, opts.resultAction);

  // Binding is computed BEFORE the idempotency replay so both the replay and
  // the insert-loser branch bind the CURRENT inputHash - a prior run is never
  // returned when the current inputs no longer match it.
  let inputHash: string;
  let previewSnapshot: {
    mode: "local-compose";
    audioMode: "simultaneous" | "sequential";
    clips: PreviewClipSnapshot[];
  } | null = null;
  let paidInputs: { assets: AssetRow[]; texts: string[] } | null = null;
  let roleBound: BoundReferences | null = null;
  let admissionAssets: AssetRow[] = [];
  if (isPreview) {
    validateContainedComposeParameters(normNode);
    if (!composeEnabled())
      throw new StudioError(503, "runs_disabled", "合成機能は現在メンテナンス中です。もうしばらくお待ちください。");
    if (!mediaProbeRef || !containedComposeConfigured())
      throw new StudioError(
        503,
        "compose_unavailable",
        "合成機能は現在利用できません。しばらくしてから再度お試しください。",
      );
    if (await composeAdmissionBlocked())
      throw new StudioError(
        503,
        "compose_recovering",
        "合成機能は一時的に停止しています。復旧まで今しばらくお待ちください。",
      ); // distinct code: UI can show "recovering", not "unavailable"
    const clips = await resolvePreviewClips(user, workflow, normNode, graph);
    const clipAssetIds = clips.flatMap((c) => (c.assetId ? [c.assetId] : []));
    admissionAssets = clipAssetIds.length
      ? await db.select().from(studioAssets).where(inArray(studioAssets.id, clipAssetIds))
      : [];
    if (clipAssetIds.some((id) => !admissionAssets.some((a) => a.id === id)))
      throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
    if (!clips.length)
      throw new StudioError(
        400,
        "invalid_parameters",
        "合成できる上流の出力がありません。先に上流ノードを実行してください。",
      );
    const audioMode =
      (normNode.data.parameters as any)?.audioMode === "sequential"
        ? ("sequential" as const)
        : ("simultaneous" as const);
    previewSnapshot = { mode: "local-compose", audioMode, clips };
    inputHash = createHash("sha256").update(JSON.stringify(previewSnapshot)).digest("hex");
  } else {
    if (!quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。"); // non-preview runs always bind a stored quote
    paidInputs = await resolveInputs(user, workflow, normNode, graph);
    if (normNode.data.kind === "voice") effectiveNodePrompt(normNode, paidInputs.texts);
    if (normNode.data.kind === "bgm" && !nodeCapabilityContract(normNode))
      buildSunoCustomInput(normNode, effectiveNodePrompt(normNode, paidInputs.texts));
    // Role validation + binding snapshot BEFORE the idempotent replay below
    // (lead v4): a changed or invalid role binding must never be masked by a
    // replayed run, and the semantic hash must cover effective bindings and
    // source text, not only the old flat asset-id set. This intentionally
    // changes inputHash for pre-contract keys: those now conflict (409)
    // instead of silently replaying under the old semantics.
    roleBound = await resolveRoleBoundAssets(user, workflow, normNode, graph);
    // Replacement contracts must reject malformed/unqualified saved inputs
    // before replay or billing authorization. Keep final builder validation
    // after fresh signed binding resolution as a separate dispatch check.
    validateResolvedAdmission(normNode, roleBound, paidInputs.texts);
    const bound = roleBound;
    admissionAssets = [
      ...new Map(
        [...paidInputs.assets, ...Object.values(bound.assets).flat(), ...(bound.capabilityAssets ?? [])].map((a) => [
          a.id,
          a,
        ]),
      ).values(),
    ];
    // Exact PAYLOAD order per role (edge order) - the provider receives an
    // ordered array, so a reorder is a different semantic input and must hash
    // differently (lead v5). Role NAMES are sorted for stability only.
    const roleBindings = Object.entries(bound.assets)
      .map(([role, rows]) => `${role}:${rows.map((a) => a.id).join(",")}`)
      .sort();
    inputHash = parametersHash({
      ...(hasPromptReferences(normNode.data.promptReferences)
        ? {
            promptReferences: normNode.data.promptReferences,
            compiledPrompt: compiledPromptFor(normNode, paidInputs.texts, bound.descriptors),
            descriptors: bound.descriptors,
          }
        : {}),
      nodeId: normNode.id,
      modelId: normNode.data.modelId ?? null,
      prompt: normNode.data.prompt ?? "",
      parameters: normNode.data.parameters ?? {},
      inputs: paidInputs.assets.map((a) => a.id).sort(),
      roleBindings,
      capabilityIdentity: capabilityIdentity(bound),
      texts: paidInputs.texts,
    });
  }

  // Idempotent replay: FULL binding - user/workflow/node/quote AND the current
  // inputHash. A key owned by another binding is a conflict, never a silent leak.
  const [existing] = await db
    .select()
    .from(studioNodeRuns)
    .where(eq(studioNodeRuns.idempotencyKey, idempotencyKey))
    .limit(1);
  if (existing) {
    if (
      existing.userId !== user.id ||
      existing.workflowId !== workflow.id ||
      existing.nodeId !== node.id ||
      existing.quoteId !== quoteId ||
      existing.inputHash !== inputHash
    ) {
      throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
    }

    return existing;
  }

  // ---- Local composition (ticketless 0-credit path) ----
  // Existing ticketless local path bypasses quote/authorize/settle.
  // This path has no provider usage. No ticket means failure needs no refund
  // and billingStatus stays "none" for the run's whole life.
  if (isPreview) {
    // Fresh requests only: idempotent readbacks above must remain available.
    // ACL-resolved source sizes, including repeated clips, count each disk copy.
    const ids = previewSnapshot!.clips.filter((c) => c.kind !== "text").map((c) => c.assetId!);
    const sizes = ids.length
      ? await db
          .select({ id: studioAssets.id, size: studioAssets.sizeBytes })
          .from(studioAssets)
          .where(inArray(studioAssets.id, ids))
      : [];
    const byId = new Map(sizes.map((a) => [a.id, a.size]));
    let total = 0;
    for (const id of ids) {
      const n = byId.get(id);
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0)
        throw new StudioError(
          503,
          "compose_workspace_unavailable",
          "素材サイズを確認できないため合成を開始できません。",
        );
      total += n;
    }

    if (!Number.isSafeInteger(total) || total > COMPOSE_LIMITS.maxInputBytes)
      throw new StudioError(
        400,
        "compose_too_large",
        "合成する素材の合計は 2048 MiB までです（アップロードは1ファイル 12 MiB まで）。",
      );
    await requireComposeWorkspace(
      composeWorkspaceBase(),
      composeAdditionalDiskBytes(total, COMPOSE_LIMITS.maxOutputBytes, "before-inputs"),
    );
    // Atomic per-user admission (lead API13): the advisory xact lock serializes
    // the inflight check + insert per user, closing the check-then-insert race.
    const inserted = await db.transaction(async (tx) => {
      // DEL fence (authority): shared deletion advisory + durable state
      // INSIDE the compose admission transaction, before any lock/insert.
      // "user" row KEY SHARE first (implicit FK SHARE on the insert).
      await tx.execute(sql`SELECT id FROM "user" WHERE id = ${user.id} FOR KEY SHARE`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${user.id}))`);
      {
        const del = (await tx.execute(
          sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${user.id}`,
        )) as any[];
        const drow = Array.isArray(del) ? del[0] : (del as any)?.rows?.[0];
        if (drow?.state === "deleting")
          throw new StudioError(
            409,
            "account_deleting",
            "アカウント削除の処理中のため、この操作は現在利用できません。",
          );
        if (drow?.state === "done")
          throw new StudioError(409, "account_already_deleted", "このアカウントは既に削除されています。");
      }
      await lockRunLicense(tx, workflow, user.id);
      await guardAdmissionAssets(tx, user.id, workflow.id, admissionAssets, isAdminUser(user));
      await assertRunWorkflowVersion(tx, workflow, user);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id + ":studio-compose-inflight"}))`);
      const inflight = await tx
        .select({ id: studioNodeRuns.id })
        .from(studioNodeRuns)
        .where(
          and(
            eq(studioNodeRuns.userId, user.id),
            eq(studioNodeRuns.nodeType, "preview"),
            inArray(studioNodeRuns.status, ["queued", "running"]),
          ),
        )
        .limit(COMPOSE_PER_USER_INFLIGHT);
      if (inflight.length >= COMPOSE_PER_USER_INFLIGHT)
        throw new StudioError(
          429,
          "too_many_requests",
          "合成ジョブが混み合っています。完了を待ってから再度お試しください。",
        );
      await limitGenerationStart(tx, user.id, idempotencyKey);
      return tx
        .insert(studioNodeRuns)
        .values({
          workflowId: workflow.id,
          nodeId: node.id,
          userId: user.id,
          nodeType: node.data.kind,
          modelId: "local/ffmpeg-compose",
          quoteId: null,
          ticketId: null,
          status: "queued",
          billingStatus: "none",
          inputHash,
          nodeSigHash: nodeSemanticHash(graph, normNode),
          requestSnapshot: previewSnapshot,
          configSnapshot: { ...nodeConfigSnapshot(node), inputAssetIds: admissionAssets.map((a) => a.id) },
          idempotencyKey,
        })
        .onConflictDoNothing({ target: studioNodeRuns.idempotencyKey })
        .returning();
    });
    if (!inserted.length) {
      const [dup] = await db
        .select()
        .from(studioNodeRuns)
        .where(eq(studioNodeRuns.idempotencyKey, idempotencyKey))
        .limit(1);
      if (
        dup &&
        dup.userId === user.id &&
        dup.workflowId === workflow.id &&
        dup.nodeId === node.id &&
        dup.quoteId === null &&
        dup.inputHash === inputHash
      )
        return dup; // lost the race: winner's run, no double compose
      throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
    }

    return inserted[0];
  }

  const { assets, texts } = paidInputs!;
  const task = await buildProviderTask(normNode, assets, texts, { user, workflow, graph, bound: roleBound! });
  const mentionIdentity = hasPromptReferences(normNode.data.promptReferences)
    ? {
        compiledPrompt: compiledPromptFor(normNode, texts, roleBound!.descriptors),
        descriptors: roleBound!.descriptors,
      }
    : undefined;
  if (!quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。"); // unreachable: preview returned above; narrows for TS
  // Pre-flight: payments enforces the quote binding server-side (v3):
  // workflowId/nodeId/modelId/parametersHash must match the stored quote
  // exactly or authorize rejects with 409 quote_mismatch. Holds NO credits.
  // Recheck current admission before ticket authorization; insertion rechecks after async work.
  await db.transaction(async (tx) => {
    await lockRunLicense(tx, workflow, user.id);
    await guardAdmissionAssets(tx, user.id, workflow.id, admissionAssets, isAdminUser(user));
    await assertRunWorkflowVersion(tx, workflow, user);
  });
  const { ticket } = await billing.authorizeGeneration({
    userId: user.id,
    quoteId,
    idempotencyKey,
    expectedImageCount:
      normNode.data.kind === "image" && task.mode === "kie-task"
        ? Number(task.input[imageModelDef(normNode.data.modelId ?? "")?.numImages?.key ?? "num_images"] ?? 1)
        : 0,
    workflowId: workflow.id,
    nodeId: normNode.id,
    modelId: normNode.data.modelId ?? "",
    parametersHash: quoteBindingHash(
      workflow,
      normNode,
      bindingPromptFor(normNode, texts, mentionIdentity),
      mentionIdentity,
      nodeCapabilityContract(normNode)?.execution !== "constraints" && nodeCapabilityContract(normNode)
        ? { outputEpoch: workflow.outputEpoch, capabilityIdentity: capabilityIdentity(roleBound!) }
        : normNode.data.kind === "video" && videoModelDef(normNode.data.modelId ?? "")
          ? videoQuoteContext(workflow, normNode, roleBound!, texts).identity
          : isOperationModel(normNode.data.modelId ?? "")
            ? operationQuoteContext(workflow, normNode, roleBound!, texts).identity
            : normNode.data.kind === "image"
              ? imageQuoteContext(workflow, normNode, roleBound!, texts).identity
              : undefined,
    ),
  });

  const snapshot = redactedSnapshot(task);
  if (opts.resultAction) (snapshot as any).resultAction = opts.resultAction.source;
  const capabilityContract = nodeCapabilityContract(normNode);
  if (capabilityContract && capabilityContract.execution !== "constraints")
    snapshot.capability = {
      version: 2,
      catalogModel: normNode.data.modelId,
      transportId: capabilityContract.transport?.id ?? "kie-common-task",
      transport: capabilityContract.transport ?? COMMON_TASK_TRANSPORT,
      outputs: capabilityContract.outputs ?? [],
    };

  // Atomic claim: onConflictDoNothing means exactly ONE requester inserts the
  // row. Only that winner may dispatch to the provider; a concurrent loser
  // re-reads and returns the winner's run - never a second paid task.
  const inserted = await db
    .transaction(async (tx) => {
      // DEL fence (authority): shared deletion advisory + durable tombstone
      // INSIDE the atomic claim transaction, before the run row insert. A
      // deletion in flight or done refuses the claim; the catch below releases
      // the allowance reservation (non-limit errors never settle the ticket).
      await tx.execute(sql`SELECT id FROM "user" WHERE id = ${user.id} FOR KEY SHARE`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${user.id}))`);
      {
        const delRows = (await tx.execute(
          sql`SELECT state FROM studio_account_deletion_requests WHERE user_id = ${user.id}`,
        )) as any[];
        const del = Array.isArray(delRows) ? delRows[0] : (delRows as any)?.rows?.[0];
        if (del?.state === "deleting")
          throw new StudioError(
            409,
            "account_deleting",
            "アカウント削除の処理中のため、この操作は現在利用できません。",
          );
        if (del?.state === "done")
          throw new StudioError(409, "account_already_deleted", "このアカウントは既に削除されています。");
      }
      await assertAllowanceAdmission(tx, ticket.id);
      await lockRunLicense(tx, workflow, user.id);
      await guardAdmissionAssets(tx, user.id, workflow.id, admissionAssets, isAdminUser(user));
      await guardCapabilityResultAdmission(tx, user, workflow, roleBound);
      await assertRunWorkflowVersion(tx, workflow, user);
      // The workflow lock is held by guardAdmissionAssets. Output publication
      // takes that same row lock, so a changed explicit structured source cannot
      // slip between this re-read and insertion. Never silently use new JSON.
      if (graph.edges.some((e) => e.target === node.id && e.targetHandle === "structured_context")) {
        const refreshed = await resolveInputs(user, workflow, normNode, graph);
        if (JSON.stringify(refreshed.texts) !== JSON.stringify(texts))
          throw new StudioError(
            409,
            "structured_input_changed",
            "構造化入力が更新されました。もう一度確認してください。",
          );
      }

      // Recheck the persisted source at final admission, including age boundary.
      if (opts.resultAction) {
        const { prepareResultAction } = await import("./result-actions.js");
        await prepareResultAction(user, workflow, opts.resultAction.currency.node, opts.resultAction.source, tx);
      }

      await limitGenerationStart(tx, user.id, idempotencyKey);
      return tx
        .insert(studioNodeRuns)
        .values({
          workflowId: workflow.id,
          nodeId: node.id,
          userId: user.id,
          nodeType: node.data.kind,
          modelId: node.data.modelId ?? null,
          quoteId,
          ticketId: ticket.id,
          status: "queued",
          billingStatus: "authorized",
          inputHash,
          nodeSigHash: nodeSemanticHash(
            opts.resultAction?.currency.graph ?? graph,
            opts.resultAction?.currency.node ?? normNode,
          ),
          requestSnapshot: snapshot,
          configSnapshot: {
            ...nodeConfigSnapshot(opts.resultAction?.currency.node ?? node),
            inputAssetIds: admissionAssets.map((a) => a.id),
          },
          idempotencyKey,
        })
        .onConflictDoNothing({ target: studioNodeRuns.idempotencyKey })
        .returning();
    })
    .catch(async (error) => {
      await releaseUnstartedAllowance(ticket.id);
      if (error instanceof GenerationLimitError)
        await billing.settleGeneration({ ticketId: ticket.id, outcome: "failed" });
      throw error;
    });
  if (!inserted.length) {
    const [dup] = await db
      .select()
      .from(studioNodeRuns)
      .where(eq(studioNodeRuns.idempotencyKey, idempotencyKey))
      .limit(1);
    if (
      dup &&
      dup.userId === user.id &&
      dup.workflowId === workflow.id &&
      dup.nodeId === node.id &&
      dup.quoteId === quoteId &&
      dup.inputHash === inputHash
    )
      return dup; // lost the race: no dispatch
    throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
  }

  const run = inserted[0];

  if (task.mode === "kie-chat") return run; // executed by the gated runner queue

  try {
    const provider = providerFor(studioModel(run.modelId ?? "")!);
    const definition = persistedCapabilityDefinition(run);
    let receipt: CapabilityTransportReceipt | undefined;
    const taskId = await withRunLicenseDispatch(run, billing, async () => {
      if (!definition) return provider.createTask({ model: task.model, input: task.input });
      if (!provider.requestCapability)
        throw new StudioError(503, "provider_unavailable", "Provider capability transport is unavailable");
      receipt = await dispatchCapabilityTransport(definition, { model: task.model, input: task.input }, (route, body) =>
        capturedCapabilityRequest(run, route, body),
      );
      if (receipt.state === "fail") throw new StudioError(400, "provider_rejected", "Provider refused the action");
      if (receipt.state !== "success" && receipt.state !== "waiting")
        throw new Error("Provider acceptance is unverified; do not resend");
      if (receipt.state === "waiting" && !receipt.taskId)
        throw new Error("Provider acceptance has no recoverable task ID");
      return receipt.taskId ?? null;
    });
    return await withRunFinalization(run, async () => {
      if (receipt?.state === "success") await retainCapabilityReceipt(run, receipt);
      await checkRunFinalization(run);
      const [updated] = await db
        .update(studioNodeRuns)
        .set({ status: "running", kieTaskId: taskId, updatedAt: new Date() })
        .where(and(eq(studioNodeRuns.id, run.id), inArray(studioNodeRuns.status, ["queued", "running"])))
        .returning();
      return updated ?? run;
    });
  } catch (e: any) {
    if (providerFor(studioModel(run.modelId ?? "")!).isRejection(e) || e instanceof StudioError) {
      // Provider definitely refused: refund FIRST, terminal only after billing
      // reached a clear state.
      const message = String(e.message).slice(0, 500);
      try {
        await safeSettle(billing, { ticketId: ticket.id, outcome: "failed", providerRunId: run.id });
        await db
          .update(studioNodeRuns)
          .set({ status: "failed", errorMessage: message, billingStatus: "refunded", updatedAt: new Date() })
          .where(eq(studioNodeRuns.id, run.id));
        return { ...run, status: "failed", errorMessage: message };
      } catch (settleErr) {
        console.error("STUDIO SETTLE FAILED - reconcile pending", {
          runId: run.id,
          ticketId: ticket.id,
          err: String((settleErr as any)?.message ?? settleErr),
        });
        await db
          .update(studioNodeRuns)
          .set({ errorMessage: message, billingStatus: "reconcile", updatedAt: new Date() })
          .where(eq(studioNodeRuns.id, run.id));
        return { ...run, errorMessage: message };
      }
    }

    // Unknown acceptance (timeout/5xx): keep queued; the reconciliation sweep
    // flags it. Never auto-resend a maybe-accepted task.
    console.error("STUDIO RUN START UNCERTAIN - provider may have accepted the task", {
      runId: run.id,
      err: String(e?.message ?? e),
    });
    return run;
  }
}

// Provider-declared timeout failures carry a stable code prefix so clients can
// render localized copy (JA/EN) instead of raw provider English. The redacted
// detail stays after the code for diagnostics. Message-only: billing, status
// transitions and other failure details are unchanged.
export const PROVIDER_TIMEOUT_ERROR_CODE = "provider_timeout";

function failureMessage(failMsg: unknown): string {
  const detail = String(failMsg ?? "")
    .replace(/https?:\/\/[^\s)]+/g, "[URL]")
    .replace(/(?:Bearer\s+|sk-)[A-Za-z0-9_.-]+/gi, "[redacted]")
    .replace(/[\x00-\x1f]/g, " ")
    .slice(0, 500);
  if (/\btimeout\b|\btimed out\b/i.test(detail)) return `${PROVIDER_TIMEOUT_ERROR_CODE}:${detail}`;
  return `生成に失敗しました。クレジットは請求されません。${detail ? ` (${detail})` : ""}時間をおいて再生成してください。`;
}

let mediaProbeRef: ContainedMediaProbe | undefined;

export function containedComposeConfigured(): boolean {
  return !!mediaProbeRef && !!supervisorSocketFromEnv();
}

class ComposeRecoveryRequired extends Error {}

export function validateContainedComposeParameters(node: StudioNode): void {
  for (const key of ["imageDurationSeconds", "textDurationSeconds"] as const) {
    const value = (node.data.parameters as any)?.[key];
    if (value !== undefined && value !== 3)
      throw new StudioError(
        400,
        "compose_duration_unsupported",
        "画像・テキストの表示時間は現在3秒のみ対応しています。",
      );
  }
}

let billingRef: BillingService; // set by startStudioRunner/pollStudioRuns entry

export async function retainedOutputLicenseState(tx: any, workflowId: string, userId: string) {
  const [licenseWorkflow] = await tx.select().from(studioWorkflows).where(eq(studioWorkflows.id, workflowId)).limit(1);
  const graph = await lockWorkflowForOutput(tx, workflowId);
  const [current] = await tx
    .select({ status: studioWorkflows.status })
    .from(studioWorkflows)
    .where(eq(studioWorkflows.id, workflowId))
    .limit(1);
  return {
    graph,
    licenseWorkflow,
    licenseRevoked: !!licenseWorkflow?.entitlementWorkflowId && current?.status !== "active",
  };
}

class ProviderOutputRejected extends Error {
  constructor(readonly reason: string) {
    super("Provider output failed media admission: " + reason);
  }
}

// Admission reached no verdict because the contained probe is absent, busy or
// broken. The reason is the probe verdict itself, so a caller can tell one
// occupied probe slot (retry on the next cycle) from a probe that cannot run at
// all (report it and retry slowly) instead of treating both as a transient blip.
class ProviderOutputUnavailable extends Error {
  constructor(readonly reason: string) {
    super("Provider output media admission unavailable: " + reason);
  }
}

async function storeOutputAsset(
  run: RunRow,
  url: string,
  index: number,
  expiresAt: Date | null,
  typedResult?: CapabilityResult,
): Promise<void> {
  // Config changes are provenance, not revoked bytes: runDto separately marks
  // a config mismatch. Keep the hard asset stale flag for license/safety only.
  // The selected retained run/asset identity remains the downstream source.
  await checkRunFinalization(run);
  const { bytes, contentType } = await providerFor(studioModel(run.modelId ?? "")!).downloadOutput(url); // SSRF/DoS guarded
  let storedType = contentType.split(";")[0].trim().toLowerCase();
  const kind = typedResult?.kind ?? assetKindFor(run.nodeType);
  // Preserve typed output kind and apply the same upload admission to paid retained bytes.
  const mediaMetadata = await inspectAssetBytes(bytes, storedType, kind as "image" | "video" | "audio", mediaProbeRef);
  if (storedType === "image/svg+xml" && mediaMetadata.status !== "verified") storedType = "application/octet-stream";
  const ext = extForMime(storedType);
  const objectKey = `studio/${run.workflowId}/${run.id}/${index}.${ext}`;
  await checkRunFinalization(run);
  // Never publish bytes as the declared output kind without a byte-bound
  // contained admission verdict. Rejected media needs review, not a provider
  // resend or a guessed refund, so those bytes are retained under the
  // deterministic key. An unavailable probe stores nothing: the next attempt
  // fetches the same bytes again, and an unadmitted object must never sit in
  // storage looking like a stored asset (retrying also rewrote it every poll).
  if (mediaMetadata.status !== "verified") {
    if (mediaMetadata.status === "rejected") {
      await putBytes(objectKey, bytes, storedType);
      throw new ProviderOutputRejected(mediaMetadata.reason);
    }
    throw new ProviderOutputUnavailable(mediaMetadata.reason);
  }
  await putBytes(objectKey, bytes, storedType);
  try {
    await checkRunFinalization(run);
    await withStorageQuota(billingRef, run.userId, bytes.length, async (tx) => {
      const licenseState = await retainedOutputLicenseState(tx, run.workflowId, run.userId);
      const { graph, licenseWorkflow, licenseRevoked } = licenseState;
      const staleOnArrival = licenseRevoked;
      return tx
        .insert(studioAssets)
        .values({
          workflowId: run.workflowId,
          runId: run.id,
          userId: run.userId,
          entitlementWorkflowId: licenseWorkflow?.entitlementWorkflowId ?? null,
          ...generationAcquisition(new Date()),
          kind,
          source: "generated",
          stale: staleOnArrival,
          mediaMetadata,
          contentSha256: mediaMetadata.sha256,
          objectKey,
          fileName: `run-${run.id.slice(0, 8)}-${index}.${ext}`,
          contentType: storedType,
          sizeBytes: bytes.length,
          expiresAt: licenseRevoked ? new Date() : expiresAt,
        })
        .onConflictDoNothing();
    });
  } catch (e) {
    // PUT/transaction may have committed despite a transport error. Preserve
    // deterministic paid output bytes for retry/reconciliation, never delete
    // on an ambiguous asset-row outcome.
    throw e;
  }
}

// Re-running a node marks ONLY downstream outputs stale (non-destructive, PRD 5.1).
// Publication and dependency invalidation are atomic under the workflow row
// lock. The epoch gates admission that captured outputs before async work.
// Do not call after publishing status in a separate transaction.
export async function assertWorkflowOutputLicenseLocked(tx: any, workflowId: string): Promise<void> {
  // Publication is the final irreversible local visibility step. Recheck the
  // licensed copy under the same workflow lock as status/output/epoch writes.
  // A rejection rolls back every write in the caller's transaction. Ordinary
  // non-imported workflows and succeeded-only billing refresh are unchanged.
  const [workflow] = await tx
    .select({ entitlementWorkflowId: studioWorkflows.entitlementWorkflowId, status: studioWorkflows.status })
    .from(studioWorkflows)
    .where(eq(studioWorkflows.id, workflowId))
    .for("update")
    .limit(1);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.entitlementWorkflowId && workflow.status !== "active")
    throw new StudioError(403, "import_license_revoked", "購入のアクセス権がありません。");
}

// Copy committed ticket truth on license denial. Never settle/refund or touch
// ledger/balance here; workflow/run locks are already held. A stale caller's
// settlement response is not evidence. Missing/mismatched tickets stay review.
async function lockedPublicationTicketMirror(tx: any, locked: RunRow): Promise<Partial<RunRow> | null> {
  if (!locked.ticketId) return null;
  const rows = await tx.execute(
    sql`SELECT t.status,t.credits_charged,t.user_id,t.provider_run_id,q.user_id AS quote_user_id,q.workflow_id,q.node_id,q.model_id FROM studio_billing_tickets t JOIN studio_billing_quotes q ON q.id=t.quote_id WHERE t.id::text=${locked.ticketId} FOR NO KEY UPDATE OF t`,
  );
  const ticket = rows[0];
  if (
    !ticket ||
    ticket.user_id !== locked.userId ||
    ticket.quote_user_id !== locked.userId ||
    ticket.workflow_id !== locked.workflowId ||
    ticket.node_id !== locked.nodeId ||
    ticket.model_id !== locked.modelId ||
    ticket.provider_run_id !== (locked.kieTaskId ?? locked.id) ||
    !["settled", "refunded", "pending_usage", "cancelled"].includes(ticket.status) ||
    (ticket.credits_charged === null
      ? ticket.status === "settled"
      : !Number.isInteger(ticket.credits_charged) || ticket.credits_charged < 0)
  )
    return null;
  return {
    billingStatus: ticket.status,
    creditsCharged: ticket.credits_charged ?? 0,
    usagePending: ticket.status === "pending_usage",
  };
}

async function retainLicenseBlockedPublication(tx: any, locked: RunRow): Promise<boolean> {
  try {
    await assertWorkflowOutputLicenseLocked(tx, locked.workflowId);
    return false;
  } catch (error) {
    if (!(error instanceof StudioError) || error.code !== "import_license_revoked") throw error;
    let billing: Partial<RunRow> = {};
    if (locked.ticketId) {
      billing = (await lockedPublicationTicketMirror(tx, locked)) ?? {};
    }

    await tx
      .update(studioNodeRuns)
      .set({
        ...billing,
        status: "recovery_required",
        reconcileBlocked: true,
        reconcileReason: "output_publication_license_revoked",
        reconcileNextAt: null,
        claimedBy: null,
        claimExpiresAt: null,
        errorMessage:
          "購入のアクセス権が失効したため結果を公開できません。受信結果と課金チケットは保持しています。自動で再生成はしません。",
        updatedAt: new Date(),
      })
      .where(eq(studioNodeRuns.id, locked.id));
    return true;
  }
}

export async function publishOutputInTransaction(tx: any, run: RunRow, graph: StudioGraph): Promise<void> {
  await assertWorkflowOutputLicenseLocked(tx, run.workflowId);
  // User-ruled semantics (2026-11-08): a re-run supersedes ONLY the same
  // node's own previous output (latest-succeeded selection at resolve time).
  // Downstream outputs stay usable until their own node re-runs; the old
  // downstream output_invalidated/asset-stale cascade is removed. The flags
  // remain for genuine license/safety paths. Provenance (stale-on-arrival)
  // is still recorded unobtrusively at asset insert.
  await tx.execute(sql`UPDATE studio_workflows SET output_epoch = output_epoch + 1 WHERE id = ${run.workflowId}`);
}

export async function publishSucceededRun(run: RunRow, values: Partial<RunRow>): Promise<void> {
  await checkRunFinalization(run);
  await db.transaction(async (tx) => {
    const graph = await lockWorkflowForOutput(tx, run.workflowId);
    if (!graph) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
    const [locked] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).for("update").limit(1);
    if (
      !locked ||
      locked.reconcileReason === "capability_receipt_conflict" ||
      !["running", "succeeded"].includes(locked.status)
    )
      return;
    // A retried publication may only refresh settled billing metadata after
    // success. It must not overwrite the published output or advance epoch.
    if (locked.status === "succeeded") {
      // The caller settled before taking these locks. Its response may now
      // be older than another worker's committed ticket transition.
      const mirror = await lockedPublicationTicketMirror(tx, locked);
      if (mirror)
        await tx
          .update(studioNodeRuns)
          .set({ ...mirror, updatedAt: new Date() })
          .where(eq(studioNodeRuns.id, run.id));
      else if (locked.ticketId)
        console.warn("STUDIO PUBLICATION BILLING MIRROR NEEDS REVIEW", {
          runId: locked.id,
          code: "bound_ticket_unavailable",
        });
      // Ticketless/free success retains its own metadata unchanged. No caller
      // usage/provenance is accepted here either; retained receipt owns that.
      return;
    }

    if (await retainLicenseBlockedPublication(tx, locked)) return;
    const rows = await tx
      .update(studioNodeRuns)
      .set(values)
      .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running")))
      .returning();
    if (rows.length) await publishOutputInTransaction(tx, rows[0], graph);
  });
}

async function fencedSettle(run: RunRow, billing: BillingService, input: Parameters<typeof safeSettle>[1]) {
  await checkRunFinalization(run);
  return safeSettle(billing, input);
}

async function withRunFinalization<T>(run: RunRow, fn: () => Promise<T>): Promise<T> {
  if ((run.requestSnapshot as any)?.capability?.version !== 2) return fn();
  try {
    return await withCapabilityFinalizationFence(run.id, async () => {
      const [current] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).limit(1);
      if (
        !current ||
        current.reconcileReason === "capability_receipt_conflict" ||
        current.reconcileReason === "capability_fence_recovery_required"
      )
        throw new Error("Conflicting or unavailable producer outcome requires review");
      Object.assign(run, current); // stale loop snapshots cannot bypass a newly retained terminal receipt
      return fn();
    });
  } catch (error) {
    if (error instanceof CapabilityFenceRecoveryRequired)
      await db
        .update(studioNodeRuns)
        .set({
          status: "recovery_required",
          reconcileBlocked: true,
          reconcileReason: "capability_fence_recovery_required",
          errorMessage: "Finalization stopped; retained results and billing require review, do not resend",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(studioNodeRuns.id, run.id),
            sql`COALESCE(${studioNodeRuns.reconcileReason},'') <> 'capability_receipt_conflict'`,
          ),
        );
    throw error;
  }
}

async function checkRunFinalization(run: RunRow): Promise<void> {
  if ((run.requestSnapshot as any)?.capability?.version === 2) await checkCapabilityFinalizationFence(run.id);
}

async function finalizeFreeCapabilityRun(run: RunRow, billing: BillingService): Promise<void> {
  return withRunFinalization(run, () => finalizeFreeCapabilityRunInner(run, billing));
}

async function finalizeFreeCapabilityRunInner(run: RunRow, billing: BillingService): Promise<void> {
  const owner = "free-finalize:" + randomUUID();
  const claimed = await db
    .update(studioNodeRuns)
    .set({ claimedBy: owner, claimExpiresAt: new Date(Date.now() + 120000), updatedAt: new Date() })
    .where(
      and(
        eq(studioNodeRuns.id, run.id),
        inArray(studioNodeRuns.status, ["running", "recovery_required"]),
        sql`COALESCE(${studioNodeRuns.reconcileReason},'') NOT IN ('capability_receipt_conflict','output_publication_license_revoked')`,
        or(isNull(studioNodeRuns.claimedBy), sql`${studioNodeRuns.claimExpiresAt} < now()`),
      ),
    )
    .returning();
  if (!claimed.length) return;
  const heartbeat = setInterval(() => {
    void ownedStudioWork
      .child(() =>
        db
          .update(studioNodeRuns)
          .set({ claimExpiresAt: new Date(Date.now() + 120000) })
          .where(
            and(
              eq(studioNodeRuns.id, run.id),
              eq(studioNodeRuns.claimedBy, owner),
              inArray(studioNodeRuns.status, ["running", "recovery_required"]),
            ),
          )
          .catch(() => {}),
      )
      .catch((error) => console.error("STUDIO OWNED HEARTBEAT TRACKING FAILED", error));
  }, 20000);
  try {
    const receipt = readCapabilityReceipt(claimed[0].output);
    if (!receipt) throw new Error("Free result receipt is unavailable");
    const plan = await billing.getPlanState(run.userId).catch(() => null),
      expiresAt = plan?.planKey ? null : new Date(Date.now() + RETENTION_MS);
    const media = receipt.results.filter((r) => r.url);
    const stored = await db.select().from(studioAssets).where(eq(studioAssets.runId, run.id));
    const indices = new Set(stored.map(assetOutputIndex));
    for (const [index, result] of media.entries())
      if (!indices.has(index)) await storeOutputAsset(run, result.url!, index, expiresAt, result);
    await checkRunFinalization(run);
    await db.transaction(async (tx) => {
      const graph = await lockWorkflowForOutput(tx, run.workflowId);
      const [locked] = await tx
        .select()
        .from(studioNodeRuns)
        .where(eq(studioNodeRuns.id, run.id))
        .for("update")
        .limit(1);
      if (
        !graph ||
        !locked ||
        locked.reconcileReason === "capability_receipt_conflict" ||
        !["running", "recovery_required"].includes(locked.status) ||
        locked.claimedBy !== owner ||
        !locked.claimExpiresAt ||
        locked.claimExpiresAt <= new Date()
      )
        return;
      const assets = await tx.select().from(studioAssets).where(eq(studioAssets.runId, run.id));
      const present = new Set(assets.map(assetOutputIndex));
      if (media.some((_, index) => !present.has(index))) throw new Error("Free result media storage is incomplete");
      if (await retainLicenseBlockedPublication(tx, locked)) return;
      const [completed] = await tx
        .update(studioNodeRuns)
        .set({
          status: "succeeded",
          billingStatus: "none",
          creditsCharged: 0,
          usagePending: false,
          claimedBy: null,
          claimExpiresAt: null,
          reconcileBlocked: false,
          reconcileReason: null,
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.claimedBy, owner)))
        .returning();
      if (completed) await publishOutputInTransaction(tx, completed, graph);
    });
  } finally {
    clearInterval(heartbeat);
    await db
      .update(studioNodeRuns)
      .set({ claimedBy: null, claimExpiresAt: null })
      .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.claimedBy, owner)));
  }
}

async function capturedCapabilityRequest(
  run: RunRow,
  route: import("./capability-transport.js").CapabilityHttpRoute,
  body: { model: string; input: Record<string, unknown> },
): Promise<unknown> {
  const provider = providerFor(studioModel(run.modelId ?? "")!);
  if (!provider.requestCapability) throw new Error("Provider capability transport unavailable");
  let raw: unknown;
  let envelopeError: CapabilityEnvelopeError | undefined;
  try {
    raw = await provider.requestCapability(route, body);
  } catch (error) {
    if (!(error instanceof CapabilityEnvelopeError)) throw error;
    raw = error.raw;
    envelopeError = error;
  }

  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).for("update").limit(1);
    if (!locked) throw new Error("Run disappeared before response retention");
    const output = locked.output && typeof locked.output === "object" ? (locked.output as Record<string, unknown>) : {};
    await tx
      .update(studioNodeRuns)
      .set({ output: { ...output, capabilityRawV2: raw }, updatedAt: new Date() })
      .where(eq(studioNodeRuns.id, run.id));
  });
  if (envelopeError) throw envelopeError;
  return raw;
}

function persistedCapabilityDefinition(run: RunRow): {
  transport: CapabilityTransport;
  outputs: NonNullable<import("./capability-contract.js").CapabilityContract["outputs"]>;
} | null {
  const snapshot = run.requestSnapshot as Record<string, unknown> | null;
  const capability = snapshot?.capability as Record<string, unknown> | undefined;
  if (!capability) return null;
  if (
    snapshot?.provider !== "kie" ||
    snapshot.mode !== "kie-task" ||
    capability.version !== 2 ||
    capability.catalogModel !== run.modelId ||
    !capability.transport ||
    typeof capability.transport !== "object"
  )
    throw new Error("Invalid stored capability transport identity");
  const transport = capability.transport as CapabilityTransport;
  if (transport.id !== capability.transportId) throw new Error("Stored capability transport mismatch");
  return {
    transport,
    outputs: (capability.outputs ?? []) as NonNullable<
      import("./capability-contract.js").CapabilityContract["outputs"]
    >,
  };
}

async function readProviderTask(
  run: RunRow,
  options: { refreshUnknownUsage?: boolean } = {},
): Promise<{ data: any; receipt?: CapabilityTransportReceipt }> {
  const definition = persistedCapabilityDefinition(run);
  const provider = providerFor(studioModel(run.modelId ?? "")!);
  if (!definition) return { data: await provider.pollTask(run.kieTaskId!) };
  const existing = readCapabilityReceipt(run.output);
  // Publication reuses immutable results. Billing may re-read the same task only
  // when usage is still unknown; successful responses pass the usual receipt
  // identity/result/credit conflict checks before any settlement.
  if (existing && !(options.refreshUnknownUsage && run.kieCreditsConsumed === null && definition.transport.poll)) {
    return {
      data: {
        state: "success",
        creditsConsumed: run.kieCreditsConsumed === null ? null : Number(run.kieCreditsConsumed),
      },
      receipt: {
        taskId: existing.producer.taskId,
        state: "success",
        raw: existing.raw,
        credits: run.kieCreditsConsumed === null ? null : Number(run.kieCreditsConsumed),
        results: existing.results,
      },
    };
  }

  if (!provider.requestCapability) throw new Error("Provider does not implement reviewed capability transports");
  let receipt = await pollCapabilityTransport(definition, run.kieTaskId!, (route, body) =>
    capturedCapabilityRequest(run, route, body),
  );
  if (receipt.state === "fail" && existing) {
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(studioNodeRuns)
        .where(eq(studioNodeRuns.id, run.id))
        .for("update")
        .limit(1);
      if (!locked) return;
      const prior = locked.output as Record<string, unknown>;
      await tx
        .update(studioNodeRuns)
        .set({
          status: "recovery_required",
          outputInvalidated: locked.status === "succeeded" || locked.outputInvalidated,
          reconcileBlocked: true,
          reconcileReason: "capability_receipt_conflict",
          output: {
            ...prior,
            ...(!Object.hasOwn(prior, "capabilityReceiptConflictV2")
              ? { capabilityReceiptConflictV2: { state: "fail", raw: receipt.raw } }
              : {}),
          },
          updatedAt: new Date(),
        })
        .where(eq(studioNodeRuns.id, run.id));
    });
    throw new Error("Terminal failure conflicts with retained success; no automatic refund or publication");
  }

  if (receipt.state === "success") {
    const durable = await retainCapabilityReceipt(run, receipt),
      canonical = readCapabilityReceipt(durable.output)!;
    receipt = {
      ...receipt,
      raw: canonical.raw,
      results: canonical.results,
      taskId: canonical.producer.taskId,
      credits: durable.kieCreditsConsumed === null ? null : Number(durable.kieCreditsConsumed),
    };
  }

  const raw = receipt.raw as any;
  const failMsg =
    receipt.state === "fail"
      ? (raw?.data?.failMsg ?? raw?.data?.errorMessage ?? raw?.error?.message ?? raw?.msg)
      : undefined;
  return {
    data: {
      state: receipt.state,
      creditsConsumed: receipt.credits,
      ...(typeof failMsg === "string" ? { failMsg } : {}),
    },
    receipt,
  };
}

async function retainCapabilityReceipt(run: RunRow, receipt: CapabilityTransportReceipt): Promise<RunRow> {
  return withRunFinalization(run, () => retainCapabilityReceiptInner(run, receipt));
}

async function retainCapabilityReceiptInner(run: RunRow, receipt: CapabilityTransportReceipt): Promise<RunRow> {
  const snapshot = run.requestSnapshot as Record<string, unknown>;
  const retained = makeCapabilityReceipt(
    {
      runId: run.id,
      provider: String(snapshot.provider),
      model: run.modelId!,
      providerModel: String(snapshot.model),
      taskId: receipt.taskId,
      ...(snapshot.model === "gemini-omni-character"
        ? { imageSlotCount: ((snapshot.input as Record<string, unknown>)?.image_urls as unknown[])?.length as 1 | 2 }
        : {}),
    },
    receipt.raw,
    receipt.results,
  );
  const outcome = await db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).for("update").limit(1);
    if (!fresh) throw new Error("Run disappeared before receipt retention");
    const prior = fresh.output && typeof fresh.output === "object" ? (fresh.output as Record<string, unknown>) : {};
    const canonical = readCapabilityReceipt(prior);
    const conflict =
      canonical &&
      (parametersHash({ producer: canonical.producer, results: canonical.results }) !==
        parametersHash({ producer: retained.producer, results: retained.results }) ||
        (receipt.credits !== null &&
          fresh.kieCreditsConsumed !== null &&
          Number(fresh.kieCreditsConsumed) !== receipt.credits));
    if (conflict) {
      const [updated] = await tx
        .update(studioNodeRuns)
        .set({
          output: {
            ...prior,
            ...(!Object.hasOwn(prior, "capabilityReceiptConflictV2")
              ? { capabilityReceiptConflictV2: { receipt: retained, credits: receipt.credits } }
              : {}),
          },
          status: "recovery_required",
          outputInvalidated: fresh.status === "succeeded" || fresh.outputInvalidated,
          reconcileBlocked: true,
          reconcileReason: "capability_receipt_conflict",
          errorMessage: "Provider returned conflicting terminal results; review required",
          claimedBy: null,
          claimExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(studioNodeRuns.id, run.id))
        .returning();
      return { run: updated, conflict: true };
    }

    if (fresh.reconcileReason === "capability_receipt_conflict") return { run: fresh, conflict: true };
    const [updated] = await tx
      .update(studioNodeRuns)
      .set({
        ...(fresh.status === "queued" ? { status: "running" as const } : {}),
        output: { ...prior, [CAPABILITY_RECEIPT_KEY]: canonical ?? retained },
        ...(receipt.credits === null || fresh.kieCreditsConsumed !== null
          ? {}
          : { kieCreditsConsumed: String(receipt.credits) }),
        updatedAt: new Date(),
      })
      .where(eq(studioNodeRuns.id, run.id))
      .returning();
    return { run: updated ?? fresh, conflict: false };
  });
  if (outcome.conflict)
    throw new Error("Conflicting provider receipt retained privately; automatic publication blocked");
  return outcome.run;
}

// Local integration cutover: process only newly requested runs while retained
// incidents wait for their separately authorized reconciliation. Never a product gate.
const localRunSince =
  process.env.NODE_ENV === "development" && process.env.STUDIO_LOCAL_RUNS_SINCE
    ? new Date(process.env.STUDIO_LOCAL_RUNS_SINCE)
    : null;

if (localRunSince && !Number.isFinite(localRunSince.getTime())) throw new Error("Invalid local run boundary");

const localRunBoundary = () =>
  localRunSince
    ? and(
        sql`${studioNodeRuns.createdAt} >= ${localRunSince.toISOString()}`,
        process.env.STUDIO_LOCAL_EXCLUDED_QA_USER_ID
          ? sql`${studioNodeRuns.userId} <> ${process.env.STUDIO_LOCAL_EXCLUDED_QA_USER_ID}`
          : undefined,
      )
    : undefined;

async function pollKieTasks(deps: { billing: BillingService }): Promise<void> {
  const localMockOnly = process.env.STUDIO_MOCK_PROVIDER_LOCAL === "1" && process.env.NODE_ENV === "development";
  // A synchronous dispatch whose outcome was lost is never automatically sent
  // again. Preserve the run and make the uncertainty visible after its deadline.
  if (!localMockOnly && !localRunSince)
    await db
      .update(studioNodeRuns)
      .set({
        status: "recovery_required",
        reconcileBlocked: true,
        reconcileReason: "free_action_recovery_required",
        errorMessage: "Registration outcome needs recovery; do not resend",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(studioNodeRuns.status, "running"),
          sql`${studioNodeRuns.requestSnapshot}->'capability'->>'settlement' = 'documented-free-provider-action'`,
          sql`${studioNodeRuns.output}->'capabilityResultsV2' IS NULL`,
          sql`${studioNodeRuns.createdAt} < now()-interval '3 minutes'`,
        ),
      );
  const runs = await db
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        localRunBoundary(),
        localMockOnly && process.env.STUDIO_MOCK_QA_USER_ID
          ? eq(studioNodeRuns.userId, process.env.STUDIO_MOCK_QA_USER_ID)
          : undefined,
        localMockOnly
          ? sql`(${studioNodeRuns.kieTaskId} LIKE 'mock-%' OR ${studioNodeRuns.kieTaskId} LIKE 'mockv2-%' OR (${studioNodeRuns.userId} = 'soc-direct-local-qa-20261112' AND ${studioNodeRuns.kieTaskId} IS NULL AND ${studioNodeRuns.output}->'capabilityResultsV2' IS NOT NULL))`
          : undefined,
        or(
          eq(studioNodeRuns.status, "running"),
          and(
            eq(studioNodeRuns.status, "recovery_required"),
            sql`${studioNodeRuns.requestSnapshot}->'capability'->>'settlement' = 'documented-free-provider-action'`,
          ),
        ),
        sql`(${studioNodeRuns.kieTaskId} is not null OR ${studioNodeRuns.output}->'capabilityResultsV2' IS NOT NULL)`,
        sql`${studioNodeRuns.nodeType} <> 'preview'`,
        sql`COALESCE(${studioNodeRuns.reconcileReason},'') <> 'output_publication_license_revoked'`,
      ),
    )
    .orderBy(desc(studioNodeRuns.createdAt))
    .limit(25);
  for (const run of runs) {
    try {
      await withRunFinalization(run, async () => {
        // The candidate list was read before acquiring the per-run fence. Another
        // finalizer may have completed it while we waited. The fence refreshed
        // `run`; recheck the original eligibility before any provider/raw write.
        const freeRecovery = (run.requestSnapshot as any)?.capability?.settlement === "documented-free-provider-action";
        if (
          run.reconcileReason === "output_publication_license_revoked" ||
          (run.status !== "running" && !(freeRecovery && run.status === "recovery_required"))
        )
          return;
        if (freeRecovery) {
          if (readCapabilityReceipt(run.output))
            try {
              await finalizeFreeCapabilityRun(run, deps.billing);
            } catch {
              await db
                .update(studioNodeRuns)
                .set({
                  status: "recovery_required",
                  reconcileBlocked: true,
                  reconcileReason: "free_action_recovery_required",
                  errorMessage: "Registration result needs storage recovery; do not resend",
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(studioNodeRuns.id, run.id),
                    inArray(studioNodeRuns.status, ["running", "recovery_required"]),
                    sql`COALESCE(${studioNodeRuns.reconcileReason},'') NOT IN ('capability_receipt_conflict','capability_fence_recovery_required')`,
                  ),
                );
            }
          return;
        }

        try {
          const taskRead = await readProviderTask(run);
          const data = taskRead.data;
          const state = providerFor(studioModel(run.modelId ?? "")!).taskState(data);
          if (state === "fail") {
            try {
              await fencedSettle(run, deps.billing, {
                ticketId: run.ticketId!,
                outcome: "failed",
                providerRunId: run.kieTaskId ?? run.id,
              });
              await db
                .update(studioNodeRuns)
                .set({
                  status: "failed",
                  errorMessage: failureMessage(data.failMsg),
                  creditsCharged: 0,
                  billingStatus: "refunded",
                  updatedAt: new Date(),
                })
                .where(eq(studioNodeRuns.id, run.id));
            } catch (settleErr) {
              console.error("STUDIO SETTLE FAILED - reconcile pending", {
                runId: run.id,
                err: String((settleErr as any)?.message ?? settleErr),
              });
              await db
                .update(studioNodeRuns)
                .set({ billingStatus: "reconcile", updatedAt: new Date() })
                .where(eq(studioNodeRuns.id, run.id));
            }

            return;
          }

          if (state !== "success") return;
          if (taskRead.receipt) await retainCapabilityReceipt(run, taskRead.receipt);
          const usage = taskRead.receipt?.credits ?? providerFor(studioModel(run.modelId ?? "")!).creditsConsumed(data); // null = unknown -> pending_usage, never a guessed bill
          let settlement;
          try {
            // providerRunId is required on success so payments can dedupe across tickets.
            settlement = (
              await fencedSettle(run, deps.billing, {
                ticketId: run.ticketId!,
                outcome: "succeeded",
                actualKieCredits: usage ?? undefined,
                providerRunId: run.kieTaskId ?? run.id,
              })
            ).settlement;
          } catch (settleErr) {
            // Money state unknown: stay non-terminal, retry next cycle.
            console.error("STUDIO SETTLE FAILED - reconcile pending", {
              runId: run.id,
              err: String((settleErr as any)?.message ?? settleErr),
            });
            await db
              .update(studioNodeRuns)
              .set({ billingStatus: "reconcile", updatedAt: new Date() })
              .where(eq(studioNodeRuns.id, run.id));
            return;
          }

          const usagePending = settlement.status === "pending_usage";
          const plan = await deps.billing.getPlanState(run.userId).catch(() => null);
          const expiresAt = plan?.planKey ? null : new Date(Date.now() + RETENTION_MS);
          // Storage-blocked runs (quota): durable user-visible state, retried at
          // most every 15 min - storing a settled output is NOT a paid resend.
          if (run.storageBlocked && Date.now() - run.updatedAt.getTime() < 15 * 60 * 1000) return;
          const typedResults = taskRead.receipt?.results;
          const mediaResults = typedResults?.filter((r) => r.url);
          const urls = mediaResults
            ? mediaResults.map((r) => r.url!)
            : providerFor(studioModel(run.modelId ?? "")!).outputUrls(data);
          const stored = await db
            .select({ key: studioAssets.objectKey })
            .from(studioAssets)
            .where(eq(studioAssets.runId, run.id));
          const storedIdx = new Set(
            stored.map((r) => {
              const m = /\/(\d+)\.[a-z0-9]+$/.exec(r.key);
              return m ? Number(m[1]) : -1;
            }),
          );
          try {
            for (let index = 0; index < urls.length; index++) {
              if (!storedIdx.has(index))
                await storeOutputAsset(run, urls[index], index, expiresAt, mediaResults?.[index]); // throws -> retried next poll
            }
          } catch (storeErr) {
            if (storeErr instanceof ProviderOutputRejected) {
              await db
                .update(studioNodeRuns)
                .set({
                  status: "recovery_required",
                  reconcileBlocked: true,
                  reconcileReason: "provider_output_media_rejected",
                  errorMessage:
                    "Provider output could not be published as the declared media type. Received bytes and actual usage are retained. Do not resend automatically.",
                  creditsCharged: settlement.creditsCharged,
                  kieCreditsConsumed: usage === null ? null : String(usage),
                  kieCreditsProvenance: usage === null ? null : "provider_rendered",
                  usagePending,
                  billingStatus: settlement.status,
                  updatedAt: new Date(),
                })
                .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running")));
              return;
            }

            if (storeErr instanceof ProviderOutputUnavailable) {
              // One probe slot is occupied by another inspection: contention,
              // not a fault. Retry on the next cycle, no user-visible state.
              if (storeErr.reason === "probe_busy") throw storeErr;
              // No probe configured, or the probe cannot run its contained
              // worker. Left alone this retries on every poll forever, with the
              // run still looking like it is generating and nothing telling the
              // operator why. Same durable shape as a storage-quota block:
              // visible message, slow retry, cleared automatically once
              // admission works again (storing a settled output is never a
              // paid resend).
              console.error("STUDIO OUTPUT STORE BLOCKED - contained probe unavailable", {
                runId: run.id,
                reason: storeErr.reason,
              });
              await db
                .update(studioNodeRuns)
                .set({
                  storageBlocked: true,
                  errorMessage:
                    "生成結果を保存できませんでした。実使用量のみ課金されています。自動で保存を再試行します。",
                  updatedAt: new Date(),
                })
                .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running")));
              return;
            }

            if (storeErr instanceof StudioError && storeErr.code === "storage_quota_exceeded") {
              await db
                .update(studioNodeRuns)
                .set({
                  storageBlocked: true,
                  errorMessage:
                    "ストレージ容量が不足しているため生成結果を保存できません。容量を空けると自動で保存されます。課金は確定済みの実費のみです。",
                  updatedAt: new Date(),
                })
                .where(eq(studioNodeRuns.id, run.id));
              return;
            }

            throw storeErr;
          }

          if (run.nodeType === "image") {
            const images = await db
              .select({ id: studioAssets.id })
              .from(studioAssets)
              .where(and(eq(studioAssets.runId, run.id), eq(studioAssets.kind, "image")));
            settlement = (
              await fencedSettle(run, deps.billing, {
                ticketId: run.ticketId!,
                outcome: "succeeded",
                actualKieCredits: usage ?? undefined,
                providerRunId: run.kieTaskId ?? run.id,
                successfulImages: images.length,
              })
            ).settlement;
          }

          if (run.storageBlocked)
            await db
              .update(studioNodeRuns)
              .set({ storageBlocked: false, errorMessage: null })
              .where(eq(studioNodeRuns.id, run.id));
          await publishSucceededRun(run, {
            status: "succeeded",
            creditsCharged: settlement.creditsCharged,
            kieCreditsConsumed: usage === null ? null : String(usage),
            kieCreditsProvenance: usage === null ? null : "provider_rendered",
            usagePending,
            billingStatus: settlement.status,
            storageBlocked: false,
            errorMessage: null,
            updatedAt: new Date(),
          });
        } catch (e) {
          console.error("studio run poll failed (will retry)", run.id, e);
        }
      });
    } catch (error) {
      console.error("Capability finalization blocked; retained without resend", run.id, error);
    }
  }
}

// Durable sync-chat executor. A completed receipt is durable BEFORE billing.
// An expired dispatch claim is never renewed and never silently redispatched.
const executorId = randomUUID();
const LLM_CLAIM_MS = 60_000;
const LLM_CLAIM_HEARTBEAT_MS = 15_000;
let executorDraining = false;

// Same lock ordering as publishSucceededRun: workflow, then run. The row lock
// fences settlement AND publication, not just output. A stale worker cannot
// settle, mutate error state, or publish after another executor reclaimed it.
async function withLlmClaim(
  run: RunRow,
  owner: string,
  fn: (tx: any, locked: RunRow, graph: any) => Promise<void>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"llm:" + run.id},0))`);
    const graph = await lockWorkflowForOutput(tx, run.workflowId);
    if (!graph) return false;
    const [locked] = await tx
      .select()
      .from(studioNodeRuns)
      .where(
        and(
          eq(studioNodeRuns.id, run.id),
          eq(studioNodeRuns.status, "running"),
          eq(studioNodeRuns.claimedBy, owner),
          sql`${studioNodeRuns.claimExpiresAt} > now()`,
        ),
      )
      .for("update")
      .limit(1);
    if (!locked) return false;
    await fn(tx, locked, graph);
    return true;
  });
}

// Money fence: exclusive per run, but NO workflow/run/user/ticket row locks
// are held by this connection while BillingService uses its own transaction.
// Reclaim and every LLM write take the same advisory fence. Admission does not
// need it. Billing returns (and releases its user/ticket locks) BEFORE output
// publication obtains workflow/run locks, avoiding reverse row-lock ordering.
async function settleLlmIntent(run: RunRow, owner: string, billing: BillingService): Promise<any | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"llm:" + run.id},0))`);
    const [current] = await tx
      .select()
      .from(studioNodeRuns)
      .where(
        and(
          eq(studioNodeRuns.id, run.id),
          eq(studioNodeRuns.status, "running"),
          eq(studioNodeRuns.claimedBy, owner),
          sql`${studioNodeRuns.claimExpiresAt}>now()`,
        ),
      )
      .limit(1);
    if (!current) return null;
    const receipt = current.output as any,
      intent = current.llmTerminalIntent as any;
    const complete = hasCompletedLlmPayload(receipt);
    // Nonpublishable usage is evidence for operator review, not authority for a new charge policy.
    const knownFailure = intent?.outcome === "failed";
    const { settlement } = await safeSettle(billing, {
      ticketId: current.ticketId!,
      outcome: knownFailure ? "failed" : "succeeded",
      actualKieCredits: complete && !knownFailure ? (receipt.actualProviderCredits ?? undefined) : undefined,
      providerRunId: current.id,
    });
    return { settlement, complete: !!complete, knownFailure };
  });
}

async function finalizeLlmIntent(run: RunRow, owner: string, billing: BillingService): Promise<void> {
  // Errors propagate: completed receipts and refusal intent were already
  // committed separately. A SQL publication failure must roll back publication
  // only, never erase or downgrade the durable terminal intent.
  const result = await settleLlmIntent(run, owner, billing);
  if (!result) return;
  await withLlmClaim(run, owner, async (tx, locked, graph) => {
    const receipt = locked.output as any,
      intent = locked.llmTerminalIntent as any;
    const succeeded = result.complete && !result.knownFailure;
    const { settlement } = result;
    if (succeeded && (await retainLicenseBlockedPublication(tx, locked))) return;
    const [published] = await tx
      .update(studioNodeRuns)
      .set({
        status: succeeded ? "succeeded" : result.knownFailure ? "failed" : "recovery_required",
        creditsCharged: settlement.creditsCharged,
        billingStatus: settlement.status,
        usagePending: settlement.status === "pending_usage",
        ...(["success", "nonpublishable"].includes(receipt?.providerTerminalState)
          ? {
              kieCreditsConsumed: receipt.actualProviderCredits == null ? null : String(receipt.actualProviderCredits),
              kieCreditsProvenance:
                receipt.actualProviderCredits == null ? null : (receipt.kieCreditsProvenance ?? "derived_token_rates"),
            }
          : {}),
        errorMessage: succeeded
          ? null
          : result.knownFailure
            ? intent.message
            : receipt?.providerTerminalState === "nonpublishable"
              ? "プロバイダの応答は終了しましたが、完成した回答として表示できません。受信内容と使用量は保持しています。自動で再生成はしません。再実行すると別の生成になり、料金がかかる場合があります。"
              : "応答の受信が中断され、生成結果の確認が必要です。プロバイダが処理を続けている可能性があります。自動で再生成はしません。料金は未確定です。再実行すると別の生成になり、料金がかかる場合があります。",
        claimedBy: null,
        claimExpiresAt: null,
        reconcileAttempts: 0,
        reconcileBlocked: !succeeded && !result.knownFailure,
        reconcileNextAt: null,
        reconcileReason:
          !succeeded && !result.knownFailure
            ? receipt?.providerTerminalState === "nonpublishable"
              ? "llm_completed_nonpublishable:operator_review"
              : "llm_outcome_unknown:operator_review"
            : null,
        updatedAt: new Date(),
      })
      .where(eq(studioNodeRuns.id, locked.id))
      .returning();
    if (succeeded) await publishOutputInTransaction(tx, published, graph);
  });
}

async function deferLlmFinalization(run: RunRow, owner: string, error: unknown): Promise<void> {
  const raw = error as { code?: string; statusCode?: number };
  const permanent =
    typeof raw.statusCode === "number" &&
    raw.statusCode >= 400 &&
    raw.statusCode < 500 &&
    raw.statusCode !== 408 &&
    raw.statusCode !== 429;
  const code = typeof raw.code === "string" && /^[a-z0-9_]{1,80}$/i.test(raw.code) ? raw.code : "finalization_error";
  await withLlmClaim(run, owner, async (tx, locked) => {
    const attempts = locked.reconcileAttempts + 1;
    const blocked = permanent || attempts >= 6;
    await tx
      .update(studioNodeRuns)
      .set({
        reconcileAttempts: attempts,
        reconcileBlocked: blocked,
        reconcileNextAt: blocked ? null : new Date(Date.now() + Math.min(3600, 60 * 2 ** Math.min(attempts, 6)) * 1000),
        reconcileReason: "llm_finalization_" + (blocked ? "blocked:" : "retry:") + code,
        claimedBy: null,
        claimExpiresAt: new Date(0),
        updatedAt: new Date(),
      })
      .where(eq(studioNodeRuns.id, locked.id));
    if (!recoveryContext())
      console.error(blocked ? "STUDIO LLM FINALIZATION BLOCKED" : "STUDIO LLM FINALIZATION DEFERRED", {
        runId: locked.id,
        attempts,
        code,
      });
  });
}

export async function recoverOrphanedLlmRuns(deps: { billing: BillingService }): Promise<void> {
  const candidates = await db
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.status, "running"),
        eq(studioNodeRuns.nodeType, "llm"),
        isNull(studioNodeRuns.kieTaskId),
        eq(studioNodeRuns.reconcileBlocked, false),
        or(isNull(studioNodeRuns.reconcileNextAt), sql`${studioNodeRuns.reconcileNextAt} <= now()`),
        // A claimless legacy row is eligible only during controlled cutover after
        // the old API drained. Never start the worker alongside old running code.
        or(
          sql`${studioNodeRuns.claimExpiresAt} < now()`,
          and(isNull(studioNodeRuns.claimedBy), sql`${studioNodeRuns.updatedAt} < now()-interval '3 minutes'`),
        ),
      ),
    )
    .limit(recoveryContext()?.cap ?? 10);
  for (const run of candidates) {
    const claimed = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"llm:" + run.id},0))`);
      return tx
        .update(studioNodeRuns)
        .set({ claimedBy: executorId, claimExpiresAt: new Date(Date.now() + LLM_CLAIM_MS) })
        .where(
          and(
            eq(studioNodeRuns.id, run.id),
            eq(studioNodeRuns.status, "running"),
            or(
              sql`${studioNodeRuns.claimExpiresAt} < now()`,
              and(isNull(studioNodeRuns.claimedBy), sql`${studioNodeRuns.updatedAt} < now()-interval '3 minutes'`),
            ),
          ),
        )
        .returning();
    });
    if (!claimed.length) continue;
    const counts = recoveryContext()?.lanes.llm;
    if (counts) counts.attempted++;
    try {
      await finalizeLlmIntent(claimed[0], executorId, deps.billing);
    } catch (error) {
      if (counts) {
        counts.failed++;
        if ((error as { code?: string })?.code === "provider_run_already_charged") counts.integrityConflicts++;
      }

      await deferLlmFinalization(claimed[0], executorId, error);
    }

    if (counts) {
      const [fresh] = await db
        .select({ status: studioNodeRuns.status })
        .from(studioNodeRuns)
        .where(eq(studioNodeRuns.id, run.id));
      if (fresh && ["succeeded", "failed"].includes(fresh.status)) counts.completed++;
    }
  }
}

async function runLlmQueueOwnedBody(deps: { billing: BillingService }): Promise<void> {
  const mockQa =
    process.env.STUDIO_MOCK_PROVIDER_LOCAL === "1" && process.env.NODE_ENV === "development"
      ? process.env.STUDIO_MOCK_QA_USER_ID
      : undefined;
  if (
    !studioRunsEnabled() ||
    executorDraining ||
    (process.env.STUDIO_EXECUTOR_ROLE !== "llm" && !mockQa && !localRunSince)
  )
    return;
  const queued = await db
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        localRunBoundary(),
        mockQa ? eq(studioNodeRuns.userId, mockQa) : undefined,
        eq(studioNodeRuns.status, "queued"),
        eq(studioNodeRuns.nodeType, "llm"),
        isNull(studioNodeRuns.kieTaskId),
      ),
    )
    .orderBy(studioNodeRuns.createdAt)
    .limit(1);
  for (const run of queued) {
    if (executorDraining) break;
    const claimed = await db
      .update(studioNodeRuns)
      .set({
        status: "running",
        claimedBy: executorId,
        claimExpiresAt: new Date(Date.now() + LLM_CLAIM_MS),
        updatedAt: new Date(),
      })
      .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "queued")))
      .returning();
    if (!claimed.length) continue;
    const heartbeat = setInterval(() => {
      void ownedStudioWork
        .child(() =>
          db
            .update(studioNodeRuns)
            .set({ claimExpiresAt: new Date(Date.now() + LLM_CLAIM_MS) })
            .where(
              and(
                eq(studioNodeRuns.id, run.id),
                eq(studioNodeRuns.status, "running"),
                eq(studioNodeRuns.claimedBy, executorId),
                sql`${studioNodeRuns.claimExpiresAt} > now()`,
              ),
            )
            .catch((error) => console.error("STUDIO LLM HEARTBEAT FAILED", run.id, error)),
        )
        .catch((error) => console.error("STUDIO OWNED HEARTBEAT TRACKING FAILED", error));
    }, LLM_CLAIM_HEARTBEAT_MS);
    try {
      const snapshot = run.requestSnapshot as {
        nativeFunctionTransport?: unknown;
        modelId?: string;
        endpoint?: string;
        providerId?: string;
        prompt?: string;
        images?: string[];
        media?: { kind?: string; asset?: string }[];
        settings?: LlmRunSettings;
      } | null;
      // Legacy snapshots (pre-registry dispatch) carry endpoint+providerId;
      // resolve them through the registry so a queued deepseek run survives.
      const chatDef = snapshot?.modelId
        ? chatModel(snapshot.modelId)
        : snapshot?.providerId
          ? CHAT_MODELS.find((m) => m.providerId === snapshot.providerId && m.baseUrl === snapshot.endpoint)
          : undefined;
      if (!chatDef || !snapshot?.prompt)
        throw new StudioError(400, "invalid_request", "LLM実行の内容を復元できませんでした。");
      if (!nativeSnapshotMatches(chatDef.id, snapshot.settings, snapshot.nativeFunctionTransport))
        throw new StudioError(
          400,
          "invalid_request",
          "Native transport snapshot does not match explicit function mode",
        );
      // Stale promotional rates never execute (review 2026-11-09): the owner
      // ended the rate's validity, so any derived charge would be unverifiable.
      if (!llmRatesCurrent(chatDef))
        throw new StudioError(
          400,
          "rates_expired",
          "このモデルの料金レートは提供元の掲示期限を過ぎたため、現在は実行できません。",
        );
      // Typed media refs (current shape: ordered {kind, asset://id}); legacy
      // image-only snapshots (images: asset://...) replay as image refs.
      const LLM_KINDS = ["image", "video", "audio", "document"] as const;
      const rawMedia = snapshot.media?.length
        ? snapshot.media.map((m) => ({
            kind: typeof m?.kind === "string" ? m.kind : "",
            asset: typeof m?.asset === "string" ? m.asset : "",
          }))
        : (snapshot.images ?? []).map((u) => ({ kind: "image", asset: typeof u === "string" ? u : "" }));
      const mediaRefs: { kind: LlmMediaInputKind; id: string }[] = [];
      for (const m of rawMedia) {
        const id = m.asset.startsWith("asset://") ? m.asset.slice(8) : "";
        if (!id || !(LLM_KINDS as readonly string[]).includes(m.kind))
          throw new StudioError(400, "invalid_request", "LLM実行のメディアを復元できませんでした。");
        mediaRefs.push({ kind: m.kind as LlmMediaInputKind, id });
      }

      // Registry gate again at dispatch (a snapshot could predate a support
      // change): the model must still document every queued media kind.
      for (const m of mediaRefs) {
        if (!chatDef.mediaInputs.includes(m.kind))
          throw new StudioError(
            400,
            "unsupported_media",
            `このLLMモデルは${LLM_MEDIA_RULE_BY_KIND[m.kind].label}入力に対応していません。`,
          );
      }

      const mediaIds = mediaRefs.map((m) => m.id);
      const mediaAssets = mediaIds.length
        ? await db.select().from(studioAssets).where(inArray(studioAssets.id, mediaIds))
        : [];
      if (mediaAssets.length !== mediaIds.length || mediaAssets.some((a) => a.userId !== run.userId || a.stale))
        throw new StudioError(400, "invalid_request", "LLM実行のメディアを復元できませんでした。");
      const byId = new Map(mediaAssets.map((a) => [a.id, a]));
      // Kind honesty at dispatch: the stored asset's actual kind must match
      // the queued ref's declared kind (a swapped/tampered ref fails closed).
      for (const m of mediaRefs) {
        if (byId.get(m.id)!.kind !== m.kind)
          throw new StudioError(400, "invalid_request", "LLM実行のメディア種別が一致しませんでした。");
      }

      // Order-preserving fresh signing: provider message parts follow the
      // snapshot's exact media order (role order, then edge order).
      const mediaInputs = await Promise.all(
        mediaRefs.map(async (m) => ({
          kind: m.kind,
          mimeType: byId.get(m.id)!.contentType,
          url: await signedGetUrl(byId.get(m.id)!.objectKey, 3600),
        })),
      );
      const provider = providerFor(studioModel(run.modelId ?? "")!);
      const {
        text,
        thoughtSummary,
        functionCalls: returnedCalls,
        usage,
        providerCredits,
        privateEvidence,
      } = await withRunLicenseDispatch(run, deps.billing, () =>
        provider.chatCompletion(chatDef.id, snapshot.prompt!, mediaInputs, snapshot.settings),
      );
      const functionCalls = returnedCalls === undefined ? [] : validateReturnedLlmCalls(returnedCalls);
      if (typeof text !== "string" || (!text.trim() && !functionCalls.length))
        throw new Error("empty provider completion");
      // Settlement derives from the registry mode ONLY (review 2026-11-09):
      //  - provider-credits: the provider-rendered charge, or null when
      //    absent/invalid - NEVER falls through to token math. An explicitly
      //    reported 0 is a reported charge, distinct from absent.
      //  - token-rates: exact rate-card derivation from strictly parsed usage;
      //    a missing required cached field already nulled the usage.
      // Either way, null -> settlement pending_usage (never a guess).
      const usesProviderTotal = chatDef.settlement.kind === "provider-credits" || llmUsesTools(snapshot.settings);
      const actualProviderCredits = usesProviderTotal
        ? providerCredits
        : usage
          ? provider.llmCreditsForUsage(chatDef.id, usage)
          : null;
      // No partial streaming buffer reaches output. This receipt represents
      // the provider adapter's completed response, not a guessed reconstruction.
      const receipt = {
        text,
        ...(functionCalls.length ? { functionCalls } : {}),
        ...(snapshot.settings?.wire?.include_thoughts === true &&
        typeof thoughtSummary === "string" &&
        thoughtSummary.trim()
          ? { thoughtSummary }
          : {}),
        tokenUsage: usage ?? undefined,
        actualProviderCredits,
        providerTerminalState: "success",
        receivedAt: new Date().toISOString(),
        kieCreditRateSource: provider.llmRateSource(chatDef.id),
        kieCreditsProvenance:
          actualProviderCredits == null ? null : usesProviderTotal ? "provider_rendered" : "derived_token_rates",
      };
      const retainedOutput =
        functionCalls.length || privateEvidence !== undefined
          ? {
              ...receipt,
              [CAPABILITY_RECEIPT_KEY]: makeCapabilityReceipt(
                {
                  runId: run.id,
                  provider: "kie",
                  model: run.modelId!,
                  providerModel:
                    nativeFunctionRoute(chatDef.id, snapshot.settings)?.providerModel ?? chatDef.providerId,
                  taskId: null,
                },
                { functionCalls, ...(privateEvidence !== undefined ? { privateEvidence } : {}) },
                functionCalls.length
                  ? [
                      {
                        name: "function_calls",
                        index: 0,
                        kind: "structured",
                        primary: true,
                        value: functionCalls.map(({ name, arguments: argumentsValue }) => ({
                          name,
                          arguments: argumentsValue,
                        })),
                        publicValue: functionCalls.map(({ name, arguments: argumentsValue }) => ({
                          name,
                          arguments: argumentsValue,
                        })),
                      },
                    ]
                  : [],
              ),
            }
          : receipt;
      const persisted = await withLlmClaim(run, executorId, async (tx) => {
        await tx
          .update(studioNodeRuns)
          .set({ output: retainedOutput, updatedAt: new Date() })
          .where(eq(studioNodeRuns.id, run.id));
      });
      if (persisted) await finalizeLlmIntent(run, executorId, deps.billing);
      else console.error("STUDIO LLM RESPONSE FENCED - expired dispatch ownership", run.id);
    } catch (error) {
      if (error instanceof ProviderCompletedNonpublishable) {
        const provider = providerFor(studioModel(run.modelId ?? "")!);
        const snapDef =
          chatModel((run.requestSnapshot as any)?.modelId ?? "") ??
          CHAT_MODELS.find(
            (m) =>
              m.providerId === (run.requestSnapshot as any)?.providerId &&
              m.baseUrl === (run.requestSnapshot as any)?.endpoint,
          );
        // Registry-mode settlement only: provider-credits models settle from
        // the response's credits_consumed (carried on the error when parsed);
        // token-rates models derive from strictly parsed usage. Never fall
        // through across modes.
        const requiresTotal =
          llmUsesTools((run.requestSnapshot as any)?.settings) || snapDef?.settlement.kind === "provider-credits";
        const derived =
          !requiresTotal && snapDef?.settlement.kind === "token-rates" && error.usage
            ? provider.llmCreditsForUsage(snapDef.id, error.usage)
            : null;
        const actualProviderCredits = requiresTotal ? ((error as any)?.providerCredits ?? null) : derived;
        const receipt = {
          providerTerminalState: "nonpublishable",
          partialText: error.partialText,
          terminalReason: error.reason,
          tokenUsage: error.usage ?? undefined,
          actualProviderCredits,
          receivedAt: new Date().toISOString(),
          kieCreditsProvenance:
            actualProviderCredits == null ? null : derived != null ? "derived_token_rates" : "provider_rendered",
        };
        const privateOutput =
          error.privateEvidence !== undefined
            ? {
                ...receipt,
                [CAPABILITY_RECEIPT_KEY]: makeCapabilityReceipt(
                  {
                    runId: run.id,
                    provider: "kie",
                    model: run.modelId!,
                    providerModel:
                      nativeFunctionRoute(run.modelId!, (run.requestSnapshot as any)?.settings)?.providerModel ??
                      snapDef!.providerId,
                    taskId: null,
                  },
                  { privateEvidence: error.privateEvidence },
                  [],
                ),
              }
            : receipt;
        await withLlmClaim(run, executorId, async (tx) => {
          await tx
            .update(studioNodeRuns)
            .set({ output: privateOutput, updatedAt: new Date() })
            .where(eq(studioNodeRuns.id, run.id));
        });
        try {
          await finalizeLlmIntent(run, executorId, deps.billing);
        } catch (finalError) {
          await deferLlmFinalization(run, executorId, finalError);
        }

        continue;
      }

      // Store definite terminal failure BEFORE attempting money. A transient
      // settle failure/restart must never convert a refusal into unknown usage.
      const refused = error instanceof StudioError || providerFor(studioModel(run.modelId ?? "")!).isRejection(error);
      let receiptPresent = false;
      await withLlmClaim(run, executorId, async (tx, locked) => {
        receiptPresent = ["success", "nonpublishable"].includes((locked.output as any)?.providerTerminalState);
        if (receiptPresent) return;
        if (refused)
          await tx
            .update(studioNodeRuns)
            .set({
              llmTerminalIntent: {
                outcome: "failed",
                message: failureMessage(String((error as any)?.message ?? error)),
                recordedAt: new Date().toISOString(),
              },
              updatedAt: new Date(),
            })
            .where(eq(studioNodeRuns.id, run.id));
      });
      // A completed receipt finalization error is retried after expiry. Do not
      // re-enter publication immediately or overwrite its intent in this catch.
      if (!receiptPresent) {
        try {
          await finalizeLlmIntent(run, executorId, deps.billing);
        } catch (settleError) {
          await deferLlmFinalization(run, executorId, settleError);
        }
      } else await deferLlmFinalization(run, executorId, error);
    } finally {
      clearInterval(heartbeat);
    }
  }
}

// Queued KIE-task starts whose provider acceptance is unknown past the grace
// window: settle into pending_usage (a CLEAR reconcile state), then terminal
// failed. If settle itself fails the run stays non-terminal for retry.
// Billing follow-through only - no resend, no new paid dispatch.
export async function reconcileUncertainStarts(deps: { billing: BillingService }): Promise<void> {
  const stale = await db
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.status, "queued"),
        sql`${studioNodeRuns.nodeType} <> 'llm'`,
        sql`${studioNodeRuns.nodeType} <> 'preview'`,
        sql`${studioNodeRuns.kieTaskId} is null`,
        sql`${studioNodeRuns.createdAt} < now() - interval '15 minutes'`,
        recoveryContext()
          ? sql`COALESCE(${studioNodeRuns.requestSnapshot}->'capability'->>'settlement','') <> 'documented-free-provider-action'`
          : undefined,
      ),
    )
    .limit(recoveryContext()?.cap ?? 10);
  for (const run of stale) {
    if ((run.requestSnapshot as any)?.capability?.settlement === "documented-free-provider-action") continue;
    const counts = recoveryContext()?.lanes.uncertain;
    if (counts) counts.attempted++;
    try {
      await safeSettle(deps.billing, {
        ticketId: run.ticketId!,
        outcome: "succeeded",
        actualKieCredits: undefined,
        providerRunId: run.id,
      });
      await db
        .update(studioNodeRuns)
        .set({
          status: "failed",
          usagePending: true,
          billingStatus: "pending_usage",
          errorMessage:
            "生成開始の結果を確認できませんでした。プロバイダ側で受理された可能性があるため照合が必要です。クレジットは請求されていません。",
          updatedAt: new Date(),
        })
        .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "queued")));
      if (counts) counts.completed++;
      if (!counts)
        console.error("STUDIO RUN START UNRECONCILED - manual usage reconciliation needed; no automatic resend", {
          runId: run.id,
        });
    } catch (settleErr) {
      if (counts) {
        counts.failed++;
        if ((settleErr as { code?: string })?.code === "provider_run_already_charged") counts.integrityConflicts++;
      }

      if (!counts)
        console.error("STUDIO SETTLE FAILED - reconcile pending", {
          runId: run.id,
          err: String((settleErr as any)?.message ?? settleErr),
        });
      await db
        .update(studioNodeRuns)
        .set({ billingStatus: "reconcile", updatedAt: new Date() })
        .where(eq(studioNodeRuns.id, run.id));
    }
  }
}

// Durable billing follow-through: runs whose money state never cleared
// (settle transport failure) or whose usage was unknown get retried here.
// Read-only on the provider for usage re-read; no new paid tasks.
export async function reconcileBilling(deps: { billing: BillingService }): Promise<void> {
  // 1) settle retries after transport failure (outcome derived from run state)
  const stuck = await db
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.billingStatus, "reconcile"),
        eq(studioNodeRuns.reconcileBlocked, false),
        or(isNull(studioNodeRuns.reconcileNextAt), sql`${studioNodeRuns.reconcileNextAt} <= now()`),
        isNull(studioNodeRuns.claimedBy),
        sql`${studioNodeRuns.nodeType} <> 'preview'`,
        sql`${studioNodeRuns.updatedAt} < now() - interval '1 minute'`,
      ),
    )
    .limit(10);
  for (const run of stuck) {
    try {
      await withRunFinalization(run, async () => {
        if (
          run.billingStatus !== "reconcile" ||
          run.reconcileBlocked ||
          (run.reconcileNextAt && run.reconcileNextAt > new Date())
        )
          return;
        if ((run.requestSnapshot as any)?.capability?.settlement === "documented-free-provider-action") return;
        try {
          // Ticketless/unknown ticket: never call settleGeneration with undefined.
          // Audit all monetary/provider evidence before classifying a fixture as
          // never billed. Ambiguous rows retain reconcile and escalate durably.
          const classification = await db.transaction(async (tx) => {
            const [locked] = await tx
              .select()
              .from(studioNodeRuns)
              .where(eq(studioNodeRuns.id, run.id))
              .for("update")
              .limit(1);
            if (
              !locked ||
              locked.billingStatus !== "reconcile" ||
              locked.reconcileBlocked ||
              (locked.reconcileNextAt && locked.reconcileNextAt > new Date())
            )
              return "skip";
            const ticket = await tx.execute(
              sql`SELECT id FROM studio_billing_tickets WHERE id::text=${locked.ticketId ?? ""} LIMIT 1`,
            );
            if (ticket.length) return "ticket";
            const evidence = await tx.execute(sql`SELECT
          EXISTS(SELECT 1 FROM studio_billing_quotes WHERE id::text=${locked.quoteId ?? ""} OR (user_id=${locked.userId} AND workflow_id=${locked.workflowId} AND node_id=${locked.nodeId})) AS quote,
          EXISTS(SELECT 1 FROM studio_billing_tickets WHERE provider_run_id=${locked.id}) AS ticket,
          EXISTS(SELECT 1 FROM studio_billing_ledger WHERE ref_id IN (${locked.id},${locked.ticketId ?? ""},${locked.quoteId ?? ""}) OR metadata->>'runId'=${locked.id} OR metadata->>'providerRunId'=${locked.id}) AS ledger`);
            const ev = evidence[0];
            const none =
              !locked.ticketId &&
              !locked.quoteId &&
              !locked.kieTaskId &&
              locked.kieCreditsConsumed === null &&
              !locked.kieCreditsProvenance &&
              !locked.usagePending &&
              locked.creditsCharged === 0 &&
              !locked.output &&
              locked.status === "failed" &&
              !ev.quote &&
              !ev.ticket &&
              !ev.ledger;
            if (none) {
              await tx
                .update(studioNodeRuns)
                .set({
                  billingStatus: "none",
                  reconcileReason: "no_quote_ticket_task_usage_or_ledger",
                  reconcileNextAt: null,
                  updatedAt: new Date(),
                })
                .where(eq(studioNodeRuns.id, locked.id));
              return "skip";
            }

            const attempts = locked.reconcileAttempts + 1;
            await tx
              .update(studioNodeRuns)
              .set({
                reconcileAttempts: attempts,
                reconcileBlocked: attempts >= 6,
                reconcileNextAt: new Date(Date.now() + Math.min(3600, 60 * 2 ** Math.min(attempts, 6)) * 1000),
                reconcileReason: "missing_ticket_with_unresolved_evidence",
                updatedAt: new Date(),
              })
              .where(eq(studioNodeRuns.id, locked.id));
            if (attempts >= 6)
              console.error("STUDIO RECONCILE BLOCKED - missing ticket needs operator review", locked.id);
            return "skip";
          });
          if (classification !== "ticket") return;
          if (run.kieTaskId) {
            const data = (await readProviderTask(run, { refreshUnknownUsage: true })).data;
            const state = providerFor(studioModel(run.modelId ?? "")!).taskState(data);
            if (state !== "success" && state !== "fail") return; // provider undecided; poll loop owns it
            const usage =
              state === "success" ? providerFor(studioModel(run.modelId ?? "")!).creditsConsumed(data) : undefined;
            const { settlement } = await fencedSettle(run, deps.billing, {
              ticketId: run.ticketId!,
              outcome: state === "success" ? "succeeded" : "failed",
              actualKieCredits: usage ?? undefined,
              providerRunId: run.kieTaskId,
            });
            await db
              .update(studioNodeRuns)
              .set({
                billingStatus: settlement.status,
                creditsCharged: settlement.creditsCharged,
                usagePending: settlement.status === "pending_usage",
                ...(state === "fail" ? { status: "failed", errorMessage: failureMessage(data.failMsg) } : {}),
                updatedAt: new Date(),
              })
              .where(eq(studioNodeRuns.id, run.id));
          } else {
            // No provider task (LLM or never-accepted start): refund is the safe
            // terminal money state only when the run actually failed; LLM successes
            // settle succeeded with unknown usage.
            const succeeded = !!run.output;
            const { settlement } = await fencedSettle(run, deps.billing, {
              ticketId: run.ticketId!,
              outcome: succeeded ? "succeeded" : "failed",
              actualKieCredits: undefined,
              providerRunId: run.id,
            });
            const billingValues = {
              billingStatus: settlement.status,
              creditsCharged: settlement.creditsCharged,
              usagePending: settlement.status === "pending_usage",
              updatedAt: new Date(),
            };
            if (succeeded) {
              await publishSucceededRun(run, { ...billingValues, status: "succeeded" });
            } else {
              await db
                .update(studioNodeRuns)
                .set({ ...billingValues, status: "failed", errorMessage: run.errorMessage ?? failureMessage("") })
                .where(eq(studioNodeRuns.id, run.id));
            }
          }
        } catch (e) {
          console.error("studio billing reconcile retry pending", run.id, e);
        }
      });
    } catch (error) {
      console.error("Capability billing finalization blocked", run.id, error);
    }
  }

  // 2) pending_usage with a provider task: re-read usage and finish settling.
  const pending = await db
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.billingStatus, "pending_usage"),
        eq(studioNodeRuns.reconcileBlocked, false),
        sql`${studioNodeRuns.nodeType} <> 'preview'`,
        sql`${studioNodeRuns.kieTaskId} is not null`,
        sql`${studioNodeRuns.updatedAt} < now() - interval '5 minutes'`,
      ),
    )
    .limit(10);
  for (const run of pending) {
    try {
      await withRunFinalization(run, async () => {
        if (run.billingStatus !== "pending_usage" || run.reconcileBlocked) return;
        if ((run.requestSnapshot as any)?.capability?.settlement === "documented-free-provider-action") return;
        try {
          const data = (await readProviderTask(run, { refreshUnknownUsage: true })).data;
          if (providerFor(studioModel(run.modelId ?? "")!).taskState(data) !== "success") return;
          const usage = providerFor(studioModel(run.modelId ?? "")!).creditsConsumed(data);
          if (usage === null) return; // still unknown: stays pending_usage
          const { settlement } = await fencedSettle(run, deps.billing, {
            ticketId: run.ticketId!,
            outcome: "succeeded",
            actualKieCredits: usage,
            providerRunId: run.kieTaskId!,
          });
          await db
            .update(studioNodeRuns)
            .set({
              billingStatus: settlement.status,
              creditsCharged: settlement.creditsCharged,
              kieCreditsConsumed: String(usage),
              kieCreditsProvenance: "provider_rendered",
              usagePending: settlement.status === "pending_usage",
              updatedAt: new Date(),
            })
            .where(eq(studioNodeRuns.id, run.id));
        } catch (e) {
          console.error("studio pending-usage reconcile retry pending", run.id, e);
        }
      });
    } catch (error) {
      console.error("Capability billing finalization blocked", run.id, error);
    }
  }
}

// 30-day media retention (PRD 6.4): expired studio_assets media only; legacy
// data and workflow records are never touched. Object delete precedes row
// delete and S3 delete is idempotent, so a failed cycle simply retries.
async function sweepExpiredAssets(): Promise<void> {
  if (process.env.STUDIO_CLEANUP_ENABLED !== "1" || process.env.STUDIO_RETENTION_ENABLED !== "1") return;
  if (!studioStorage()) return; // unconfigured storage: nothing is deleted, nothing marked done (the sweep unit logs the skip)
  const rows = await db
    .select()
    .from(studioAssets)
    .where(and(sql`${studioAssets.expiresAt} is not null`, lt(studioAssets.expiresAt, new Date()))) // app-Date bound: consistent with Date writes under any session TZ
    .orderBy(studioAssets.expiresAt) // deterministic oldest-first; per-row try/catch keeps one failure from skipping the rest
    .limit(10);
  const deadline = Date.now() + 60 * 1000; // bounded like every cleanup unit: never an indefinite stall on the poll
  for (const row of rows) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      await deleteObject(row.objectKey, AbortSignal.timeout(Math.min(30_000, remaining)));
      await db.delete(studioAssets).where(eq(studioAssets.id, row.id));
    } catch (e) {
      console.error("studio asset expiry retry pending", row.id, e);
    }
  }
}

// Plan lapse (main 2026-11-04): assets generated while a plan was active carry
// expiresAt=null. When the plan lapses, the non-plan 30-day rule applies
// PROSPECTIVELY: expiresAt = now + 30 days (grace), never backdated,
// studio_assets only, GENERATED outputs only - uploads are NEVER stamped
// (their free-user retention policy is unresolved; stamping them would be an
// unapproved deletion path). The whole sweep is DISABLED unless
// STUDIO_PLAN_LAPSE_RETENTION_ENABLED=1 (policy unconfirmed: fail closed).
async function applyPlanLapseRetention(deps: { billing: BillingService }): Promise<void> {
  if (process.env.STUDIO_PLAN_LAPSE_RETENTION_ENABLED !== "1") return; // user policy pending
  const rows = await db
    .select()
    .from(studioAssets)
    .where(sql`${studioAssets.expiresAt} is null and ${studioAssets.source} = 'generated'`)
    .orderBy(studioAssets.createdAt)
    .limit(10);
  if (!rows.length) return;
  const planByUser = new Map<string, { active: boolean } | null>();
  for (const row of rows) {
    if (!planByUser.has(row.userId)) {
      const plan = await deps.billing.getPlanState(row.userId).catch(() => null);
      planByUser.set(row.userId, plan ? { active: !!plan.planKey } : null);
    }

    const plan = planByUser.get(row.userId);
    if (!plan || plan.active) continue; // unknown billing state: skip, never guess
    await db
      .update(studioAssets)
      .set({ expiresAt: new Date(Date.now() + RETENTION_MS) })
      .where(eq(studioAssets.id, row.id));
  }
}

let polling = false;

// ---- Local composition runner ----
// Consumes queued preview runs. Downloads are pinned-fetch (signed URL ->
// verifyProviderUrl, no redirects off-origin) into UUID-named local files;
// ffmpeg/ffprobe only ever see local paths (no remote-URL SSRF surface).
// One compose per poll cycle keeps CPU bounded; wall clock is clamped inside
// runCompose. Temp dir is removed in a finally per attempt, and the janitor
// (sweepComposeOrphans, studio-compose-* prefix only, 1h TTL) covers crashes.
class ComposeLeaseLost extends Error {}

let lastStuckLogAt = 0;

// A stuck "running" preview run older than the wall-clock budget + margin
// blocks global admission (fail-closed). Honest 503 for new starts instead of
// queueing forever behind a dead worker.
export async function composeAdmissionBlocked(): Promise<boolean> {
  const stuckBefore = new Date(Date.now() - (COMPOSE_LIMITS.maxWallClockMs + 5 * 60 * 1000));
  const [stuck] = await db
    .select({ id: studioNodeRuns.id })
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.nodeType, "preview"),
        eq(studioNodeRuns.status, "running"),
        sql`NOT (${studioNodeRuns.composePaused} AND ${studioNodeRuns.composeHostQuiescent})`,
        lt(studioNodeRuns.updatedAt, stuckBefore),
      ),
    )
    .limit(1);
  return !!stuck;
}

// Durable reconciliation (lead/security API18): an aborted/failed compose may
// leave an uploaded object behind when cleanup itself failed or the worker
// died between putBytes and commit. Keys are deterministic
// (studio/{workflowId}/{runId}/composed.{mp4,m4a}), so a bounded sweep can
// delete any object owned by a FAILED run that has no committed asset row.
// Idempotent: deleting a missing key is a no-op.
// Persistent reconciliation with bounded backoff (lead API23):
// - a clean pass is NEVER terminal: every failed run is re-reconciled forever,
//   on a cadence that grows per consecutive clean pass (60s doubling to 24h),
//   so an object that lands LATE (after any number of clean passes) is still
//   deleted on a later pass. One-shot "done" was retired: timing is not
//   quiescence proof.
// - failed deletes back off (30s doubling to 15min) and never set lastCleanAt.
// - fairness: least-recently-attempted first (NULLS first), so any population
//   of permanent failures can never starve a new row.
const SWEEP_CLEAN_BASE_MS = 60 * 1000;
const SWEEP_CLEAN_CAP_MS = 24 * 60 * 60 * 1000;
const SWEEP_FAIL_BASE_MS = 30 * 1000;
const SWEEP_FAIL_CAP_MS = 15 * 60 * 1000;

let lastSweepStorageLogAt = 0;

export async function sweepFailedComposeObjects(): Promise<void> {
  if (process.env.STUDIO_CLEANUP_ENABLED !== "1") return;
  if (!studioStorage()) {
    // unconfigured storage must never masquerade as a clean pass
    if (Date.now() - lastSweepStorageLogAt > 5 * 60 * 1000) {
      lastSweepStorageLogAt = Date.now();
      console.error("compose object sweep skipped: storage unavailable (R2 not configured)");
    }

    return;
  }

  const now = Date.now();
  const batchDeadline = now + 60 * 1000; // batch WALL-TIME cap: a stalled batch never starves the shared poll (billing/retention)
  const failed = await db
    .select({
      id: studioNodeRuns.id,
      workflowId: studioNodeRuns.workflowId,
      sweepAttemptedAt: studioNodeRuns.sweepAttemptedAt,
      sweepFailures: studioNodeRuns.sweepFailures,
      sweepCleanStreak: studioNodeRuns.sweepCleanStreak,
    })
    .from(studioNodeRuns)
    // Grace window: only reconcile runs failed for >60min. Runs become
    // "failed" either by the lease-owning worker itself (no late write
    // possible after its own failure) or by guarded operator recovery - which
    // REQUIRES verified host/pid exit first (fail-closed admission).
    .where(
      and(
        eq(studioNodeRuns.nodeType, "preview"),
        eq(studioNodeRuns.status, "failed"),
        lt(studioNodeRuns.updatedAt, new Date(now - 60 * 60 * 1000)),
        // App-Date bound via TYPED drizzle operators (raw sql fragments cannot
        // serialize Date params): writes and this bound share the same drizzle
        // timestamp serialization, correct under ANY DB session timezone -
        // never DB now() (security24).
        or(isNull(studioNodeRuns.sweepNextAttemptAt), lt(studioNodeRuns.sweepNextAttemptAt, new Date(now)))!,
        // Runs WITH a committed asset row are excluded at selection: their
        // object is a valid user asset - reconciliation must never touch it.
        sql`NOT EXISTS (SELECT 1 FROM studio_assets a WHERE a.run_id = studio_node_runs.id)`,
      ),
    )
    .orderBy(sql`studio_node_runs.sweep_attempted_at ASC NULLS FIRST`)
    .limit(25);
  for (const r of failed) {
    if (Date.now() > batchDeadline) break; // BEFORE any work for the row: unattempted rows stay UNCHANGED (no false failure demotion)
    // Row lease BEFORE external work: claim by advancing sweep_attempted_at
    // with a CAS on the selected value. A replica that loses the DB connection
    // mid-cycle can never clobber the new owner's counters (its completion
    // update CASes on ITS claim value, which no longer matches).
    const claimedAt = new Date();
    const claimed = await db
      .update(studioNodeRuns)
      .set({ sweepAttemptedAt: claimedAt })
      .where(
        and(
          eq(studioNodeRuns.id, r.id),
          r.sweepAttemptedAt
            ? eq(studioNodeRuns.sweepAttemptedAt, r.sweepAttemptedAt)
            : isNull(studioNodeRuns.sweepAttemptedAt),
        ),
      )
      .returning({ id: studioNodeRuns.id });
    if (!claimed.length) continue; // another replica claimed it first
    const [a] = await db
      .select({ id: studioAssets.id })
      .from(studioAssets)
      .where(eq(studioAssets.runId, r.id))
      .limit(1);
    let allOk = true;
    let deadlineHit = false;
    if (!a) {
      for (const ext of [".mp4", ".m4a"]) {
        const remaining = batchDeadline - Date.now();
        if (remaining <= 0) {
          deadlineHit = true;
          break;
        } // deadline gates EACH delete: a row starting late never overruns the batch

        try {
          await deleteObject(
            `studio/${r.workflowId}/${r.id}/composed${ext}`,
            AbortSignal.timeout(Math.min(30_000, remaining)),
          ); // bounded by remaining budget
        } catch (err) {
          allOk = false;
          console.error("compose object sweep failed", { runId: r.id, ext, err: String(err) });
        }
      }
    }

    if (deadlineHit) break; // this row's deletes never completed: leave it UNCHANGED for the next cycle (not a failure)
    const cleanStreak = allOk ? Math.min(r.sweepCleanStreak + 1, 1_000_000) : 0; // clamped: persisted counters stay well inside integer range
    const failures = allOk ? 0 : Math.min(r.sweepFailures + 1, 1_000_000);
    const delay = allOk
      ? Math.min(SWEEP_CLEAN_BASE_MS * 2 ** Math.min(cleanStreak - 1, 20), SWEEP_CLEAN_CAP_MS) // 60s,120s,...cap 24h
      : Math.min(SWEEP_FAIL_BASE_MS * 2 ** Math.min(failures - 1, 20), SWEEP_FAIL_CAP_MS); // 30s,60s,...cap 15min
    const done = Date.now(); // FRESH completion clock: backoff is measured from when the row actually finished, never batch start
    await db
      .update(studioNodeRuns)
      .set({
        sweepAttemptedAt: new Date(done),
        sweepNextAttemptAt: new Date(done + delay),
        sweepFailures: failures,
        sweepCleanStreak: cleanStreak,
        ...(allOk ? { sweepLastCleanAt: new Date(done) } : {}),
      })
      .where(and(eq(studioNodeRuns.id, r.id), eq(studioNodeRuns.sweepAttemptedAt, claimedAt))); // CAS on OUR claim: stale replicas no-op
  }
}

// Minimal extraction of API27 inline fenced commit for currency checks: the
// REAL fenced commit used by runComposeQueue - run row FOR UPDATE on our
// lease, asset insert, terminal success update, all inside withStorageQuota.
// Exported so the fault harness exercises THIS function, never a copied
// callback: COMMIT-response loss, a late fenced UPDATE and a retry after an
// ambiguous commit all act on the actual code path. Semantics preserved:
// ComposeLeaseLost on a fencing mismatch; any other throw leaves an AMBIGUOUS
// outcome - the caller PRESERVES the object for the aged terminal-state sweep.
export async function finalizeComposeRun(
  deps: { billing: BillingService },
  input: {
    runId: string;
    workflowId: string;
    userId: string;
    lease: string;
    ownerToken: string;
    objectKey: string;
    ext: string;
    contentType: string;
    bytes: number;
    audioOnly: boolean;
    clipCount: number;
    totalSeconds: number;
    expiresAt: Date | null;
    mediaMetadata?: MediaMetadata;
  },
): Promise<AssetRow | undefined> {
  let asset: AssetRow | undefined;
  await withStorageQuota(deps.billing, input.userId, input.bytes, async (tx) => {
    const [licenseWorkflow] = await tx
      .select()
      .from(studioWorkflows)
      .where(eq(studioWorkflows.id, input.workflowId))
      .limit(1);
    const graph = await lockWorkflowForOutput(tx, input.workflowId);
    const [licenseCurrent] = await tx
      .select({ status: studioWorkflows.status })
      .from(studioWorkflows)
      .where(eq(studioWorkflows.id, input.workflowId))
      .limit(1);
    if (licenseWorkflow?.entitlementWorkflowId && licenseCurrent?.status !== "active")
      throw new StudioError(403, "import_license_revoked", "購入のアクセス権がありません。");
    const lockRes: any = await tx.execute(
      sql`SELECT id FROM studio_node_runs WHERE id = ${input.runId} AND status = 'running' AND kie_task_id = ${input.lease} AND compose_owner_token = ${input.ownerToken} FOR UPDATE`,
    );
    const locked = Array.isArray(lockRes) ? lockRes[0] : lockRes?.rows?.[0];
    if (!locked) throw new ComposeLeaseLost();
    // The license guard above rejects revoked output before insertion. A
    // changed canvas config is run currency metadata, not unusable bytes.
    const staleOnArrival = false;
    const rows = await tx
      .insert(studioAssets)
      .values({
        workflowId: input.workflowId,
        runId: input.runId,
        userId: input.userId,
        entitlementWorkflowId: licenseWorkflow?.entitlementWorkflowId ?? null,
        ...generationAcquisition(new Date()),
        kind: input.audioOnly ? "audio" : "video",
        source: "generated",
        stale: staleOnArrival,
        mediaMetadata: input.mediaMetadata ?? null,
        contentSha256: input.mediaMetadata?.sha256 ?? null,
        objectKey: input.objectKey,
        fileName: `preview-${input.runId.slice(0, 8)}${input.ext}`,
        contentType: input.contentType,
        sizeBytes: input.bytes,
        expiresAt: input.expiresAt,
      })
      .onConflictDoNothing()
      .returning();
    asset = rows[0];
    if (!asset) throw new Error("compose asset insert conflict; no terminal success");
    await tx
      .update(studioNodeRuns)
      .set({
        status: "succeeded",
        billingStatus: "none",
        creditsCharged: 0,
        errorMessage: null,
        composePaused: false,
        output: {
          composed: true,
          clipCount: input.clipCount,
          totalSeconds: Math.round(input.totalSeconds * 100) / 100,
        },
        updatedAt: new Date(),
      })
      .where(eq(studioNodeRuns.id, input.runId)); // row lock held: state cannot change underfoot
    if (graph) {
      const [published] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, input.runId)).limit(1);
      if (published) await publishOutputInTransaction(tx, published, graph);
    }
  });
  return asset;
}

// Supervisor detail is diagnostic data, never instructions. Classify only the
// stable known capacity reason code; unknown/old hosts stay generic.
function containedComposeFailure(reasonCode?: string): StudioError {
  return reasonCode === "host_capacity"
    ? new StudioError(
        503,
        "compose_capacity",
        "サーバーが混み合っているため、合成を開始できませんでした。時間をおいてお試しください。",
      )
    : new StudioError(503, "compose_failed", "合成を完了できませんでした。時間をおいてお試しください。");
}

// Bounded orphan cleanup, not a finite late-writer guarantee. Two successful
// DELETE+HEAD404 passes, one hour apart, retain the manifest for operator audit.
// Committed output keys are never deleted. No bucket lifecycle is modified.
let orphanAuditLast = "";
let orphanAuditAt = 0;

export async function sweepComposeOwnerObjects(): Promise<void> {
  const counts: any =
    await db.execute(sql`SELECT count(*) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5 AND a.created_at<now()-interval '1 hour' AND (r.id IS NULL OR r.updated_at<now()-interval '1 hour')) pending_past_grace,
    count(*) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5 AND (a.created_at>=now()-interval '1 hour' OR (r.id IS NOT NULL AND r.updated_at>=now()-interval '1 hour'))) under_grace,
    count(*) FILTER(WHERE EXISTS(SELECT 1 FROM studio_compose_operator_alerts q WHERE q.attempt_id=a.id AND q.resolved_at IS NULL)) unresolved_alerts,
    count(*) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5 AND a.created_at<now()-interval '1 hour' AND (r.id IS NULL OR r.updated_at<now()-interval '1 hour') AND (a.last_sweep_at IS NULL OR a.last_sweep_at<now()-interval '1 hour')) due_now,
    count(*) FILTER(WHERE a.sweep_passes>=2) historical_two_pass,
    min(a.created_at) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5) oldest_nonstuck
    FROM studio_compose_object_attempts a LEFT JOIN studio_node_runs r ON r.id=a.run_id
    WHERE (r.id IS NULL OR (r.node_type='preview' AND r.status IN ('failed','succeeded'))) AND NOT EXISTS(SELECT 1 FROM studio_assets s WHERE s.object_key=a.object_key)`);
  const audit = Array.isArray(counts) ? counts[0] : counts.rows?.[0];
  const snapshot = JSON.stringify(audit);
  if (snapshot !== orphanAuditLast || Date.now() - orphanAuditAt >= 3600000) {
    console.error("COMPOSE ORPHAN AUDIT", audit);
    orphanAuditLast = snapshot;
    orphanAuditAt = Date.now();
  }

  if (process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED !== "1" || !studioStorage()) return;
  const rows: any = await db.execute(sql`SELECT a.id,a.object_key,a.sweep_passes FROM studio_compose_object_attempts a
    LEFT JOIN studio_node_runs r ON r.id=a.run_id WHERE (r.id IS NULL OR (r.node_type='preview' AND r.status IN ('failed','succeeded')))
    AND (r.id IS NULL OR r.updated_at<now()-interval '1 hour') AND a.created_at<now()-interval '1 hour'
    AND a.sweep_passes<2 AND a.sweep_failures<5
    AND(a.last_sweep_at IS NULL OR a.last_sweep_at<now()-interval '1 hour')
    AND NOT EXISTS(SELECT 1 FROM studio_assets s WHERE s.object_key=a.object_key)
    ORDER BY a.last_sweep_at ASC NULLS FIRST LIMIT 5`);
  const deadline = Date.now() + 60_000;
  for (const row of Array.isArray(rows) ? rows : (rows.rows ?? [])) {
    if (Date.now() >= deadline || process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED !== "1") break;
    const claim = randomUUID();
    const claimed: any =
      await db.execute(sql`UPDATE studio_compose_object_attempts SET sweep_claim=${claim},last_sweep_at=now()
      WHERE id=${row.id} AND sweep_passes<2 AND sweep_failures<5
      AND(last_sweep_at IS NULL OR last_sweep_at<now()-interval '1 hour') RETURNING id,sweep_passes`);
    const claimRows = Array.isArray(claimed) ? claimed : (claimed.rows ?? []);
    if (!claimRows.length) continue;
    const passNumber = Number(claimRows[0].sweep_passes) + 1;
    try {
      const [asset] = await db
        .select({ id: studioAssets.id })
        .from(studioAssets)
        .where(eq(studioAssets.objectKey, row.object_key))
        .limit(1);
      if (asset) continue;
      if (process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED !== "1") break;
      const signal = AbortSignal.timeout(Math.max(1, Math.min(10_000, deadline - Date.now())));
      const presentBefore = !(await objectAbsent(row.object_key, signal));
      console.error("COMPOSE ORPHAN PREPASS", {
        attemptId: row.id,
        passNumber,
        presentBefore,
        latePutSignal: passNumber === 2 && presentBefore,
      });
      if (process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED !== "1") break;
      await deleteObject(row.object_key, signal);
      if (process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED !== "1") break;
      if (!(await objectAbsent(row.object_key, signal))) throw new Error("orphan still present after DELETE");
      await db.execute(sql`UPDATE studio_compose_object_attempts SET sweep_passes=sweep_passes+1,absent_confirmed_at=now(),sweep_error=NULL
        WHERE id=${row.id} AND sweep_claim=${claim}`);
    } catch (error) {
      console.error("COMPOSE ORPHAN OPERATOR CHECK", {
        attemptId: row.id,
        errorClass: error instanceof Error ? error.constructor.name : "unknown",
      });
      // Durable operator queue is independent of a log sink. One alert per
      // exact attempt survives restarts, remains open, and is never auto-reset.
      await db.transaction(async (tx) => {
        const result: any =
          await tx.execute(sql`UPDATE studio_compose_object_attempts SET sweep_failures=least(sweep_failures+1,1000000),sweep_error='cleanup unconfirmed; operator check required'
          WHERE id=${row.id} AND sweep_claim=${claim} RETURNING sweep_failures`);
        const failures = Number((Array.isArray(result) ? result : (result.rows ?? []))[0]?.sweep_failures ?? 0);
        if (failures >= 5)
          await tx.execute(sql`INSERT INTO studio_compose_operator_alerts(attempt_id,kind)
          VALUES(${row.id},'orphan_cleanup_stuck') ON CONFLICT(attempt_id) DO NOTHING`);
      });
    }
  }
}

class ComposePublicationDeferred extends Error {}

// Reserve under the exact owner fence immediately before calling PUT. A crash
// between reservation and SDK dispatch conservatively consumes budget, never
// grants an extra write. Unrelated probe/fetch/DB errors do not increment it.
export async function reserveComposePut(runId: string, lease: string, ownerToken: string): Promise<number> {
  const result = await db.transaction(async (tx) => {
    const result: any =
      await tx.execute(sql`SELECT compose_put_limit,compose_host_quiescent,compose_put_attempts,compose_paused,compose_put_next_at,compose_put_next_at>now() AS backoff_active
      FROM studio_node_runs WHERE id=${runId} AND status='running' AND kie_task_id=${lease} AND compose_owner_token=${ownerToken} FOR UPDATE`);
    const row = (Array.isArray(result) ? result : (result.rows ?? []))[0];
    if (!row || !row.compose_host_quiescent) throw new ComposeLeaseLost();
    if (row.compose_paused || Number(row.compose_put_attempts) >= Number(row.compose_put_limit)) {
      await tx.execute(
        sql`UPDATE studio_node_runs SET compose_paused=true,compose_host_quiescent=true,error_message='保存処理を停止しました。再実行せずお待ちください。' WHERE id=${runId}`,
      );
      await tx.execute(
        sql`INSERT INTO studio_compose_run_alerts(run_id,original_run_id,kind)VALUES(${runId},${runId},'compose_put_budget_stopped')ON CONFLICT(original_run_id)DO NOTHING`,
      );
      return 0;
    }

    if (row.backoff_active) throw new ComposePublicationDeferred("PUT backoff");
    const next = Number(row.compose_put_attempts) + 1;
    await tx.execute(
      sql`UPDATE studio_node_runs SET compose_put_attempts=${next},compose_put_next_at=NULL WHERE id=${runId}`,
    );
    return next;
  });
  if (!result) throw new ComposePublicationDeferred("PUT budget stopped");
  return result;
}

export async function deferComposePut(
  runId: string,
  lease: string,
  ownerToken: string,
  attempt: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    const result: any =
      await tx.execute(sql`UPDATE studio_node_runs SET compose_paused=(compose_paused OR compose_put_attempts>=compose_put_limit),
      compose_host_quiescent=true,compose_put_next_at=now()+make_interval(secs=>${Math.min(900, 60 * 2 ** Math.max(0, attempt - 1))}),
      error_message=CASE WHEN compose_paused OR compose_put_attempts>=compose_put_limit THEN '保存処理を停止しました。再実行せずお待ちください。' ELSE '保存先への接続を確認しています。再実行せずお待ちください。' END,updated_at=now()
      WHERE id=${runId} AND status='running' AND kie_task_id=${lease} AND compose_owner_token=${ownerToken} RETURNING id,compose_paused`);
    if (!(Array.isArray(result) ? result : (result.rows ?? [])).length) throw new ComposeLeaseLost();
    if (
      (Array.isArray(result) ? result : (result.rows ?? []))[0]?.compose_paused &&
      (Array.isArray(result) ? result : (result.rows ?? [])).length
    )
      await tx.execute(
        sql`INSERT INTO studio_compose_run_alerts(run_id,original_run_id,kind) VALUES(${runId},${runId},'compose_put_budget_stopped') ON CONFLICT(original_run_id) DO UPDATE SET resolved_at=NULL`,
      );
  });
}

async function publishContainedCompose(
  deps: { billing: BillingService },
  run: RunRow,
  lease: string,
  ownerToken: string,
  outPath: string,
  clipCount: number,
  gateLease: () => Promise<void>,
  ac: AbortController,
  resultBytes?: number,
): Promise<void> {
  const supervisor = new ComposeSupervisorClient(supervisorSocketFromEnv()!);
  const ext = ".mp4";
  // Both callers reached succeeded_unfetched with exact lease/quiescence.
  // Persist that fact under the current owner fence before any retry budget.
  const quiet = await db
    .update(studioNodeRuns)
    .set({ composeHostQuiescent: true })
    .where(
      and(
        eq(studioNodeRuns.id, run.id),
        eq(studioNodeRuns.status, "running"),
        eq(studioNodeRuns.kieTaskId, lease),
        eq(studioNodeRuns.composeOwnerToken, ownerToken),
      ),
    )
    .returning({ id: studioNodeRuns.id });
  if (!quiet.length) throw new ComposeLeaseLost();
  // Status is bound to the exact job/lease. Missing/invalid byte counts
  // fall back conservatively to the unchanged output cap.
  const resultBudget =
    typeof resultBytes === "number" &&
    Number.isSafeInteger(resultBytes) &&
    resultBytes > 0 &&
    resultBytes <= COMPOSE_LIMITS.maxOutputBytes
      ? resultBytes
      : COMPOSE_LIMITS.maxOutputBytes;
  await requireComposeWorkspace(composeWorkspaceBase(), composeAdditionalDiskBytes(0, resultBudget, "broker-result"));
  const fetched = await supervisor.fetch(run.id, lease, outPath);
  if (!("bytes" in fetched)) throw new StudioError(503, "compose_unavailable", "合成結果を取得できませんでした。");
  if (ac.signal.aborted) throw new ComposeLeaseLost();
  await gateLease(); // heartbeat after encode
  const outStat = await stat(outPath);
  if (outStat.size > COMPOSE_LIMITS.maxOutputBytes)
    throw new StudioError(400, "compose_too_large", "合成結果が上限を超えています。");
  await requireComposeWorkspace(composeWorkspaceBase(), composeAdditionalDiskBytes(0, outStat.size, "fetched-result")); // probe creates another disk copy
  const file = await openComposeFile(outPath, ac.signal);
  try {
    const mediaMetadata = await inspectMediaFile(file, "video", mediaProbeRef, ac.signal);
    if (mediaMetadata.status !== "verified")
      throw new StudioError(
        503,
        mediaMetadata.status === "rejected" ? "media_probe_rejected" : "media_probe_unavailable",
        "合成結果の検証を完了できませんでした。",
      );
    const totalSeconds = mediaMetadata.status === "verified" ? mediaMetadata.durationSeconds! : 0;
    const contentType = "video/mp4";
    const objectKey = `studio/${run.workflowId}/${run.id}/composed-${ownerToken}${ext}`;
    // Persist exact PUT manifest under the SAME token fence before external IO.
    // A paused old process may still PUT later, but only its own object key.
    await db.transaction(async (tx) => {
      const r: any = await tx.execute(
        sql`SELECT id FROM studio_node_runs WHERE id=${run.id} AND status='running' AND kie_task_id=${lease} AND compose_owner_token=${ownerToken} FOR UPDATE`,
      );
      if (!(Array.isArray(r) ? r[0] : r?.rows?.[0])) throw new ComposeLeaseLost();
      await tx
        .insert(studioComposeObjectAttempts)
        .values({ id: randomUUID(), runId: run.id, objectKey })
        .onConflictDoNothing();
    });
    await gateLease(); // fence immediately before the object write
    const up = new AbortController();
    if (ac.signal.aborted) up.abort(); // already fenced before listener attach
    const upTimer = setTimeout(() => up.abort(), 120_000); // bounded upload
    const onLeaseLost = () => up.abort(); // lease loss cancels the request itself
    ac.signal.addEventListener("abort", onLeaseLost, { once: true });
    try {
      if (ac.signal.aborted) throw new ComposeLeaseLost();
      const attempt = await reserveComposePut(run.id, lease, ownerToken);
      try {
        await putComposeFile(objectKey, file, contentType, up.signal);
      } catch (error: any) {
        if (ac.signal.aborted) throw new ComposeLeaseLost();
        console.error("COMPOSE PUT FAILED", {
          runId: run.id,
          attempt,
          errorClass: typeof error?.name === "string" ? error.name : "unknown",
          httpStatus: Number.isInteger(error?.$metadata?.httpStatusCode) ? error.$metadata.httpStatusCode : null,
        });
        await deferComposePut(run.id, lease, ownerToken, attempt);
        throw new ComposePublicationDeferred("storage PUT failed");
      }
    } finally {
      clearTimeout(upTimer);
      ac.signal.removeEventListener("abort", onLeaseLost);
    }

    // No immediate delete on upload failure: PUT completion is uncertain and
    // a negative asset read cannot prove a still-inflight commit absent. The
    // aged terminal-state sweep (failed + >60min + no asset) is the ONLY
    // destructive path for composed objects.

    const planState = await deps.billing.getPlanState(run.userId).catch(() => null);
    const expiresAt = planState?.planKey ? null : new Date(Date.now() + RETENTION_MS);
    // Asset insert + terminal success are ATOMIC in one tx that takes the
    // run row FOR UPDATE: the janitor's fail-update blocks behind our row
    // lock, so there is no check-then-insert interleave and no
    // asset-committed/terminal-failed split. On lease loss the tx rolls
    // back (no asset row); the uploaded object is PRESERVED for the aged
    // terminal-state sweep - never deleted immediately on uncertain outcome.
    let asset: AssetRow | undefined;
    try {
      asset = await finalizeComposeRun(deps, {
        runId: run.id,
        workflowId: run.workflowId,
        userId: run.userId,
        lease,
        ownerToken,
        objectKey,
        ext,
        contentType,
        bytes: file.byteLength,
        audioOnly: false,
        clipCount,
        totalSeconds,
        expiresAt,
        mediaMetadata,
      });
      // Finalize is already durable. An unknown ack must not demote a
      // successful run or repeat rendering; supervisor spool TTL owns cleanup.
      if (asset)
        await acknowledgeCommittedCompose(run.id, lease).catch((error) =>
          console.error("compose ack unknown", run.id, error),
        );
    } catch (err) {
      // Ambiguous outcome: PUT and/or tx may have COMMITTED despite the
      // error. PRESERVE the object; only the aged terminal-state sweep
      // deletes, after confirmed absence + safe age.
      throw err;
    }
  } finally {
    await file.close();
  }
}

async function runComposeQueue(deps: { billing: BillingService }): Promise<void> {
  const mockQa =
    process.env.STUDIO_MOCK_PROVIDER_LOCAL === "1" && process.env.NODE_ENV === "development"
      ? process.env.STUDIO_MOCK_QA_USER_ID
      : undefined;
  if (!composeEnabled() || !containedComposeConfigured()) return;
  try {
    validateComposeDirectUrl(process.env.STUDIO_COMPOSE_DIRECT_DATABASE_URL);
  } catch (configurationError) {
    console.error(
      "COMPOSE CONFIGURATION BLOCKED: dedicated direct PostgreSQL ownership connection is missing or unsupported; composition admission closed",
    );
    await db
      .update(studioNodeRuns)
      .set({ errorMessage: "合成環境を確認中です。復旧までお待ちください。" })
      .where(
        and(
          localRunBoundary(),
          eq(studioNodeRuns.nodeType, "preview"),
          inArray(studioNodeRuns.status, ["queued", "running"]),
          mockQa ? eq(studioNodeRuns.userId, mockQa) : undefined,
        ),
      );
    return;
  }

  await withComposeOwner((owner) => runComposeQueueOwned(deps, owner));
}

async function runComposeQueueOwned(deps: { billing: BillingService }, owner: ComposeOwner): Promise<void> {
  const mockQa =
    process.env.STUDIO_MOCK_PROVIDER_LOCAL === "1" && process.env.NODE_ENV === "development"
      ? process.env.STUDIO_MOCK_QA_USER_ID
      : undefined;
  if (!composeEnabled()) return; // separate from the paid-dispatch gate
  if (!containedComposeConfigured()) return; // no in-process codec fallback
  // Fail-closed stale admission: recovery uses a separate API ownership
  // token and exact immutable host lease. Unknown outcomes are not flipped.
  const staleBefore = new Date(Date.now() - (COMPOSE_LIMITS.maxWallClockMs + 5 * 60 * 1000));
  const stuck = await db
    .select({ id: studioNodeRuns.id, userId: studioNodeRuns.userId, updatedAt: studioNodeRuns.updatedAt })
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.nodeType, "preview"),
        eq(studioNodeRuns.status, "running"),
        lt(studioNodeRuns.updatedAt, staleBefore),
      ),
    )
    .limit(1);
  if (stuck.length && Date.now() - lastStuckLogAt > 5 * 60 * 1000) {
    // rate-limited operator signal
    lastStuckLogAt = Date.now();
    console.error(
      "STUDIO COMPOSE RECOVERY PENDING - exact host job/lease must be reconciled; unknown states keep admission closed. Never manually flip failed without verified supervisor quiescence and API ownership fence.",
      { runId: stuck[0].id, since: stuck[0].updatedAt },
    );
  }

  // Global admission (lead API12): one concurrent composition across ALL API
  // instances, not per process. pg_try_advisory_xact_lock serializes the
  // check-and-claim; an already-running preview run is the semaphore row.
  const admittedId = await db.transaction(async (tx) => {
    const lockRes: any = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtext('studio-compose-global')) AS ok`,
    );
    const lockRow = Array.isArray(lockRes) ? lockRes[0] : lockRes?.rows?.[0];
    if (!lockRow?.ok) return null;
    const [active] = await tx
      .select({ id: studioNodeRuns.id })
      .from(studioNodeRuns)
      .where(
        and(
          eq(studioNodeRuns.nodeType, "preview"),
          eq(studioNodeRuns.status, "running"),
          sql`NOT (${studioNodeRuns.composePaused} AND ${studioNodeRuns.composeHostQuiescent})`,
        ),
      )
      .limit(1);
    if (active) return null;
    const [next] = await tx
      .select({ id: studioNodeRuns.id })
      .from(studioNodeRuns)
      .where(
        and(
          localRunBoundary(),
          eq(studioNodeRuns.status, "queued"),
          eq(studioNodeRuns.nodeType, "preview"),
          mockQa ? eq(studioNodeRuns.userId, mockQa) : undefined,
        ),
      )
      .orderBy(studioNodeRuns.createdAt)
      .limit(1);
    if (!next) return null;
    const lease = randomUUID(); // ownership token (kie_task_id is unused on the compose path)
    const upd = await tx
      .update(studioNodeRuns)
      .set({
        status: "running",
        kieTaskId: lease,
        composeOwnerToken: owner.token,
        composeOwnerHeartbeat: sql`now()`,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(and(eq(studioNodeRuns.id, next.id), eq(studioNodeRuns.status, "queued")))
      .returning({ id: studioNodeRuns.id });
    return upd.length ? { id: next.id, lease } : null;
  });
  const queued: { run: RunRow; lease: string }[] = [];
  if (admittedId) {
    const [r] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, admittedId.id)).limit(1);
    if (r) queued.push({ run: r, lease: admittedId.lease });
  }

  // Fenced lease: every phase heartbeat touches updatedAt (keeps the janitor
  // off live runs) and PROVES ownership (status running + our token). A lost
  // lease aborts before any further side effect.
  const gateLease = async (runId: string, lease: string): Promise<void> => {
    const [wf] = await db
      .select()
      .from(studioWorkflows)
      .innerJoin(studioNodeRuns, eq(studioNodeRuns.workflowId, studioWorkflows.id))
      .where(eq(studioNodeRuns.id, runId))
      .limit(1);
    if (
      wf?.studio_workflows.entitlementWorkflowId &&
      (!(await deps.billing.hasWorkflowPurchase(
        wf.studio_node_runs.userId,
        wf.studio_workflows.entitlementWorkflowId,
      )) ||
        wf.studio_workflows.status !== "active")
    )
      throw new StudioError(403, "import_license_revoked", "購入のアクセス権がありません。");
    await owner.pulse();
    const rows = await db
      .update(studioNodeRuns)
      .set({ updatedAt: new Date(), composeOwnerHeartbeat: sql`now()` })
      .where(
        and(
          eq(studioNodeRuns.id, runId),
          eq(studioNodeRuns.status, "running"),
          eq(studioNodeRuns.kieTaskId, lease),
          eq(studioNodeRuns.composeOwnerToken, owner.token),
        ),
      )
      .returning({ id: studioNodeRuns.id });
    if (!rows.length) throw new ComposeLeaseLost();
  };
  // Recovery never re-submits host work. The dedicated ownership session is
  // held before this DB-time CAS changes the API token. Legacy rows without
  // an API token remain fail-closed for explicit operator migration review.
  const recovered = await db
    .update(studioNodeRuns)
    .set({
      composeOwnerToken: owner.token,
      composeOwnerHeartbeat: sql`now()`,
      errorMessage: sql`CASE WHEN compose_paused THEN error_message ELSE '合成結果を確認中です。結果を取得できない場合があります。再実行せず復旧をお待ちください。' END`,
    })
    .where(
      and(
        eq(studioNodeRuns.nodeType, "preview"),
        eq(studioNodeRuns.status, "running"),
        mockQa ? eq(studioNodeRuns.userId, mockQa) : undefined,
        sql`${studioNodeRuns.composeOwnerToken} IS NOT NULL`,
        sql`${studioNodeRuns.composeOwnerHeartbeat} < now() - make_interval(secs => ${COMPOSE_RECOVERY_GRACE_SECONDS})`,
      ),
    )
    .returning();
  for (const run of recovered) {
    const lease = run.kieTaskId;
    if (!lease) {
      console.error("COMPOSE RECOVERY BLOCKED missing immutable host lease", run.id);
      continue;
    }

    const supervisor = new ComposeSupervisorClient(supervisorSocketFromEnv()!);
    const ac = new AbortController();
    let workDir: string | null = null;
    const hb = setInterval(() => {
      void ownedStudioWork
        .child(() => gateLease(run.id, lease).catch(() => ac.abort()))
        .catch((error) => console.error("STUDIO OWNED HEARTBEAT TRACKING FAILED", error));
    }, 60_000);
    try {
      const state = await supervisor.status(run.id, lease);
      if (!("error" in state) && state.state === "failed" && state.quiescent === true) {
        await gateLease(run.id, lease);
        const failure = containedComposeFailure(state.reasonCode);
        await db
          .update(studioNodeRuns)
          .set({
            status: "failed",
            billingStatus: "none",
            creditsCharged: 0,
            composePaused: false,
            errorMessage: `${failure.code}: ${failure.message}`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(studioNodeRuns.id, run.id),
              eq(studioNodeRuns.status, "running"),
              eq(studioNodeRuns.kieTaskId, lease),
              eq(studioNodeRuns.composeOwnerToken, owner.token),
            ),
          );
      } else if (!("error" in state) && state.state === "succeeded_unfetched" && state.quiescent === true) {
        if (run.composePaused || (run.composePutNextAt && run.composePutNextAt.getTime() > Date.now())) continue; // status failure/TTL still checked above; no automatic cap reset
        // Publication performs a size-bound fetch/probe admission using the
        // broker's reported result size; no redundant max-output precheck.
        workDir = await makeComposeWorkDir(run.id).catch(composeWorkspaceError);
        const clips = (run.requestSnapshot as { clips?: unknown[] } | null)?.clips;
        await publishContainedCompose(
          deps,
          run,
          lease,
          owner.token,
          join(workDir, "out.mp4"),
          Array.isArray(clips) ? clips.length : 0,
          () => gateLease(run.id, lease),
          ac,
          state.resultBytes,
        );
      } else {
        // Unknown includes never-seen UUIDs and expired/missing spool. The
        // protocol cannot prove permanent nonadmission, so no timed release.
        console.error("COMPOSE RECOVERY BLOCKED exact host job/lease", { runId: run.id, lease, state });
      }
    } catch (error) {
      // A lost fetch/probe/PUT/commit remains running. No new host task and
      // no immediate object deletion. Subsequent recovery checks DB terminal
      // state first; a committed success is never demoted or re-uploaded.
      if (error instanceof StudioError && ["compose_too_large", "media_probe_rejected"].includes(error.code)) {
        await gateLease(run.id, lease);
        await db
          .update(studioNodeRuns)
          .set({
            status: "failed",
            billingStatus: "none",
            creditsCharged: 0,
            errorMessage: "合成結果を保存できませんでした。時間をおいてお試しください。",
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(studioNodeRuns.id, run.id),
              eq(studioNodeRuns.composeOwnerToken, owner.token),
              eq(studioNodeRuns.status, "running"),
            ),
          );
      } else {
        if (
          error instanceof StudioError &&
          ["compose_workspace_unavailable", "compose_space_insufficient"].includes(error.code)
        ) {
          await gateLease(run.id, lease);
          await db
            .update(studioNodeRuns)
            .set({ errorMessage: error.code + ": " + error.message, updatedAt: sql`now()` })
            .where(
              and(
                eq(studioNodeRuns.id, run.id),
                eq(studioNodeRuns.composeOwnerToken, owner.token),
                eq(studioNodeRuns.status, "running"),
              ),
            );
        }

        console.error("COMPOSE RECOVERY BLOCKED", {
          runId: run.id,
          lease,
          errorCode: error instanceof StudioError ? error.code : "unknown",
        });
      }
    } finally {
      clearInterval(hb);
      if (workDir) await cleanupComposeWorkDir(workDir);
    }
  }

  for (const { run, lease } of queued) {
    let workDir: string | null = null;
    let submissionMayOwnWork = false;
    const ac = new AbortController(); // lease loss aborts downloads/PUT; host work has its own deadline
    const hb = setInterval(() => {
      void ownedStudioWork
        .child(() => gateLease(run.id, lease).catch(() => ac.abort()))
        .catch((error) => console.error("STUDIO OWNED HEARTBEAT TRACKING FAILED", error));
    }, 60_000); // periodic heartbeat across long phases
    try {
      await gateLease(run.id, lease);
      await requireComposeWorkspace(composeWorkspaceBase(), COMPOSE_LIMITS.maxOutputBytes);
      workDir = await makeComposeWorkDir(run.id).catch(composeWorkspaceError);
      // Operator attribution for guarded recovery: argv only shows this path,
      // so record host/pid/workdir on the run row (stripped from the DTO).
      await db
        .update(studioNodeRuns)
        .set({
          output: {
            ...(typeof run.output === "object" && run.output ? (run.output as object) : {}),
            composeHost: hostname(),
            composePid: process.pid,
            composeWorkDir: workDir,
          },
        })
        .where(
          and(
            eq(studioNodeRuns.id, run.id),
            eq(studioNodeRuns.status, "running"),
            eq(studioNodeRuns.kieTaskId, lease),
            eq(studioNodeRuns.composeOwnerToken, owner.token),
          ),
        );
      const snapshot = run.requestSnapshot as {
        mode?: string;
        audioMode?: "simultaneous" | "sequential";
        clips?: PreviewClipSnapshot[];
      } | null;
      const clipsIn = Array.isArray(snapshot?.clips) ? snapshot!.clips : [];
      if (!clipsIn.length) throw new StudioError(400, "invalid_snapshot", "合成スナップショットが空です。");

      const assetIds = clipsIn.map((c) => c.assetId).filter((v): v is string => typeof v === "string");
      const assetRows = assetIds.length
        ? await db.select().from(studioAssets).where(inArray(studioAssets.id, assetIds))
        : [];
      const byId = new Map(assetRows.map((a) => [a.id, a]));
      const [wf] = await db
        .select({ ownerId: studioWorkflows.ownerId })
        .from(studioWorkflows)
        .where(eq(studioWorkflows.id, run.workflowId))
        .limit(1);

      // Disk headroom BEFORE downloading: inputs (metadata-bounded) + output
      // budget + margin must fit the tmpdir filesystem. The VPS is small
      // (single-digit GB free); never assume capacity.
      const metaTotal = clipsIn.reduce((sum, c) => sum + (c.assetId ? (byId.get(c.assetId)?.sizeBytes ?? 0) : 0), 0);
      if (!Number.isSafeInteger(metaTotal) || metaTotal < 0 || metaTotal > COMPOSE_LIMITS.maxInputBytes)
        throw new StudioError(400, "compose_too_large", "合成する素材の合計は 2048 MiB までです。");
      await requireComposeWorkspace(
        composeWorkspaceBase(),
        composeAdditionalDiskBytes(metaTotal, COMPOSE_LIMITS.maxOutputBytes, "before-inputs"),
      );

      const supervisorSocket = supervisorSocketFromEnv();
      if (!supervisorSocket || !mediaProbeRef)
        throw new StudioError(503, "contained_probe_required", "安全なメディア処理環境が利用できません。");
      type Resolved = {
        clip: PreviewClipSnapshot;
        path?: string;
        probed?: { durationSeconds: number; width?: number; height?: number; hasAudio: boolean };
      };
      const resolved: Resolved[] = [];
      let totalBytes = 0;
      let actualBytes = 0;
      for (const c of clipsIn) {
        if (c.kind === "text") {
          resolved.push({ clip: c });
          continue;
        }

        const a = c.assetId ? byId.get(c.assetId) : undefined;
        // Compose-time revalidation mirrors the start-time ACL (caller's own
        // asset OR the workflow owner's graph-referenced upload), and the
        // object key must match the start-time snapshot (guards swaps).
        if (!a || a.stale || a.objectKey !== c.objectKey || (a.userId !== run.userId && a.userId !== wf?.ownerId)) {
          throw new StudioError(
            403,
            "forbidden",
            "上流アセットが利用できなくなりました。もう一度合成を実行してください。",
          );
        }

        totalBytes += a.sizeBytes ?? 0;
        if (totalBytes > COMPOSE_LIMITS.maxInputBytes)
          throw new StudioError(400, "compose_too_large", "合成対象の合計サイズが上限を超えています。");
        const signedUrl = await signedGetUrl(a.objectKey);
        const { bytes } = await downloadProviderFile(signedUrl, ac.signal); // pinned fetch, SSRF-guarded, lease-abortable
        actualBytes += bytes.length;
        if (actualBytes > COMPOSE_LIMITS.maxInputBytes)
          throw new StudioError(400, "compose_too_large", "合成対象の合計サイズが上限を超えています。");
        const path = join(workDir, randomUUID());
        await requireComposeWorkspace(composeWorkspaceBase(), bytes.length + COMPOSE_LIMITS.maxOutputBytes);
        await writeFile(path, bytes).catch(composeWorkspaceError);
        await requireComposeWorkspace(composeWorkspaceBase(), COMPOSE_LIMITS.maxOutputBytes);
        let metadata = assetMediaMetadata(a);
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (a.contentSha256 && a.contentSha256 !== digest)
          throw new StudioError(400, "media_digest_mismatch", "メディアの内容が一致しません。");
        if (metadata?.status === "rejected")
          throw new StudioError(400, "media_probe_rejected", "このメディアは処理できません。");
        if (metadata?.status !== "verified") {
          const retried = await inspectMediaBytes(bytes, c.kind as "video" | "audio" | "image", mediaProbeRef);
          if (bytes.length === a.sizeBytes) {
            await db
              .update(studioAssets)
              .set({ mediaMetadata: retried, contentSha256: digest })
              .where(
                and(
                  eq(studioAssets.id, a.id),
                  eq(studioAssets.objectKey, a.objectKey),
                  eq(studioAssets.sizeBytes, bytes.length),
                  a.contentSha256
                    ? eq(studioAssets.contentSha256, a.contentSha256)
                    : isNull(studioAssets.contentSha256),
                ),
              );
          }

          if (retried.status === "rejected")
            throw new StudioError(400, "media_probe_rejected", "このメディアは処理できません。");
          if (retried.status !== "verified")
            throw new StudioError(
              503,
              "media_probe_unavailable",
              "メディアを確認できません。時間をおいて新しく実行してください。",
            );
          metadata = retried;
        }

        if (metadata.sha256 !== digest || metadata.byteLength !== bytes.length || metadata.kind !== c.kind)
          throw new StudioError(400, "media_digest_mismatch", "メディアの内容が一致しません。");
        // Compose stills are png/jpeg/webp only (compose.ts sniffMagic pins the demuxer). GIF and SVG
        // already failed there with a generic error; say why instead. Nothing is converted here: a
        // still is made only by the user's explicit annotation choice, and the original stays.
        if (c.kind === "image" && (a.contentType === "image/gif" || a.contentType === "image/svg+xml"))
          throw new StudioError(
            400,
            "unsupported_media",
            a.contentType === "image/svg+xml"
              ? "SVG画像は合成に使えません。PNG画像として保存してから使用してください。"
              : "GIF画像は合成に使えません。静止画のPNG画像として保存してから使用してください。",
          );
        const probed = {
          durationSeconds: metadata.durationSeconds ?? 3,
          width: metadata.width ?? undefined,
          height: metadata.height ?? undefined,
          hasAudio: metadata.hasAudio,
        };
        resolved.push({ clip: c, path, probed });
        await gateLease(run.id, lease); // heartbeat per input
      }

      if (
        clipsIn.some(
          (c) =>
            (c.kind === "image" || c.kind === "text") &&
            c.durationSeconds !== undefined &&
            c.durationSeconds !== null &&
            c.durationSeconds !== 3,
        )
      )
        throw new StudioError(
          400,
          "compose_duration_unsupported",
          "画像・テキストの表示時間は現在3秒のみ対応しています。",
        );
      const visuals = resolved.filter((d) => d.clip.kind !== "audio"); // text renders as title cards
      const audioOnly = visuals.length === 0;
      const width = visuals[0]?.probed?.width ?? 1280;
      const height = visuals[0]?.probed?.height ?? 720;
      // Font is fixed in the immutable codec image at /fonts/compose.ttf.
      const fontPath = null;
      const ext = audioOnly ? ".m4a" : ".mp4";
      const outPath = join(workDir, `out${ext}`);
      const plan: ComposePlan = {
        width,
        height,
        fontPath,
        outPath,
        audioMode: snapshot?.audioMode === "sequential" ? "sequential" : "simultaneous",
        clips: resolved.map((d) => ({
          nodeId: d.clip.nodeId,
          kind: d.clip.kind,
          path: d.path,
          text: d.clip.kind === "text" ? String(d.clip.text ?? "") : undefined,
          durationSeconds: d.clip.kind === "video" || d.clip.kind === "audio" ? d.probed!.durationSeconds : 3, // immutable worker v1 uses fixed 3s image/title cards
          volume: typeof d.clip.volume === "number" ? d.clip.volume : 1,
          muted: d.clip.muted === true,
          width: d.probed?.width,
          height: d.probed?.height,
          hasAudio: d.probed?.hasAudio ?? false,
        })),
      };
      const totalSeconds = audioOnly
        ? plan.audioMode === "sequential"
          ? plan.clips.reduce((sum, c) => sum + c.durationSeconds, 0)
          : Math.max(...plan.clips.map((c) => c.durationSeconds))
        : plan.clips.filter((c) => c.kind !== "audio").reduce((sum, c) => sum + c.durationSeconds, 0);

      if (audioOnly) throw new StudioError(503, "compose_unavailable", "音声のみの合成は現在確認中です。");
      const supervisor = new ComposeSupervisorClient(supervisorSocket);
      const media = resolved.filter((d) => d.clip.kind !== "text");
      const descriptor = {
        op: "submit" as const,
        version: 1 as const,
        jobUuid: run.id,
        leaseUuid: lease,
        width,
        height,
        audioMode: plan.audioMode ?? "simultaneous",
        outputSeconds: totalSeconds,
        clips: resolved.map((d) =>
          d.clip.kind === "text"
            ? { kind: "text" as const, text: String(d.clip.text ?? "") }
            : {
                kind: d.clip.kind as "video" | "image" | "audio",
                slot: media.indexOf(d),
                volume: d.clip.volume ?? 1,
                muted: d.clip.muted ?? false,
              },
        ),
        inputs: await Promise.all(media.map(async (d, slot) => ({ slot, bytes: (await stat(d.path!)).size }))),
      };
      await requireComposeWorkspace(
        composeWorkspaceBase(),
        composeAdditionalDiskBytes(actualBytes, COMPOSE_LIMITS.maxOutputBytes, "inputs-present"),
      );
      await gateLease(run.id, lease);
      submissionMayOwnWork = true; // transport loss can occur after host admission
      let submitted;
      try {
        submitted = await supervisor.submit(
          descriptor,
          media.map((d, slot) => ({ slot, path: d.path! })),
        );
      } catch (e) {
        if (e instanceof SupervisorNotAdmittedError) {
          submissionMayOwnWork = false;
          throw new StudioError(
            503,
            "compose_unavailable",
            "合成環境に接続できません。時間をおいて新しく実行してください。",
          );
        }

        // Reconcile only this identity. Unknown includes partially staged jobs;
        // never resubmit with another lease and never free the DB semaphore.
        try {
          submitted = await supervisor.status(run.id, lease);
        } catch {
          throw new ComposeRecoveryRequired("supervisor submission outcome unknown");
        }
      }

      if (!("error" in submitted) && ["busy", "stuck", "rejected"].includes(submitted.state)) {
        submissionMayOwnWork = false; // explicit refusal, no accepted work
        throw new StudioError(
          503,
          submitted.state === "busy"
            ? "compose_busy"
            : submitted.state === "stuck"
              ? "compose_recovering"
              : "compose_rejected",
          submitted.state === "busy"
            ? "合成処理が混み合っています。完了後に新しく実行してください。"
            : "合成環境を確認中です。",
        );
      }

      if (!("error" in submitted) && submitted.state === "failed" && submitted.quiescent === true) {
        submissionMayOwnWork = false;
        throw containedComposeFailure(submitted.reasonCode);
      }

      if ("error" in submitted || !["accepted", "staged", "running", "succeeded_unfetched"].includes(submitted.state))
        throw new ComposeRecoveryRequired("supervisor identity requires recovery");
      const deadline = Date.now() + COMPOSE_LIMITS.maxWallClockMs;
      let verifiedResultBytes: number | undefined;
      while (true) {
        if (ac.signal.aborted) throw new ComposeLeaseLost();
        const state = await supervisor.status(run.id, lease);
        if (!("error" in state) && state.state === "succeeded_unfetched" && state.quiescent === true) {
          verifiedResultBytes = state.resultBytes;
          submissionMayOwnWork = false;
          break;
        }

        if (!("error" in state) && state.state === "failed" && state.quiescent === true) {
          submissionMayOwnWork = false;
          throw containedComposeFailure(state.reasonCode);
        }

        if (
          "error" in state ||
          !["staged", "running", "failed", "succeeded_unfetched"].includes(state.state) ||
          Date.now() > deadline
        )
          throw new ComposeRecoveryRequired("supervisor terminal/unknown state requires cleanup confirmation");
        await new Promise((r) => setTimeout(r, 2000));
      }

      submissionMayOwnWork = true; // retained spool/ambiguous publication needs recovery
      await publishContainedCompose(
        deps,
        run,
        lease,
        owner.token,
        outPath,
        plan.clips.length,
        () => gateLease(run.id, lease),
        ac,
        verifiedResultBytes,
      );
      submissionMayOwnWork = false;
    } catch (e: any) {
      if (e instanceof ComposePublicationDeferred) continue;
      if (e instanceof StudioError && ["compose_too_large", "media_probe_rejected"].includes(e.code))
        submissionMayOwnWork = false;
      if (submissionMayOwnWork) {
        // Host maximum: 600s staging, <=2400s encode, <=90s output
        // probe, plus bounded Docker cleanup. No cancel/kill claim is made.
        // Keep DB running/semaphore held until an operator verifies this exact
        // job/lease is quiescent and reconciles its durable result. No retry.
        console.error("STUDIO COMPOSE RECOVERY REQUIRED", { runId: run.id, lease, error: String(e) });
        await db
          .update(studioNodeRuns)
          .set({
            errorMessage:
              e instanceof StudioError && e.code === "compose_space_insufficient"
                ? e.code + ": " + e.message + " 再実行せず復旧をお待ちください。"
                : "合成結果を確認中です。再実行せず復旧をお待ちください。",
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(studioNodeRuns.id, run.id),
              eq(studioNodeRuns.status, "running"),
              eq(studioNodeRuns.kieTaskId, lease),
              eq(studioNodeRuns.composeOwnerToken, owner.token),
            ),
          );
        continue;
      }

      if (e instanceof ComposeLeaseLost) {
        // Another owner fenced us out (janitor/new lease): leave the row to them.
        console.error("studio compose lease lost", { runId: run.id });
        continue;
      }

      // No money ever moved on this path: failure is failed, nothing to refund.
      const message = String(e?.message ?? e).slice(0, 500);
      console.error("studio compose failed", { runId: run.id, err: message });
      await db
        .update(studioNodeRuns)
        .set({
          status: "failed",
          errorMessage:
            e instanceof StudioError
              ? `${e.code}: ${message}`
              : "合成に失敗しました。時間をおいて新しく実行してください。",
          billingStatus: "none",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(studioNodeRuns.id, run.id),
            eq(studioNodeRuns.status, "running"),
            eq(studioNodeRuns.kieTaskId, lease),
            eq(studioNodeRuns.composeOwnerToken, owner.token),
          ),
        ); // fenced: the UPDATE waits behind any pending tx row lock, then re-evaluates WHERE - a concurrently COMMITTED success is observed (no match, no false failure flip). Real-PG interleaving proof remains OPEN (lead-owned).
    } finally {
      clearInterval(hb);
      if (workDir) await cleanupComposeWorkDir(workDir);
    }
  }
}

// Durable success is never demoted by a lost ACK. Retry only the exact stored
// job/lease, after the asset transaction committed. No submit or billing here.
async function acknowledgeCommittedCompose(runId: string, lease: string): Promise<void> {
  const socket = supervisorSocketFromEnv();
  if (!socket) return;
  const reply = await new ComposeSupervisorClient(socket).ack(runId, lease);
  if ("error" in reply || reply.state !== "ok") throw new Error("compose ACK not confirmed");
  await db
    .update(studioNodeRuns)
    .set({ composeAckedAt: new Date(), composeAckError: null, composeAckFailures: 0, composeAckNextAt: null })
    .where(
      and(eq(studioNodeRuns.id, runId), eq(studioNodeRuns.status, "succeeded"), eq(studioNodeRuns.kieTaskId, lease)),
    );
}

async function reconcileCommittedComposeAcks(): Promise<void> {
  if (!composeEnabled() || !supervisorSocketFromEnv()) return;
  const rows = await db
    .select({ id: studioNodeRuns.id, lease: studioNodeRuns.kieTaskId })
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.nodeType, "preview"),
        eq(studioNodeRuns.status, "succeeded"),
        isNull(studioNodeRuns.composeAckedAt),
        sql`${studioNodeRuns.kieTaskId} IS NOT NULL`,
        or(isNull(studioNodeRuns.composeAckNextAt), sql`${studioNodeRuns.composeAckNextAt} < now()`),
        or(
          isNull(studioNodeRuns.composeAckAttemptedAt),
          sql`${studioNodeRuns.composeAckAttemptedAt} < now()-interval '60 seconds'`,
        ),
        sql`EXISTS(SELECT 1 FROM studio_assets a WHERE a.run_id=${studioNodeRuns.id})`,
      ),
    )
    .orderBy(sql`${studioNodeRuns.composeAckAttemptedAt} ASC NULLS FIRST`)
    .limit(5);
  for (const r of rows) {
    // DB-time compare-and-set before I/O bounds retries across replicas.
    const ackClaim = randomUUID();
    const claimed = await db
      .update(studioNodeRuns)
      .set({ composeAckAttemptedAt: sql`now()`, composeAckClaim: ackClaim })
      .where(
        and(
          eq(studioNodeRuns.id, r.id),
          isNull(studioNodeRuns.composeAckedAt),
          or(isNull(studioNodeRuns.composeAckNextAt), sql`${studioNodeRuns.composeAckNextAt} < now()`),
          or(
            isNull(studioNodeRuns.composeAckAttemptedAt),
            sql`${studioNodeRuns.composeAckAttemptedAt} < now()-interval '60 seconds'`,
          ),
        ),
      )
      .returning({ id: studioNodeRuns.id, attemptedAt: studioNodeRuns.composeAckAttemptedAt });
    if (!claimed.length) continue;
    try {
      await acknowledgeCommittedCompose(r.id, r.lease!);
    } catch (error) {
      console.error("compose committed ACK pending", r.id, error);
      await db
        .update(studioNodeRuns)
        .set({
          composeAckFailures: sql`least(${studioNodeRuns.composeAckFailures}+1,1000000)`,
          composeAckError: "ACK outcome unknown; durable output preserved",
          composeAckNextAt: sql`now()+least(60*power(2,least(${studioNodeRuns.composeAckFailures},4)),900)*interval '1 second'`,
        })
        .where(
          and(
            eq(studioNodeRuns.id, r.id),
            isNull(studioNodeRuns.composeAckedAt),
            eq(studioNodeRuns.composeAckClaim, ackClaim),
          ),
        );
    }
  }
}

// Single execution owner across API + worker during migration: a session-level
// advisory lock on a RESERVED connection (the cleanup unit's dedicated-claim
// pattern). Exactly one process runs the execution units per cycle; a process
// that dies releases the lock with the connection. Correctness never depends
// on this lock - claims, fencing, and idempotent settles already make overlap
// safe - the lock only prevents duplicate provider reads and dispatch races.
export async function preflightLlmExecutor(): Promise<void> {
  const direct = process.env.STUDIO_EXECUTOR_DIRECT_DATABASE_URL;
  if (!direct)
    throw new Error(
      "Set STUDIO_EXECUTOR_DIRECT_DATABASE_URL to the same direct PostgreSQL server/database as DATABASE_URL; transaction poolers are unsupported.",
    );
  const owner = postgres(direct, { max: 1, connect_timeout: 10 });
  try {
    // Fail closed if direct owner points to a different database/server.
    // Query backend identity, never compare or log credential-bearing URLs.
    const [directDb] =
      await owner`SELECT current_database() AS name,inet_server_addr()::text AS addr,inet_server_port() AS port`;
    const appRows = await db.execute(
      sql`SELECT current_database() AS name,inet_server_addr()::text AS addr,inet_server_port() AS port`,
    );
    const appDb = appRows[0];
    if (!appDb || directDb.name !== appDb.name || directDb.addr !== appDb.addr || directDb.port !== appDb.port)
      throw new Error("executor direct connection must target the application database server");
  } catch (error) {
    const name =
      error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(error.name) ? error.name : "UnknownError";
    throw new Error(
      "LLM executor preflight failed [" +
        name +
        "]: verify STUDIO_EXECUTOR_DIRECT_DATABASE_URL reaches the same database/server as DATABASE_URL and is not a transaction pooler. Aliases/proxies may report different server addresses; verify deployment routing before retrying. No dispatcher started.",
    );
  } finally {
    await owner.end({ timeout: 1 });
  }
}

async function withExecutionOwnership(fn: (alive: () => boolean) => Promise<void>): Promise<boolean> {
  // Separate max-one session, never a reserved pooled socket. Postgres-js may
  // throw after release of a dead reserved connection, so no reserve/release
  // is used here. Losing this advisory session stops subsequent cycle units;
  // active LLM work is independently protected by its per-run claim.
  const direct = process.env.STUDIO_EXECUTOR_DIRECT_DATABASE_URL;
  if (!direct)
    throw new Error(
      "STUDIO_EXECUTOR_DIRECT_DATABASE_URL required for durable executor (direct PostgreSQL, not transaction pooler)",
    );
  let healthy = true,
    held = false;
  const owner = postgres(direct, {
    max: 1,
    idle_timeout: 0,
    connect_timeout: 10,
    max_lifetime: 0,
    onclose: () => {
      healthy = false;
    },
  });
  try {
    await owner`SET statement_timeout='5s'`;
    const r = await owner`SELECT pg_try_advisory_lock(hashtext('studio-execution-owner')) AS ok`;
    held = r[0]?.ok === true;
    if (!held) return false;
    await fn(() => healthy);
    return true;
  } finally {
    if (held && healthy) {
      try {
        await owner`SELECT pg_advisory_unlock(hashtext('studio-execution-owner'))`;
      } catch {
        healthy = false;
      }
    }

    try {
      await owner.end({ timeout: 1 });
    } catch {}
  }
}

async function pollStudioRunsOwnedBody(deps: { billing: BillingService }): Promise<void> {
  if (polling || executorDraining) return;
  polling = true;
  try {
    if (localRunSince) {
      // No orphan recovery, old ACK reconciliation or billing sweep at cutover.
      await runLlmQueue(deps);
      await runComposeQueue(deps);
      await pollKieTasks(deps);
      return;
    }

    if (process.env.STUDIO_EXECUTOR_ROLE === "llm") {
      // Only sync-chat work leaves the API. Existing image/task polling,
      // composition, ACK and retention paths keep their current dependencies.
      await withExecutionOwnership(async (alive) => {
        await recoverOrphanedLlmRuns(deps);
        if (!alive() || executorDraining) return;
        await runLlmQueue(deps);
      });
      return;
    }

    // Local mock app must never reconcile or poll retained real-provider backlog.
    if (process.env.STUDIO_MOCK_PROVIDER_LOCAL === "1" && process.env.NODE_ENV === "development") {
      if (process.env.STUDIO_MOCK_QA_USER_ID) {
        await runLlmQueue(deps);
        await runComposeQueue(deps);
      }

      await pollKieTasks(deps);
      return;
    }

    try {
      await reconcileCommittedComposeAcks();
    } catch (error) {
      console.error("compose ACK reconciliation unavailable", error);
    }

    // Sync LLM work is exclusively owned by the durable worker. Never await a
    // long chat response in this API cycle: task/compose/billing polling and API
    // reloads must remain independent. Controlled cutover must drain old code.

    await runComposeQueue(deps);
    await pollKieTasks(deps);
    await reconcileUncertainStarts(deps);
    await reconcileBilling(deps);
  } finally {
    polling = false;
  }
}

// Graceful drain for the durable executor: stop taking cycles, then wait for
// the in-flight chat call to finish within the shutdown budget. Provider calls
// have a configured bound, but a DB stall can still outlast the drain budget. A forced
// kill does not imply successful receipt: claims expire and recovery records
// an unknown result unless completed bytes were already persisted.
export async function stopStudioRunner(drainMs = llmDrainTimeoutMs()): Promise<void> {
  executorDraining = true;
  if (timer) {
    clearInterval(timer);
    timer = null;
  }

  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }

  ownedStudioWork.drain();
  const deadline = Date.now() + drainMs;
  while ((polling || cleanupRunning || !ownedStudioWork.state().drained) && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, Math.min(50, Math.max(1, deadline - Date.now()))));
  const owned = ownedStudioWork.state();
  if (polling || cleanupRunning || !owned.drained || owned.orphaned)
    throw new Error("studio_executor_shutdown_incomplete");
}

// Cleanup unit (lead25/security25/26): ISOLATED from the money-critical poll -
// own mutex, own timer, and a scoped global claim held on a DEDICATED max-1
// connection (session-level advisory lock): the shared pool is never held
// during external IO (no starvation/self-deadlock), and PG releases the lock
// automatically if the claim connection dies. No transaction spans external
// IO, so there is no aborted-tx state to recover: every unit is independently
// try/caught and one unit's failure never skips or poisons the others.
// Residual (flagged to lead): if the claim connection drops mid-cycle while
// an SDK delete is still in flight, another replica may start; deletes are
// idempotent and counter writes are CAS-fenced on the selected
// sweep_attempted_at, so the worst case is a duplicate idempotent DELETE,
// never clobbered counters.
let cleanupClaimClient: ReturnType<typeof postgres> | null = null;

function cleanupClaim(): ReturnType<typeof postgres> {
  if (!cleanupClaimClient) cleanupClaimClient = postgres(process.env.DATABASE_URL!, { max: 1 });
  return cleanupClaimClient;
}

let cleanupRunning = false;

async function runCleanupSweepsOwnedBody(deps: { billing: BillingService }): Promise<void> {
  if (process.env.STUDIO_CLEANUP_ENABLED !== "1") return;
  if (cleanupRunning) return;
  cleanupRunning = true;
  const claim = cleanupClaim();
  let held = false;
  try {
    const res = await claim`SELECT pg_try_advisory_lock(hashtext('studio-cleanup-global')) AS ok`;
    held = res?.[0]?.ok === true;
    if (!held) return; // another replica owns cleanup this cycle
    for (const unit of [
      () => retryValueStorageDeletions(),
      () => sweepComposeOrphans(), // intentionally no-op: offline quiescence required
      () => sweepFailedComposeObjects(), // legacy deterministic keys
      () => sweepComposeOwnerObjects(), // exact token-key manifests; committed assets excluded
      () => sweepExpiredAssets(), // studio assets only
      () => sweepVedFontPinRetention(), // VED font job pins end with output retention
      () => applyPlanLapseRetention(deps), // prospective 30-day rule on lapse
    ]) {
      try {
        await unit();
      } catch (err) {
        console.error("studio cleanup unit failed (isolated; other units unaffected)", err);
      }
    }
  } finally {
    cleanupRunning = false;
    if (held) await claim`SELECT pg_advisory_unlock(hashtext('studio-cleanup-global'))`.catch(() => {}); // a dead connection already released server-side
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

export function startStudioRunner(deps: { billing: BillingService; mediaProbe?: ContainedMediaProbe }): void {
  mediaProbeRef = deps.mediaProbe;
  billingRef = deps.billing;
  if (timer) return;
  if (process.env.STUDIO_BACKGROUND_ENABLED !== "1") return; // lead gates the whole loop for the first candidate
  timer = setInterval(() => {
    void pollStudioRuns(deps).catch((e) => console.error("studio runner cycle failed", e));
  }, 5000);
  timer.unref?.();
  // Cleanup on its own 30s tick (per-row cadence is gated by next_attempt_at;
  // the tick only re-checks eligibility), fully isolated from the money poll.
  if (process.env.STUDIO_CLEANUP_ENABLED === "1") {
    cleanupTimer = setInterval(() => {
      void runCleanupSweeps(deps).catch((e) => console.error("studio cleanup cycle failed", e));
    }, 30_000);
    cleanupTimer.unref?.();
  }
}

export function startNodeRun(
  ...args: Parameters<typeof startNodeRunOwnedBody>
): ReturnType<typeof startNodeRunOwnedBody> {
  return ownedStudioWork.run("startNodeRun", async () => {
    const opts = args[1];
    if (!opts.resultAction) return startNodeRunOwnedBody(...args);
    const { withResultActionAdmission } = await import("./result-action-admission.js");
    return withResultActionAdmission(
      { userId: opts.user.id, workflowId: opts.workflow.id, nodeId: opts.node.id, source: opts.resultAction.source },
      opts.idempotencyKey,
      () => startNodeRunOwnedBody(...args),
    );
  });
}

export function pollStudioRuns(
  ...args: Parameters<typeof pollStudioRunsOwnedBody>
): ReturnType<typeof pollStudioRunsOwnedBody> {
  return ownedStudioWork.run("pollStudioRuns", () => pollStudioRunsOwnedBody(...args));
}

export function runLlmQueue(...args: Parameters<typeof runLlmQueueOwnedBody>): ReturnType<typeof runLlmQueueOwnedBody> {
  return ownedStudioWork.run("runLlmQueue", () => runLlmQueueOwnedBody(...args));
}

export function runCleanupSweeps(
  ...args: Parameters<typeof runCleanupSweepsOwnedBody>
): ReturnType<typeof runCleanupSweepsOwnedBody> {
  return ownedStudioWork.run("runCleanupSweeps", () => runCleanupSweepsOwnedBody(...args));
}
