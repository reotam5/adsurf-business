// Pure persisted configuration edits. Eligibility/validation belongs to the
// shared capability evaluator, never to editor-specific model predicates.
export type CapabilityParameters = Record<string, unknown>;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export const hasExplicitCapabilityConfiguration = (parameters: unknown): boolean => object(parameters) && parameters.capabilityVersion === 2;

// Called only by an explicit user adoption action for a complete catalog v2
// contract. Keep all legacy fields for history/undo; v2 dispatch is replacement,
// not an overlay of these fields. No inference from old mode/settings.
export function adoptCapabilityConfiguration(parameters: unknown, mode: string): CapabilityParameters {
  return { ...(object(parameters) ? parameters : {}), capabilityVersion: 2, capabilityMode: mode, capabilitySettings: {}, capabilityInputs: {} };
}
export function changeCapabilityMode(parameters: unknown, mode: string): CapabilityParameters {
  if (!object(parameters) || parameters.capabilityVersion !== 2) throw new Error("Adopt this capability configuration before changing its mode");
  return { ...parameters, capabilityMode: mode };
}
export function changeCapabilitySetting(parameters: unknown, key: string, value: unknown): CapabilityParameters {
  if (!object(parameters) || parameters.capabilityVersion !== 2) throw new Error("Adopt this capability configuration before changing settings");
  const settings = parameters.capabilitySettings;
  if (!object(settings)) throw new Error("Saved capability settings are not an object; review them before editing");
  const next = { ...settings };
  if (value === undefined) delete next[key]; else next[key] = value;
  return { ...parameters, capabilitySettings: next };
}
export function changeCapabilityInput(parameters: unknown, role: string, value: readonly unknown[] | undefined): CapabilityParameters {
  if (!object(parameters) || parameters.capabilityVersion !== 2) throw new Error("Adopt this capability configuration before changing inputs");
  const inputs = parameters.capabilityInputs;
  // Do not normalize damaged saved state into {}, losing evidence or values.
  if (!object(inputs)) throw new Error("Saved capability inputs are not an object; review them before editing");
  const next = { ...inputs };
  if (value === undefined) delete next[role]; else next[role] = [...value];
  return { ...parameters, capabilityInputs: next };
}
// Array operations preserve item identity. An explicit removal is distinct from
// a missing role; clearing a role must delete its property (not write []).
export function moveCapabilityItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const next = [...items], destination = index + direction;
  if (!Number.isSafeInteger(index) || index < 0 || index >= next.length || destination < 0 || destination >= next.length) return next;
  [next[index], next[destination]] = [next[destination]!, next[index]!];
  return next;
}
