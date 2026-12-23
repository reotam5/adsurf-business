// validate_workflow: read-only dry-run readiness (SCF direction 2026-11-11:
// keep-51, regular-first). Shares the ONE quote precedence by calling the
// SAME validateGenerationInputs the quote path calls (extracted from the
// current regular quote pre-billing block) - no parallel validation engine,
// no copied private resolvers (resolveInputs/resolveRoleBoundAssets stay
// private to execution.ts and run inside validateQuoteInputs).
//
// Hard rules:
// - No writes, no provider requests, no billing/quote/PM reads. The shared
//   kind validators this calls DO open short-lived db.transaction closures
//   (lockRunLicense + guardAdmissionAssets + assertRunWorkflowVersion) for
//   mention-resolved prompts and video/image/operation nodes
//   (execution.ts:564/660/716/761) - those are the quote path's own guarded
//   reads, inherited verbatim, never bypassed or weakened here. They take
//   transient locks and leave zero durable effects. Saved-PM, suspension and
//   the runs gate are not evaluated here. A passing preflight confers no
//   admission: the real quote/run re-checks everything under its own locks
//   and never promises a runnable-later state.
// - A node's status is ready ONLY when every listed check is determinate and
//   passing as of checked_as_of. unknown never means safe.
// - Errors keep their ORIGINAL run-path codes (StudioError code/message);
//   4xx -> invalid, 5xx -> unknown. Non-StudioError -> unknown
//   internal_check_error with no detail leak. No exception passes silently.
// - Wire-kind compatibility has no canonical server-side rule (editor-owned)
//   -> wire_compat is UNKNOWN (wire_validation_unsupported) whenever the node
//   has incoming edges. Never invalid, never needs_upstream.
// - Nodes carrying capability-contract fields (SOC-era saves: capability* /
//   contract* data keys) are BLOCKING unsupported: check invalid with code
//   unsupported_capability_fields - never stripped to legacy semantics and
//   never counted as ready.
// - Version read at start and end (no locks): version_changed flags any
//   difference, including the workflow disappearing mid-check.
import { accessFor, canView, loadWorkflow, type SessionUser } from "../access.js";
import { validateGraph } from "../graph.js";
import { StudioError, type StudioGraph, type StudioNode } from "../types.js";
import { StudioAppDeps } from "./deps.js";
import { requireAppSubscription } from "../subscription-access.js";
import { validateGenerationInputs } from "./generation.js";

export type PreflightCheck = { name: string; status: "ok" | "invalid" | "unknown"; code?: string; message?: string };

export type PreflightNodeStatus = "ready" | "invalid" | "unknown" | "not_executable";

const ok = (name: string): PreflightCheck => ({ name, status: "ok" });

const invalid = (name: string, code: string, message: string): PreflightCheck => ({
  name,
  status: "invalid",
  code,
  message,
});

const unknown = (name: string, code: string, message: string): PreflightCheck => ({
  name,
  status: "unknown",
  code,
  message,
});

const CAPABILITY_KEY = /^(capability|contract)/i;

function nodeStatusOf(checks: PreflightCheck[], executable: boolean): PreflightNodeStatus {
  if (!executable) return "not_executable";
  if (checks.some((c) => c.status === "invalid")) return "invalid";
  if (checks.some((c) => c.status === "unknown")) return "unknown";
  return "ready";
}

