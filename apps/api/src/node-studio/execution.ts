import { generationAcquisition } from "./asset-provenance.js";
import { compileOwnPrompt, hasPromptReferences, MentionContractError, type ResolvedReference } from "./reference-mentions.js";
import { guardAdmissionAssets } from "./graph-asset-references.js";
import { openComposeFile } from './compose-file.js';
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
import { studioComposeObjectAttempts, studioAssets, studioNodeRuns, studioUserSuspensions, studioWorkflows } from "../db/node-studio-schema.js";
import { buildImageTask, validateImageRequest } from "../image-models.js";
import { seedanceReferenceIssues, assetMediaMetadata, inspectMediaBytes, inspectMediaFile, type ContainedMediaProbe, type MediaMetadata } from "./media-metadata.js";
import { NORMALIZATION_TARGETS, normalizedDerivativeFor } from "./media-normalization.js";
import { ComposeSupervisorClient, SupervisorNotAdmittedError, supervisorSocketFromEnv } from "./compose-supervisor-client.js";
import { CHAT_MODELS } from "../chat-models.js";
import type { BillingService } from "./billing-service.js";
import { nodeTypeDef, normalizeNode, studioModel } from "./catalog.js";
import { nodeSemanticHash, parametersHash, upstreamNodeIds } from "./graph.js";
import { MODEL_CAPABILITIES, llmCapabilitiesFor, legacyRoleFor, buildSeedanceInput, type WireType, type ModelCapabilities } from "./capabilities.js";
import { isOperationModel, validateOperationMedia, buildOperationInput, type OperationMediaInfo } from "./operations.js";
import { providerFor, studioRunsEnabled } from "./providers/registry.js";
import { withComposeOwner, validateComposeDirectUrl, COMPOSE_RECOVERY_GRACE_SECONDS, type ComposeOwner } from "./compose-ownership.js";
import { hostname } from "node:os";
import postgres from "postgres";
import { deleteObject, objectAbsent, putBytes, putComposeFile, signedGetUrl, studioStorage } from "./storage.js";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";
import { COMPOSE_LIMITS, COMPOSE_PER_USER_INFLIGHT, cleanupComposeWorkDir, composeEnabled, makeComposeWorkDir, sweepComposeOrphans, type ComposePlan } from "./compose.js";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { requireComposeWorkspace, composeWorkspaceError, composeAdditionalDiskBytes } from "./compose-workspace.js";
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

// Hash that binds a quote to the exact graph state it was issued for.
export function quoteBindingHash(workflow: WorkflowRow, node: StudioNode, effectivePrompt?: string, mentionIdentity?:unknown, seedanceIdentity?:unknown): string {
  if(node.data.modelId === "bytedance/seedance-2-5" && !seedanceIdentity) throw new StudioError(400,"quote_context_missing","参照を確認して見積もりを取り直してください。");
  return parametersHash({
    workflowId: workflow.id, version: workflow.version,
    ...(node.data.modelId === "bytedance/seedance-2-5" ? {seedanceIdentity,outputEpoch:workflow.outputEpoch} : {}),
    nodeId: node.id, modelId: node.data.modelId ?? null,
    prompt: node.data.prompt ?? "", parameters: node.data.parameters ?? {},
    ...(hasPromptReferences(node.data.promptReferences)?{promptReferences:node.data.promptReferences,mentionIdentity}:{}),
    ...(node.data.kind === "voice" ? { effectivePrompt: effectivePrompt ?? null, outputEpoch: workflow.outputEpoch } : {}),
  });
}

// Lock order shared with workflow PUT: workflow first, then run. Hold through
// asset insertion, after all remote download/upload waits have completed.
export async function lockWorkflowForOutput(tx: any, workflowId: string): Promise<StudioGraph | null> {
  const res: any = await tx.execute(sql`SELECT graph FROM studio_workflows WHERE id = ${workflowId} FOR UPDATE`);
  const row = Array.isArray(res) ? res[0] : res?.rows?.[0];
  return row?.graph as StudioGraph ?? null;
}

export async function outputStaleInTransaction(tx: any, workflowId: string, runId: string, graph: StudioGraph | null): Promise<boolean> {
  const [run] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, runId)).limit(1);
  return !run || !graph || !runCurrentForNode(graph, graph.nodes.find((n) => n.id === run.nodeId), run);
}

// Admission after any async input/billing work must not race a save (including
// edit/revert). An unused authorized ticket has no hold/charge; no provider is
// dispatched if the saved version changed. User retries from current state.
async function lockRunLicense(tx:any,workflow:WorkflowRow,userId:string):Promise<void>{
 if(!workflow.entitlementWorkflowId)return;
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId+":"+workflow.entitlementWorkflowId},0))`);
 if(!billingRef||!(await billingRef.hasWorkflowPurchase(userId,workflow.entitlementWorkflowId)))throw new StudioError(403,"import_license_revoked","購入のアクセス権がありません。");
}
// Serialize the irreversible provider admission against refund. A job already
// accepted by a provider cannot be recalled; later reads stay access-checked.
export async function withRunLicenseDispatch<T>(run:RunRow,billing:BillingService,fn:()=>Promise<T>):Promise<T>{
 const [workflow]=await db.select().from(studioWorkflows).where(eq(studioWorkflows.id,run.workflowId)).limit(1);
 if(!workflow)throw new StudioError(404,"not_found","ワークフローが見つかりません。");
 if(!workflow.entitlementWorkflowId)return fn();
 return db.transaction(async tx=>{
  await lockRunLicense(tx,workflow,run.userId);
  const [current]=await tx.select({status:studioWorkflows.status}).from(studioWorkflows).where(eq(studioWorkflows.id,workflow.id)).for("share");
  if(current?.status!=="active")throw new StudioError(403,"import_license_revoked","購入のアクセス権がありません。");
  return fn();
 });
}

async function assertRunWorkflowVersion(tx: any, workflow: WorkflowRow, user:SessionUser): Promise<void> {
  const res: any = await tx.execute(sql`SELECT version, output_epoch, status FROM studio_workflows WHERE id = ${workflow.id} FOR UPDATE`);
  const row = Array.isArray(res) ? res[0] : res?.rows?.[0];
  // guardAdmissionAssets already holds the caller advisory lock, shared with
  // admin suspension. Recheck after async work before any run row is claimed.
  const [suspended]=await tx.select({userId:studioUserSuspensions.userId}).from(studioUserSuspensions).where(eq(studioUserSuspensions.userId,user.id)).limit(1);
  if(suspended)throw new StudioError(403,"account_suspended","このアカウントは停止されています。");
  if(row?.status!=="active"&&!isAdminUser(user))throw new StudioError(403,"workflow_suspended","このワークフローは運営により非公開化されています。");
  if (!admissionSnapshotCurrent(workflow, row)) throw new StudioError(409, "workflow_changed", "ワークフローが更新されました。再読み込みしてから実行してください。");
}

// Inputs for one node execution. v2 fixes:
// - upstream runs are scoped to the CALLER (a buyer running a shared workflow
//   never reads another user's run outputs or private inputs);
// - static upload nodes feed downstream: the referenced asset must belong to
//   the caller or to the workflow owner (purchased workflows carry their
//   canned inputs);
// - upstream text nodes and the caller's own upstream LLM outputs propagate
//   as text context.
async function resolveInputs(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<{ assets: AssetRow[]; texts: string[] }> {
  const upstream = upstreamNodeIds(graph, node.id);
  const assets: AssetRow[] = [];
  const texts: string[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Seller assets are consumable ONLY when the exact asset id is referenced by
  // an upload node inside this authorized graph - never any seller-owned UUID.
  const graphUploadRefs = new Set(
    graph.nodes.filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string").map((n) => n.data.assetId as string),
  );

  if (upstream.length) {
    // Caller-scoped upstream runs only.
    const runs = await db.select().from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.workflowId, workflow.id), inArray(studioNodeRuns.nodeId, upstream), eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.status, "succeeded")))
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
      if (!pick) throw new StudioError(400, "selected_run_unavailable", "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。");
      latestByNode.set(up, pick);
    }
    // User-ruled semantics (2026-11-08): an edited node's existing output
    // stays usable downstream until a newer run supersedes it. Only durable
    // invalidation (license revocation / safety) excludes a run here.
    for (const [nodeId, run] of latestByNode) if (run.outputInvalidated) latestByNode.delete(nodeId);
    // A durably-invalidated pinned run rejects the same way: explicit selection
    // must never degrade into a silently unbound connected input.
    for (const up of pinnedNodes) if (!latestByNode.has(up)) throw new StudioError(400, "selected_run_unavailable", "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。");
    const runIds = [...latestByNode.values()].map((r) => r.id);
    if (runIds.length) {
      const rows = await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds));
      assets.push(...rows);
    }
    // Text propagation: upstream LLM outputs (caller-scoped) + static text nodes.
    for (const up of upstream) {
      const upNode = byId.get(up);
      if (upNode?.data.kind === "text") {
        const t = String(upNode.data.prompt ?? upNode.data.parameters?.text ?? "").trim();
        if (t) texts.push(t);
      }
      const upRun = latestByNode.get(up);
      if (node.data.kind === "voice" && upNode?.data.kind === "llm") {
        const out = upRun?.output as { text?: unknown } | null;
        if (!upRun || upRun.nodeType !== "llm" || typeof out?.text !== "string" || !out.text.trim()) {
          throw new StudioError(400, "upstream_output_unavailable", "接続元のテキスト出力がまだありません。先に接続元ノードを実行してください。");
        }
      }
      if (upRun?.nodeType === "llm") {
        const out = upRun.output as { text?: unknown } | null;
        const t = typeof out?.text === "string" ? out.text.trim() : "";
        if (t) texts.push(t);
      }
      // Static upload nodes upstream: resolve their referenced asset.
      if (upNode?.data.kind === "upload" && upNode.data.assetId) {
        const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, upNode.data.assetId)).limit(1);
        if (asset && (asset.userId === user.id || (asset.userId === workflow.ownerId && graphUploadRefs.has(asset.id)))) assets.push(asset);
      }
    }
  }
  // Direct reference on the node itself (upload nodes): caller or workflow owner.
  if (node.data.assetId) {
    if (!/^[0-9a-f-]{36}$/i.test(node.data.assetId)) throw new StudioError(400, "bad_reference", "参照アセットIDが不正です。");
    const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, node.data.assetId)).limit(1);
    const callerOwned = asset?.userId === user.id;
    const graphReferencedSellerAsset = !!asset && asset.userId === workflow.ownerId && graphUploadRefs.has(asset.id);
    if (!asset || (!callerOwned && !graphReferencedSellerAsset)) throw new StudioError(400, "bad_reference", "参照アセットが見つかりません。");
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
    reference_videos: { types: ["video/mp4", "video/quicktime", "video/x-matroska"], maxBytes: 200_000_000, label: "参照動画" },
    reference_audios: { types: ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/aac", "audio/ogg"], maxBytes: 15_000_000, label: "参照音声" },
  },
  "grok-imagine-image-to-image": {
    reference_images: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10_000_000, label: "参照画像" },
  },
  "gpt-4o-image": {
    reference_images: { types: ["image/jpeg", "image/pjpeg", "image/jfif", "image/png", "image/webp"], maxBytes: null, label: "参照画像" },
  },
  // Operation models (docs 2026-11-05; see operations.ts). mime/size here;
  // dimension/duration/fps/bitrate constraints run in validateOperationMedia.
  "topaz/image-upscale": {
    source_image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10_000_000, label: "元画像" },
  },
  "topaz/video-upscale": {
    source_video: { types: ["video/mp4", "video/quicktime", "video/x-matroska"], maxBytes: 50_000_000, label: "元動画" },
  },
  "volcengine/video-to-video-lip-sync": {
    source_video: { types: ["video/mp4", "video/quicktime", "video/x-matroska"], maxBytes: 500_000_000, label: "元動画" },
    speech_audio: { types: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/aac", "audio/mp4", "audio/ogg"], maxBytes: 10_000_000, label: "音声" },
  },
  "infinitalk/from-audio": {
    source_image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 10_000_000, label: "元画像" },
    speech_audio: { types: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/aac", "audio/mp4", "audio/ogg"], maxBytes: 10_000_000, label: "音声" },
  },
  // deepseek-v4-1-flash image input (docs.kie.ai/market/deepseek-v4-1-flash +
  // api-docs.deepseek.com/guides/vision.md, 2026-11-08): jpeg/png/gif/webp, <=32MiB each.
  "deepseek-v4-1-flash": {
    images: { types: ["image/jpeg", "image/png", "image/webp", "image/gif"], maxBytes: 33_554_432, label: "参照画像" },
  },
  "wan/2-7-videoedit": {
    source_video: { types: ["video/mp4", "video/quicktime"], maxBytes: 100_000_000, label: "元動画" },
    reference_image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: null, label: "参照画像" },
  },
};

function modelCapabilitiesFor(node: StudioNode): ModelCapabilities | null {
  if (node.data.kind === "llm") return llmCapabilitiesFor(node.data.modelId ?? "");
  const modelId = node.data.modelId ?? "";
  return MODEL_CAPABILITIES[modelId] ?? null;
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
type BoundReferences={assets:Record<string,AssetRow[]>;descriptors:ResolvedReference[]};
async function resolveRoleBoundAssets(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<BoundReferences> {
  const modelId = node.data.modelId ?? "";
  const caps = modelCapabilitiesFor(node);
  if (!caps) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const directEdges = graph.edges.filter((e) => e.target === node.id);
  const graphUploadRefs = new Set(
    graph.nodes.filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string").map((n) => n.data.assetId as string),
  );
  const mediaEdges = directEdges
    .map((e) => ({ edge: e, src: byId.get(e.source) }))
    .filter((x) => x.src && !["text", "llm"].includes(x.src!.data.kind));
  const textEdges = directEdges
    .map((e) => ({ edge: e, src: byId.get(e.source) }))
    .filter((x) => x.src && ["text", "llm"].includes(x.src!.data.kind));
  // Text/llm edges: prompt_context only, whether declared or legacy.
  for (const { edge } of textEdges) {
    if (edge.targetHandle && edge.targetHandle !== "prompt_context")
      throw new StudioError(400, "unsupported_connection", `テキスト出力は '${edge.targetHandle}' ソケットに接続できません。`);
    if (edge.sourceHandle && edge.sourceHandle !== "text")
      throw new StudioError(400, "unsupported_connection", "sourceHandleが実際の出力種別と一致しません。");
  }
  const genIds = mediaEdges.map((x) => x.src!.id);
  const runs = genIds.length
    ? await db.select().from(studioNodeRuns)
        .where(and(eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.status, "succeeded"), inArray(studioNodeRuns.nodeId, genIds)))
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
    if (!pick) throw new StudioError(400, "selected_run_unavailable", "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。");
    latestByNode.set(src!.id, pick);
  }
  // Same user-ruled semantics as resolveInputs: an edited source node's
  // latest succeeded output remains bindable until superseded; only durable
  // invalidation excludes it.
  for (const [nodeId, run] of latestByNode) if (run.outputInvalidated) latestByNode.delete(nodeId);
  // A durably-invalidated pinned run rejects the same way as in resolveInputs.
  for (const up of pinnedNodes) if (!latestByNode.has(up)) throw new StudioError(400, "selected_run_unavailable", "選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。");
  const runIds = [...latestByNode.values()].map((r) => r.id);
  const assetRows = runIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds)) : [];
  const assetByRunId = new Map(assetRows.map((a) => [a.runId, a]));

  const pending: { edgeId:string;sourceId:string;handle?: string; sourceHandle?: string; asset: AssetRow | null }[] = [];
  for (const { edge, src } of mediaEdges) {
    const s = src!;
    let asset: AssetRow | null = null;
    if (s.data.kind === "upload") {
      if (typeof s.data.assetId === "string" && s.data.assetId) {
        const [a] = await db.select().from(studioAssets).where(eq(studioAssets.id, s.data.assetId)).limit(1);
        if (a && !a.stale && (a.userId === user.id || (a.userId === workflow.ownerId && graphUploadRefs.has(a.id)))) asset = a;
      }
    } else {
      const r = latestByNode.get(s.id);
      const a = r ? assetByRunId.get(r.id) : undefined;
      if (a && !a.stale && a.userId === user.id) asset = a;
    }
    pending.push({edgeId:edge.id,sourceId:edge.source, handle: edge.targetHandle, sourceHandle: edge.sourceHandle, asset });
  }
  // Legacy Seedance image mode key: the pre-contract adapter chose
  // first_frame vs reference_image_urls by the RESOLVED image count
  // (imageUrls.length), not edge count.
  const legacyImageAssetCount = pending.filter((p) => !p.handle && p.asset?.kind === "image").length;
  const roleAssets: Record<string, AssetRow[]> = {};
  const descriptors:ResolvedReference[]=[];
  for (const p of pending) {
    // Declared-handle validation comes FIRST (lead v4): an explicit binding
    // to an unknown or gated role is invalid intent even while its source has
    // no resolved asset yet - never silently ignored into a text-only task.
    let roleDef = p.handle !== undefined ? caps.inputs.find((r) => r.role === p.handle) : undefined;
    if (p.handle !== undefined) {
      if (!roleDef) throw new StudioError(400, "unsupported_connection", `このモデルに入力ソケット '${p.handle}' はありません。`);
      if (roleDef.enabled === false) throw new StudioError(400, "capability_unavailable",
        roleDef.disabledReason ?? "この入力は現在利用できません。");
    }
    if (!p.asset) {
      // EXPLICIT intent cannot be silently omitted (lead v5): a declared
      // media binding whose source has no usable asset fails closed - e.g.
      // first_frame+last_frame both unresolved must NOT degrade to a
      // text-only submit, and resolved-first+unresolved-last must NOT
      // degrade to first-only. Legacy handleless edges keep the pre-contract
      // "contributes nothing" behavior.
      if (p.handle !== undefined) throw new StudioError(400, "upstream_output_unavailable",
        "接続元の出力がまだありません。先に接続元ノードを実行してください。");
      continue;
    }
    const wire = p.asset.kind; // ACTUAL asset kind, never the node category
    if (!["image", "video", "audio"].includes(wire)) continue; // text/file assets are not media inputs
    if (p.sourceHandle && p.sourceHandle !== wire)
      throw new StudioError(400, "unsupported_connection", "sourceHandleが実際のアセット種別と一致しません。");
    let role: string | null;
    if (roleDef) {
      role = roleDef.role;
    } else {
      role = legacyRoleFor(modelId, wire as WireType, legacyImageAssetCount);
      if (!role) throw new StudioError(400, "unsupported_connection",
        "この接続は以前のバージョンでは送信されていなかった入力です。明示的なソケットで接続し直してください。");
      roleDef = caps.inputs.find((r) => r.role === role)!;
      if (roleDef.enabled === false) throw new StudioError(400, "capability_unavailable",
        roleDef.disabledReason ?? "この入力は現在利用できません。");
    }
    if (!roleDef.accepts.includes(wire as WireType)) throw new StudioError(400, "unsupported_connection",
      `${role} は ${wire} 入力を受け付けません。`);
    const rule = MEDIA_RULES[modelId]?.[role];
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
    if (rule) {
      if (!rule.types.includes(p.asset.contentType)) throw new StudioError(400, "unsupported_media",
        NORMALIZATION_TARGETS[p.asset.contentType]
          ? `${rule.label}の自動変換に失敗しているため使用できません。別の形式でアップロードし直してください。`
          : `${rule.label}の形式が対象外です（${p.asset.contentType}）。`);
      if (rule.maxBytes !== null && p.asset.sizeBytes > rule.maxBytes) throw new StudioError(400, "unsupported_media",
        `${rule.label}のサイズが上限を超えています。`);
    }
    const rows=(roleAssets[role]??=[]);
    descriptors.push({edgeId:p.edgeId,sourceId:p.sourceId,role,assetId:p.asset.id,index:rows.length});
    rows.push(p.asset);
  }
  // Reference timing and geometry bind to immutable stored bytes, not self-reported JSON.
  if(modelId === "bytedance/seedance-2-5") {
    for(const [role,kind] of [["reference_audios","audio"],["reference_videos","video"]] as const) {
      const issues=seedanceReferenceIssues((roleAssets[role]??[]).map(a=>assetMediaMetadata(a)),kind);
      if(issues.length) throw new StudioError(400,"unsupported_media",issues.includes("reference_duration_out_of_range")?"参照素材は1件あたり2秒以上30秒以内にしてください。":issues.includes("reference_total_duration_exceeded")?"参照素材の合計時間は30秒以内にしてください。":"参照素材の形式・サイズ・映像条件を確認してください。");
    }
  }
  if (isOperationModel(modelId)) {
    // Same admission as the quote path: dimension/duration/fps/bitrate limits
    // from verified probe metadata (operations.ts, docs 2026-11-05).
    validateOperationMedia(modelId, operationMediaByRole(roleAssets), node.data.parameters ?? {});
  }
  // Role caps enforced here too (the pure builders re-check for Seedance).
  for (const roleDef of caps.inputs) {
    const n = roleAssets[roleDef.role]?.length ?? 0;
    if (roleDef.max !== null && n > roleDef.max) throw new StudioError(400, "invalid_parameters",
      `${roleDef.role} は最大 ${roleDef.max} 件までです（${n} 件）。`);
  }
  return {assets:roleAssets,descriptors};
}

// One effective-text contract for pre-run quote, admission and payload.
// Preserve persisted incoming-edge order and the existing two-newline separators.
export function effectiveNodePrompt(node: StudioNode, texts: string[]): string {
  const ownPrompt = (node.data.prompt ?? "").trim();
  const context = texts.filter(Boolean).join("\n\n");
  const prompt = context ? `${context}\n\n${ownPrompt}`.trim() : ownPrompt;
  if (node.data.kind === "voice") {
    if (!prompt) throw new StudioError(400, "invalid_parameters", "読み上げるテキストが空です。");
    // https://docs.kie.ai/market/elevenlabs/text-to-speech-turbo-2-5
    if (prompt.length > 5000) throw new StudioError(400, "invalid_parameters", "読み上げるテキストは接続元を含めて5000文字までです。");
  }
  return prompt;
}

function compiledPromptFor(node:StudioNode,texts:string[],descriptors:readonly ResolvedReference[]):string{
 try{const own=compileOwnPrompt(node.data.prompt??"",node.data.promptReferences,node.data.modelId??"",descriptors);return effectiveNodePrompt({...node,data:{...node.data,prompt:own}},texts);}
 catch(error){if(error instanceof MentionContractError)throw new StudioError(400,error.code,"参照プロンプトを確認してください。モデルと接続を選び直してください。");throw error;}
}
export async function resolveMentionQuote(user:SessionUser,workflow:WorkflowRow,node:StudioNode,graph:StudioGraph):Promise<{compiledPrompt:string;descriptors:ResolvedReference[]}|undefined>{
 if(!hasPromptReferences(node.data.promptReferences))return undefined;
 const bound=await resolveRoleBoundAssets(user,workflow,node,graph),inputs=await resolveInputs(user,workflow,node,graph);
 const compiledPrompt=compiledPromptFor(node,inputs.texts,bound.descriptors);
 await db.transaction(async tx=>{
   await lockRunLicense(tx,workflow,user.id);await guardAdmissionAssets(tx,user.id,workflow.id,[...inputs.assets,...Object.values(bound.assets).flat()],isAdminUser(user));
   await assertRunWorkflowVersion(tx,workflow,user);
 });
 // Quote validation is pure after DB resolution: no URL signing or fetch.
 // The same registry validator checks the final expanded prompt/count/options.
 const parameters=node.data.parameters??{};
 const str=(v:unknown)=>typeof v==="string"&&v.trim()?v.trim():undefined;
 const req={model:node.data.modelId??"",prompt:compiledPrompt,referenceCount:bound.assets.reference_images?.length??0,aspectRatio:str(parameters.aspectRatio),resolution:str(parameters.resolution),outputFormat:str(parameters.outputFormat)};
 const valid=validateImageRequest(req);
 if(!valid.ok)throw new StudioError(400,"invalid_parameters",valid.error);
 return{compiledPrompt,descriptors:bound.descriptors};
}

// One DB-derived contract shared by quote and execution. Never accepts caller durations.
export function seedanceQuoteContext(workflow:WorkflowRow,node:StudioNode,bound:BoundReferences,texts:string[]){
 const roleAssets=Object.entries(bound.assets).sort(([a],[b])=>a.localeCompare(b)).map(([role,rows])=>({role,assets:rows.map(a=>({id:a.id,runId:a.runId,workflowId:a.workflowId,objectKey:a.objectKey,sha256:a.contentSha256,sizeBytes:a.sizeBytes,metadata:assetMediaMetadata(a)}))}));
 const videos=bound.assets.reference_videos??[];
 let referenceVideoSeconds=0;
 for(const a of videos){const m=assetMediaMetadata(a);if(!m||m.status!=="verified"||m.kind!=="video"||typeof m.durationSeconds!=="number")throw new StudioError(400,"unsupported_media","参照動画の時間を確認できません。");referenceVideoSeconds+=m.durationSeconds;}
 if(!Number.isFinite(referenceVideoSeconds)||referenceVideoSeconds<0||referenceVideoSeconds>30)throw new StudioError(400,"unsupported_media","参照動画の合計は30秒以内にしてください。");
 const compiledPrompt=compiledPromptFor(node,texts,bound.descriptors);
 return {referenceVideoSeconds,identity:{outputEpoch:workflow.outputEpoch,compiledPrompt,roles:roleAssets,descriptors:bound.descriptors}};
}

export async function validateSeedanceQuoteInput(user:SessionUser,workflow:WorkflowRow,node:StudioNode,graph:StudioGraph){
 const bound=await resolveRoleBoundAssets(user,workflow,node,graph);
 const inputs=await resolveInputs(user,workflow,node,graph);
 const parameters=node.data.parameters??{};
 const str=(v:unknown)=>typeof v==="string"&&v.trim()?v.trim():undefined;
 const roleAssets=Object.fromEntries(Object.entries(bound.assets).map(([role,rows])=>[role,rows.map(a=>`asset://${a.id}`)]));
 const built=buildSeedanceInput({prompt:compiledPromptFor(node,inputs.texts,bound.descriptors),roleAssets,resolution:str(parameters.resolution),aspectRatio:str(parameters.aspectRatio),duration:parameters.duration!==undefined?Number(parameters.duration):undefined,generateAudio:typeof parameters.generateAudio==="boolean"?parameters.generateAudio:undefined,outputFormat:str(parameters.outputFormat),draft:typeof parameters.draft==="boolean"?parameters.draft:undefined});
 if(!built.ok)throw new StudioError(400,"invalid_parameters",built.message);
 await db.transaction(async tx=>{await lockRunLicense(tx,workflow,user.id);await guardAdmissionAssets(tx,user.id,workflow.id,[...inputs.assets,...Object.values(bound.assets).flat()],isAdminUser(user));await assertRunWorkflowVersion(tx,workflow,user);}); return seedanceQuoteContext(workflow,node,bound,inputs.texts);
}

