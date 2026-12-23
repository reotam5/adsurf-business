import { assertCapabilityEnvelope, type CapabilityEnvelopePolicy } from "../capability-envelope.js";
import { capabilityHttpRequest } from "../capability-transport-runtime.js";
import type { CapabilityHttpRoute } from "../capability-transport.js";
import { providerSecret } from "./provider.js";
// Provider-relative allowlist is code-owned, never accepted from graph JSON.
// A new reviewed endpoint is one transport row, not an operation branch.
export const KIE_CAPABILITY_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/jobs/createTask",
  "/api/v1/jobs/recordInfo",
  "/api/v1/omni/audio/create",
  "/api/v1/omni/character/create",
]);

export class CapabilityProviderRejected extends Error {}

export async function requestKieCapability(
  route: CapabilityHttpRoute,
  body: { model: string; input: Record<string, unknown> },
): Promise<unknown> {
  const request = capabilityHttpRequest(route, body, KIE_CAPABILITY_PATHS);
  const base = process.env.KIE_API_BASE ?? "https://api.kie.ai";
  const key = await providerSecret("kie-api-key", "KIE_API_KEY");
  const response = await fetch(`${base}${request.path}`, {
    method: request.method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    ...(request.body === undefined ? {} : { body: request.body }),
    signal: AbortSignal.timeout(request.method === "POST" ? 45000 : 20000),
    redirect: "error",
  });
  const raw: unknown = await response.json();
  assertCapabilityEnvelope(route, body, response.status, raw, KIE_CAPABILITY_ENVELOPE_POLICIES);
  return raw;
}

// Exact endpoint-specific examples, never graph-controlled exceptions.
const nonempty = { type: "string", minLength: 1 };
const urls = { type: "array", minItems: 1, items: nonempty };

export const KIE_CAPABILITY_ENVELOPE_POLICIES: readonly CapabilityEnvelopePolicy[] = [
  {
    method: "POST",
    path: "/api/v1/jobs/createTask",
    body: "model-input",
    model: "veo/get-4k-video",
    httpStatuses: [200, 422],
    envelopeCodes: [422],
    when: {
      type: "object",
      required: ["raw"],
      properties: {
        raw: {
          type: "object",
          required: ["data"],
          properties: {
            data: {
              type: "object",
              required: ["taskId", "resultUrls", "imageUrls"],
              properties: { taskId: nonempty },
              oneOf: [
                { properties: { resultUrls: { type: "null" }, imageUrls: { type: "null" } } },
                {
                  properties: {
                    resultUrls: urls,
                    imageUrls: { anyOf: [{ type: "null" }, { type: "array", items: nonempty }] },
                  },
                },
              ],
            },
          },
        },
      },
    },
  },
];
