import { nodeDisplayLabel } from "./node-label";
import { registeredResultName, uniqueResultBindings } from "../../../api/src/node-studio/registered-result.js";
import { effectiveCapabilityMode, inferredCapabilityContext, resolveCapabilityMode } from "../lib/capability-contract";
import { edgeOutputAsset, edgeOutputResult, parseOutputHandle } from "./named-output";
import type { CapabilityPreviewDescriptors } from "../api";
import type { Node, Edge } from "@xyflow/react";
import type { ModelInfo, ModelCapabilities, WireType, Run, RunAsset, FlowNodeData } from "../api";
import type { CapabilityContext, CapabilityAsset, CapabilityIssue } from "../lib/capability-contract";
import { resolveSelectedAsset } from "./retained-output";
import { hasExplicitCapabilityConfiguration } from "./capability-configuration";

export type CapabilityChoice = {
  id: string;
  label: string;
  kind: string;
  url?: string;
  asset?: Omit<CapabilityAsset, "url" | "lineage">;
  result?: { runId: string; name: string; index: number };
  value?: unknown;
  unavailableReason?: string;
};

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function capabilityContractFor(node: Node, models: ModelInfo[]) {
  return models.find((m) => m.id === node.data.modelId)?.capabilities?.contract;
}

export function capabilityChoices(
  nodes: Node[],
  descriptors: CapabilityPreviewDescriptors = {},
  models: ModelInfo[] = [],
): CapabilityChoice[] {
  const choices: CapabilityChoice[] = [];
  for (const n of nodes) {
    const data = n.data as FlowNodeData & { uploadResolved?: boolean; outputRun?: Run | null };
    const label = nodeDisplayLabel(data.label, models.find((m) => m.id === data.modelId)?.label, String(data.kind));
    if (data.kind === "upload" && data.assetId && data.uploadResolved === true) {
      const view = n.data.capabilityAsset as CapabilityChoice["asset"] | undefined;
      choices.push({
        id: data.assetId,
        label,
        kind: String(data.outputKind ?? ""),
        url: typeof data.outputUrl === "string" ? data.outputUrl : undefined,
        asset: view,
      });
    }

    const run = (data.outputRun === undefined ? data.run : data.outputRun) as Run | undefined;
    if (run?.status !== "succeeded" || data.runReadError) continue;
    for (const a of run.output?.assets ?? []) {
      if (a.expiresAt && (!Number.isFinite(Date.parse(a.expiresAt)) || Date.parse(a.expiresAt) <= Date.now())) continue;
      choices.push({
        id: a.id,
        label: `${label} · ${a.outputName ?? (a as RunAsset & { name?: string }).name ?? a.kind} ${a.outputName && typeof a.outputIndex === "number" ? a.outputIndex + 1 : typeof a.index === "number" ? a.index + 1 : ""}`,
        kind: a.kind,
        url: a.url,
        asset: a.capabilityAsset,
      });
    }

    // Public typed-result DTO only. Never expose the private execution receipt.
    const results = (
      run.output as { typedResults?: { name: string; index: number; kind: string; value?: unknown }[] } | undefined
    )?.typedResults;
    for (const r of results ?? [])
      if (r.kind === "structured")
        choices.push({
          id: `${run.id}:${r.name}:${r.index}`,
          label: `${label} · ${r.name} ${r.index + 1}`,
          kind: "structured",
          result: { runId: run.id, name: r.name, index: r.index },
          value: undefined,
          unavailableReason: run.stale ? "保存された結果の現在の状態を確認してください。" : undefined,
        });
  }

  for (const a of Object.values(descriptors.uploadAssets ?? {}))
    if (a.capabilityAsset) {
      const existing = choices.find((c) => c.id === a.id && !c.result);
      if (existing) {
        existing.asset = a.capabilityAsset;
        existing.kind = a.kind;
        existing.url = a.url;
      } else choices.push({ id: a.id, label: a.name, kind: a.kind, url: a.url, asset: a.capabilityAsset });
    }
  for (const [key, entry] of Object.entries(descriptors.capabilityResults ?? {}))
    if (entry.status === "ok") {
      const ref = entry.preview.result;
      if (key !== `${ref.runId}:${ref.name}:${ref.index}`) continue;
      const existing = choices.find(
        (c) => c.result?.runId === ref.runId && c.result.name === ref.name && c.result.index === ref.index,
      );
      if (existing) {
        existing.value = entry.preview;
        existing.unavailableReason = undefined;
      } else
        choices.push({
          id: key,
          label: `${ref.name} ${ref.index + 1}`,
          kind: "structured",
          result: ref,
          value: entry.preview,
        });
    }
  return choices;
}