// Verified-metadata view of role-bound assets for the operation models
// (operations.ts). Shared by the role-resolution hook, quote and run paths.
function operationMediaInfo(a: AssetRow): OperationMediaInfo {
  const m = assetMediaMetadata(a);
  const verified = m?.status === "verified";
  return {
    kind: a.kind, mimeType: a.contentType, sizeBytes: a.sizeBytes,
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
// seedanceQuoteContext: media facts come from verified asset metadata, never
// from caller-supplied values; identity feeds the quote-binding hash.
export function operationQuoteContext(workflow: WorkflowRow, node: StudioNode, bound: BoundReferences, texts: string[]) {
  const byRole = operationMediaByRole(bound.assets);
  const operationMedia = Object.fromEntries(Object.entries(byRole).map(([role, infos]) => {
    const i = infos[0]; // every operation role is max:1 (capabilities contract)
    return [role, i ? { durationSeconds: i.durationSeconds, width: i.width, height: i.height } : undefined];
  }));
  const roleAssets = Object.entries(bound.assets).sort(([a], [b]) => a.localeCompare(b)).map(([role, rows]) => ({ role, assets: rows.map(a => ({ id: a.id, runId: a.runId, workflowId: a.workflowId, objectKey: a.objectKey, sha256: a.contentSha256, sizeBytes: a.sizeBytes, metadata: assetMediaMetadata(a) })) }));
  const compiledPrompt = compiledPromptFor(node, texts, bound.descriptors);
  return { operationMedia, identity: { outputEpoch: workflow.outputEpoch, compiledPrompt, roles: roleAssets, descriptors: bound.descriptors } };
}

// Quote-time admission for the operation models: same pure validators as the
// run path (asset:// bindings stand in for signed URLs), plus the shared
// license/admission/version guards inside one transaction.
export async function validateOperationQuoteInput(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph) {
  const bound = await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  const prompt = compiledPromptFor(node, inputs.texts, bound.descriptors);
  const roleUrls = Object.fromEntries(Object.entries(bound.assets).map(([role, rows]) => [role, rows.map(a => `asset://${a.id}`)]));
  buildOperationInput(node.data.modelId ?? "", roleUrls, node.data.parameters ?? {}, prompt);
  await db.transaction(async tx => { await lockRunLicense(tx, workflow, user.id); await guardAdmissionAssets(tx, user.id, workflow.id, [...inputs.assets, ...Object.values(bound.assets).flat()], isAdminUser(user)); await assertRunWorkflowVersion(tx, workflow, user); });
  return operationQuoteContext(workflow, node, bound, inputs.texts);
}

export async function resolveVoiceQuotePrompt(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<string> {
  await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  return effectiveNodePrompt(node, inputs.texts);
}

// Current custom-mode schema: https://docs.kie.ai/suno-api/generate-music
// Keep existing title/prompt mapping and vocal guards; only validate the wired mode.
export function buildSunoCustomInput(node: StudioNode, prompt: string): Record<string, unknown> {
  const parameters = node.data.parameters ?? {};
  const ownPrompt = (node.data.prompt ?? "").trim();
  const str = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };
    const sunoModel = str(parameters.sunoModel) ?? "V6";
    if (!["V6", "V6_MINI", "V6_WILD"].includes(sunoModel)) throw new StudioError(400, "invalid_parameters", "BGMモデルは V6 / V6_MINI / V6_WILD です。");
    const title = (str(parameters.title) ?? ownPrompt.slice(0, 80) ?? "").trim();
    if (!title) throw new StudioError(400, "invalid_parameters", "BGMのタイトルが必要です。");
    if (title.length > 80) throw new StudioError(400, "invalid_parameters", "BGMのタイトルは80文字までです。");
    const instrumental = typeof parameters.instrumental === "boolean" ? parameters.instrumental : true;
    const style = str(parameters.style);
    const lyrics = str(parameters.lyrics);
    const negative = str(parameters.negativeTags);
    if (style && style.length > 1000) throw new StudioError(400, "invalid_parameters", "BGMのスタイルは1000文字までです。");
    if (lyrics && lyrics.length > 5000) throw new StudioError(400, "invalid_parameters", "BGMの歌詞は5000文字までです。");
    // V6 prompt-fallback ceiling is not explicit in the docs. Apply the
    // documented lyrics ceiling conservatively to text we send as sung lyrics.
    if (!instrumental && !lyrics && prompt.length > 5000) throw new StudioError(400, "invalid_parameters", "BGMの歌詞用テキストは接続元を含めて5000文字までです。");
    if (!instrumental && !lyrics && !prompt) throw new StudioError(400, "invalid_parameters", "歌詞またはプロンプトが必要です。");
    const input: Record<string, unknown> = {
      custom_mode: true, instrumental, model: sunoModel, title,
      ...(style ? { style } : {}),
      ...(lyrics ? { lyrics } : instrumental || !prompt ? {} : { prompt }),
    };
    if (!style && !lyrics && !negative) throw new StudioError(400, "invalid_parameters", "カスタムBGMにはスタイル・歌詞・除外タグのいずれかが必要です。");
    const duration = num(parameters.duration);
    if (duration !== undefined) {
      if (duration < 10 || duration > 360) throw new StudioError(400, "invalid_parameters", "BGMの長さは10〜360秒です。");
      input.duration = duration;
    }
    if (negative) input.negative_tags = negative;
  return input;
}

export async function validateSunoQuoteInput(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<void> {
  await resolveRoleBoundAssets(user, workflow, node, graph);
  const inputs = await resolveInputs(user, workflow, node, graph);
  buildSunoCustomInput(node, effectiveNodePrompt(node, inputs.texts));
}

type ProviderTask = { mode: "kie-task"; model: string; input: Record<string, unknown> } | { mode: "kie-chat"; endpoint: string; providerId: string; prompt: string; images?: string[] };

async function buildProviderTask(node: StudioNode, assets: AssetRow[], texts: string[], ctx?: { user: SessionUser; workflow: WorkflowRow; graph: StudioGraph; bound?: BoundReferences }): Promise<ProviderTask> {
  const kind = node.data.kind;
  const modelId = node.data.modelId ?? "";
  const model = studioModel(modelId);
  if (!model || model.kind !== kind) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  if (!model.executable) throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
  const ownPrompt = (node.data.prompt ?? "").trim();
  const resolved=ctx?.bound??(ctx?await resolveRoleBoundAssets(ctx.user,ctx.workflow,node,ctx.graph):undefined);
  if(resolved&&hasPromptReferences(node.data.promptReferences)){
    for(const [role,rows]of Object.entries(resolved.assets)){
      const descriptors=resolved.descriptors.filter(d=>d.role===role);
      if(descriptors.length!==rows.length||descriptors.some((d,i)=>d.index!==i||d.assetId!==rows[i].id))throw new StudioError(400,"reference_changed","参照の順序が更新されました。");
    }
  }
  const prompt=compiledPromptFor(node,texts,resolved?.descriptors??[]);
  const parameters = node.data.parameters ?? {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };
  if (isOperationModel(modelId)) {
    // Operation models (upscale / lip sync / talking photo / video edit):
    // media admission re-checked against FRESH DB metadata, then the same pure
    // builder as the quote path assembles the provider input with signed URLs.
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    const bound = resolved!;
    validateOperationMedia(modelId, operationMediaByRole(bound.assets), parameters);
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
    const refAssets = bound.assets["reference_images"] ?? [];
    const refUrls = await Promise.all(refAssets.map((a) => signedGetUrl(a.objectKey, 3600)));
    const req = { model: modelId, prompt, referenceCount: refUrls.length, aspectRatio: str(parameters.aspectRatio), resolution: str(parameters.resolution), outputFormat: str(parameters.outputFormat) };
    const valid = validateImageRequest(req);
    if (!valid.ok) throw new StudioError(400, "invalid_parameters", valid.error);
    return { mode: "kie-task", ...buildImageTask(req, refUrls) };
  }
  if (kind === "video") {
    // Seedance 2.5: role-keyed contract path (capabilities v1). All mode,
    // count, requiredness and media constraints are validated BEFORE the
    // provider call; buildSeedanceInput is the same pure validator the
    // offline evidence covers.
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    const bound = resolved!;
    const roleAssets: Record<string, string[]> = {};
    for (const [role, rows] of Object.entries(bound.assets))
      roleAssets[role] = await Promise.all(rows.map((a) => signedGetUrl(a.objectKey, 3600)));
    const built = buildSeedanceInput({
      prompt,
      roleAssets,
      resolution: str(parameters.resolution),
      aspectRatio: str(parameters.aspectRatio),
      duration: parameters.duration !== undefined ? Number(parameters.duration) : undefined,
      generateAudio: typeof parameters.generateAudio === "boolean" ? parameters.generateAudio : undefined,
      outputFormat: str(parameters.outputFormat),
      webSearch: typeof parameters.webSearch === "boolean" ? parameters.webSearch : undefined,
      draft: typeof parameters.draft === "boolean" ? parameters.draft : undefined,
    });
    if (!built.ok) throw new StudioError(400, "invalid_parameters", built.message);
    return { mode: "kie-task", model: modelId, input: built.input };
  }
  if (["voice", "sfx", "bgm"].includes(kind) || model.execution === "kie-chat") {
    // Single execution contract: these models accept prompt_context only;
    // any media edge (declared or legacy) fails closed here.
    if (!ctx) throw new StudioError(500, "internal", "内部コンテキストが不足しています。");
    if (!ctx.bound) await resolveRoleBoundAssets(ctx.user, ctx.workflow, node, ctx.graph);
  }
  if (kind === "voice") {
    if (!prompt) throw new StudioError(400, "invalid_parameters", "読み上げるテキストが空です。");
    const voice = str(parameters.voice);
    if (!voice) throw new StudioError(400, "invalid_parameters", "voice を指定してください。");
    return { mode: "kie-task", model: modelId, input: { text: prompt, voice } };
  }
  if (kind === "sfx") {
    // elevenlabs/sound-effect-v2 (schema corroborated across KIE openapi mirrors, 2026-11-04)
    if (!prompt) throw new StudioError(400, "invalid_parameters", "効果音の説明が空です。");
    if (prompt.length > 5000) throw new StudioError(400, "invalid_parameters", "効果音の説明は5000文字までです。");
    const input: Record<string, unknown> = { text: prompt };
    if (typeof parameters.loop === "boolean") input.loop = parameters.loop;
    const duration = num(parameters.durationSeconds);
    if (duration !== undefined) {
      if (duration < 0.5 || duration > 22) throw new StudioError(400, "invalid_parameters", "効果音の長さは0.5〜22秒です。");
      input.duration_seconds = duration;
    }
    const influence = num(parameters.promptInfluence);
    if (influence !== undefined) {
      if (influence < 0 || influence > 1) throw new StudioError(400, "invalid_parameters", "prompt_influence は0〜1です。");
      input.prompt_influence = influence;
    }
    const format = str(parameters.outputFormat);
    if (format) input.output_format = format;
    return { mode: "kie-task", model: modelId, input };
  }
  if (kind === "bgm") {
    // Suno via KIE current canonical doc (docs.kie.ai/suno-api/generate-music, read 2026-11-04):
    // unified jobs/createTask, model "ai-music-api/generate", custom_mode always required.
    const input = buildSunoCustomInput(node, prompt);
    return { mode: "kie-task", model: modelId, input };
  }
  if (kind === "llm") {
    if (!prompt) throw new StudioError(400, "invalid_parameters", "プロンプトが空です。");
    const chatModel = CHAT_MODELS.find((m) => m.id === modelId);
    if (!chatModel) throw new StudioError(400, "invalid_model", "未対応のLLMモデルです。");
    // Image bindings (capabilities contract role "images") ride the run
    // snapshot as asset:// URIs; the queued dispatcher signs FRESH URLs so a
    // replay never depends on an expired signature.
    const imageRefs = (resolved?.assets["images"] ?? []).map((a) => `asset://${a.id}`);
    return { mode: "kie-chat", endpoint: chatModel.endpoint, providerId: chatModel.providerId, prompt, ...(imageRefs.length ? { images: imageRefs } : {}) };
  }
  throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
}

// Provider request with any signed URLs redacted, stored on the run row for
// debugging and as the replay payload for queued LLM runs.
function redactedSnapshot(task: ProviderTask): Record<string, unknown> {
  const redact = (v: unknown): unknown => {
    if (typeof v === "string" && v.startsWith("https://")) return "<url>";
    if (Array.isArray(v)) return v.map((x) => (typeof x === "string" && x.startsWith("https://") ? "<url>" : x));
    return v;
  };
  if (task.mode === "kie-chat") return { mode: task.mode, endpoint: task.endpoint, providerId: task.providerId, prompt: task.prompt, ...(task.images?.length ? { images: task.images } : {}) };
  const input: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(task.input)) input[k] = redact(v);
  return { mode: task.mode, model: task.model, input };
}

// Storage quota (lead review): payments supplies the plan quota; accounting is
// ours. Fail CLOSED when the plan state cannot be read (no silent bypass).
// Free users (no plan / quota 0) are uncapped here - free upload policy is
// unresolved and the uploads route is separately gated off by default.
// Runs inside one transaction with a per-user advisory lock so parallel
// writes cannot overshoot.
export async function withStorageQuota<T>(billing: BillingService, userId: string, additionalBytes: number, fn: (tx: any) => Promise<T>): Promise<T> {
  const plan = await billing.getPlanState(userId); // throw = fail closed
  if (!plan || !(plan.storageQuotaBytes > 0)) return db.transaction(fn);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
    const res: any = await tx.execute(sql`SELECT COALESCE(SUM(size_bytes),0)::bigint AS total FROM studio_assets WHERE user_id = ${userId}`);
    const row = Array.isArray(res) ? res[0] : res?.rows?.[0]; // postgres-js returns an array-like
    const used = Number(row?.total ?? 0);
    if (used + additionalBytes > plan.storageQuotaBytes) throw new StudioError(402, "storage_quota_exceeded", "ストレージ容量が不足しています。不要なファイルを削除するかプランを確認してください。");
    return fn(tx);
  });
}

