import type { ContractSchema, ContractOutput, CapabilityResult } from "./capability-contract.js";

export type CapabilityHttpRoute = {
  // Static provider-relative route. Never from saved node parameters.
  path: string;
  method: "GET" | "POST";
  // GET serializes primitive input as query fields; POST uses this envelope.
  body?: "input" | "model-input";
};

export type CapabilityResponseMapping = {
  // Select the documented payload from the entire HTTP JSON envelope. Omit
  // for an already unwrapped provider payload. Exactly one value is required.
  root?: string;
  // Decode only these explicit JSON string fields, once, relative to payload.
  // The original HTTP JSON is retained untouched under raw.
  decodeJsonPaths?: readonly string[];
  taskIdPath?: string;
  // Conditions use the canonical {payload,raw} root, as do all output paths.
  states: readonly { state: "success" | "fail" | "waiting"; when: ContractSchema }[];
  creditsPath?: string;
};

export type CapabilityTransport = {
  id: string;
  create: { route: CapabilityHttpRoute; response: CapabilityResponseMapping };
  poll?: { route: CapabilityHttpRoute; taskIdField: string; response: CapabilityResponseMapping };
};

export type CapabilityResponseRoot = { payload: unknown; raw: unknown };

export type CapabilityTransportReceipt = {
  taskId: string | null;
  state: "success" | "fail" | "waiting" | "unknown";
  raw: unknown;
  credits: number | null;
  results: CapabilityResult[];
};

export type CapabilityTransportDefinition = { transport: CapabilityTransport; outputs?: readonly ContractOutput[] };
