import type { CapabilityContract } from "../lib/capability-contract";
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export type OrdinaryCapabilityControl = { legacyKey: string; settingKey: string; advanced: boolean };

// Only source-declared keys or exact stored keys. Never guess from labels,
// camelCase, model names, or the selected provider mode.
export function capabilityControlInventory(
  parameters: Record<string, unknown>,
  contract: CapabilityContract,
  savedParameters?: Record<string, unknown>,
) {
  const aliases = record(parameters.capabilitySettingKeys) ? parameters.capabilitySettingKeys : {};
  const controls: OrdinaryCapabilityControl[] = [];
  const unresolved: string[] = [];
  const add = (legacyKey: string, spec: unknown, advanced: boolean) => {
    const key =
      record(spec) && typeof spec.key === "string"
        ? spec.key
        : typeof aliases[legacyKey] === "string"
          ? (aliases[legacyKey] as string)
          : legacyKey;
    if (contract.settings.some((s) => s.key === key)) controls.push({ legacyKey, settingKey: key, advanced });
    else unresolved.push(advanced ? `advanced.${legacyKey}` : legacyKey);
  };
  for (const [key, spec] of Object.entries(parameters)) {
    if (
      [
        "advanced",
        "capabilitySettingKeys",
        "capabilityFieldPresentation",
        "maxPromptChars",
        "referenceImages",
        "prompt",
        "text",
      ].includes(key) ||
      spec == null
    )
      continue;
    add(key, spec, false);
  }

  if (Array.isArray(parameters.advanced))
    for (const spec of parameters.advanced) if (record(spec) && typeof spec.key === "string") add(spec.key, spec, true);
  const ordinaryKeys = [...new Set(controls.map((c) => c.settingKey))];
  const additionalSettings = contract.settings.filter((s) => !ordinaryKeys.includes(s.key));
  const savedSettings = record(savedParameters?.capabilitySettings) ? savedParameters.capabilitySettings : {};
  const savedInputs = record(savedParameters?.capabilityInputs) ? savedParameters.capabilityInputs : {};
  const hasAdditionalControls =
    additionalSettings.length > 0 ||
    contract.modes.length > 1 ||
    contract.roles.some(
      (r) => r.kind === "structured" || r.presentation?.kind === "registered" || r.presentation?.kind === "webpage",
    ) ||
    !!(
      savedParameters &&
      (savedParameters.capabilityVersion !== 2 ||
        !record(savedParameters.capabilitySettings) ||
        !record(savedParameters.capabilityInputs) ||
        Object.keys(savedSettings).some((key) => !contract.settings.some((s) => s.key === key)) ||
        Object.keys(savedInputs).length)
    );
  return { controls, ordinaryKeys, additionalSettings, hasAdditionalControls, unresolved };
}
