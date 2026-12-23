import { publicQuote, publicEstimate } from "../public-provider-view.js";
// Shared generation application functions - quote, run, run status, workflow
// runs, per-node history. Derived from the FRESH REGULAR 1558 source (bundle
// mcp-regular-source1558-8c11502b.tgz SHA a3fa5197f5fb4822bb532a38dd4e6153577e88564c90938c2f5a18ca7adfc1bc):
//   node-studio/routes.ts ff106c4d: quote handler 597-659, run 660-684,
//     getRun 685-695, workflow runs 697-744
//   node-studio/history-routes.ts (regular): node runs handler 51-119,
//     runConfigSnapshotDto imported from there (no copy)
// Bodies preserve the regular handlers' semantics EXACTLY, including the TXT
// connected-text precedence via execution.ts quoteEffectivePrompt /
// resolveMentionQuote / quoteBindingHash (execution.ts 54fe809d, the installed
// TXT lineage). Money paths stay inside the injected BillingService and the
// server-side catalog; nothing here trusts request-supplied pricing.
// Deliberately ABSENT (QA-era lineage, not installed on regular; re-entry is
// an explicit reviewed SOC input, never implicit): quoteFreeProviderAction /
// nodeFreeProviderPolicy, validateCapabilityQuoteInput / capabilityContext,
// qualifiedQuoteEstimate, voice-specific hash prompt special-casing.
import { count, and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import { studioAssets, studioNodeRuns } from "../../db/node-studio-schema.js";
import {
  accessError,
  accessFor,
  canRun,
  isAdminUser,
  loadWorkflow,
  requireNotSuspended,
  type SessionUser,
} from "../access.js";
import { nodeTypeDef, normalizeNode, studioModel } from "../catalog.js";
import { isOperationModel } from "../operations.js";
import {
  validateQuoteInputs,
  validateContainedComposeParameters,
  containedComposeConfigured,
  composeAdmissionBlocked,
  validateVideoQuoteInput,
  validateOperationQuoteInput,
  validateSunoQuoteInput,
  validateImageQuoteInput,
  quoteEffectivePrompt,
  resolveMentionQuote,
  quoteBindingHash,
  runCurrentForNode,
  startNodeRun,
  assetOutputIndex,
} from "../execution.js";
import { validateLlmParameters } from "../../chat-models.js";
import { videoModelDef } from "../../video-models.js";
import { findSavedPaymentMethod } from "../../node-billing/recovery.js";
import { composeEnabled } from "../compose.js";
import { studioRunsEnabled } from "../providers/registry.js";
import { orderedOutputAssets, canonicalPrimaryMissing } from "../output-assets.js";
import { capabilityMediaResultIdentity, publicCapabilityOutput } from "../capability-results.js";
import { publicCapabilityAsset } from "../capability-asset-view.js";
import { previewUrlFor } from "../media-admission.js";
import { availableResultActions } from "../result-actions.js";
import { assetMediaMetadata } from "../media-metadata.js";
import { signedGetUrl } from "../storage.js";
import { runConfigSnapshotDto } from "../history-routes.js";
import { StudioError, type StudioGraph, type StudioNode } from "../types.js";
import type { StudioAppDeps } from "./deps.js";
import { requireAppSubscription } from "../subscription-access.js";
import { requireRunAccess } from "./context.js";
import { runDto } from "./run-dto.js";

// Shared pre-billing generation-input validation. EXTRACTED VERBATIM from the
// quote handler's pre-billing block (regular routes.ts:597 quote, SCF
// direction 2026-11-11): quoteNode and validate_workflow use this ONE
// precedence - node executable, normalize, model resolve/enabled, kind
// validators (video/operation/bgm/image/llm), validateQuoteInputs (which
// internally calls the private DB resolvers - never copied here), mentions,
// effective prompt, estimate availability, and (local-compose only) the
// contained-compose parameter validator. Nothing billing-side (quote
// creation, saved-PM gate, runs gate, compose admission gates) is in here.
export async function validateGenerationInputs(
  user: SessionUser,
  deps: StudioAppDeps,
  workflow: Awaited<ReturnType<typeof loadWorkflow>> & object,
  node: StudioNode,
) {
  const graph = workflow.graph as StudioGraph;
  if (!nodeTypeDef(node.data.kind)?.executable)
    throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
  const normNode = normalizeNode(node); // shared defaults: estimate, binding hash and run payload agree
  const model = normNode.data.modelId
    ? studioModel(normNode.data.modelId)
    : normNode.data.kind === "preview"
      ? (studioModel("local/ffmpeg-compose") ?? null)
      : null;
  if (!model || model.kind !== normNode.data.kind)
    throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  if (!model.executable)
    throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
  // Registry video models (all of them, not just Seedance): validate +
  // bind the quote context so the estimate, binding hash and run payload
  // agree on the same verified inputs.
  const videoContext =
    normNode.data.kind === "video" && videoModelDef(normNode.data.modelId ?? "")
      ? await validateVideoQuoteInput(user, workflow, normNode, graph)
      : undefined;
  const operationContext = isOperationModel(normNode.data.modelId ?? "")
    ? await validateOperationQuoteInput(user, workflow, normNode, graph)
    : undefined;
  if (normNode.data.kind === "bgm") await validateSunoQuoteInput(user, workflow, normNode, graph);
  // Image registry models only: operation models with kind "image" (Topaz)
  // own their parameters (upscaleFactor) and validate via
  // validateOperationQuoteInput above - same precedence as the hash/run sites.
  const imageContext =
    normNode.data.kind === "image" && !isOperationModel(normNode.data.modelId ?? "")
      ? await validateImageQuoteInput(user, workflow, normNode, graph)
      : undefined;
  // LLM: same registry validation the run path applies (validateLlmParameters)
  // so quote and run never disagree about what was requested.
  if (normNode.data.kind === "llm") {
    try {
      validateLlmParameters(normNode.data.modelId ?? "", normNode.data.parameters ?? {});
    } catch (e) {
      throw new StudioError(400, "invalid_parameters", String((e as Error)?.message ?? e));
    }
  }

  if (normNode.data.kind !== "preview") await validateQuoteInputs(user, workflow, normNode, graph);
  const mentionIdentity = await resolveMentionQuote(user, workflow, normNode, graph);
  const effectivePrompt =
    mentionIdentity?.compiledPrompt ??
    (normNode.data.kind === "preview"
      ? (normNode.data.prompt ?? "").trim()
      : await quoteEffectivePrompt(user, workflow, normNode, graph));
  const estimate =
    model.estimateProviderCredits?.(
      normNode.data.parameters ?? {},
      effectivePrompt,
      videoContext?.estimateContext ?? operationContext ?? imageContext?.estimateContext,
    ) ?? null;
  if (!estimate)
    throw new StudioError(
      400,
      "estimate_unavailable",
      "このモデルの料金見積もりは未確認のため、実行前のクレジット表示を用意できません。価格の確認後に有効化します。",
    );
  if (model.execution === "local-compose") validateContainedComposeParameters(normNode);
  return { normNode, model, videoContext, operationContext, imageContext, mentionIdentity, effectivePrompt, estimate };
}

// POST /api/studio/workflows/:id/nodes/:nodeId/quote (regular routes.ts:597)
export async function quoteNode(user: SessionUser, deps: StudioAppDeps, workflowId: string, nodeId: string) {
  await requireAppSubscription(deps.billing, user.id);
  const billing = deps.billing;
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  await requireRunAccess(user, workflow, billing);
  const graph = workflow.graph as StudioGraph;
  const node = graph.nodes.find((n) => n.id === String(nodeId));
  if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
  const v = await validateGenerationInputs(user, deps, workflow, node);
  const { normNode, model, videoContext, operationContext, imageContext, mentionIdentity, effectivePrompt, estimate } =
    v;
  if (model.execution === "local-compose") {
    // Free local composition (payments ruling 2026-11-04): no quote, no
    // ticket, no charge - bypass quoteGeneration/authorize/settle entirely.
    if (!deps.mediaProbe || !composeEnabled() || !containedComposeConfigured())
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
      ); // honest busy: never queue-forever
    return {
      quote: null,
      estimate: {
        providerCredits: 0,
        exact: true,
        source: publicEstimate(estimate).source,
        basis: publicEstimate(estimate).basis ?? null,
      },
    };
  }

  if (!studioRunsEnabled())
    throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
  // Saved-PM gate (user original: generation is not possible without a valid payment
  // method set). Applies to ALL billed generation - even exact-cost runs can go
  // negative via concurrent-run exposure, and recovery needs a PM. Presence check
  // only - NOT a chargeability guarantee (auth/decline can still occur at charge
  // time; recovery handles that honestly). Free preview/local-compose is exempt.
  const savedPm = await findSavedPaymentMethod(user.id);
  if (!savedPm)
    throw new StudioError(
      402,
      "payment_method_required",
      "生成を実行するには事前にクレジットカードの登録が必要です。アカウントページからカードを登録してください。",
    );
  const { quote } = await billing.quoteGeneration({
    userId: user.id,
    workflowId: workflow.id,
    nodeId: normNode.id,
    modelId: model.id,
    // exact=false (unknown cost): the quote stores ZERO credits. A computed number is
    // never issued or displayed for unknown cost (user-settled rule: cost is either
    // known exactly or unknown - no guessed middle estimate). Settle charges ACTUAL usage.
    providerCredits: estimate.exact ? estimate.providerCredits : 0,
    parametersHash: quoteBindingHash(
      workflow,
      normNode,
      effectivePrompt,
      mentionIdentity,
      videoContext?.identity ?? operationContext?.identity ?? imageContext?.identity,
    ),
    allowZeroEstimate: !estimate.exact,
  });
  return {
    quote: publicQuote(quote),
    estimate: {
      providerCredits: estimate.exact ? estimate.providerCredits : 0,
      exact: estimate.exact,
      source: publicEstimate(estimate).source,
      basis: publicEstimate(estimate).basis ?? null,
    },
  };
}

