// A wall-clock transport budget is not a provider failure deadline. This
// policy is shared by all synchronous LLM adapters and executor shutdown.
// No model-specific timeout or paid retry is allowed here.
const DEFAULT_RESPONSE_MS = 15 * 60_000;

function parseResponseTimeoutMs(): number {
  const configured = process.env.STUDIO_LLM_RESPONSE_TIMEOUT_MS;
  if (!configured) return DEFAULT_RESPONSE_MS;
  const value = Number(configured);
  if (!Number.isInteger(value) || value < 10_000 || value > DEFAULT_RESPONSE_MS)
    throw new Error("STUDIO_LLM_RESPONSE_TIMEOUT_MS must be 10000..900000 milliseconds");
  return value;
}

export function llmDrainTimeoutMs(): number {
  return llmResponseTimeoutMs() + 60_000;
}

// Validate once at module load, before routes, claims or provider dispatch.
// Configuration changes require a controlled restart. Shutdown cannot reparse
// mutable environment and throw after accepting a termination signal.
const RESPONSE_TIMEOUT_MS = parseResponseTimeoutMs();

export function llmResponseTimeoutMs(): number {
  return RESPONSE_TIMEOUT_MS;
}
