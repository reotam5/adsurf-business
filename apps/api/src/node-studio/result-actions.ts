import { resultActionSettings } from "./result-operation.js";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioNodeRuns, studioAssets } from "../db/node-studio-schema.js";
import { studioModel } from "./catalog.js";
import { matchesCapabilityCondition } from "./capability-evaluator.js";
import { capabilityMediaResultIdentity } from "./capability-results.js";
import { assetOutputIndex } from "./execution.js";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";
import type { WorkflowRow, SessionUser } from "./access.js";
type Run = typeof studioNodeRuns.$inferSelect;

export function availableResultActions(run: Run) {
  const request = run.requestSnapshot as any;
  if (run.status !== "succeeded" || run.outputInvalidated || request?.capability?.catalogModel !== run.modelId)
    return [];
  return (studioModel(run.modelId ?? "")?.capabilities?.contract?.resultActions ?? []).filter(
    (a) =>
      (!a.maxAgeSeconds || Date.now() - run.createdAt.getTime() < a.maxAgeSeconds * 1000) &&
      matchesCapabilityCondition(a.when, { settings: request.input ?? {} }),
  );
}

export async function prepareResultAction(
  user: SessionUser,
  workflow: WorkflowRow,
  node: StudioNode,
  selection: unknown,
  connection: any = db,
) {
  if (selection === undefined) return null;
  const x = selection as { id?: unknown; runId?: unknown; assetId?: unknown };
  if (!x || typeof x.id !== "string" || typeof x.runId !== "string" || typeof x.assetId !== "string")
    throw new StudioError(400, "invalid_result_action", "結果を選び直してください。");
  const [run] = await connection
    .select()
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.id, x.runId),
        eq(studioNodeRuns.userId, user.id),
        eq(studioNodeRuns.workflowId, workflow.id),
        eq(studioNodeRuns.nodeId, node.id),
      ),
    )
    .limit(1)
    .for("share");
  const action = run && availableResultActions(run as Run).find((a) => a.id === x.id);
  if (!run || !action)
    throw new StudioError(
      400,
      "result_action_unavailable",
      "この結果では操作を開始できません。結果を選び直してください。",
    );
  const [asset] = await connection
    .select()
    .from(studioAssets)
    .where(and(eq(studioAssets.id, x.assetId), eq(studioAssets.runId, run.id), eq(studioAssets.userId, user.id)))
    .limit(1);
  const identity = asset && capabilityMediaResultIdentity(run.output, assetOutputIndex(asset));
  if (
    !asset ||
    asset.kind !== action.sourceKind ||
    asset.stale ||
    (asset.expiresAt && asset.expiresAt.getTime() <= Date.now()) ||
    !identity ||
    !("outputName" in identity) ||
    identity.outputName !== action.sourceOutput
  )
    throw new StudioError(400, "result_action_unavailable", "元の結果を確認できません。");
  const operation = studioModel(action.operationModel);
  if (!operation?.executable || !operation.capabilities?.contract || operation.kind !== node.data.kind)
    throw new StudioError(400, "result_action_unavailable", "この操作は現在利用できません。");
  const settings = resultActionSettings(
    operation.capabilities.contract,
    action,
    (run.requestSnapshot as any).input ?? {},
  );
  const next: StudioNode = {
    ...node,
    data: {
      ...node.data,
      modelId: action.operationModel,
      prompt: "",
      promptReferences: undefined,
      parameters: {
        capabilityVersion: 2,
        capabilityMode: operation.capabilities.contract.defaultMode ?? operation.capabilities.contract.modes[0]?.id,
        capabilitySettings: settings,
        capabilityInputs: { [action.sourceRole]: [{ $asset: asset.id }] },
      },
    },
  };
  const graph = workflow.graph as StudioGraph;
  return {
    node: next,
    graph: {
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === node.id ? next : n)),
      edges: graph.edges.filter((e) => e.target !== node.id),
    },
    currency: { node, graph },
    source: { id: action.id, runId: run.id, assetId: asset.id },
  };
}