// POST /api/studio/workflows/:id/nodes/:nodeId/run (regular routes.ts:660)
export async function runNode(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  body: { quoteId?: unknown; idempotencyKey?: unknown },
): Promise<{ run: Awaited<ReturnType<typeof runDto>> }> {
  await requireAppSubscription(deps.billing, user.id);
  const billing = deps.billing;
  await requireNotSuspended(user.id);
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  await requireRunAccess(user, workflow, billing);
  const graph = workflow.graph as StudioGraph;
  const node = graph.nodes.find((n) => n.id === String(nodeId));
  if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
  const isPreview = node.data.kind === "preview"; // ticketless 0-credit path: no quoteId
  if (!isPreview && (typeof body.quoteId !== "string" || !body.quoteId))
    throw new StudioError(400, "invalid_request", "quoteId が必要です。");
  if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 200)
    throw new StudioError(400, "invalid_request", "idempotencyKey が必要です。");
  if (!isPreview) {
    // Re-enforce the saved-PM requirement at actual start: the quote-time check can
    // go stale (card removed within the 15-minute quote TTL). Free preview exempt.
    const savedPm = await findSavedPaymentMethod(user.id);
    if (!savedPm)
      throw new StudioError(
        402,
        "payment_method_required",
        "生成を実行するには事前にクレジットカードの登録が必要です。アカウントページからカードを登録してください。",
      );
  }

  const run = await startNodeRun(
    { billing },
    {
      user,
      workflow,
      graph,
      node,
      quoteId: isPreview ? null : String(body.quoteId),
      idempotencyKey: body.idempotencyKey,
    },
  );
  return { run: await runDto(run, user, billing) };
}

