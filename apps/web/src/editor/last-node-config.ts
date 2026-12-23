import { modelCreatable } from "./model-discovery";
import type { ModelInfo, FlowNodeData } from "../api";
type Config = { modelId: string; parameters?: Record<string, unknown> };

const blockedKey = /prompt|text|image|audio|video|url|asset|reference|file|mask|input/i;

function cleanValue(value: unknown, spec: any): unknown {
  if (value === undefined || !spec) return undefined;
  const values = Array.isArray(spec) ? spec : (spec.values ?? spec.options);
  if (Array.isArray(values)) return values.some((v) => String(v) === String(value)) ? value : undefined;
  if (typeof value === "number")
    return Number.isFinite(value) &&
      (spec.auto === value ||
        ((spec.min === undefined || value >= spec.min) && (spec.max === undefined || value <= spec.max)))
      ? value
      : undefined;
  if (typeof value === "boolean")
    return spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean" ? value : undefined;
  if (typeof value === "string" && (spec.type === "string" || typeof spec.default === "string" || spec.maxChars))
    return value.slice(0, spec.maxChars ?? 2000);
  return undefined;
}

export function configParameters(model: ModelInfo, input: unknown): Record<string, unknown> | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: Record<string, unknown> = {},
    params = input as Record<string, unknown>;
  for (const [k, spec] of Object.entries(model.parameters ?? {})) {
    if (k === "advanced" && Array.isArray(spec)) {
      const adv: Record<string, unknown> = {};
      for (const s of spec as any[])
        if (s && typeof s.key === "string" && !blockedKey.test(s.key)) {
          const v = cleanValue((params.advanced as any)?.[s.key], s);
          if (v !== undefined) adv[s.key] = v;
        }
      if (Object.keys(adv).length) out.advanced = adv;
    } else if (!blockedKey.test(k)) {
      const v = cleanValue(params[k], spec);
      if (v !== undefined) out[k] = v;
    }
  }

  return Object.keys(out).length ? out : undefined;
}

const key = (user: string, kind: string) => `adsurf:last-node-config:v1:${user}:${kind}`;

export function rememberNodeConfig(
  user: string | null | undefined,
  data: Pick<FlowNodeData, "kind" | "modelId" | "parameters">,
  models: ModelInfo[],
): void {
  if (!user || !data.modelId) return;
  const model = models.find(
    (m) =>
      m.id === data.modelId && m.kind === data.kind && modelCreatable(m) && m.executable !== false && !m.disabledReason,
  );
  if (!model) return;
  try {
    localStorage.setItem(
      key(user, data.kind),
      JSON.stringify({ modelId: model.id, parameters: configParameters(model, data.parameters) }),
    );
  } catch {
    /* a private browser may disable storage */
  }
}

export function readNodeConfig(
  user: string | null | undefined,
  kind: string,
  models: ModelInfo[],
): { config?: Config; unavailable?: boolean } {
  if (!user) return {};
  try {
    const raw = localStorage.getItem(key(user, kind));
    if (!raw) return {};
    const value = JSON.parse(raw);
    if (typeof value?.modelId !== "string") return {};
    const model = models.find(
      (m) =>
        m.id === value.modelId && m.kind === kind && modelCreatable(m) && m.executable !== false && !m.disabledReason,
    );
    if (!model) {
      // A remembered result-only operation must not create another action node.
      if (models.some((m) => m.id === value.modelId && !modelCreatable(m))) return {};
      return { unavailable: true };
    }

    return { config: { modelId: model.id, parameters: configParameters(model, value.parameters) } };
  } catch {
    return {};
  }
}
