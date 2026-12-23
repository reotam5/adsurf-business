import { registeredResultName, uniqueResultBindings } from "./registered-result.js";
import type {
  CapabilityAsset,
  CapabilityContext,
  CapabilityContract,
  CapabilityLineage,
} from "./capability-contract.js";
import { assertCapabilityContext, effectiveCapabilityMode, inferredCapabilityContext } from "./capability-evaluator.js";
import {
  parseCapabilityParameters,
  resolveStoredCapabilityInputs,
  inspectStoredCapabilityInputs,
  type StoredCapabilityValueReference,
} from "./capability-inputs.js";
export type CapabilityBoundResult = {
  value: unknown;
  lineage: CapabilityLineage;
  result: StoredCapabilityValueReference["$result"];
};

export type CapabilityBindingStore = {
  asset: (id: string) => Promise<CapabilityAsset>;
  result: (ref: StoredCapabilityValueReference["$result"]) => Promise<CapabilityBoundResult>;
};

// Native constraint extensions do not force users through v2 parameter
// migration. Full replacements activate only on explicit v2 configuration.
export function activeCapabilityContract(
  contract: CapabilityContract | undefined,
  parameters: Record<string, unknown>,
): CapabilityContract | undefined {
  if (parameters.capabilityVersion !== undefined && parameters.capabilityVersion !== 2)
    throw new Error("Unsupported saved capability version");
  if (contract?.execution === "constraints") {
    if (parameters.capabilityVersion === 2)
      throw new Error(
        "Saved replacement settings require a qualified replacement contract; review migration before using a native model",
      );
    return contract;
  }

  if (parameters.capabilityVersion === 2) {
    if (!contract) throw new Error("This model has no qualified capability contract");
    return contract;
  }

  return undefined;
}

export async function bindCapabilityContext(
  contract: CapabilityContract,
  parameters: Record<string, unknown>,
  boundRoles: Record<string, readonly any[]>,
  prompt: string,
  store: CapabilityBindingStore,
): Promise<CapabilityContext> {
  if (contract.execution === "constraints") return { mode: "legacy", settings: parameters, roles: boundRoles, prompt };
  // Resolve owned inline values and current graph bindings first. Stored routing
  // hints are retained in the graph, but cannot override unambiguous inputs.
  inspectStoredCapabilityInputs(parameters.capabilityInputs);
  const inline = await resolveStoredCapabilityInputs(parameters.capabilityInputs, {
    asset: store.asset,
    result: store.result,
  });
  const roles: Record<string, readonly any[]> = { ...boundRoles };
  for (const role of Object.keys(inline)) {
    if (boundRoles[role]?.length && !registeredResultName(contract, role))
      throw new Error(`Input role ${role} has both connected and inline values; choose one binding`);
    roles[role] = registeredResultName(contract, role)
      ? uniqueResultBindings([...(inline[role] ?? []), ...(boundRoles[role] ?? [])])
      : inline[role];
  }

  const inferred = inferredCapabilityContext(contract, {
    mode: effectiveCapabilityMode(contract, parameters.capabilityMode),
    settings: (parameters.capabilitySettings ?? {}) as Record<string, unknown>,
    prompt,
    roles,
    connectedRoles: Object.keys(boundRoles).filter((role) => boundRoles[role]?.length),
  });
  const parsed = parseCapabilityParameters({ ...parameters, capabilityMode: inferred.mode });
  return { ...parsed, mode: inferred.mode, prompt, roles, connectedRoles: inferred.connectedRoles };
}

export function validateBoundCapability(
  contract: CapabilityContract | undefined,
  context: CapabilityContext | undefined,
  prompt: string,
): void {
  if (!contract) return;
  if (!context) throw new Error("Capability inputs have not been resolved");
  context.prompt = prompt;
  assertCapabilityContext(contract, context);
}

// Trusted producer facts only. This is mapping identity, not a predicted
// provider-policy validation. Dynamic source slots still need an explicit set.
export function assertCapabilitySourceIdentity(contract: CapabilityContract, context: CapabilityContext): void {
  for (const role of contract.roles) {
    const identity = role.sourceIdentity;
    if (!identity) continue;
    for (const value of context.roles[role.role] ?? []) {
      const lineage = (value as any)?.lineage;
      if (
        !lineage ||
        lineage.provider !== identity.provider ||
        !identity.providerModels.includes(lineage.providerModel) ||
        !lineage.taskId ||
        lineage.status !== "succeeded" ||
        (identity.outputName !== undefined && lineage.outputName !== identity.outputName) ||
        (identity.outputIndex !== undefined && lineage.outputIndex !== identity.outputIndex) ||
        (identity.outputIndices !== undefined && !identity.outputIndices.includes(lineage.outputIndex))
      )
        throw new Error("Connect the declared source output for this operation");
    }
  }
}