// GET /api/studio/runs/:id (regular routes.ts:685)
export async function getRun(
  user: SessionUser,
  deps: StudioAppDeps,
  runId: string,
): Promise<{ run: Awaited<ReturnType<typeof runDto>> }> {
  await requireAppSubscription(deps.billing, user.id);
  if (!/^[0-9a-f-]{36}$/i.test(String(runId))) throw new StudioError(404, "not_found", "実行が見つかりません。");
  const [run] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, runId)).limit(1);
  if (!run) throw new StudioError(404, "not_found", "実行が見つかりません。");
  if (run.userId !== user.id && !isAdminUser(user)) throw new StudioError(404, "not_found", "実行が見つかりません。");
  return { run: await runDto(run, user, deps.billing) };
}

// GET /api/studio/workflows/:id/runs (regular routes.ts:697)
export async function listWorkflowRuns(user: SessionUser, deps: StudioAppDeps, workflowId: string) {
  await requireAppSubscription(deps.billing, user.id);
  const billing = deps.billing;
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const access = await requireRunAccess(user, workflow, billing);
  const scoped = access === "admin";
  const rows = await db
    .select()
    .from(studioNodeRuns)
    .where(
      scoped
        ? eq(studioNodeRuns.workflowId, workflow.id)
        : and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.userId, user.id)),
    )
    .orderBy(desc(studioNodeRuns.createdAt))
    .limit(500);
  // Restore the latest eligible same-kind run as history, even after edits.
  // runDto independently marks semantic mismatch/invalidation stale; execution
  // input resolvers still require current currency. Never restore across a
  // removed node or a reused node id whose kind has changed (notably upload).
  const graph = workflow.graph as StudioGraph;
  const nodesById = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const latestByNode = new Map<string, (typeof rows)[number]>();
  for (const run of rows) if (!latestByNode.has(run.nodeId)) latestByNode.set(run.nodeId, run);
  const runs = [];
  for (const run of latestByNode.values()) {
    const node = nodesById.get(run.nodeId);
    if (!node || node.data.kind !== run.nodeType) continue;
    const current = runCurrentForNode(graph, node, run);
    // SAV (provenance note - behavior preserved as current accepted semantics):
    // a model change must NOT detach the node's existing media after refresh.
    // Succeeded runs stay listed even when the current config no longer matches;
    // runDto marks them stale, and execution input resolvers still require
    // current currency - this restore is display/history only.
    // Execution visibility is independent of output currency. An edit must
    // not hide an accepted job on refresh; stale output guards remain below.
    const activeAttempt = ["queued", "running", "recovery_required"].includes(run.status);
    if (!current && run.status !== "succeeded" && !activeAttempt) continue;
    const dto = await runDto(run, user, billing, !current);
    if (!current && !activeAttempt && !(dto.output as any)?.text && !(dto.output as any)?.assets?.length) continue;
    runs.push(dto);
  }

  // A user-pinned history run must survive reload even when it is not the
  // node's latest, so the editor can restore the pinned output. Same
  // kind/output guards; runDto marks non-current pins stale on its own.
  const pinnedIds = new Set<string>();
  for (const n of graph.nodes ?? []) {
    const s = (n.data as { selectedRunId?: unknown } | undefined)?.selectedRunId;
    if (typeof s === "string" && s) pinnedIds.add(s);
  }

  for (const run of rows) {
    if (!pinnedIds.has(run.id)) continue;
    if (latestByNode.get(run.nodeId)?.id === run.id) continue;
    const node = nodesById.get(run.nodeId);
    if (!node || node.data.kind !== run.nodeType || run.status !== "succeeded") continue;
    const dto = await runDto(run, user, billing, false);
    if (!(dto.output as any)?.text && !(dto.output as any)?.assets?.length) continue;
    runs.push(dto);
  }

  return { runs };
}

// GET /api/studio/workflows/:id/nodes/:nodeId/runs (regular history-routes.ts:51)
export async function listNodeRuns(user: SessionUser, deps: StudioAppDeps, workflowId: string, nodeId: string) {
  await requireAppSubscription(deps.billing, user.id);
  const billing = deps.billing;
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  // Same access bar as the workflow runs list: outputs are run-gated.
  if (workflow.ownerId !== user.id && !isAdminUser(user))
    throw new StudioError(403, "import_required", "公開版をコピーしてから実行してください。");
  const access = await accessFor(user, workflow, billing);
  if (!canRun(access)) throw accessError(access);
  const scoped = isAdminUser(user);
  const graph = workflow.graph as StudioGraph;
  const node = (graph.nodes ?? []).find((n) => n.id === nodeId);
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
    // DTO assembly below is VERBATIM the HTTP node-history handler
    // (node-studio/history-routes.ts): same capability shaping, typedResults,
    // unavailable-asset blanking and resultActions - one behavior, two surfaces.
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
}
