// VAL preparation only. Not imported by live routes, generation, billing or cleanup.
// Activation, output-count semantics and existing-account timezone enrollment remain separate.
export const PLAN_VALUE_ACTIVATED = false as const;

export const PLAN_VALUES = {
  plan_intro: { label: "Starter", trialUnlimited: true, storageBytes: 1 * 2 ** 30, mcp: false },
  plan_mid: { label: "Pro", trialUnlimited: true, storageBytes: 10 * 2 ** 30, mcp: true },
  plan_pro: { label: "Max", trialUnlimited: true, storageBytes: 100 * 2 ** 30, mcp: true },
} as const;

export type ValuePlanKey = keyof typeof PLAN_VALUES;

export type ModelValueFlags = { available: boolean; maxPreview: boolean; freeImageEligible: boolean };

export type ValueDecision = "unavailable" | "max_required" | "credit_required" | "free_candidate" | "standard_credits";

// No per-size or per-quality flags: every supported configuration of an eligible model qualifies.
// This evaluates policy only. It never reserves allowance, starts work, or changes credits.
export function evaluateValuePolicy(input: {
  planKey: ValuePlanKey;
  active: boolean;
  model: ModelValueFlags;
  media: "image" | "video" | "audio" | "other";
  signedCreditBalance: number;
  trialWindowActive: boolean;
}): ValueDecision {
  if (!input.active || !input.model.available) return "unavailable";
  if (input.model.maxPreview && input.planKey !== "plan_pro") return "max_required";
  if (input.media !== "image" || !input.model.freeImageEligible || !input.trialWindowActive) return "standard_credits";
  // Aggregate plan/pack/bonus balance, strictly positive, never absolute value or displayed rounding.
  if (!Number.isFinite(input.signedCreditBalance) || input.signedCreditBalance <= 0) return "credit_required";
  return "free_candidate";
}

export function validIanaTimezone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

// One registration-anchored allowance, never renewed by login, payment or plan change.
export function registrationTrial(createdAt: Date, now = new Date()) {
  if (!Number.isFinite(createdAt.getTime()) || !Number.isFinite(now.getTime()))
    throw new Error("invalid_registration_time");
  const expiresAt = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
  return { start: createdAt, expiresAt, eligible: now >= createdAt && now < expiresAt };
}
