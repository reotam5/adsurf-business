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

export type ProviderTaskPayload = { model: string; input: Record<string, unknown> };
export type LlmUsage = { inputTokens: number; outputTokens: number; cachedInputTokens: number };
export type ProviderDownload = { bytes: Buffer; contentType: string };

export interface GenerationProvider {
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
  // Sync chat models (OpenAI-compatible or provider-specific shapes).
  chatCompletion(endpoint: string, providerId: string, prompt: string, images?: string[]): Promise<{ text: string; usage: LlmUsage | null }>;
  // Token-usage billing: exact owner-published rates only; null = no qualified
  // rates -> settle pending_usage (never a guessed bill).
  llmCreditsForUsage(providerId: string, usage: LlmUsage): number | null;
  parseLlmUsage(u: any): LlmUsage | null;
  llmRateSource(providerId: string): string | undefined;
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
export function registerProvider(provider: GenerationProvider): void { providers.set(provider.id, provider); }
export function providerFor(model: { provider?: string }): GenerationProvider {
  const provider = model.provider ? providers.get(model.provider) : undefined;
  if (!provider) throw new StudioError(400, "provider_unavailable", "このモデルのプロバイダーは現在利用できません。");
  return provider;
}
