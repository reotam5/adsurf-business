import { matchesCapabilityCondition } from "./capability-evaluator.js";
import type { ContractSchema } from "./capability-contract.js";
import type { CapabilityHttpRoute } from "./capability-transport.js";
// Policies are supplied ONLY by the provider's code-owned registry. An endpoint
// declaration or saved dispatch descriptor cannot opt itself into an exception.
export type CapabilityEnvelopePolicy = {
  method: "GET" | "POST";
  path: string;
  model: string;
  body?: "input" | "model-input";
  httpStatuses: readonly number[];
  envelopeCodes: readonly number[];
  when: ContractSchema;
};

export class CapabilityEnvelopeError extends Error {
  constructor(
    message: string,
    readonly raw: unknown,
    readonly httpStatus: number,
    readonly disposition: "refused" | "unconfirmed",
  ) {
    super(message);
  }
}

export function assertCapabilityEnvelope(
  route: CapabilityHttpRoute,
  body: { model: string; input: Record<string, unknown> },
  httpStatus: number,
  raw: unknown,
  policies: readonly CapabilityEnvelopePolicy[] = [],
): void {
  const code = raw && typeof raw === "object" ? (raw as Record<string, unknown>).code : undefined;
  const numeric =
    typeof code === "number" ? code : typeof code === "string" && /^\d{3}$/.test(code) ? Number(code) : undefined;
  const refuse = (disposition: "refused" | "unconfirmed", message: string): never => {
    throw new CapabilityEnvelopeError(message, raw, httpStatus, disposition);
  };
  if (
    !Number.isInteger(httpStatus) ||
    httpStatus < 100 ||
    httpStatus > 599 ||
    httpStatus >= 500 ||
    (numeric !== undefined && numeric >= 500)
  )
    refuse("unconfirmed", "Provider acceptance/state could not be confirmed");
  if (code !== undefined && (numeric === undefined || !Number.isInteger(numeric) || numeric < 100 || numeric > 599))
    refuse("unconfirmed", "Malformed provider envelope code");
  if (httpStatus >= 200 && httpStatus < 300 && (numeric === undefined || numeric === 200)) return;
  const matched = policies.filter(
    (p) =>
      p.method === route.method &&
      p.path === route.path &&
      p.body === route.body &&
      p.model === body.model &&
      p.httpStatuses.includes(httpStatus) &&
      numeric !== undefined &&
      p.envelopeCodes.includes(numeric) &&
      matchesCapabilityCondition(p.when, { raw, httpStatus, model: body.model }),
  );
  if (matched.length === 1) return;
  if (matched.length > 1) refuse("unconfirmed", "Ambiguous provider envelope qualification");
  // Keep the provider's own code and message (short, same cap the legacy Kie path uses)
  // so a refused task start says why (credits, input rejected, rate limit) instead of a generic line.
  const providerMsg =
    raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).msg === "string"
      ? ((raw as Record<string, unknown>).msg as string).replace(/\s+/g, " ").trim().slice(0, 200)
      : "";
  refuse(
    [400, 401, 402, 403, 404, 422, 429].includes(numeric ?? httpStatus) ? "refused" : "unconfirmed",
    `Provider response is not qualified for acceptance (provider code ${numeric ?? httpStatus}${providerMsg ? `: ${providerMsg}` : ""})`,
  );
}
