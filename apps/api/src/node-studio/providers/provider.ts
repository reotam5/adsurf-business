import type { LlmReturnedCall } from "../llm-tool-results.js";
// Provider boundary for AI model execution.
//
// Node runs NEVER call a provider's wire API directly: they go through a
// GenerationProvider. To add a provider (swap or extend beyond Kie):
//   1. implement GenerationProvider (task lifecycle, sync chat, usage rates,
//      guarded output download),
//   2. register it in registry.ts,
//   3. point catalog models at its id via StudioModel.provider.
// Provider-specific model/input mapping stays with that provider's catalog
// entries (model ids and payload shapes are provider-defined); this interface
// is the lifecycle + billing-usage boundary.
import { getManagedSecret } from "../../admin-secrets.js";
import { StudioError } from "../types.js";
import type { LlmMediaInputKind, LlmRunSettings } from "../../chat-models.js";

export type ProviderTaskPayload = { model: string; input: Record<string, unknown> };

// One media input for a chat completion: a freshly-signed URL plus the
// registry-verified kind. The adapter maps every kind to the part shape the
// exact endpoint documents (gemini: image_url for all media; responses:
// input_image for images only - the mediaInputs guard rejects the rest).
export type LlmMediaInput = { kind: LlmMediaInputKind; url: string; mimeType?: string };

export type LlmUsage = { inputTokens: number; outputTokens: number; cachedInputTokens: number };

// Provider reports a terminal response with usable usage evidence but no
// publishable final answer (length limit, filtering or tool-only completion).
// Preserve it durably without presenting partial text as successful output.
export class ProviderCompletedNonpublishable extends Error {
  constructor(
    public reason: string,
    public partialText: string,
    public usage: LlmUsage | null,
    public providerCredits: number | null = null,
    public privateEvidence?: unknown,
  ) {
    super("LLM completed without a publishable final answer: " + reason);
  }
}

export type ProviderDownload = { bytes: Buffer; contentType: string };

import type { CapabilityHttpRoute } from "../capability-transport.js";
export interface GenerationProvider {
  // Reviewed static transport request. Implementations retain their own
  // authentication/base URL and never trust a caller-supplied destination.
  requestCapability?(route: CapabilityHttpRoute, body: ProviderTaskPayload): Promise<unknown>;
  readonly id: string;
  // Async task models: create + poll + result extraction. createTask throws a
  // rejection (isRejection) only when the provider definitely refused; a 5xx is
  // unknown acceptance and must throw a generic error (never auto-resend).
  createTask(body: ProviderTaskPayload): Promise<string>;
  pollTask(taskId: string): Promise<any>;
  taskState(raw: any): string;
  // Actual provider usage reported on the task. null = unknown: never treat as
  // 0, never guess a bill (settlement goes pending_usage instead).
  creditsConsumed(raw: any): number | null;
  outputUrls(raw: any): string[];
  downloadOutput(rawUrl: string, signal?: AbortSignal): Promise<ProviderDownload>;
  // Sync chat models (registry-declared wire shapes; chat-models.ts).
  // providerCredits: the provider's own rendered charge when the response
  // schema requires it (claude-messages credits_consumed); otherwise null and
  // billing derives from token rates. Both null -> settle pending_usage.
  chatCompletion(
    modelId: string,
    prompt: string,
    media?: LlmMediaInput[],
    settings?: LlmRunSettings,
  ): Promise<{
    text: string;
    thoughtSummary?: string;
    functionCalls?: LlmReturnedCall[];
    usage: LlmUsage | null;
    providerCredits: number | null;
    privateEvidence?: unknown;
  }>;
  // Token-usage billing: exact owner-published rates only; null = no qualified
  // rates -> settle pending_usage (never a guessed bill).
  llmCreditsForUsage(modelId: string, usage: LlmUsage): number | null;
  parseLlmUsage(u: any, cachedField: "required" | "unbilled" | "provider-settled", ceiling: number): LlmUsage | null;
  llmRateSource(modelId: string): string | undefined;
  // True when the error is a definite provider refusal (nothing to charge).
  isRejection(err: unknown): boolean;
}

// Platform-wide paid-dispatch gate (any provider). Reconciliation/retention
// sweeps are read-only on billing and keep running while this is disabled.
export function studioRunsEnabled(): boolean {
  return process.env.STUDIO_RUNS_ENABLED === "1" && process.env.WORKFLOW_STARTS_ENABLED !== "0";
}

// Managed-secret helper shared by providers.
type ManagedSecretName = Parameters<typeof getManagedSecret>[0];

export async function providerSecret(name: ManagedSecretName, envFallback: string): Promise<string> {
  const key = (await getManagedSecret(name).catch(() => null)) ?? process.env[envFallback];
  if (!key) throw new Error(`${envFallback} が設定されていません`);
  return key;
}

// Registry: model.provider -> implementation. Registered at module load.
const providers = new Map<string, GenerationProvider>();

export function registerProvider(provider: GenerationProvider): void {
  providers.set(provider.id, provider);
}

export function providerFor(model: { provider?: string }): GenerationProvider {
  const provider = model.provider ? providers.get(model.provider) : undefined;
  if (!provider) throw new StudioError(400, "provider_unavailable", "このモデルのプロバイダーは現在利用できません。");
  return provider;
}