// Settle with persisted outcome. On transport failure the caller keeps the run
// non-terminal with billingStatus='reconcile' so the runner retries.
async function safeSettle(billing: BillingService, input: { ticketId: string; outcome: "succeeded" | "failed"; actualKieCredits?: number; providerRunId?: string }) {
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

async function resolvePreviewClips(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<PreviewClipSnapshot[]> {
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
  const clipOrder = Array.isArray(params.clipOrder) ? params.clipOrder.filter((v): v is string => typeof v === "string") : null;
  const seen = new Set<string>();
  const ordered: StudioNode[] = [];
  const push = (id: string) => {
    if (directSet.has(id) && !seen.has(id)) { const n = byId.get(id); if (n) { ordered.push(n); seen.add(id); } }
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
  const genIds = ordered.filter((n) => ["video", "image", "voice", "sfx", "bgm", "llm", "preview"].includes(n.data.kind)).map((n) => n.id);
  const runs = genIds.length
    ? await db.select().from(studioNodeRuns)
        .where(and(eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.status, "succeeded"), inArray(studioNodeRuns.nodeId, genIds)))
        .orderBy(desc(studioNodeRuns.updatedAt))
    : [];
  const latestByNode = new Map<string, RunRow>();
  for (const r of runs) if (!latestByNode.has(r.nodeId)) latestByNode.set(r.nodeId, r);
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
  const runIds = [...latestByNode.values()].map((r) => r.id);
  const assetRows = runIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds)) : [];
  const assetByRunId = new Map(assetRows.map((a) => [a.runId, a]));

  const clips: PreviewClipSnapshot[] = [];
  const pushAsset = (n: StudioNode, a: AssetRow, kind: PreviewClipSnapshot["kind"], durationSeconds: number | null) =>
    clips.push({ nodeId: n.id, kind, assetId: a.id, objectKey: a.objectKey, text: null, durationSeconds, volume: volumeOf(n.id), muted: mutedOf(n.id) });

  for (const n of ordered) {
    switch (n.data.kind) {
      case "video": case "image": case "voice": case "sfx": case "bgm": {
        const r = latestByNode.get(n.id);
        const a = r ? assetByRunId.get(r.id) : undefined;
        if (!a || a.userId !== user.id) break; // caller's own outputs only
        const kind = n.data.kind === "video" ? "video" : n.data.kind === "image" ? "image" : "audio";
        pushAsset(n, a, kind, kind === "image" ? stillDuration("imageDurationSeconds") : null);
        break;
      }
      case "llm": {
        const r = latestByNode.get(n.id);
        const text = typeof (r?.output as any)?.text === "string" ? String((r!.output as any).text) : "";
        if (text.trim()) clips.push({ nodeId: n.id, kind: "text", assetId: null, objectKey: null, text: text.slice(0, 5000), durationSeconds: stillDuration("textDurationSeconds"), volume: volumeOf(n.id), muted: mutedOf(n.id) });
        break;
      }
      case "text": {
        const raw = (typeof n.data.prompt === "string" && n.data.prompt)
          || (typeof (n.data.parameters as any)?.text === "string" ? String((n.data.parameters as any).text) : "");
        if (raw.trim()) clips.push({ nodeId: n.id, kind: "text", assetId: null, objectKey: null, text: raw.slice(0, 5000), durationSeconds: stillDuration("textDurationSeconds"), volume: volumeOf(n.id), muted: mutedOf(n.id) });
        break;
      }
      case "preview": {
        // Nested preview: compose from its latest composed output (video or
        // audio), same caller-scoped latest-run rule as generation nodes.
        const r = latestByNode.get(n.id);
        const a = r ? assetByRunId.get(r.id) : undefined;
        if (!a || a.userId !== user.id) break;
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
      default: break; // preview/utility nodes contribute nothing
    }
  }
  return clips;
}

export async function startNodeRun(deps: { billing: BillingService }, opts: { user: SessionUser; workflow: WorkflowRow; graph: StudioGraph; node: StudioNode; quoteId: string | null; idempotencyKey: string }): Promise<RunRow> {
  const { billing } = deps;
  const { user, workflow, graph, node, quoteId, idempotencyKey } = opts;
  if (node.data.kind !== "preview" && !studioRunsEnabled()) throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
  if (!nodeTypeDef(node.data.kind)?.executable) throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
  const normNode = normalizeNode(node); // shared defaults: estimate, hash and provider payload all agree
  const isPreview = node.data.kind === "preview";

  // Binding is computed BEFORE the idempotency replay so both the replay and
  // the insert-loser branch bind the CURRENT inputHash - a prior run is never
  // returned when the current inputs no longer match it.
  let inputHash: string;
  let previewSnapshot: { mode: "local-compose"; audioMode: "simultaneous" | "sequential"; clips: PreviewClipSnapshot[] } | null = null;
  let paidInputs: { assets: AssetRow[]; texts: string[] } | null = null;
  let roleBound: BoundReferences | null = null;
  let admissionAssets:AssetRow[]=[];
  if (isPreview) {
    validateContainedComposeParameters(normNode);
    if (!composeEnabled()) throw new StudioError(503, "runs_disabled", "合成機能は現在メンテナンス中です。もうしばらくお待ちください。");
    if (!mediaProbeRef || !(containedComposeConfigured())) throw new StudioError(503, "compose_unavailable", "合成機能は現在利用できません。しばらくしてから再度お試しください。");
    if (await composeAdmissionBlocked()) throw new StudioError(503, "compose_recovering", "合成機能は一時的に停止しています。復旧まで今しばらくお待ちください。"); // distinct code: UI can show "recovering", not "unavailable"
    const clips = await resolvePreviewClips(user, workflow, normNode, graph);
    const clipAssetIds=clips.flatMap(c=>c.assetId?[c.assetId]:[]);
    admissionAssets=clipAssetIds.length?await db.select().from(studioAssets).where(inArray(studioAssets.id,clipAssetIds)):[];
    if(clipAssetIds.some(id=>!admissionAssets.some(a=>a.id===id)))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
    if (!clips.length) throw new StudioError(400, "invalid_parameters", "合成できる上流の出力がありません。先に上流ノードを実行してください。");
    const audioMode = (normNode.data.parameters as any)?.audioMode === "sequential" ? "sequential" as const : "simultaneous" as const;
    previewSnapshot = { mode: "local-compose", audioMode, clips };
    inputHash = createHash("sha256").update(JSON.stringify(previewSnapshot)).digest("hex");
  } else {
    if (!quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。"); // non-preview runs always bind a stored quote
    paidInputs = await resolveInputs(user, workflow, normNode, graph);
    if (normNode.data.kind === "voice") effectiveNodePrompt(normNode, paidInputs.texts);
    if (normNode.data.kind === "bgm") buildSunoCustomInput(normNode, effectiveNodePrompt(normNode, paidInputs.texts));
    // Role validation + binding snapshot BEFORE the idempotent replay below
    // (lead v4): a changed or invalid role binding must never be masked by a
    // replayed run, and the semantic hash must cover effective bindings and
    // source text, not only the old flat asset-id set. This intentionally
    // changes inputHash for pre-contract keys: those now conflict (409)
    // instead of silently replaying under the old semantics.
    roleBound = await resolveRoleBoundAssets(user, workflow, normNode, graph);
    const bound = roleBound;
    admissionAssets=[...paidInputs.assets,...Object.values(bound.assets).flat()];
    // Exact PAYLOAD order per role (edge order) - the provider receives an
    // ordered array, so a reorder is a different semantic input and must hash
    // differently (lead v5). Role NAMES are sorted for stability only.
    const roleBindings = Object.entries(bound.assets)
      .map(([role, rows]) => `${role}:${rows.map((a) => a.id).join(",")}`)
      .sort();
    inputHash = parametersHash({ ...(hasPromptReferences(normNode.data.promptReferences)?{promptReferences:normNode.data.promptReferences,compiledPrompt:compiledPromptFor(normNode,paidInputs.texts,bound.descriptors),descriptors:bound.descriptors}:{}), nodeId: normNode.id, modelId: normNode.data.modelId ?? null, prompt: normNode.data.prompt ?? "", parameters: normNode.data.parameters ?? {}, inputs: paidInputs.assets.map((a) => a.id).sort(), roleBindings, texts: paidInputs.texts });
  }

  // Idempotent replay: FULL binding - user/workflow/node/quote AND the current
  // inputHash. A key owned by another binding is a conflict, never a silent leak.
  const [existing] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
  if (existing) {
    if (existing.userId !== user.id || existing.workflowId !== workflow.id || existing.nodeId !== node.id || existing.quoteId !== quoteId || existing.inputHash !== inputHash) {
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
    const ids=previewSnapshot!.clips.filter(c=>c.kind!=='text').map(c=>c.assetId!);
    const sizes=ids.length?await db.select({id:studioAssets.id,size:studioAssets.sizeBytes}).from(studioAssets).where(inArray(studioAssets.id,ids)):[];
    const byId=new Map(sizes.map(a=>[a.id,a.size]));
    let total=0;for(const id of ids){const n=byId.get(id);if(typeof n!=='number'||!Number.isSafeInteger(n)||n<=0)throw new StudioError(503,'compose_workspace_unavailable','素材サイズを確認できないため合成を開始できません。');total+=n;}
    if(!Number.isSafeInteger(total)||total>COMPOSE_LIMITS.maxInputBytes)throw new StudioError(400,'compose_too_large','合成する素材の合計は 2048 MiB までです（アップロードは1ファイル 12 MiB まで）。');
    await requireComposeWorkspace(tmpdir(),composeAdditionalDiskBytes(total,COMPOSE_LIMITS.maxOutputBytes,'before-inputs'));
    // Atomic per-user admission (lead API13): the advisory xact lock serializes
    // the inflight check + insert per user, closing the check-then-insert race.
    const inserted = await db.transaction(async (tx) => {
      await lockRunLicense(tx,workflow,user.id);await guardAdmissionAssets(tx,user.id,workflow.id,admissionAssets,isAdminUser(user));
      await assertRunWorkflowVersion(tx, workflow, user);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id + ":studio-compose-inflight"}))`);
      const inflight = await tx.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
        .where(and(eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.nodeType, "preview"), inArray(studioNodeRuns.status, ["queued", "running"])))
        .limit(COMPOSE_PER_USER_INFLIGHT);
      if (inflight.length >= COMPOSE_PER_USER_INFLIGHT) throw new StudioError(429, "too_many_requests", "合成ジョブが混み合っています。完了を待ってから再度お試しください。");
      return tx.insert(studioNodeRuns).values({
        workflowId: workflow.id, nodeId: node.id, userId: user.id, nodeType: node.data.kind,
        modelId: "local/ffmpeg-compose", quoteId: null, ticketId: null, status: "queued",
        billingStatus: "none", inputHash, nodeSigHash: nodeSemanticHash(graph, normNode), requestSnapshot: previewSnapshot, idempotencyKey,
      }).onConflictDoNothing({ target: studioNodeRuns.idempotencyKey }).returning();
    });
    if (!inserted.length) {
      const [dup] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
      if (dup && dup.userId === user.id && dup.workflowId === workflow.id && dup.nodeId === node.id && dup.quoteId === null && dup.inputHash === inputHash) return dup; // lost the race: winner's run, no double compose
      throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
    }
    return inserted[0];
  }

  const { assets, texts } = paidInputs!;
  const mentionIdentity=hasPromptReferences(normNode.data.promptReferences)?{compiledPrompt:compiledPromptFor(normNode,texts,roleBound!.descriptors),descriptors:roleBound!.descriptors}:undefined;
  if (!quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。"); // unreachable: preview returned above; narrows for TS
  // Pre-flight: payments enforces the quote binding server-side (v3):
  // workflowId/nodeId/modelId/parametersHash must match the stored quote
  // exactly or authorize rejects with 409 quote_mismatch. Holds NO credits.
  // Recheck current admission before ticket authorization; insertion rechecks after async work.
  await db.transaction(async tx=>{await lockRunLicense(tx,workflow,user.id);await guardAdmissionAssets(tx,user.id,workflow.id,admissionAssets,isAdminUser(user));await assertRunWorkflowVersion(tx,workflow,user);});
  const { ticket } = await billing.authorizeGeneration({
    userId: user.id, quoteId, idempotencyKey,
    workflowId: workflow.id, nodeId: normNode.id,
    modelId: normNode.data.modelId ?? "", parametersHash: quoteBindingHash(workflow, normNode, normNode.data.kind === "voice" ? effectiveNodePrompt(normNode, texts) : undefined,mentionIdentity,normNode.data.modelId==="bytedance/seedance-2-5"?seedanceQuoteContext(workflow,normNode,roleBound!,texts).identity:isOperationModel(normNode.data.modelId??"")?operationQuoteContext(workflow,normNode,roleBound!,texts).identity:undefined),
  });
  const task = await buildProviderTask(normNode, assets, texts, { user, workflow, graph, bound: roleBound! });
  const snapshot = redactedSnapshot(task);

  // Atomic claim: onConflictDoNothing means exactly ONE requester inserts the
  // row. Only that winner may dispatch to the provider; a concurrent loser
  // re-reads and returns the winner's run - never a second paid task.
  const inserted = await db.transaction(async (tx) => {
    await lockRunLicense(tx,workflow,user.id);await guardAdmissionAssets(tx,user.id,workflow.id,admissionAssets,isAdminUser(user));
    await assertRunWorkflowVersion(tx, workflow, user);
    return tx.insert(studioNodeRuns).values({
    workflowId: workflow.id, nodeId: node.id, userId: user.id, nodeType: node.data.kind,
    modelId: node.data.modelId ?? null, quoteId, ticketId: ticket.id, status: "queued",
    billingStatus: "authorized",
    inputHash, nodeSigHash: nodeSemanticHash(graph, normNode), requestSnapshot: snapshot, idempotencyKey,
  }).onConflictDoNothing({ target: studioNodeRuns.idempotencyKey }).returning();
  });
  if (!inserted.length) {
    const [dup] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
    if (dup && dup.userId === user.id && dup.workflowId === workflow.id && dup.nodeId === node.id && dup.quoteId === quoteId && dup.inputHash === inputHash) return dup; // lost the race: no dispatch
    throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
  }
  const run = inserted[0];

  if (task.mode === "kie-chat") return run; // executed by the gated runner queue

  try {
    const taskId = await withRunLicenseDispatch(run,billing,()=>providerFor(studioModel(run.modelId ?? "")!).createTask({ model: task.model, input: task.input }));
    const [updated] = await db.update(studioNodeRuns).set({ status: "running", kieTaskId: taskId, updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id)).returning();
    return updated;
  } catch (e: any) {
    if (providerFor(studioModel(run.modelId ?? "")!).isRejection(e) || e instanceof StudioError) {
      // Provider definitely refused: refund FIRST, terminal only after billing
      // reached a clear state.
      const message = String(e.message).slice(0, 500);
      try {
        await safeSettle(billing, { ticketId: ticket.id, outcome: "failed", providerRunId: run.id });
        await db.update(studioNodeRuns).set({ status: "failed", errorMessage: message, billingStatus: "refunded", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        return { ...run, status: "failed", errorMessage: message };
      } catch (settleErr) {
        console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, ticketId: ticket.id, err: String((settleErr as any)?.message ?? settleErr) });
        await db.update(studioNodeRuns).set({ errorMessage: message, billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        return { ...run, errorMessage: message };
      }
    }
    // Unknown acceptance (timeout/5xx): keep queued; the reconciliation sweep
    // flags it. Never auto-resend a maybe-accepted task.
    console.error("STUDIO RUN START UNCERTAIN - provider may have accepted the task", { runId: run.id, err: String(e?.message ?? e) });
    return run;
  }
}

function failureMessage(failMsg: unknown): string {
  const detail = String(failMsg ?? "").slice(0, 180);
  return `生成に失敗しました。クレジットは請求されません。${detail ? ` (${detail})` : ""}時間をおいて再生成してください。`;
}

let mediaProbeRef: ContainedMediaProbe | undefined;
export function containedComposeConfigured(): boolean { return !!mediaProbeRef && !!supervisorSocketFromEnv(); }
class ComposeRecoveryRequired extends Error {}
export function validateContainedComposeParameters(node: StudioNode): void {
  for (const key of ["imageDurationSeconds", "textDurationSeconds"] as const) {
    const value = (node.data.parameters as any)?.[key];
    if (value !== undefined && value !== 3) throw new StudioError(400, "compose_duration_unsupported", "画像・テキストの表示時間は現在3秒のみ対応しています。");
  }
}
let billingRef: BillingService; // set by startStudioRunner/pollStudioRuns entry
export async function retainedOutputLicenseState(tx:any,workflowId:string,userId:string){
 const [licenseWorkflow]=await tx.select().from(studioWorkflows).where(eq(studioWorkflows.id,workflowId)).limit(1);
 const graph=await lockWorkflowForOutput(tx,workflowId);
 const [current]=await tx.select({status:studioWorkflows.status}).from(studioWorkflows).where(eq(studioWorkflows.id,workflowId)).limit(1);
 return{graph,licenseWorkflow,licenseRevoked:!!licenseWorkflow?.entitlementWorkflowId&&current?.status!=="active"};
}
async function storeOutputAsset(run: RunRow, url: string, index: number, expiresAt: Date | null): Promise<void> {
  // Saved-while-running guard: if the node's semantics changed after this run
  // was created, the output is kept (never destructive) but arrives stale so
  // it cannot be restored or fed downstream as the node's current output.
  const { bytes, contentType } = await providerFor(studioModel(run.modelId ?? "")!).downloadOutput(url); // SSRF/DoS guarded
  const ext = contentType.includes("jpeg") ? "jpg" : contentType.includes("webp") ? "webp" : contentType.includes("mp4") ? "mp4" : contentType.includes("mpeg") ? "mp3" : contentType.includes("wav") ? "wav" : contentType.includes("png") ? "png" : "bin";
  const objectKey = `studio/${run.workflowId}/${run.id}/${index}.${ext}`;
  const kind = assetKindFor(run.nodeType);
  // Paid output bytes are retained even if inspection is unavailable/rejected.
  // Such assets remain downloadable, but cannot enter a contained composition.
  const mediaMetadata = await inspectMediaBytes(bytes, kind as "image" | "video" | "audio", mediaProbeRef);
  await putBytes(objectKey, bytes, contentType);
  try {
    await withStorageQuota(billingRef, run.userId, bytes.length, async (tx) => {
      const licenseState=await retainedOutputLicenseState(tx,run.workflowId,run.userId);
      const {graph,licenseWorkflow,licenseRevoked}=licenseState;
      const staleOnArrival=licenseRevoked||await outputStaleInTransaction(tx,run.workflowId,run.id,graph);
      return tx.insert(studioAssets).values({
        workflowId: run.workflowId, runId: run.id, userId: run.userId, entitlementWorkflowId:licenseWorkflow?.entitlementWorkflowId??null,
        ...generationAcquisition(new Date()),
        kind, source: "generated", stale: staleOnArrival, mediaMetadata, contentSha256: mediaMetadata.sha256,
        objectKey, fileName: `run-${run.id.slice(0, 8)}-${index}.${ext}`, contentType, sizeBytes: bytes.length,
        expiresAt:licenseRevoked?new Date():expiresAt,
      }).onConflictDoNothing();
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
export async function publishOutputInTransaction(tx: any, run: RunRow, graph: StudioGraph): Promise<void> {
  // User-ruled semantics (2026-11-08): a re-run supersedes ONLY the same
  // node's own previous output (latest-succeeded selection at resolve time).
  // Downstream outputs stay usable until their own node re-runs; the old
  // downstream output_invalidated/asset-stale cascade is removed. The flags
  // remain for genuine license/safety paths. Provenance (stale-on-arrival)
  // is still recorded unobtrusively at asset insert.
  await tx.execute(sql`UPDATE studio_workflows SET output_epoch = output_epoch + 1 WHERE id = ${run.workflowId}`);
}

export async function publishSucceededRun(run: RunRow, values: Partial<RunRow>): Promise<void> {
  await db.transaction(async (tx) => {
    const graph = await lockWorkflowForOutput(tx, run.workflowId);
    if (!graph) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
    const [locked] = await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).for("update").limit(1);
    if (!locked || !["running", "succeeded"].includes(locked.status)) return;
    // A retried publication may only refresh settled billing metadata after
    // success. It must not overwrite the published output or advance epoch.
    if (locked.status === "succeeded") {
      const billingKeys = ["billingStatus", "creditsCharged", "kieCreditsConsumed", "kieCreditsProvenance", "usagePending", "updatedAt"] as const;
      const billingValues: Record<string, unknown> = {};
      for (const key of billingKeys) if (values[key] !== undefined) billingValues[key] = values[key];
      if (Object.keys(billingValues).length) await tx.update(studioNodeRuns).set(billingValues).where(eq(studioNodeRuns.id, run.id));
      return;
    }
    const rows = await tx.update(studioNodeRuns).set(values)
      .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running"))).returning();
    if (rows.length) await publishOutputInTransaction(tx, rows[0], graph);
  });
}

async function pollKieTasks(deps: { billing: BillingService }): Promise<void> {
  const runs = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "running"), sql`${studioNodeRuns.kieTaskId} is not null`, sql`${studioNodeRuns.nodeType} <> 'preview'`))
    .orderBy(desc(studioNodeRuns.createdAt)).limit(25);
  for (const run of runs) {
    try {
      const data = await providerFor(studioModel(run.modelId ?? "")!).pollTask(run.kieTaskId!);
      const state = providerFor(studioModel(run.modelId ?? "")!).taskState(data);
      if (state === "fail") {
        try {
          await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "failed", providerRunId: run.kieTaskId! });
          await db.update(studioNodeRuns).set({ status: "failed", errorMessage: failureMessage(data.failMsg), creditsCharged: 0, billingStatus: "refunded", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        } catch (settleErr) {
          console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
          await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        }
        continue;
      }
      if (state !== "success") continue;
      const usage = providerFor(studioModel(run.modelId ?? "")!).creditsConsumed(data); // null = unknown -> pending_usage, never a guessed bill
      let settlement;
      try {
        // providerRunId is required on success so payments can dedupe across tickets.
        settlement = (await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: usage ?? undefined, providerRunId: run.kieTaskId! })).settlement;
      } catch (settleErr) {
        // Money state unknown: stay non-terminal, retry next cycle.
        console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
        await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        continue;
      }
      const usagePending = settlement.status === "pending_usage";
      const plan = await deps.billing.getPlanState(run.userId).catch(() => null);
      const expiresAt = plan?.planKey ? null : new Date(Date.now() + RETENTION_MS);
      // Storage-blocked runs (quota): durable user-visible state, retried at
      // most every 15 min - storing a settled output is NOT a paid resend.
      if (run.storageBlocked && Date.now() - run.updatedAt.getTime() < 15 * 60 * 1000) continue;
      const urls = providerFor(studioModel(run.modelId ?? "")!).outputUrls(data);
      const stored = await db.select({ key: studioAssets.objectKey }).from(studioAssets).where(eq(studioAssets.runId, run.id));
      const storedIdx = new Set(stored.map((r) => { const m = /\/(\d+)\.[a-z0-9]+$/.exec(r.key); return m ? Number(m[1]) : -1; }));
      try {
        for (let index = 0; index < urls.length; index++) {
          if (!storedIdx.has(index)) await storeOutputAsset(run, urls[index], index, expiresAt); // throws -> retried next poll
        }
      } catch (storeErr) {
        if (storeErr instanceof StudioError && storeErr.code === "storage_quota_exceeded") {
          await db.update(studioNodeRuns).set({
            storageBlocked: true,
            errorMessage: "ストレージ容量が不足しているため生成結果を保存できません。容量を空けると自動で保存されます。課金は確定済みの実費のみです。",
            updatedAt: new Date(),
          }).where(eq(studioNodeRuns.id, run.id));
          continue;
        }
        throw storeErr;
      }
      if (run.storageBlocked) await db.update(studioNodeRuns).set({ storageBlocked: false, errorMessage: null }).where(eq(studioNodeRuns.id, run.id));
      await publishSucceededRun(run, {
        status: "succeeded", creditsCharged: settlement.creditsCharged,
        kieCreditsConsumed: usage === null ? null : String(usage),
        kieCreditsProvenance: usage === null ? null : "provider_rendered", usagePending,
        billingStatus: settlement.status, storageBlocked: false, errorMessage: null, updatedAt: new Date(),
      });
    } catch (e) {
      console.error("studio run poll failed (will retry)", run.id, e);
    }
  }
}

// Orphaned LLM dispatch recovery. A sync LLM run is claimed queued->running by
// the in-process runner below and finished by the same process. If that process
// dies mid-dispatch (dev hot-reload restart, crash, deploy), the row stays
// "running" forever: no provider task id exists to poll and no sweeper covers
// it (reconcileUncertainStarts only handles "queued"). The provider fetch is
// bounded end to end by a 120s AbortSignal (undici ties the signal to the body
// stream, so request + response body are covered). Recovery is billing follow-through only: the
// outcome is UNKNOWN (the call may or may not have reached the provider), so it
// settles as pending_usage and ends terminal failed - NEVER resend, NEVER
// auto-refund - the same semantics as the unknown-outcome path in runLlmQueue.
// Process boot time: an LLM run still "running" with updatedAt BEFORE this
// process started was claimed by a process that no longer exists (node --watch
// kills the old child before the new one boots). Only those rows are safe to
// reclaim - a live dispatch in THIS process is never touched, whatever its age.
const llmRunnerBootAt = new Date();
async function recoverOrphanedLlmRuns(deps: { billing: BillingService }): Promise<void> {
  const stale = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.nodeType, "llm"), sql`${studioNodeRuns.kieTaskId} is null`, lt(studioNodeRuns.updatedAt, llmRunnerBootAt), sql`${studioNodeRuns.updatedAt} < now() - interval '3 minutes'`))
    .limit(10);
  for (const run of stale) {
    try {
      await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: undefined, providerRunId: run.id });
      await db.update(studioNodeRuns).set({
        status: "failed", usagePending: true, billingStatus: "pending_usage",
        errorMessage: "実行が中断され、LLM呼び出しの結果を確認できませんでした。プロバイダ側で処理された可能性があるため照合が必要です。クレジットは未確定です。",
        updatedAt: new Date(),
      }).where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running")));
      console.error("STUDIO LLM ORPHAN RECOVERED - process died mid-dispatch; usage reconcile needed; no automatic resend", { runId: run.id });
    } catch (settleErr) {
      console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
      await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
    }
  }
}

// Sync LLM runs execute here (no provider task id). PAID dispatch: gated by
// STUDIO_RUNS_ENABLED, same as the HTTP start path - a disabled gate means no
// queue consumption at all. Billing is exact per-token when the provider returns
// a usage object AND the model has qualified owner rates (LLM_TOKEN_RATES, e.g.
// deepseek-v4-1-flash 24/0.5/95 credits per 1M tokens, kie.ai product page
// 2026-11-04). Missing usage or unqualified model -> pending_usage (never a
// guessed bill).
export async function runLlmQueue(deps: { billing: BillingService }): Promise<void> {
  if (!studioRunsEnabled()) return; // fail closed: no paid dispatch while disabled
  const queued = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "queued"), eq(studioNodeRuns.nodeType, "llm"), sql`${studioNodeRuns.kieTaskId} is null`))
    .orderBy(studioNodeRuns.createdAt).limit(3);
  for (const run of queued) {
    const claimed = await db.update(studioNodeRuns).set({ status: "running", updatedAt: new Date() })
      .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "queued"))).returning({ id: studioNodeRuns.id });
    if (!claimed.length) continue;
    try {
      const snapshot = run.requestSnapshot as { endpoint?: string; providerId?: string; prompt?: string; images?: string[] } | null;
      if (!snapshot?.endpoint || !snapshot.providerId || !snapshot.prompt) throw new StudioError(400, "invalid_request", "LLM実行の内容を復元できませんでした。");
      // Re-resolve asset:// image bindings to FRESH signed URLs at dispatch;
      // ownership and staleness are re-checked against the current DB.
      const imageIds = (snapshot.images ?? []).map((u) => (typeof u === "string" && u.startsWith("asset://") ? u.slice("asset://".length) : ""));
      if (imageIds.some((id) => !id)) throw new StudioError(400, "invalid_request", "LLM実行の画像を復元できませんでした。");
      const imageAssets = imageIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.id, imageIds)) : [];
      if (imageAssets.length !== imageIds.length || imageAssets.some((a) => a.userId !== run.userId || a.stale))
        throw new StudioError(400, "invalid_request", "LLM実行の画像を復元できませんでした。");
      const assetById = new Map(imageAssets.map((a) => [a.id, a]));
      const imageUrls = await Promise.all(imageIds.map((id) => signedGetUrl(assetById.get(id)!.objectKey, 3600)));
      const { text, usage } = await withRunLicenseDispatch(run,deps.billing,()=>providerFor(studioModel(run.modelId ?? "")!).chatCompletion(snapshot.endpoint!, snapshot.providerId!, snapshot.prompt!, imageUrls));
      // Exact per-token charge when both usage and qualified rates exist; else pending_usage.
      const actualKieCredits = usage ? providerFor(studioModel(run.modelId ?? "")!).llmCreditsForUsage(snapshot.providerId, usage) : null;
      try {
        const { settlement } = await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: actualKieCredits ?? undefined, providerRunId: run.id });
        await publishSucceededRun(run, {
          status: "succeeded", output: { text, tokenUsage: usage ?? undefined, kieCreditRateSource: providerFor(studioModel(run.modelId ?? "")!).llmRateSource(snapshot.providerId) },
          creditsCharged: settlement.creditsCharged,
          kieCreditsConsumed: actualKieCredits === null ? null : String(actualKieCredits),
          kieCreditsProvenance: actualKieCredits === null ? null : "derived_token_rates",
          usagePending: settlement.status === "pending_usage", billingStatus: settlement.status, updatedAt: new Date(),
        });
      } catch (settleErr) {
        console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
        await db.update(studioNodeRuns).set({ output: { text }, billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
      }
    } catch (e: any) {
      const message = String(e?.message ?? e).slice(0, 500);
      if (providerFor(studioModel(run.modelId ?? "")!).isRejection(e) || e instanceof StudioError) {
        // Provider definitely refused OR the request never left us: refund.
        try {
          await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "failed", providerRunId: run.id });
          await db.update(studioNodeRuns).set({ status: "failed", errorMessage: failureMessage(message), billingStatus: "refunded", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        } catch (settleErr) {
          console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
          await db.update(studioNodeRuns).set({ errorMessage: message, billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        }
      } else {
        // Timeout/5xx/empty: provider may have processed the call. NEVER resend,
        // NEVER refund-as-failed: settle as succeeded with unknown usage ->
        // pending_usage (a clear reconcile state), run terminal failed.
        try {
          await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: undefined, providerRunId: run.id });
          await db.update(studioNodeRuns).set({
            status: "failed", usagePending: true, billingStatus: "pending_usage",
            errorMessage: "LLM呼び出しの結果を確認できませんでした。プロバイダ側で処理された可能性があるため照合が必要です。クレジットは未確定です。",
            updatedAt: new Date(),
          }).where(eq(studioNodeRuns.id, run.id));
          console.error("STUDIO LLM OUTCOME UNKNOWN - reconcile needed; no automatic resend", { runId: run.id });
        } catch (settleErr) {
          console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
          await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        }
      }
    }
  }
}

// Queued KIE-task starts whose provider acceptance is unknown past the grace
// window: settle into pending_usage (a CLEAR reconcile state), then terminal
// failed. If settle itself fails the run stays non-terminal for retry.
// Billing follow-through only - no resend, no new paid dispatch.
async function reconcileUncertainStarts(deps: { billing: BillingService }): Promise<void> {
  const stale = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "queued"), sql`${studioNodeRuns.nodeType} <> 'llm'`, sql`${studioNodeRuns.nodeType} <> 'preview'`, sql`${studioNodeRuns.kieTaskId} is null`, sql`${studioNodeRuns.createdAt} < now() - interval '15 minutes'`))
    .limit(10);
  for (const run of stale) {
    try {
      await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: undefined, providerRunId: run.id });
      await db.update(studioNodeRuns).set({
        status: "failed", usagePending: true, billingStatus: "pending_usage",
        errorMessage: "生成開始の結果を確認できませんでした。プロバイダ側で受理された可能性があるため照合が必要です。クレジットは請求されていません。",
        updatedAt: new Date(),
      }).where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "queued")));
      console.error("STUDIO RUN START UNRECONCILED - manual usage reconciliation needed; no automatic resend", { runId: run.id });
    } catch (settleErr) {
      console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
      await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
    }
  }
}

// Durable billing follow-through: runs whose money state never cleared
// (settle transport failure) or whose usage was unknown get retried here.
// Read-only on the provider for usage re-read; no new paid tasks.
async function reconcileBilling(deps: { billing: BillingService }): Promise<void> {
  // 1) settle retries after transport failure (outcome derived from run state)
  const stuck = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.billingStatus, "reconcile"), sql`${studioNodeRuns.nodeType} <> 'preview'`, sql`${studioNodeRuns.updatedAt} < now() - interval '1 minute'`))
    .limit(10);
  for (const run of stuck) {
    try {
      if (run.kieTaskId) {
        const data = await providerFor(studioModel(run.modelId ?? "")!).pollTask(run.kieTaskId);
        const state = providerFor(studioModel(run.modelId ?? "")!).taskState(data);
        if (state !== "success" && state !== "fail") continue; // provider undecided; poll loop owns it
        const usage = state === "success" ? providerFor(studioModel(run.modelId ?? "")!).creditsConsumed(data) : undefined;
        const { settlement } = await safeSettle(deps.billing, {
          ticketId: run.ticketId!, outcome: state === "success" ? "succeeded" : "failed",
          actualKieCredits: usage ?? undefined, providerRunId: run.kieTaskId,
        });
        await db.update(studioNodeRuns).set({
          billingStatus: settlement.status, creditsCharged: settlement.creditsCharged,
          usagePending: settlement.status === "pending_usage",
          ...(state === "fail" ? { status: "failed", errorMessage: failureMessage(data.failMsg) } : {}),
          updatedAt: new Date(),
        }).where(eq(studioNodeRuns.id, run.id));
      } else {
        // No provider task (LLM or never-accepted start): refund is the safe
        // terminal money state only when the run actually failed; LLM successes
        // settle succeeded with unknown usage.
        const succeeded = !!run.output;
        const { settlement } = await safeSettle(deps.billing, {
          ticketId: run.ticketId!, outcome: succeeded ? "succeeded" : "failed",
          actualKieCredits: undefined, providerRunId: run.id,
        });
        const billingValues = {
          billingStatus: settlement.status, creditsCharged: settlement.creditsCharged,
          usagePending: settlement.status === "pending_usage", updatedAt: new Date(),
        };
        if (succeeded) {
          await publishSucceededRun(run, { ...billingValues, status: "succeeded" });
        } else {
          await db.update(studioNodeRuns).set({ ...billingValues,
            status: "failed", errorMessage: run.errorMessage ?? failureMessage("")
          }).where(eq(studioNodeRuns.id, run.id));
        }
      }
    } catch (e) {
      console.error("studio billing reconcile retry pending", run.id, e);
    }
  }
  // 2) pending_usage with a provider task: re-read usage and finish settling.
  const pending = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.billingStatus, "pending_usage"), sql`${studioNodeRuns.nodeType} <> 'preview'`, sql`${studioNodeRuns.kieTaskId} is not null`, sql`${studioNodeRuns.updatedAt} < now() - interval '5 minutes'`))
    .limit(10);
  for (const run of pending) {
    try {
      const data = await providerFor(studioModel(run.modelId ?? "")!).pollTask(run.kieTaskId!);
      const usage = providerFor(studioModel(run.modelId ?? "")!).creditsConsumed(data);
      if (usage === null) continue; // still unknown: stays pending_usage
      const { settlement } = await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: usage, providerRunId: run.kieTaskId! });
      await db.update(studioNodeRuns).set({
        billingStatus: settlement.status, creditsCharged: settlement.creditsCharged,
        kieCreditsConsumed: String(usage), kieCreditsProvenance: "provider_rendered", usagePending: settlement.status === "pending_usage", updatedAt: new Date(),
      }).where(eq(studioNodeRuns.id, run.id));
    } catch (e) {
      console.error("studio pending-usage reconcile retry pending", run.id, e);
    }
  }
}

// 30-day media retention (PRD 6.4): expired studio_assets media only; legacy
// data and workflow records are never touched. Object delete precedes row
// delete and S3 delete is idempotent, so a failed cycle simply retries.
async function sweepExpiredAssets(): Promise<void> {
  if (process.env.STUDIO_CLEANUP_ENABLED !== "1" || process.env.STUDIO_RETENTION_ENABLED !== "1") return;
  if (!studioStorage()) return; // unconfigured storage: nothing is deleted, nothing marked done (the sweep unit logs the skip)
  const rows = await db.select().from(studioAssets)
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
  const rows = await db.select().from(studioAssets)
    .where(sql`${studioAssets.expiresAt} is null and ${studioAssets.source} = 'generated'`)
    .orderBy(studioAssets.createdAt).limit(10);
  if (!rows.length) return;
  const planByUser = new Map<string, { active: boolean } | null>();
  for (const row of rows) {
    if (!planByUser.has(row.userId)) {
      const plan = await deps.billing.getPlanState(row.userId).catch(() => null);
      planByUser.set(row.userId, plan ? { active: !!plan.planKey } : null);
    }
    const plan = planByUser.get(row.userId);
    if (!plan || plan.active) continue; // unknown billing state: skip, never guess
    await db.update(studioAssets).set({ expiresAt: new Date(Date.now() + RETENTION_MS) }).where(eq(studioAssets.id, row.id));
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
  const [stuck] = await db.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"), sql`NOT (${studioNodeRuns.composePaused} AND ${studioNodeRuns.composeHostQuiescent})`, lt(studioNodeRuns.updatedAt, stuckBefore))).limit(1);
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
  if (!studioStorage()) { // unconfigured storage must never masquerade as a clean pass
    if (Date.now() - lastSweepStorageLogAt > 5 * 60 * 1000) {
      lastSweepStorageLogAt = Date.now();
      console.error("compose object sweep skipped: storage unavailable (R2 not configured)");
    }
    return;
  }
  const now = Date.now();
  const batchDeadline = now + 60 * 1000; // batch WALL-TIME cap: a stalled batch never starves the shared poll (billing/retention)
  const failed = await db.select({
    id: studioNodeRuns.id, workflowId: studioNodeRuns.workflowId, sweepAttemptedAt: studioNodeRuns.sweepAttemptedAt,
    sweepFailures: studioNodeRuns.sweepFailures, sweepCleanStreak: studioNodeRuns.sweepCleanStreak,
  }).from(studioNodeRuns)
    // Grace window: only reconcile runs failed for >60min. Runs become
    // "failed" either by the lease-owning worker itself (no late write
    // possible after its own failure) or by guarded operator recovery - which
    // REQUIRES verified host/pid exit first (fail-closed admission).
    .where(and(
      eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "failed"),
      lt(studioNodeRuns.updatedAt, new Date(now - 60 * 60 * 1000)),
      // App-Date bound via TYPED drizzle operators (raw sql fragments cannot
      // serialize Date params): writes and this bound share the same drizzle
      // timestamp serialization, correct under ANY DB session timezone -
      // never DB now() (security24).
      or(isNull(studioNodeRuns.sweepNextAttemptAt), lt(studioNodeRuns.sweepNextAttemptAt, new Date(now)))!,
      // Runs WITH a committed asset row are excluded at selection: their
      // object is a valid user asset - reconciliation must never touch it.
      sql`NOT EXISTS (SELECT 1 FROM studio_assets a WHERE a.run_id = studio_node_runs.id)`,
    ))
    .orderBy(sql`studio_node_runs.sweep_attempted_at ASC NULLS FIRST`).limit(25);
  for (const r of failed) {
    if (Date.now() > batchDeadline) break; // BEFORE any work for the row: unattempted rows stay UNCHANGED (no false failure demotion)
    // Row lease BEFORE external work: claim by advancing sweep_attempted_at
    // with a CAS on the selected value. A replica that loses the DB connection
    // mid-cycle can never clobber the new owner's counters (its completion
    // update CASes on ITS claim value, which no longer matches).
    const claimedAt = new Date();
    const claimed = await db.update(studioNodeRuns).set({ sweepAttemptedAt: claimedAt })
      .where(and(eq(studioNodeRuns.id, r.id),
        r.sweepAttemptedAt ? eq(studioNodeRuns.sweepAttemptedAt, r.sweepAttemptedAt) : isNull(studioNodeRuns.sweepAttemptedAt)))
      .returning({ id: studioNodeRuns.id });
    if (!claimed.length) continue; // another replica claimed it first
    const [a] = await db.select({ id: studioAssets.id }).from(studioAssets).where(eq(studioAssets.runId, r.id)).limit(1);
    let allOk = true;
    let deadlineHit = false;
    if (!a) {
      for (const ext of [".mp4", ".m4a"]) {
        const remaining = batchDeadline - Date.now();
        if (remaining <= 0) { deadlineHit = true; break; } // deadline gates EACH delete: a row starting late never overruns the batch
        try {
          await deleteObject(`studio/${r.workflowId}/${r.id}/composed${ext}`, AbortSignal.timeout(Math.min(30_000, remaining))); // bounded by remaining budget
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
      : Math.min(SWEEP_FAIL_BASE_MS * 2 ** Math.min(failures - 1, 20), SWEEP_FAIL_CAP_MS);     // 30s,60s,...cap 15min
    const done = Date.now(); // FRESH completion clock: backoff is measured from when the row actually finished, never batch start
    await db.update(studioNodeRuns)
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
    runId: string; workflowId: string; userId: string; lease: string; ownerToken: string;
    objectKey: string; ext: string; contentType: string; bytes: number;
    audioOnly: boolean; clipCount: number; totalSeconds: number; expiresAt: Date | null; mediaMetadata?: MediaMetadata;
  },
): Promise<AssetRow | undefined> {
  let asset: AssetRow | undefined;
  await withStorageQuota(deps.billing, input.userId, input.bytes, async (tx) => {
    const [licenseWorkflow]=await tx.select().from(studioWorkflows).where(eq(studioWorkflows.id,input.workflowId)).limit(1);
    const graph = await lockWorkflowForOutput(tx, input.workflowId);
    const [licenseCurrent]=await tx.select({status:studioWorkflows.status}).from(studioWorkflows).where(eq(studioWorkflows.id,input.workflowId)).limit(1);
    if(licenseWorkflow?.entitlementWorkflowId&&licenseCurrent?.status!=="active")throw new StudioError(403,"import_license_revoked","購入のアクセス権がありません。");
    const lockRes: any = await tx.execute(sql`SELECT id FROM studio_node_runs WHERE id = ${input.runId} AND status = 'running' AND kie_task_id = ${input.lease} AND compose_owner_token = ${input.ownerToken} FOR UPDATE`);
    const locked = Array.isArray(lockRes) ? lockRes[0] : lockRes?.rows?.[0];
    if (!locked) throw new ComposeLeaseLost();
    const staleOnArrival = await outputStaleInTransaction(tx, input.workflowId, input.runId, graph);
    const rows = await tx.insert(studioAssets).values({
      workflowId: input.workflowId, runId: input.runId, userId: input.userId, entitlementWorkflowId:licenseWorkflow?.entitlementWorkflowId??null,
      ...generationAcquisition(new Date()),
      kind: input.audioOnly ? "audio" : "video", source: "generated", stale: staleOnArrival, mediaMetadata: input.mediaMetadata ?? null, contentSha256: input.mediaMetadata?.sha256 ?? null,
      objectKey: input.objectKey, fileName: `preview-${input.runId.slice(0, 8)}${input.ext}`, contentType: input.contentType, sizeBytes: input.bytes,
      expiresAt: input.expiresAt,
    }).onConflictDoNothing().returning();
    asset = rows[0];
    if (!asset) throw new Error("compose asset insert conflict; no terminal success");
    await tx.update(studioNodeRuns).set({
      status: "succeeded", billingStatus: "none", creditsCharged: 0, errorMessage: null, composePaused:false,
      output: { composed: true, clipCount: input.clipCount, totalSeconds: Math.round(input.totalSeconds * 100) / 100 },
      updatedAt: new Date(),
    }).where(eq(studioNodeRuns.id, input.runId)); // row lock held: state cannot change underfoot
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
    ? new StudioError(503, "compose_capacity", "サーバーが混み合っているため、合成を開始できませんでした。時間をおいてお試しください。")
    : new StudioError(503, "compose_failed", "合成を完了できませんでした。時間をおいてお試しください。");
}

// Bounded orphan cleanup, not a finite late-writer guarantee. Two successful
// DELETE+HEAD404 passes, one hour apart, retain the manifest for operator audit.
// Committed output keys are never deleted. No bucket lifecycle is modified.
let orphanAuditLast="";let orphanAuditAt=0;
export async function sweepComposeOwnerObjects(): Promise<void> {
  const counts:any=await db.execute(sql`SELECT count(*) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5 AND a.created_at<now()-interval '1 hour' AND (r.id IS NULL OR r.updated_at<now()-interval '1 hour')) pending_past_grace,
    count(*) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5 AND (a.created_at>=now()-interval '1 hour' OR (r.id IS NOT NULL AND r.updated_at>=now()-interval '1 hour'))) under_grace,
    count(*) FILTER(WHERE EXISTS(SELECT 1 FROM studio_compose_operator_alerts q WHERE q.attempt_id=a.id AND q.resolved_at IS NULL)) unresolved_alerts,
    count(*) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5 AND a.created_at<now()-interval '1 hour' AND (r.id IS NULL OR r.updated_at<now()-interval '1 hour') AND (a.last_sweep_at IS NULL OR a.last_sweep_at<now()-interval '1 hour')) due_now,
    count(*) FILTER(WHERE a.sweep_passes>=2) historical_two_pass,
    min(a.created_at) FILTER(WHERE a.sweep_passes<2 AND a.sweep_failures<5) oldest_nonstuck
    FROM studio_compose_object_attempts a LEFT JOIN studio_node_runs r ON r.id=a.run_id
    WHERE (r.id IS NULL OR (r.node_type='preview' AND r.status IN ('failed','succeeded'))) AND NOT EXISTS(SELECT 1 FROM studio_assets s WHERE s.object_key=a.object_key)`);
  const audit=Array.isArray(counts)?counts[0]:counts.rows?.[0];const snapshot=JSON.stringify(audit);
  if(snapshot!==orphanAuditLast || Date.now()-orphanAuditAt>=3600000){console.error("COMPOSE ORPHAN AUDIT",audit);orphanAuditLast=snapshot;orphanAuditAt=Date.now();}
  if(process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED!=="1" || !studioStorage())return;
  const rows:any=await db.execute(sql`SELECT a.id,a.object_key,a.sweep_passes FROM studio_compose_object_attempts a
    LEFT JOIN studio_node_runs r ON r.id=a.run_id WHERE (r.id IS NULL OR (r.node_type='preview' AND r.status IN ('failed','succeeded')))
    AND (r.id IS NULL OR r.updated_at<now()-interval '1 hour') AND a.created_at<now()-interval '1 hour'
    AND a.sweep_passes<2 AND a.sweep_failures<5
    AND(a.last_sweep_at IS NULL OR a.last_sweep_at<now()-interval '1 hour')
    AND NOT EXISTS(SELECT 1 FROM studio_assets s WHERE s.object_key=a.object_key)
    ORDER BY a.last_sweep_at ASC NULLS FIRST LIMIT 5`);
  const deadline=Date.now()+60_000;
  for(const row of(Array.isArray(rows)?rows:rows.rows??[])) {
    if(Date.now()>=deadline || process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED!=="1")break;
    const claim=randomUUID();
    const claimed:any=await db.execute(sql`UPDATE studio_compose_object_attempts SET sweep_claim=${claim},last_sweep_at=now()
      WHERE id=${row.id} AND sweep_passes<2 AND sweep_failures<5
      AND(last_sweep_at IS NULL OR last_sweep_at<now()-interval '1 hour') RETURNING id,sweep_passes`);
    const claimRows=Array.isArray(claimed)?claimed:claimed.rows??[];
    if(!claimRows.length)continue;
    const passNumber=Number(claimRows[0].sweep_passes)+1;
    try {
      const [asset]=await db.select({id:studioAssets.id}).from(studioAssets).where(eq(studioAssets.objectKey,row.object_key)).limit(1);
      if(asset)continue;
      if(process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED!=="1")break;
      const signal=AbortSignal.timeout(Math.max(1,Math.min(10_000,deadline-Date.now())));
      const presentBefore=!(await objectAbsent(row.object_key,signal));
      console.error("COMPOSE ORPHAN PREPASS",{attemptId:row.id,passNumber,presentBefore,latePutSignal:passNumber===2&&presentBefore});
      if(process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED!=="1")break;
      await deleteObject(row.object_key,signal);
      if(process.env.STUDIO_COMPOSE_OWNER_SWEEP_ENABLED!=="1")break;
      if(!await objectAbsent(row.object_key,signal))throw new Error("orphan still present after DELETE");
      await db.execute(sql`UPDATE studio_compose_object_attempts SET sweep_passes=sweep_passes+1,absent_confirmed_at=now(),sweep_error=NULL
        WHERE id=${row.id} AND sweep_claim=${claim}`);
    } catch(error) {
      console.error("COMPOSE ORPHAN OPERATOR CHECK",{attemptId:row.id,errorClass:error instanceof Error?error.constructor.name:"unknown"});
      // Durable operator queue is independent of a log sink. One alert per
      // exact attempt survives restarts, remains open, and is never auto-reset.
      await db.transaction(async tx=>{
        const result:any=await tx.execute(sql`UPDATE studio_compose_object_attempts SET sweep_failures=least(sweep_failures+1,1000000),sweep_error='cleanup unconfirmed; operator check required'
          WHERE id=${row.id} AND sweep_claim=${claim} RETURNING sweep_failures`);
        const failures=Number((Array.isArray(result)?result:result.rows??[])[0]?.sweep_failures??0);
        if(failures>=5)await tx.execute(sql`INSERT INTO studio_compose_operator_alerts(attempt_id,kind)
          VALUES(${row.id},'orphan_cleanup_stuck') ON CONFLICT(attempt_id) DO NOTHING`);
      });
    }
  }
}

class ComposePublicationDeferred extends Error {}

// Reserve under the exact owner fence immediately before calling PUT. A crash
// between reservation and SDK dispatch conservatively consumes budget, never
// grants an extra write. Unrelated probe/fetch/DB errors do not increment it.
export async function reserveComposePut(runId:string,lease:string,ownerToken:string):Promise<number> {
  const result=await db.transaction(async tx=>{
    const result:any=await tx.execute(sql`SELECT compose_put_limit,compose_host_quiescent,compose_put_attempts,compose_paused,compose_put_next_at,compose_put_next_at>now() AS backoff_active
      FROM studio_node_runs WHERE id=${runId} AND status='running' AND kie_task_id=${lease} AND compose_owner_token=${ownerToken} FOR UPDATE`);
    const row=(Array.isArray(result)?result:result.rows??[])[0];if(!row || !row.compose_host_quiescent)throw new ComposeLeaseLost();
    if(row.compose_paused || Number(row.compose_put_attempts)>=Number(row.compose_put_limit)){
      await tx.execute(sql`UPDATE studio_node_runs SET compose_paused=true,compose_host_quiescent=true,error_message='保存処理を停止しました。再実行せずお待ちください。' WHERE id=${runId}`);
      await tx.execute(sql`INSERT INTO studio_compose_run_alerts(run_id,original_run_id,kind)VALUES(${runId},${runId},'compose_put_budget_stopped')ON CONFLICT(original_run_id)DO NOTHING`);
      return 0;
    }
    if(row.backoff_active)throw new ComposePublicationDeferred('PUT backoff');
    const next=Number(row.compose_put_attempts)+1;
    await tx.execute(sql`UPDATE studio_node_runs SET compose_put_attempts=${next},compose_put_next_at=NULL WHERE id=${runId}`);
    return next;
  });
  if(!result)throw new ComposePublicationDeferred('PUT budget stopped');
  return result;
}
export async function deferComposePut(runId:string,lease:string,ownerToken:string,attempt:number):Promise<void> {
  await db.transaction(async tx=>{
    const result:any=await tx.execute(sql`UPDATE studio_node_runs SET compose_paused=(compose_paused OR compose_put_attempts>=compose_put_limit),
      compose_host_quiescent=true,compose_put_next_at=now()+make_interval(secs=>${Math.min(900,60*2**Math.max(0,attempt-1))}),
      error_message=CASE WHEN compose_paused OR compose_put_attempts>=compose_put_limit THEN '保存処理を停止しました。再実行せずお待ちください。' ELSE '保存先への接続を確認しています。再実行せずお待ちください。' END,updated_at=now()
      WHERE id=${runId} AND status='running' AND kie_task_id=${lease} AND compose_owner_token=${ownerToken} RETURNING id,compose_paused`);
    if(!(Array.isArray(result)?result:result.rows??[]).length)throw new ComposeLeaseLost();
    if((Array.isArray(result)?result:result.rows??[])[0]?.compose_paused && (Array.isArray(result)?result:result.rows??[]).length)
      await tx.execute(sql`INSERT INTO studio_compose_run_alerts(run_id,original_run_id,kind) VALUES(${runId},${runId},'compose_put_budget_stopped') ON CONFLICT(original_run_id) DO UPDATE SET resolved_at=NULL`);
  });
}

async function publishContainedCompose(deps: {billing: BillingService}, run: RunRow, lease: string, ownerToken: string, outPath: string, clipCount: number, gateLease: () => Promise<void>, ac: AbortController, resultBytes?: number): Promise<void> {
  const supervisor = new ComposeSupervisorClient(supervisorSocketFromEnv()!);
  const ext = ".mp4";
      // Both callers reached succeeded_unfetched with exact lease/quiescence.
      // Persist that fact under the current owner fence before any retry budget.
      const quiet=await db.update(studioNodeRuns).set({composeHostQuiescent:true}).where(and(eq(studioNodeRuns.id,run.id),eq(studioNodeRuns.status,"running"),eq(studioNodeRuns.kieTaskId,lease),eq(studioNodeRuns.composeOwnerToken,ownerToken))).returning({id:studioNodeRuns.id});
      if(!quiet.length)throw new ComposeLeaseLost();
      // Status is bound to the exact job/lease. Missing/invalid byte counts
      // fall back conservatively to the unchanged output cap.
      const resultBudget=typeof resultBytes==='number' && Number.isSafeInteger(resultBytes) && resultBytes>0 && resultBytes<=COMPOSE_LIMITS.maxOutputBytes ? resultBytes : COMPOSE_LIMITS.maxOutputBytes;
      await requireComposeWorkspace(tmpdir(), composeAdditionalDiskBytes(0,resultBudget,'broker-result'));
      const fetched = await supervisor.fetch(run.id, lease, outPath);
      if (!("bytes" in fetched)) throw new StudioError(503, "compose_unavailable", "合成結果を取得できませんでした。");
      if (ac.signal.aborted) throw new ComposeLeaseLost();
      await gateLease(); // heartbeat after encode
      const outStat = await stat(outPath);
      if (outStat.size > COMPOSE_LIMITS.maxOutputBytes) throw new StudioError(400, "compose_too_large", "合成結果が上限を超えています。");
      await requireComposeWorkspace(tmpdir(), composeAdditionalDiskBytes(0,outStat.size,'fetched-result')); // probe creates another disk copy
      const file = await openComposeFile(outPath,ac.signal);
      try {
      const mediaMetadata = await inspectMediaFile(file, "video", mediaProbeRef,ac.signal);
      if (mediaMetadata.status !== "verified") throw new StudioError(503, mediaMetadata.status==="rejected" ? "media_probe_rejected" : "media_probe_unavailable", "合成結果の検証を完了できませんでした。");
      const totalSeconds = mediaMetadata.status === "verified" ? mediaMetadata.durationSeconds! : 0;
      const contentType = "video/mp4";
      const objectKey = `studio/${run.workflowId}/${run.id}/composed-${ownerToken}${ext}`;
      // Persist exact PUT manifest under the SAME token fence before external IO.
      // A paused old process may still PUT later, but only its own object key.
      await db.transaction(async tx => {
        const r: any = await tx.execute(sql`SELECT id FROM studio_node_runs WHERE id=${run.id} AND status='running' AND kie_task_id=${lease} AND compose_owner_token=${ownerToken} FOR UPDATE`);
        if (!(Array.isArray(r) ? r[0] : r?.rows?.[0])) throw new ComposeLeaseLost();
        await tx.insert(studioComposeObjectAttempts).values({id:randomUUID(),runId:run.id,objectKey}).onConflictDoNothing();
      });
      await gateLease(); // fence immediately before the object write
      const up = new AbortController();
      if (ac.signal.aborted) up.abort(); // already fenced before listener attach
      const upTimer = setTimeout(() => up.abort(), 120_000); // bounded upload
      const onLeaseLost = () => up.abort();                  // lease loss cancels the request itself
      ac.signal.addEventListener("abort", onLeaseLost, { once: true });
      try {
        if(ac.signal.aborted)throw new ComposeLeaseLost();
        const attempt=await reserveComposePut(run.id,lease,ownerToken);
        try {await putComposeFile(objectKey, file, contentType, up.signal);}
        catch(error:any){
          if(ac.signal.aborted)throw new ComposeLeaseLost();
          console.error("COMPOSE PUT FAILED",{runId:run.id,attempt,errorClass:typeof error?.name==="string"?error.name:"unknown",httpStatus:Number.isInteger(error?.$metadata?.httpStatusCode)?error.$metadata.httpStatusCode:null});
          await deferComposePut(run.id,lease,ownerToken,attempt);throw new ComposePublicationDeferred('storage PUT failed');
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
          runId: run.id, workflowId: run.workflowId, userId: run.userId, lease, ownerToken,
          objectKey, ext, contentType, bytes: file.byteLength,
          audioOnly: false, clipCount, totalSeconds, expiresAt, mediaMetadata,
        });
        // Finalize is already durable. An unknown ack must not demote a
        // successful run or repeat rendering; supervisor spool TTL owns cleanup.
        if (asset) await acknowledgeCommittedCompose(run.id, lease).catch(error => console.error("compose ack unknown", run.id, error));
      } catch (err) {
        // Ambiguous outcome: PUT and/or tx may have COMMITTED despite the
        // error. PRESERVE the object; only the aged terminal-state sweep
        // deletes, after confirmed absence + safe age.
        throw err;
      }
      } finally { await file.close(); }
}

async function runComposeQueue(deps: { billing: BillingService }): Promise<void> {
  if (!composeEnabled() || !containedComposeConfigured()) return;
  try { validateComposeDirectUrl(process.env.STUDIO_COMPOSE_DIRECT_DATABASE_URL); } catch (configurationError) {
    console.error("COMPOSE CONFIGURATION BLOCKED: dedicated direct PostgreSQL ownership connection is missing or unsupported; composition admission closed");
    await db.update(studioNodeRuns).set({errorMessage:"合成環境を確認中です。復旧までお待ちください。"})
      .where(and(eq(studioNodeRuns.nodeType,"preview"),inArray(studioNodeRuns.status,["queued","running"])));
    return;
  }
  await withComposeOwner(owner => runComposeQueueOwned(deps, owner));
}
async function runComposeQueueOwned(deps: { billing: BillingService }, owner: ComposeOwner): Promise<void> {
  if (!composeEnabled()) return; // separate from the paid-dispatch gate
  if (!(containedComposeConfigured())) return; // no in-process codec fallback
  // Fail-closed stale admission: recovery uses a separate API ownership
  // token and exact immutable host lease. Unknown outcomes are not flipped.
  const staleBefore = new Date(Date.now() - (COMPOSE_LIMITS.maxWallClockMs + 5 * 60 * 1000));
  const stuck = await db.select({ id: studioNodeRuns.id, userId: studioNodeRuns.userId, updatedAt: studioNodeRuns.updatedAt }).from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"), lt(studioNodeRuns.updatedAt, staleBefore))).limit(1);
  if (stuck.length && Date.now() - lastStuckLogAt > 5 * 60 * 1000) { // rate-limited operator signal
    lastStuckLogAt = Date.now();
    console.error("STUDIO COMPOSE RECOVERY PENDING - exact host job/lease must be reconciled; unknown states keep admission closed. Never manually flip failed without verified supervisor quiescence and API ownership fence.", { runId: stuck[0].id, since: stuck[0].updatedAt });
  }

  // Global admission (lead API12): one concurrent composition across ALL API
  // instances, not per process. pg_try_advisory_xact_lock serializes the
  // check-and-claim; an already-running preview run is the semaphore row.
  const admittedId = await db.transaction(async (tx) => {
    const lockRes: any = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtext('studio-compose-global')) AS ok`);
    const lockRow = Array.isArray(lockRes) ? lockRes[0] : lockRes?.rows?.[0];
    if (!lockRow?.ok) return null;
    const [active] = await tx.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"), sql`NOT (${studioNodeRuns.composePaused} AND ${studioNodeRuns.composeHostQuiescent})`)).limit(1);
    if (active) return null;
    const [next] = await tx.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.status, "queued"), eq(studioNodeRuns.nodeType, "preview")))
      .orderBy(studioNodeRuns.createdAt).limit(1);
    if (!next) return null;
    const lease = randomUUID(); // ownership token (kie_task_id is unused on the compose path)
    const upd = await tx.update(studioNodeRuns).set({ status: "running", kieTaskId: lease, composeOwnerToken: owner.token, composeOwnerHeartbeat: sql`now()`, errorMessage: null, updatedAt: new Date() })
      .where(and(eq(studioNodeRuns.id, next.id), eq(studioNodeRuns.status, "queued"))).returning({ id: studioNodeRuns.id });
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
    const [wf]=await db.select().from(studioWorkflows).innerJoin(studioNodeRuns,eq(studioNodeRuns.workflowId,studioWorkflows.id)).where(eq(studioNodeRuns.id,runId)).limit(1);
    if(wf?.studio_workflows.entitlementWorkflowId&&(!(await deps.billing.hasWorkflowPurchase(wf.studio_node_runs.userId,wf.studio_workflows.entitlementWorkflowId))||wf.studio_workflows.status!=="active"))throw new StudioError(403,"import_license_revoked","購入のアクセス権がありません。");
    await owner.pulse();
    const rows = await db.update(studioNodeRuns).set({ updatedAt: new Date(), composeOwnerHeartbeat: sql`now()` })
      .where(and(eq(studioNodeRuns.id, runId), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease), eq(studioNodeRuns.composeOwnerToken, owner.token)))
      .returning({ id: studioNodeRuns.id });
    if (!rows.length) throw new ComposeLeaseLost();
  };
  // Recovery never re-submits host work. The dedicated ownership session is
  // held before this DB-time CAS changes the API token. Legacy rows without
  // an API token remain fail-closed for explicit operator migration review.
  const recovered = await db.update(studioNodeRuns).set({
    composeOwnerToken: owner.token, composeOwnerHeartbeat: sql`now()`,
    errorMessage: sql`CASE WHEN compose_paused THEN error_message ELSE '合成結果を確認中です。結果を取得できない場合があります。再実行せず復旧をお待ちください。' END`,
  }).where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"),
    sql`${studioNodeRuns.composeOwnerToken} IS NOT NULL`,
    sql`${studioNodeRuns.composeOwnerHeartbeat} < now() - make_interval(secs => ${COMPOSE_RECOVERY_GRACE_SECONDS})`
  )).returning();
  for (const run of recovered) {
    const lease = run.kieTaskId;
    if (!lease) { console.error("COMPOSE RECOVERY BLOCKED missing immutable host lease", run.id); continue; }
    const supervisor = new ComposeSupervisorClient(supervisorSocketFromEnv()!);
    const ac = new AbortController(); let workDir: string | null = null;
    const hb = setInterval(() => { void gateLease(run.id, lease).catch(() => ac.abort()); }, 60_000);
    try {
      const state = await supervisor.status(run.id, lease);
      if (!("error" in state) && state.state === "failed" && state.quiescent === true) {
        await gateLease(run.id, lease);
        const failure=containedComposeFailure(state.reasonCode);
        await db.update(studioNodeRuns).set({status:"failed", billingStatus:"none", creditsCharged:0,composePaused:false,
          errorMessage:`${failure.code}: ${failure.message}`,updatedAt:sql`now()`})
          .where(and(eq(studioNodeRuns.id,run.id),eq(studioNodeRuns.status,"running"),eq(studioNodeRuns.kieTaskId,lease),eq(studioNodeRuns.composeOwnerToken,owner.token)));
      } else if (!("error" in state) && state.state === "succeeded_unfetched" && state.quiescent === true) {
        if(run.composePaused || (run.composePutNextAt && run.composePutNextAt.getTime()>Date.now()))continue; // status failure/TTL still checked above; no automatic cap reset
        // Publication performs a size-bound fetch/probe admission using the
        // broker's reported result size; no redundant max-output precheck.
      workDir = await makeComposeWorkDir(run.id).catch(composeWorkspaceError);
        const clips = (run.requestSnapshot as {clips?:unknown[]}|null)?.clips;
        await publishContainedCompose(deps,run,lease,owner.token,join(workDir,"out.mp4"),Array.isArray(clips)?clips.length:0,()=>gateLease(run.id,lease),ac,state.resultBytes);
      } else {
        // Unknown includes never-seen UUIDs and expired/missing spool. The
        // protocol cannot prove permanent nonadmission, so no timed release.
        console.error("COMPOSE RECOVERY BLOCKED exact host job/lease",{runId:run.id,lease,state});
      }
    } catch (error) {
      // A lost fetch/probe/PUT/commit remains running. No new host task and
      // no immediate object deletion. Subsequent recovery checks DB terminal
      // state first; a committed success is never demoted or re-uploaded.
      if(error instanceof StudioError && ["compose_too_large","media_probe_rejected"].includes(error.code)){
        await gateLease(run.id,lease);
        await db.update(studioNodeRuns).set({status:"failed",billingStatus:"none",creditsCharged:0,errorMessage:"合成結果を保存できませんでした。時間をおいてお試しください。",updatedAt:sql`now()`}).where(and(eq(studioNodeRuns.id,run.id),eq(studioNodeRuns.composeOwnerToken,owner.token),eq(studioNodeRuns.status,"running")));
      }else {
        if(error instanceof StudioError && ['compose_workspace_unavailable','compose_space_insufficient'].includes(error.code)) {
          await gateLease(run.id,lease);
          await db.update(studioNodeRuns).set({errorMessage:error.code+': '+error.message,updatedAt:sql`now()`})
            .where(and(eq(studioNodeRuns.id,run.id),eq(studioNodeRuns.composeOwnerToken,owner.token),eq(studioNodeRuns.status,'running')));
        }
        console.error("COMPOSE RECOVERY BLOCKED",{runId:run.id,lease,errorCode:error instanceof StudioError?error.code:'unknown'});
      }
    } finally { clearInterval(hb); if(workDir)await cleanupComposeWorkDir(workDir); }
  }
  for (const { run, lease } of queued) {
    let workDir: string | null = null;
    let submissionMayOwnWork = false;
    const ac = new AbortController(); // lease loss aborts downloads/PUT; host work has its own deadline
    const hb = setInterval(() => {
      void gateLease(run.id, lease).catch(() => ac.abort());
    }, 60_000); // periodic heartbeat across long phases
    try {
      await gateLease(run.id,lease);
      await requireComposeWorkspace(tmpdir(), COMPOSE_LIMITS.maxOutputBytes);
      workDir = await makeComposeWorkDir(run.id).catch(composeWorkspaceError);
      // Operator attribution for guarded recovery: argv only shows this path,
      // so record host/pid/workdir on the run row (stripped from the DTO).
      await db.update(studioNodeRuns)
        .set({ output: { ...(typeof run.output === "object" && run.output ? run.output as object : {}), composeHost: hostname(), composePid: process.pid, composeWorkDir: workDir } })
        .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease), eq(studioNodeRuns.composeOwnerToken, owner.token)));
      const snapshot = run.requestSnapshot as { mode?: string; audioMode?: "simultaneous" | "sequential"; clips?: PreviewClipSnapshot[] } | null;
      const clipsIn = Array.isArray(snapshot?.clips) ? snapshot!.clips : [];
      if (!clipsIn.length) throw new StudioError(400, "invalid_snapshot", "合成スナップショットが空です。");

      const assetIds = clipsIn.map((c) => c.assetId).filter((v): v is string => typeof v === "string");
      const assetRows = assetIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.id, assetIds)) : [];
      const byId = new Map(assetRows.map((a) => [a.id, a]));
      const [wf] = await db.select({ ownerId: studioWorkflows.ownerId }).from(studioWorkflows).where(eq(studioWorkflows.id, run.workflowId)).limit(1);

      // Disk headroom BEFORE downloading: inputs (metadata-bounded) + output
      // budget + margin must fit the tmpdir filesystem. The VPS is small
      // (single-digit GB free); never assume capacity.
      const metaTotal = clipsIn.reduce((sum, c) => sum + (c.assetId ? (byId.get(c.assetId)?.sizeBytes ?? 0) : 0), 0);
      if(!Number.isSafeInteger(metaTotal)||metaTotal<0||metaTotal>COMPOSE_LIMITS.maxInputBytes)throw new StudioError(400,'compose_too_large','合成する素材の合計は 2048 MiB までです。');
      await requireComposeWorkspace(tmpdir(), composeAdditionalDiskBytes(metaTotal,COMPOSE_LIMITS.maxOutputBytes,'before-inputs'));

      const supervisorSocket = supervisorSocketFromEnv();
      if (!supervisorSocket || !mediaProbeRef) throw new StudioError(503, "contained_probe_required", "安全なメディア処理環境が利用できません。");
      type Resolved = { clip: PreviewClipSnapshot; path?: string; probed?: { durationSeconds: number; width?: number; height?: number; hasAudio: boolean } };
      const resolved: Resolved[] = [];
      let totalBytes = 0;
      let actualBytes = 0;
      for (const c of clipsIn) {
        if (c.kind === "text") { resolved.push({ clip: c }); continue; }
        const a = c.assetId ? byId.get(c.assetId) : undefined;
        // Compose-time revalidation mirrors the start-time ACL (caller's own
        // asset OR the workflow owner's graph-referenced upload), and the
        // object key must match the start-time snapshot (guards swaps).
        if (!a || a.stale || a.objectKey !== c.objectKey || (a.userId !== run.userId && a.userId !== wf?.ownerId)) {
          throw new StudioError(403, "forbidden", "上流アセットが利用できなくなりました。もう一度合成を実行してください。");
        }
        totalBytes += a.sizeBytes ?? 0;
        if (totalBytes > COMPOSE_LIMITS.maxInputBytes) throw new StudioError(400, "compose_too_large", "合成対象の合計サイズが上限を超えています。");
        const signedUrl = await signedGetUrl(a.objectKey);
        const { bytes } = await providerFor(studioModel(run.modelId ?? "")!).downloadOutput(signedUrl, ac.signal); // pinned fetch, SSRF-guarded, lease-abortable
        actualBytes += bytes.length;
        if (actualBytes > COMPOSE_LIMITS.maxInputBytes) throw new StudioError(400, "compose_too_large", "合成対象の合計サイズが上限を超えています。");
        const path = join(workDir, randomUUID());
        await requireComposeWorkspace(tmpdir(), bytes.length + COMPOSE_LIMITS.maxOutputBytes);
        await writeFile(path, bytes).catch(composeWorkspaceError);
        await requireComposeWorkspace(tmpdir(), COMPOSE_LIMITS.maxOutputBytes);
        let metadata = assetMediaMetadata(a);
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (a.contentSha256 && a.contentSha256 !== digest) throw new StudioError(400, "media_digest_mismatch", "メディアの内容が一致しません。");
        if (metadata?.status === "rejected") throw new StudioError(400, "media_probe_rejected", "このメディアは処理できません。");
        if (metadata?.status !== "verified") {
          const retried = await inspectMediaBytes(bytes, c.kind as "video" | "audio" | "image", mediaProbeRef);
          if (bytes.length === a.sizeBytes) {
            await db.update(studioAssets).set({ mediaMetadata: retried, contentSha256: digest })
              .where(and(eq(studioAssets.id, a.id), eq(studioAssets.objectKey, a.objectKey), eq(studioAssets.sizeBytes, bytes.length),
                a.contentSha256 ? eq(studioAssets.contentSha256, a.contentSha256) : isNull(studioAssets.contentSha256)));
          }
          if (retried.status === "rejected") throw new StudioError(400, "media_probe_rejected", "このメディアは処理できません。");
          if (retried.status !== "verified") throw new StudioError(503, "media_probe_unavailable", "メディアを確認できません。時間をおいて新しく実行してください。");
          metadata = retried;
        }
        if (metadata.sha256 !== digest || metadata.byteLength !== bytes.length || metadata.kind !== c.kind)
          throw new StudioError(400, "media_digest_mismatch", "メディアの内容が一致しません。");
        const probed = { durationSeconds: metadata.durationSeconds ?? 3, width: metadata.width ?? undefined,
          height: metadata.height ?? undefined, hasAudio: metadata.hasAudio };
        resolved.push({ clip: c, path, probed });
        await gateLease(run.id, lease); // heartbeat per input
      }

      if (clipsIn.some(c => (c.kind === "image" || c.kind === "text") && c.durationSeconds !== undefined && c.durationSeconds !== null && c.durationSeconds !== 3))
        throw new StudioError(400, "compose_duration_unsupported", "画像・テキストの表示時間は現在3秒のみ対応しています。");
      const visuals = resolved.filter((d) => d.clip.kind !== "audio"); // text renders as title cards
      const audioOnly = visuals.length === 0;
      const width = visuals[0]?.probed?.width ?? 1280;
      const height = visuals[0]?.probed?.height ?? 720;
      // Font is fixed in the immutable codec image at /fonts/compose.ttf.
      const fontPath = null;
      const ext = audioOnly ? ".m4a" : ".mp4";
      const outPath = join(workDir, `out${ext}`);
      const plan: ComposePlan = {
        width, height, fontPath, outPath, audioMode: snapshot?.audioMode === "sequential" ? "sequential" : "simultaneous",
        clips: resolved.map((d) => ({
          nodeId: d.clip.nodeId,
          kind: d.clip.kind,
          path: d.path,
          text: d.clip.kind === "text" ? String(d.clip.text ?? "") : undefined,
          durationSeconds: d.clip.kind === "video" || d.clip.kind === "audio"
            ? d.probed!.durationSeconds
            : 3, // immutable worker v1 uses fixed 3s image/title cards
          volume: typeof d.clip.volume === "number" ? d.clip.volume : 1,
          muted: d.clip.muted === true,
          width: d.probed?.width,
          height: d.probed?.height,
          hasAudio: d.probed?.hasAudio ?? false,

        })),
      };
      const totalSeconds = audioOnly
        ? (plan.audioMode === "sequential"
            ? plan.clips.reduce((sum, c) => sum + c.durationSeconds, 0)
            : Math.max(...plan.clips.map((c) => c.durationSeconds)))
        : plan.clips.filter((c) => c.kind !== "audio").reduce((sum, c) => sum + c.durationSeconds, 0);

      if (audioOnly) throw new StudioError(503, "compose_unavailable", "音声のみの合成は現在確認中です。");
      const supervisor = new ComposeSupervisorClient(supervisorSocket);
      const media = resolved.filter(d => d.clip.kind !== "text");
      const descriptor = { op: "submit" as const, version: 1 as const, jobUuid: run.id, leaseUuid: lease,
        width, height, audioMode: plan.audioMode ?? "simultaneous", outputSeconds: totalSeconds,
        clips: resolved.map(d => d.clip.kind === "text" ? { kind: "text" as const, text: String(d.clip.text ?? "") }
          : { kind: d.clip.kind as "video" | "image" | "audio", slot: media.indexOf(d), volume: d.clip.volume ?? 1, muted: d.clip.muted ?? false }),
        inputs: await Promise.all(media.map(async (d, slot) => ({ slot, bytes: (await stat(d.path!)).size }))) };
      await requireComposeWorkspace(tmpdir(),composeAdditionalDiskBytes(actualBytes,COMPOSE_LIMITS.maxOutputBytes,'inputs-present'));
      await gateLease(run.id, lease);
      submissionMayOwnWork = true; // transport loss can occur after host admission
      let submitted;
      try { submitted = await supervisor.submit(descriptor, media.map((d, slot) => ({ slot, path: d.path! }))); }
      catch (e) {
        if (e instanceof SupervisorNotAdmittedError) { submissionMayOwnWork = false; throw new StudioError(503, "compose_unavailable", "合成環境に接続できません。時間をおいて新しく実行してください。"); }
        // Reconcile only this identity. Unknown includes partially staged jobs;
        // never resubmit with another lease and never free the DB semaphore.
        try { submitted = await supervisor.status(run.id, lease); }
        catch { throw new ComposeRecoveryRequired("supervisor submission outcome unknown"); }
      }
      if (!("error" in submitted) && ["busy", "stuck", "rejected"].includes(submitted.state)) {
        submissionMayOwnWork = false; // explicit refusal, no accepted work
        throw new StudioError(503, submitted.state === "busy" ? "compose_busy" : submitted.state === "stuck" ? "compose_recovering" : "compose_rejected",
          submitted.state === "busy" ? "合成処理が混み合っています。完了後に新しく実行してください。" : "合成環境を確認中です。");
      }
      if (!("error" in submitted) && submitted.state === "failed" && submitted.quiescent === true) { submissionMayOwnWork = false; throw containedComposeFailure(submitted.reasonCode); }
      if ("error" in submitted || !["accepted", "staged", "running", "succeeded_unfetched"].includes(submitted.state))
        throw new ComposeRecoveryRequired("supervisor identity requires recovery");
      const deadline = Date.now() + COMPOSE_LIMITS.maxWallClockMs;
      let verifiedResultBytes: number | undefined;
      while (true) {
        if (ac.signal.aborted) throw new ComposeLeaseLost();
        const state = await supervisor.status(run.id, lease);
        if (!("error" in state) && state.state === "succeeded_unfetched" && state.quiescent === true) { verifiedResultBytes=state.resultBytes; submissionMayOwnWork = false; break; }
        if (!("error" in state) && state.state === "failed" && state.quiescent === true) { submissionMayOwnWork = false; throw containedComposeFailure(state.reasonCode); }
        if ("error" in state || !["staged", "running", "failed", "succeeded_unfetched"].includes(state.state) || Date.now() > deadline)
          throw new ComposeRecoveryRequired("supervisor terminal/unknown state requires cleanup confirmation");
        await new Promise(r => setTimeout(r, 2000));
      }
      submissionMayOwnWork = true; // retained spool/ambiguous publication needs recovery
      await publishContainedCompose(deps, run, lease, owner.token, outPath, plan.clips.length, () => gateLease(run.id, lease), ac, verifiedResultBytes);
      submissionMayOwnWork = false;
    } catch (e: any) {
      if(e instanceof ComposePublicationDeferred)continue;
      if(e instanceof StudioError && ["compose_too_large","media_probe_rejected"].includes(e.code))submissionMayOwnWork=false;
      if (submissionMayOwnWork) {
        // Host maximum: 600s staging, <=2400s encode, <=90s output
        // probe, plus bounded Docker cleanup. No cancel/kill claim is made.
        // Keep DB running/semaphore held until an operator verifies this exact
        // job/lease is quiescent and reconciles its durable result. No retry.
        console.error("STUDIO COMPOSE RECOVERY REQUIRED", { runId: run.id, lease, error: String(e) });
        await db.update(studioNodeRuns).set({ errorMessage: e instanceof StudioError && e.code==='compose_space_insufficient' ? e.code+': '+e.message+' 再実行せず復旧をお待ちください。' : "合成結果を確認中です。再実行せず復旧をお待ちください。", updatedAt: new Date() })
          .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease), eq(studioNodeRuns.composeOwnerToken, owner.token)));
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
      await db.update(studioNodeRuns).set({
        status: "failed", errorMessage: e instanceof StudioError ? `${e.code}: ${message}` : "合成に失敗しました。時間をおいて新しく実行してください。", billingStatus: "none",
        updatedAt: new Date(),
      }).where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease), eq(studioNodeRuns.composeOwnerToken, owner.token))); // fenced: the UPDATE waits behind any pending tx row lock, then re-evaluates WHERE - a concurrently COMMITTED success is observed (no match, no false failure flip). Real-PG interleaving proof remains OPEN (lead-owned).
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
  await db.update(studioNodeRuns).set({ composeAckedAt: new Date(), composeAckError:null, composeAckFailures:0,composeAckNextAt:null })
    .where(and(eq(studioNodeRuns.id, runId), eq(studioNodeRuns.status,"succeeded"),eq(studioNodeRuns.kieTaskId,lease)));
}
async function reconcileCommittedComposeAcks(): Promise<void> {
  if (!composeEnabled() || !supervisorSocketFromEnv()) return;
  const rows = await db.select({id:studioNodeRuns.id,lease:studioNodeRuns.kieTaskId})
    .from(studioNodeRuns).where(and(eq(studioNodeRuns.nodeType,"preview"),eq(studioNodeRuns.status,"succeeded"),
      isNull(studioNodeRuns.composeAckedAt),sql`${studioNodeRuns.kieTaskId} IS NOT NULL`,
      or(isNull(studioNodeRuns.composeAckNextAt),sql`${studioNodeRuns.composeAckNextAt} < now()`),
      or(isNull(studioNodeRuns.composeAckAttemptedAt),sql`${studioNodeRuns.composeAckAttemptedAt} < now()-interval '60 seconds'`),
      sql`EXISTS(SELECT 1 FROM studio_assets a WHERE a.run_id=${studioNodeRuns.id})`))
    .orderBy(sql`${studioNodeRuns.composeAckAttemptedAt} ASC NULLS FIRST`).limit(5);
  for (const r of rows) {
    // DB-time compare-and-set before I/O bounds retries across replicas.
    const ackClaim = randomUUID();
    const claimed = await db.update(studioNodeRuns).set({composeAckAttemptedAt:sql`now()`,composeAckClaim:ackClaim})
      .where(and(eq(studioNodeRuns.id,r.id),isNull(studioNodeRuns.composeAckedAt),
        or(isNull(studioNodeRuns.composeAckNextAt),sql`${studioNodeRuns.composeAckNextAt} < now()`),
        or(isNull(studioNodeRuns.composeAckAttemptedAt),sql`${studioNodeRuns.composeAckAttemptedAt} < now()-interval '60 seconds'`))).returning({id:studioNodeRuns.id,attemptedAt:studioNodeRuns.composeAckAttemptedAt});
    if (!claimed.length) continue;
    try { await acknowledgeCommittedCompose(r.id,r.lease!); }
    catch (error) {
      console.error("compose committed ACK pending",r.id,error);
      await db.update(studioNodeRuns).set({
        composeAckFailures:sql`least(${studioNodeRuns.composeAckFailures}+1,1000000)`,
        composeAckError:"ACK outcome unknown; durable output preserved",
        composeAckNextAt:sql`now()+least(60*power(2,least(${studioNodeRuns.composeAckFailures},4)),900)*interval '1 second'`,
      }).where(and(eq(studioNodeRuns.id,r.id),isNull(studioNodeRuns.composeAckedAt),eq(studioNodeRuns.composeAckClaim,ackClaim)));
    }
  }
}

