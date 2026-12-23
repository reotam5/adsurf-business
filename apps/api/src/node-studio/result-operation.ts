import type { CapabilityContract } from "./capability-contract.js";

type Action = NonNullable<CapabilityContract["resultActions"]>[number];

type ModelContract = { id: string; capabilities?: { contract?: CapabilityContract } };

// Result-only is a relationship, not a model-name heuristic. Standalone edit,
// extend and upscale offerings without an equivalent result action stay visible.
export function resultOnlyOperationIds(models: readonly ModelContract[]): ReadonlySet<string> {
  return new Set(
    models.flatMap((model) =>
      (model.capabilities?.contract?.resultActions ?? [])
        .filter((action) => action.operationModel !== model.id)
        .map((action) => action.operationModel),
    ),
  );
}

// Result actions have no settings form. Materialize only declared required
// defaults here, then preserve action settings and the source's explicit choices.
// The shared request evaluator continues to send no implicit defaults.
export function requiredOperationSettings(
  contract: CapabilityContract,
  explicit: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const defaults = Object.fromEntries(
    contract.settings
      .filter((setting) => setting.required && setting.when === undefined && setting.default !== undefined)
      .map((setting) => [setting.key, setting.default]),
  );
  return { ...defaults, ...explicit };
}

export function resultActionSettings(
  contract: CapabilityContract,
  action: Pick<Action, "settings" | "copySettings">,
  sourceInput: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const settings = requiredOperationSettings(contract, action.settings);
  for (const [target, source] of Object.entries(action.copySettings ?? {})) {
    if (sourceInput[source] !== undefined) settings[target] = sourceInput[source];
  }

  return settings;
}