export async function validateWorkflow(user: SessionUser, deps: StudioAppDeps, workflowId: string, nodeIds?: string[]) {
  await requireAppSubscription(deps.billing, user.id);
  if (nodeIds !== undefined && nodeIds.length === 0) {
    throw new StudioError(400, "invalid_request", "nodeIds が空です。省略すると全ノードを検査します。");
  }

  const versionAtStart = await loadWorkflow(workflowId);
  if (!versionAtStart) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const workflow = versionAtStart;
  const access = await accessFor(user, workflow, deps.billing);
  if (!canView(access)) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const graph = workflow.graph as StudioGraph;
  const checkedAsOf = new Date().toISOString();

  // Structural validity: the SAME validateGraph the save path runs.
  const structural: PreflightCheck[] = [];
  try {
    validateGraph(graph);
    structural.push(ok("graph_structure"));
  } catch (e) {
    if (e instanceof StudioError) structural.push(invalid("graph_structure", e.code, e.message));
    else structural.push(unknown("graph_structure", "internal_check_error", "このチェックは完了できませんでした。"));
  }

  // A structurally invalid graph short-circuits node access: malformed
  // shapes must return the structural failure, never crash on graph access.
  const atEndEarly = await loadWorkflow(workflowId);
  if (structural.some((c) => c.status !== "ok")) {
    return {
      workflowId: workflow.id,
      version: workflow.version,
      version_changed: (atEndEarly?.version ?? null) !== workflow.version,
      checked_as_of: checkedAsOf,
      structural,
      nodes: [],
    };
  }

  const wanted = nodeIds ?? graph.nodes.map((n) => n.id);
  const nodes: {
    node_id: string;
    kind: string;
    model_id?: string;
    status: PreflightNodeStatus;
    checks: PreflightCheck[];
  }[] = [];
  for (const nodeId of wanted) {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) throw new StudioError(404, "node_not_found", "ノードが見つかりません。");
    const checks: PreflightCheck[] = [];
    // Admission is NEVER read here - quote/run re-check under lock.
    // Honest admission semantics: the kind-validator closures that include
    // admission checks (mention resolution, video, image, operation) ran as
    // part of generation_inputs below - when that check passed, those
    // admission predicates passed as of checked_as_of; the run re-verifies
    // them under its own locks. Saved-PM/suspension/runs-gate are not
    // evaluated here. The status stays unknown because admission is a
    // re-checked-at-run fact, never a preflight guarantee.
    checks.push(unknown("admission", "admission_rechecked_at_run", "実行可否は実行時にロック下で再確認されます。"));
    if (((graph.edges ?? []) as { target?: unknown }[]).some((e) => e.target === node.id)) {
      checks.push(unknown("wire_compat", "wire_validation_unsupported", "接続の型互換はサーバーでは検証されません。"));
    }

    // SOC-era capability/contract fields are BLOCKING unsupported, scanned
    // at BOTH levels: node.data top level AND node.data.parameters (the
    // actual SOC activation field is parameters.capabilityVersion). Never
    // stripped, never activated.
    const nodeData = (node.data ?? {}) as Record<string, unknown>;
    const nodeParams = (
      nodeData.parameters && typeof nodeData.parameters === "object" ? nodeData.parameters : {}
    ) as Record<string, unknown>;
    const capKeys = [
      ...Object.keys(nodeData).filter((k) => CAPABILITY_KEY.test(k)),
      ...Object.keys(nodeParams)
        .filter((k) => CAPABILITY_KEY.test(k))
        .map((k) => `parameters.${k}`),
    ];
    if (capKeys.length) {
      checks.push(
        invalid(
          "capability_fields",
          "unsupported_capability_fields",
          "このノードはこのサーバーでは検証できない機能フィールドを含みます。",
        ),
      );
    }

    let executable = true;
    try {
      if (!node.data || typeof node.data !== "object")
        throw new StudioError(400, "invalid_graph", "ノードデータが不正です。");
      await validateGenerationInputs(user, deps, workflow, node);
      checks.push(ok("generation_inputs"));
    } catch (e) {
      if (e instanceof StudioError) {
        if (e.code === "node_not_executable") executable = false;
        if (e.statusCode >= 500) checks.push(unknown("generation_inputs", e.code, e.message));
        else checks.push(invalid("generation_inputs", e.code, e.message));
      } else {
        checks.push(unknown("generation_inputs", "internal_check_error", "このチェックは完了できませんでした。"));
      }
    }

    nodes.push({
      node_id: node.id,
      kind: node.data.kind,
      ...(node.data.modelId ? { model_id: node.data.modelId } : {}),
      status: nodeStatusOf(checks, executable),
      checks,
    });
  }

  const atEnd = await loadWorkflow(workflowId);
  const versionChanged = (atEnd?.version ?? null) !== workflow.version;
  return {
    workflowId: workflow.id,
    version: workflow.version,
    version_changed: versionChanged,
    checked_as_of: checkedAsOf,
    structural,
    nodes,
  };
}