export function previewCapabilityValue(value: unknown, choices: CapabilityChoice[]): unknown {
  if (Array.isArray(value)) return value.map((v) => previewCapabilityValue(v, choices));
  if (!record(value)) return value;
  if (Object.hasOwn(value, "$asset")) {
    const choice = choices.find((c) => c.id === value.$asset && !c.result);
    return choice?.asset ?? { assetId: value.$asset };
  }

  if (record(value.$result)) {
    const ref = value.$result;
    const choice = choices.find(
      (c) => c.result?.runId === ref.runId && c.result?.name === ref.name && c.result?.index === ref.index,
    );
    return choice?.value ?? value;
  }

  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, previewCapabilityValue(v, choices)]));
}

// Preview uses the same direct edge order and source multiplicity as resolveInputs.
export function capabilityPromptPreview(
  node: Node,
  nodes: Node[],
  edges: Edge[],
): { prompt: string; issues: CapabilityIssue[] } {
  const incoming = edges.filter((e) => e.target === node.id);
  const media = new Set(
    incoming
      .filter(
        (e) => typeof e.targetHandle === "string" && e.targetHandle !== "prompt_context" && e.targetHandle.length > 0,
      )
      .map((e) => e.source),
  );
  const promptSources = new Set(
    incoming
      .filter(
        (e) =>
          !(typeof e.targetHandle === "string" && e.targetHandle !== "prompt_context" && e.targetHandle.length > 0),
      )
      .map((e) => e.source),
  );
  const texts: string[] = [],
    issues: CapabilityIssue[] = [];
  for (const edge of incoming) {
    if (media.has(edge.source) && !promptSources.has(edge.source)) continue;
    const source = nodes.find((n) => n.id === edge.source);
    if (!source || !["text", "llm"].includes(String(source.data.kind))) continue;
    const d = source.data as FlowNodeData & { outputRun?: Run | null };
    let text = "";
    if (d.kind === "text")
      text = String(d.prompt ?? (d.parameters as Record<string, unknown> | undefined)?.text ?? "").trim();
    else {
      const run = (d.outputRun === undefined ? d.run : d.outputRun) as
        (Run & { outputInvalidated?: boolean }) | null | undefined;
      if (
        run?.status === "succeeded" &&
        !d.runReadError &&
        !run.outputInvalidated &&
        (!d.selectedRunId || d.selectedRunId === run.id) &&
        typeof run.output?.text === "string"
      )
        text = run.output.text.trim();
    }

    if (!text)
      issues.push({
        code: "upstream_output_unavailable",
        path: "prompt",
        message: "Connected text is empty or unavailable. Check the source before running.",
      });
    else texts.push(text);
  }

  return {
    prompt: issues.length ? "" : texts.length ? texts.join("\n\n") : String(node.data.prompt ?? "").trim(),
    issues,
  };
}

export function capabilityPreviewContext(
  node: Node,
  nodes: Node[],
  edges: Edge[],
  descriptors: CapabilityPreviewDescriptors = {},
  models: ModelInfo[] = [],
): CapabilityContext {
  const parameters = record(node.data.parameters) ? node.data.parameters : {};
  const settings = record(parameters.capabilitySettings) ? parameters.capabilitySettings : {};
  const stored = record(parameters.capabilityInputs) ? parameters.capabilityInputs : {};
  const choices = capabilityChoices(nodes, descriptors);
  const roles = previewCapabilityValue(stored, choices) as Record<string, unknown[]>;
  for (const edge of edges.filter((e) => e.target === node.id)) {
    if (!edge.targetHandle || edge.targetHandle === "prompt_context") continue;
    const source = nodes.find((n) => n.id === edge.source);
    if (!source) continue;
    const d = source.data as FlowNodeData & { uploadResolved?: boolean; outputRun?: Run | null };
    let value: unknown;
    if (d.kind === "text") value = String(d.prompt ?? "");
    else if (
      d.kind === "llm" &&
      edge.sourceHandle === "text" &&
      (d.outputRun === undefined ? d.run : d.outputRun)?.output?.capabilityVersion !== 2
    )
      value = d.outputText;
    else {
      const run = (d.outputRun === undefined ? d.run : d.outputRun) as Run | undefined;
      const selected = resolveSelectedAsset(run, d.selectedAssetId, d.kind);
      const typed = edgeOutputResult(source, edge.sourceHandle);
      if (typed) {
        value = { value: typed.value, result: typed.result };
        (roles[edge.targetHandle] ??= []).push(value);
        continue;
      }

      const edgeAsset = edgeOutputAsset(source, edge.sourceHandle);
      const assetId =
        d.kind === "upload"
          ? d.assetId
          : (edgeAsset?.id ??
            (!parseOutputHandle(edge.sourceHandle) && selected.status === "ok" ? selected.asset.id : undefined));
      const choice = choices.find((c) => c.id === assetId && !c.result);
      value = choice?.asset ?? (assetId ? { assetId } : { pending: true });
    }
    if (value !== undefined) (roles[edge.targetHandle] ??= []).push(value);
  }

  for (const role of Object.keys(roles))
    if (registeredResultName(capabilityContractFor(node, models), role))
      roles[role] = uniqueResultBindings(roles[role]);
  return inferredCapabilityContext(
    capabilityContractFor(node, models),
    {
      mode: effectiveCapabilityMode(capabilityContractFor(node, models), parameters.capabilityMode),
      settings,
      roles,
      connectedRoles: edges.filter((e) => e.target === node.id && e.targetHandle).map((e) => e.targetHandle!),
      prompt: capabilityPromptPreview(node, nodes, edges).prompt,
    },
    "preview",
  );
}

