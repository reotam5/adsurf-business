import type { ModelInfo } from "../api";
import { seedRequiredSettings } from "./capability-configuration";
import { effectiveCapabilityMode } from "../lib/capability-contract";
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bankKey = "modelConfigurations";

// Per-node, per-model settings. No acceptance prediction, field-name matching,
// stripping or value clamping. The bank never enters capabilitySettings/Inputs.
export function switchModelConfiguration(sourceId: unknown, target: ModelInfo, raw: unknown): Record<string, unknown> {
  const current = record(raw) ? raw : {};
  const bank = record(current[bankKey]) ? { ...current[bankKey] } : {};
  const source = { ...current };
  delete source[bankKey];
  if (typeof sourceId === "string" && sourceId) bank[sourceId] = source;
  const saved = record(bank[target.id]) ? { ...(bank[target.id] as Record<string, unknown>) } : undefined;
  const contract = target.capabilities?.contract;
  const next =
    saved ??
    (contract && contract.execution !== "constraints"
      ? {
          capabilityVersion: 2,
          capabilityMode: contract.defaultMode ?? (contract.modes.length === 1 ? contract.modes[0].id : ""),
          capabilitySettings: {},
          capabilityInputs: {},
        }
      : {});
  if (next.capabilityVersion === 2) next.capabilityMode = effectiveCapabilityMode(contract, next.capabilityMode);
  return { ...(next.capabilityVersion === 2 ? seedRequiredSettings(contract, next) : next), [bankKey]: bank };
}