export async function pollStudioRuns(deps: { billing: BillingService }): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    try { await reconcileCommittedComposeAcks(); } catch(error) {console.error("compose ACK reconciliation unavailable",error);} // must never skip billing follow-through
    await recoverOrphanedLlmRuns(deps); // orphan recovery: billing follow-through, no resend
    await runLlmQueue(deps);          // paid dispatch: internally gated
    await runComposeQueue(deps);      // free local composition: internally gated
    await pollKieTasks(deps);         // provider status read + settle
    await reconcileUncertainStarts(deps); // billing follow-through, no resend
    await reconcileBilling(deps);     // durable money-state follow-through
  } finally {
    polling = false;
  }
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
export async function runCleanupSweeps(deps: { billing: BillingService }): Promise<void> {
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
      () => sweepComposeOrphans(),       // intentionally no-op: offline quiescence required
      () => sweepFailedComposeObjects(), // legacy deterministic keys
      () => sweepComposeOwnerObjects(), // exact token-key manifests; committed assets excluded
      () => sweepExpiredAssets(),        // studio assets only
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
  timer = setInterval(() => { void pollStudioRuns(deps).catch((e) => console.error("studio runner cycle failed", e)); }, 5000);
  timer.unref?.();
  // Cleanup on its own 30s tick (per-row cadence is gated by next_attempt_at;
  // the tick only re-checks eligibility), fully isolated from the money poll.
  if (process.env.STUDIO_CLEANUP_ENABLED === "1") {
    cleanupTimer = setInterval(() => { void runCleanupSweeps(deps).catch((e) => console.error("studio cleanup cycle failed", e)); }, 30_000);
    cleanupTimer.unref?.();
  }
}
