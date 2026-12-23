// Pure quote-binding module: the hash that ties a quote to the exact graph
// state it was issued for, plus the canonical stableStringify/parametersHash
// pair it shares with every other caller (graph.js re-exports them, so all
// existing import sites keep working against this single implementation).
// Load-pure by construction: node:crypto plus type-only/local imports; no db,
// no billing, no providers, no side effects.
import { createHash } from "node:crypto";
import { StudioError, type StudioNode } from "./types.js";
import type { WorkflowRow } from "./access.js";
import { videoModelDef } from "../video-models.js";
import { hasPromptReferences } from "./reference-mentions.js";

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

export function parametersHash(parts: unknown): string {
  return createHash("sha256").update(stableStringify(parts)).digest("hex");
}

// Hash that binds a quote to the exact graph state it was issued for.
export function quoteBindingHash(
  workflow: WorkflowRow,
  node: StudioNode,
  effectivePrompt?: string,
  mentionIdentity?: unknown,
  contextIdentity?: unknown,
): string {
  if (node.data.kind === "video" && videoModelDef(node.data.modelId ?? "") && !contextIdentity)
    throw new StudioError(400, "quote_context_missing", "参照を確認して見積もりを取り直してください。");
  // IMG: image nodes fail closed the same way - a quote must bind the resolved
  // reference identity it was priced for; a missing context can never degrade
  // into an unbound hash that a later ref swap would still match.
  if (node.data.kind === "image" && !contextIdentity)
    throw new StudioError(400, "quote_context_missing", "参照を確認して見積もりを取り直してください。");
  return parametersHash({
    workflowId: workflow.id,
    version: workflow.version,
    ...(node.data.kind === "video" && videoModelDef(node.data.modelId ?? "")
      ? { videoIdentity: contextIdentity, outputEpoch: workflow.outputEpoch }
      : {}),
    ...(node.data.kind === "image" ? { imageIdentity: contextIdentity, outputEpoch: workflow.outputEpoch } : {}),
    nodeId: node.id,
    modelId: node.data.modelId ?? null,
    prompt: node.data.prompt ?? "",
    parameters: node.data.parameters ?? {},
    ...(hasPromptReferences(node.data.promptReferences)
      ? { promptReferences: node.data.promptReferences, mentionIdentity }
      : {}),
    // TXT: bind the exact effective prompt for EVERY kind (connected text
    // replaces the saved prompt), so an upstream text change after quote 409s
    // quote_mismatch instead of billing against a different prompt. Was voice-only.
    ...(effectivePrompt !== undefined ? { effectivePrompt, outputEpoch: workflow.outputEpoch } : {}),
  });
}
