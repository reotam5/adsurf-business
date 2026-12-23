import type { CapabilityTransport } from "./capability-transport.js";
// Explicit service-level policy for the two documented free registration
// actions. No inference from a zero quote, missing price or a caller flag.
export type FreeProviderActionPolicy = {
  kind: "documented-free-provider-action";
  provider: "kie";
  providerModel: "gemini-omni-audio" | "gemini-omni-character";
  path: "/api/v1/omni/audio/create" | "/api/v1/omni/character/create";
  source: string;
};

export const FREE_PROVIDER_ACTIONS: Readonly<Record<string, FreeProviderActionPolicy>> = {
  "gemini-omni-audio": {
    kind: "documented-free-provider-action",
    provider: "kie",
    providerModel: "gemini-omni-audio",
    path: "/api/v1/omni/audio/create",
    source: "https://docs.kie.ai/market/gemini-omni-audio.md",
  },
  "gemini-omni-character": {
    kind: "documented-free-provider-action",
    provider: "kie",
    providerModel: "gemini-omni-character",
    path: "/api/v1/omni/character/create",
    source: "https://docs.kie.ai/market/gemini-omni-character.md",
  },
};

export function freeProviderActionPolicy(
  model: { id: string; provider: string; execution: string },
  providerModel: string,
  transport: CapabilityTransport | undefined,
): FreeProviderActionPolicy | null {
  const policy = Object.hasOwn(FREE_PROVIDER_ACTIONS, model.id) ? FREE_PROVIDER_ACTIONS[model.id] : null;
  if (
    !policy ||
    model.provider !== "kie" ||
    model.execution !== "kie-task" ||
    policy.providerModel !== providerModel ||
    !transport ||
    transport.id !== providerModel ||
    transport.poll ||
    transport.create.route.path !== policy.path ||
    transport.create.route.method !== "POST" ||
    transport.create.route.body !== "input"
  )
    return null;
  return policy;
}

export type FreeActionRun = {
  id: string;
  status: string;
  billingStatus: string;
  ticketId: string | null;
  quoteId: string | null;
  creditsCharged: number;
};

export type FreeActionAdmission = { kind: "documented-free-provider-action"; policy: FreeProviderActionPolicy };

// Run this only after strict v2 contract validation and authoritative references
// resolve, in BOTH quote and start. Gate remains active, even though no money
// authorization is appropriate. License/reference/currency locks are REQUIRED.
export async function admitFreeProviderAction(
  policy: FreeProviderActionPolicy,
  hooks: {
    requireRunsEnabled: () => void | Promise<void>;
    requireWorkflowAccess: () => void | Promise<void>;
    requireLicenseAndReferenceLocks: () => void | Promise<void>;
  },
): Promise<FreeActionAdmission> {
  await hooks.requireRunsEnabled();
  await hooks.requireWorkflowAccess();
  await hooks.requireLicenseAndReferenceLocks();
  return { kind: "documented-free-provider-action", policy };
}

// No billing service is accepted by this orchestration. A false free action
// cannot enter here without the exact static policy plus transport match above.
// The caller's claim hook creates a durable RUNNING row inside its admission
// transaction with quoteId/ticketId null, billingStatus none and credits0. It
// must enforce the usual idempotency/hash/workflow/user binding and a fenced
// one-winner dispatch claim. No hidden quota/permission bypass is introduced.
export async function executeFreeProviderAction<T>(
  admission: FreeActionAdmission,
  hooks: {
    claim: () => Promise<{ run: FreeActionRun; dispatch: boolean }>;
    dispatch: () => Promise<T>;
    // Under the same workflow/run fence: persist raw + typed receipt first,
    // then publishSucceededRun/output epoch. Never publish a made-up AssetRow.
    publish: (run: FreeActionRun, receipt: T) => Promise<FreeActionRun>;
    // Rejection: definite provider refusal, status failed/billing none. Other
    // error: recovery_required intent durably (use existing reconcileBlocked),
    // NEVER automatic re-dispatch or a fake refund/pending_usage billing state.
    retainFailure: (run: FreeActionRun, error: unknown, definiteRejection: boolean) => Promise<FreeActionRun>;
    isRejection: (error: unknown) => boolean;
  },
): Promise<FreeActionRun> {
  if (
    admission.kind !== "documented-free-provider-action" ||
    FREE_PROVIDER_ACTIONS[admission.policy.providerModel] !== admission.policy
  )
    throw new Error("Free provider action was not admitted");
  const claim = await hooks.claim();
  if (
    claim.run.ticketId !== null ||
    claim.run.quoteId !== null ||
    claim.run.creditsCharged !== 0 ||
    claim.run.billingStatus !== "none"
  )
    throw new Error("Free action has unexpected money evidence; manual review required");
  if (!claim.dispatch) return claim.run;
  if (claim.run.status !== "running")
    throw new Error("Free action dispatch requires an active one-winner running claim");
  try {
    return await hooks.publish(claim.run, await hooks.dispatch());
  } catch (error) {
    return hooks.retainFailure(claim.run, error, hooks.isRejection(error));
  }
}

// Route response is explicitly free, not an unknown-price sentinel and never
// described as a local operation. Existing paid quote behavior is unchanged.
export function freeProviderActionQuote(policy: FreeProviderActionPolicy) {
  return {
    quote: null,
    billing: { kind: "documented-free-provider-action" as const, source: "AdSurf generation pricing" },
    estimate: {
      providerCredits: 0,
      exact: true,
      source: "AdSurf generation pricing",
      basis: "documented_free_registration",
    },
  };
}