export function capabilityPreviewIssues(
  node: Node,
  nodes: Node[],
  edges: Edge[],
  models: ModelInfo[],
  descriptors: CapabilityPreviewDescriptors = {},
): CapabilityIssue[] {
  const contract = capabilityContractFor(node, models);
  if (!hasExplicitCapabilityConfiguration(node.data.parameters)) return [];
  if (!contract || ("execution" in contract && contract.execution === "constraints"))
    return [
      {
        code: "missing_capability_contract",
        path: "",
        message:
          "The selected model has no qualified capability contract. Saved v2 values are retained; choose a compatible model or explicitly reset to legacy settings.",
      },
    ];
  const parameters = node.data.parameters;
  if (!record(parameters) || !record(parameters.capabilitySettings) || !record(parameters.capabilityInputs))
    return [
      {
        code: "invalid_saved_capability",
        path: "",
        message: "Saved capability settings/inputs must be objects; saved values have not been changed.",
      },
    ];
  const unresolved: CapabilityIssue[] = [...capabilityPromptPreview(node, nodes, edges).issues];
  const context = capabilityPreviewContext(node, nodes, edges, descriptors, models);
  if (resolveCapabilityMode(contract, context, "preview").conflict)
    unresolved.push({
      code: "input_mode_conflict",
      path: "roles",
      message: "These inputs cannot be used together. Disconnect a conflicting input or change its settings.",
    });
  const inspect = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => inspect(v, `${path}.${i}`));
      return;
    }

    if (!record(value)) return;
    if (typeof value.$asset === "string") {
      if (!capabilityChoices(nodes, descriptors).some((c) => c.id === value.$asset && c.asset))
        unresolved.push({
          code: "unresolved_reference",
          path,
          message: "保存されたファイルを確認できません。保存後に再読み込みするか、ファイルを選び直してください。",
        });
      return;
    }

    if (record(value.$result)) {
      const ref = value.$result,
        entry = descriptors.capabilityResults?.[`${ref.runId}:${ref.name}:${ref.index}`];
      if (entry?.status !== "ok")
        unresolved.push({
          code: "unresolved_reference",
          path,
          message: "登録済み結果を確認できません。保存後に再読み込みするか、結果を選び直してください。",
        });
      return;
    }

    for (const [k, v] of Object.entries(value)) inspect(v, `${path}.${k}`);
  };
  for (const [role, value] of Object.entries(parameters.capabilityInputs)) inspect(value, `roles.${role}`);
  try {
    return unresolved;
  } catch {
    return [
      {
        code: "invalid_saved_capability",
        path: "",
        message: "Saved capability configuration could not be checked. Review settings before running.",
      },
    ];
  }
}

export function capabilitySocketView(
  node: Node,
  models: ModelInfo[],
  _context: CapabilityContext,
): ModelCapabilities | null {
  const current = models.find((m) => m.id === node.data.modelId)?.capabilities;
  const contract = current?.contract;
  if (!current || !hasExplicitCapabilityConfiguration(node.data.parameters)) return current ?? null;
  if (!contract || ("execution" in contract && contract.execution === "constraints")) return { ...current, inputs: [] };
  const inputs = contract.roles
    .filter(
      (r) =>
        (r.kind !== "structured" || !!registeredResultName(contract, r.role)) && r.presentation?.kind !== "webpage",
    )
    .map((r) => {
      return {
        role: r.role,
        accepts: [r.kind as WireType],
        min: 0,
        max: null,
        required: false,
        enabled: true,
        disabledReason: undefined,
        mapping: { kind: "field" as const, field: r.role },
        doc: r.label,
      };
    });
  // Prompt transport is shared graph input, not a contract role. Keep only its existing socket.
  const promptInput = current.inputs.find((r) => r.role === "prompt_context");
  if (promptInput && !inputs.some((r) => r.role === "prompt_context"))
    inputs.push(promptInput as (typeof inputs)[number]);
  return { ...current, inputs, exclusiveGroups: undefined, endpointModes: undefined, endpointRequirements: undefined };
}
