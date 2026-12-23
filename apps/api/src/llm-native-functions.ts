// Exact separately documented native function mode. No ordinary-route migration.
import type { LlmRunSettings } from "./chat-models.js";
export const NATIVE_FUNCTION_ROUTES: Readonly<Record<string, { url: string; providerModel: string; source: string }>> =
  {
    "gemini-3-6-flash": {
      url: "https://api.kie.ai/gemini/v1/models/gemini-3-6-flash:streamGenerateContent",
      providerModel: "gemini-3-6-flash",
      source: "https://docs.kie.ai/market/gemini/gemini-3-6-flash",
    },
    "gemini-3-8-flash": {
      url: "https://api.kie.ai/gemini/v1/models/gemini-3-8-flash:streamGenerateContent",
      providerModel: "gemini-3-8-flash",
      source: "https://docs.kie.ai/market/gemini/gemini-3-8-flash",
    },
    "gemini-4-argon": {
      url: "https://api.kie.ai/gemini/v1/models/gemini-4-argon:streamGenerateContent",
      providerModel: "gemini-4-argon",
      source: "https://docs.kie.ai/market/gemini/gemini-4-argon",
    },
  };

export function nativeFunctionRoute(model: string, settings?: LlmRunSettings) {
  return Array.isArray(settings?.wire?.nativeFunctionDeclarations) && settings.wire.nativeFunctionDeclarations.length
    ? NATIVE_FUNCTION_ROUTES[model]
    : undefined;
}

export function nativeFunctionDescriptor(model: string, settings?: LlmRunSettings) {
  const route = nativeFunctionRoute(model, settings);
  return route
    ? {
        version: 1,
        transportId: "kie-gemini-native-functions-v1",
        shape: "gemini-native",
        providerModel: route.providerModel,
      }
    : undefined;
}

export function nativeSnapshotMatches(model: string, settings: LlmRunSettings | undefined, raw: unknown) {
  const expected = nativeFunctionDescriptor(model, settings);
  return expected
    ? !!raw &&
        typeof raw === "object" &&
        Object.keys(raw).length === 4 &&
        Object.entries(expected).every(([key, value]) => (raw as Record<string, unknown>)[key] === value)
    : raw === undefined;
}
