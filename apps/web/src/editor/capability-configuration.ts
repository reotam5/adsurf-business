// Pure persisted configuration edits. Eligibility/validation belongs to the
// shared capability evaluator, never to editor-specific model predicates.
export type CapabilityParameters = Record<string, unknown>;

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
import type { CapabilityContract } from "../lib/capability-contract";
import { capabilityConditionState, effectiveCapabilityMode } from "../lib/capability-contract";
// Pre-selects the declared default, else the first (lowest-cost) enum option, of a
// required setting that has no stored value. Only fills gaps for the given mode;
// settings without an enum (e.g. a voice) stay empty and fail validation clearly.
export function seedRequiredSettings(
  contract: CapabilityContract | undefined,
  parameters: CapabilityParameters,
): CapabilityParameters {
  if (!contract || contract.execution === "constraints" || !object(parameters.capabilitySettings)) return parameters;
  const mode = typeof parameters.capabilityMode === "string" ? parameters.capabilityMode : "";
  const settings = { ...(parameters.capabilitySettings as Record<string, unknown>) };
  let changed = false;
  for (const setting of contract.settings) {
    if (!setting.required || Object.hasOwn(settings, setting.key)) continue;
    const schema = setting.schema as { enum?: unknown[]; default?: unknown } | undefined;
    const first =
      schema?.default !== undefined
        ? schema.default
        : Array.isArray(schema?.enum) && schema.enum.length
          ? schema.enum[0]
          : undefined;
    if (first === undefined) continue;
    const modes = (setting.when as { properties?: { mode?: { enum?: unknown[] } } } | undefined)?.properties?.mode
      ?.enum;
    if (modes && !modes.includes(mode)) continue;
    settings[setting.key] = first;
    changed = true;
  }

  return changed ? { ...parameters, capabilitySettings: settings } : parameters;
}

// Decides the mode for a node after a media input is connected. `roles` is every media role the node
// has connected, the new one included, so a switch never breaks an existing connection. Role
// applicability uses the evaluator's own condition check (mode AND settings such as output format),
// the same one the server uses to reject unused inputs.
//  - undefined: the current mode already accepts every connected role, or several modes would (the
//    user chooses; the server message guides).
//  - switch: exactly one mode accepts every connected role (settings are seeded for that mode).
//  - conflict: no mode accepts all of them at once; nothing changes and the user is told which inputs.
export type ConnectedRoleMode =
  | { kind: "switch"; parameters: CapabilityParameters; mode: string; label: string }
  | { kind: "conflict"; inputs: string[] };

export function modeForConnectedRoles(
  contract: CapabilityContract | undefined,
  parameters: unknown,
  roles: readonly string[],
): ConnectedRoleMode | undefined {
  if (
    !contract ||
    contract.execution === "constraints" ||
    !object(parameters) ||
    parameters.capabilityVersion !== 2 ||
    !object(parameters.capabilitySettings)
  )
    return undefined;
  const defs = [...new Set(roles)]
    .map((r) => contract.roles.find((d) => d.role === r))
    .filter((d): d is NonNullable<typeof d> => !!d && d.kind !== "structured" && d.kind !== "text");
  if (!defs.length) return undefined;
  const current = typeof parameters.capabilityMode === "string" ? parameters.capabilityMode : "";
  const forMode = (mode: string) => seedRequiredSettings(contract, { ...parameters, capabilityMode: mode });
  const rejected = (mode: string) => {
    const p = forMode(mode);
    const ctx = { mode, settings: p.capabilitySettings as Record<string, unknown>, roles: {} };
    return defs.filter((d) => capabilityConditionState(d.when, ctx, "dispatch") === "no-match");
  };
  const effective = effectiveCapabilityMode(contract, current) || contract.defaultMode || "";
  if (!rejected(effective).length) return undefined;
  const candidates = contract.modes.filter((m) => !rejected(m.id).length);
  if (candidates.length === 1)
    return {
      kind: "switch",
      parameters: forMode(candidates[0].id),
      mode: candidates[0].id,
      label: candidates[0].label,
    };
  if (candidates.length === 0) return { kind: "conflict", inputs: defs.map((d) => d.label) };
  return undefined;
}

export const hasExplicitCapabilityConfiguration = (parameters: unknown): boolean =>
  object(parameters) && parameters.capabilityVersion === 2;

// Called only by an explicit user adoption action for a complete catalog v2
// contract. Keep all legacy fields for history/undo; v2 dispatch is replacement,
// not an overlay of these fields. No inference from old mode/settings.
export function adoptCapabilityConfiguration(
  parameters: unknown,
  mode: string,
  contract?: CapabilityContract,
): CapabilityParameters {
  return seedRequiredSettings(contract, {
    ...(object(parameters) ? parameters : {}),
    capabilityVersion: 2,
    capabilityMode: mode,
    capabilitySettings: {},
    capabilityInputs: {},
  });
}

export function changeCapabilityMode(
  parameters: unknown,
  mode: string,
  contract?: CapabilityContract,
): CapabilityParameters {
  if (!object(parameters) || parameters.capabilityVersion !== 2)
    throw new Error("Adopt this capability configuration before changing its mode");
  return seedRequiredSettings(contract, { ...parameters, capabilityMode: mode });
}

export function changeCapabilitySetting(parameters: unknown, key: string, value: unknown): CapabilityParameters {
  if (!object(parameters) || parameters.capabilityVersion !== 2)
    throw new Error("Adopt this capability configuration before changing settings");
  const settings = parameters.capabilitySettings;
  if (!object(settings)) throw new Error("Saved capability settings are not an object; review them before editing");
  const next = { ...settings };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return { ...parameters, capabilitySettings: next };
}

export function changeCapabilityInput(
  parameters: unknown,
  role: string,
  value: readonly unknown[] | undefined,
): CapabilityParameters {
  if (!object(parameters) || parameters.capabilityVersion !== 2)
    throw new Error("Adopt this capability configuration before changing inputs");
  const inputs = parameters.capabilityInputs;
  // Do not normalize damaged saved state into {}, losing evidence or values.
  if (!object(inputs)) throw new Error("Saved capability inputs are not an object; review them before editing");
  const next = { ...inputs };
  if (value === undefined) delete next[role];
  else next[role] = [...value];
  return { ...parameters, capabilityInputs: next };
}

// Array operations preserve item identity. An explicit removal is distinct from
// a missing role; clearing a role must delete its property (not write []).
export function moveCapabilityItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const next = [...items],
    destination = index + direction;
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= next.length ||
    destination < 0 ||
    destination >= next.length
  )
    return next;
  [next[index], next[destination]] = [next[destination]!, next[index]!];
  return next;
}
