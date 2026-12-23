// Serializable capability declarations shared by catalog, editor and dispatch.
// JSON Schema draft-07 handles nested values and conditional shape validation.
// These declarations contain data only: no provider IDs in the evaluator.
export type ContractSchema = boolean | Readonly<Record<string, unknown>>;

export type CapabilityMediaKind = "image" | "video" | "audio" | "text" | "document" | "midi";

export type CapabilityValueKind = CapabilityMediaKind | "structured";
import type { CapabilityTransport } from "./capability-transport.js";

export type CapabilityLineage = {
  provider: string;
  model: string; // catalog model ID
  providerModel?: string; // exact trusted request model, never caller-supplied
  taskId: string;
  status: "succeeded";
  outputName?: string;
  outputIndex?: number;
  createdAt?: string;
  ageSeconds?: number;
  request?: Record<string, unknown>;
};

// Populated ONLY from authorized stored asset rows/probes and completed runs,
// never from the caller's parameters. URLs are signed immediately before dispatch.
export type CapabilityAsset = {
  assetId: string;
  kind: CapabilityMediaKind;
  url?: string;
  contentType: string;
  format?: string;
  sizeBytes: number;
  metadata?: Record<string, unknown>;
  lineage?: CapabilityLineage;
};

export type CapabilityContext = {
  mode: string;
  settings: Record<string, unknown>;
  roles: Record<string, readonly unknown[]>;
  // Graph-bound roles must never be treated as retained inactive inline state.
  connectedRoles?: readonly string[];
  prompt?: string;
  // forEach rule evaluation only, never persisted caller context.
  item?: unknown;
};

export type ContractQualification = {
  feature: string;
  state: "verified" | "unresolved" | "excluded";
  sources: readonly string[];
  note: string;
  // A scoped unresolved/excluded feature blocks only matching usage. Without
  // when this is an evidence note, not a blanket model exclusion.
  when?: ContractSchema;
};

// Dot paths address context/response fields. '*' expands arrays/objects. Keys
// containing dots and prototype keys are forbidden. A missing path yields [].
export type ContractSelector = string;

export type ContractMetric =
  | number
  | { path: ContractSelector }
  | { dimension: { path: ContractSelector; axis: "width" | "height" } }
  | { multiply: readonly ContractMetric[] };

export type ContractPredicate =
  | { all: readonly ContractPredicate[] }
  | { any: readonly ContractPredicate[] }
  | { compare: "lte" | "gt" | "eq"; left: ContractMetric; right: ContractMetric }
  | { moduloZero: { value: ContractMetric; divisor: ContractMetric } };

export type ContractRule = {
  id: string;
  message: string;
  when?: ContractSchema;
} & (
  | { kind: "assert"; schema: ContractSchema }
  | { kind: "expression"; expression: ContractPredicate }
  | {
      kind: "count" | "sum";
      exclusiveMin?: boolean;
      exclusiveMax?: boolean;
      paths: readonly ContractSelector[];
      filters?: Readonly<Record<string, ContractSchema>>;
      weights?: Readonly<Record<string, number>>;
      min?: number;
      max?: number;
      minPath?: ContractSelector;
      maxPath?: ContractSelector;
      equalsPath?: ContractSelector;
    }
  | {
      kind: "range";
      exclusiveMin?: boolean;
      exclusiveMax?: boolean;
      path: ContractSelector;
      min?: number;
      max?: number;
      minPath?: ContractSelector;
      maxPath?: ContractSelector;
    }
  | { kind: "forEach"; path: ContractSelector; rules: readonly ContractRule[] }
  | {
      kind: "difference";
      leftPath: ContractSelector;
      rightPath: ContractSelector;
      min?: number;
      max?: number;
      minPath?: ContractSelector;
      maxPath?: ContractSelector;
      exclusiveMin?: boolean;
      exclusiveMax?: boolean;
    }
  | { kind: "same"; paths: readonly ContractSelector[] }
  | { kind: "unique"; paths: readonly ContractSelector[]; caseInsensitive?: boolean }
  | { kind: "ordered"; path: ContractSelector; strict?: boolean; minSeparation?: number }
);

export type ContractInputRole = {
  // Server-owned result mapping integrity, never provider input policy.
  sourceIdentity?: {
    provider: string;
    providerModels: readonly string[];
    outputName?: string;
    outputIndex?: number;
    outputIndices?: readonly number[];
  };
  documentedInputLimit?: {
    condition?: string;
    conditional?: boolean;
    maxCount?: number;
    totalDurationSeconds?: number;
    sources: readonly string[];
  };
  role: string;
  label: string;
  kind: CapabilityValueKind;
  // Schema validates the entire array, not just each item. Shape and cardinality
  // are therefore identical for inline structures and connected typed values.
  schema: ContractSchema;
  required?: boolean;
  when?: ContractSchema;
  // Canonical MIME values, matched to contentType (format is extension only).
  acceptedFormats?: readonly string[];
  conversionPolicy?: "reject" | "automatic-safe" | "explicit";
  presentation?: {
    kind: "media" | "structured" | "registered" | "webpage";
    // Paths are relative to a role item, e.g. images.* or image; empty string
    // means the whole item. Schema anyOf/oneOf titles label branch choices.
    // These drive
    // generic asset/result pickers, not a model-specific component branch.
    references?: readonly {
      path: string;
      kind: "asset" | "result";
      accepts?: readonly CapabilityMediaKind[];
      resultName?: string;
    }[];
  };
};

export type ContractSetting = {
  key: string;
  label: string;
  schema: ContractSchema;
  when?: ContractSchema;
  required?: boolean;
  default?: unknown;
  inactivePolicy?: "retain" | "reject";
  // Values are stored under settings[key], never provider wire field names.
  control?: "select" | "number" | "boolean" | "text" | "structured";
  priority?: "primary" | "advanced";
};

export type ContractRequestBinding = {
  // Request destination is a dot path, not arbitrary executable code.
  to: string;
  when?: ContractSchema;
  required?: boolean;
} & (
  | { value: unknown }
  | {
      from: ContractSelector;
      shape: "one" | "many" | "join";
      separator?: string;
      encode?: "string" | "number";
      map?: readonly ContractRequestBinding[];
    }
);

export type ContractOutput = {
  socketWhen?: ContractSchema;
  name: string;
  kind: CapabilityValueKind;
  path: ContractSelector;
  primary?: boolean;
  required?: boolean;
  transport?: "url" | "value";
  publicProjection?: "scalar" | "private" | { fields: Readonly<Record<string, string>>; items?: boolean };
  // media paths select URL strings; structured paths select arbitrary values
  // validated by schema. No outputs are inferred from the node's media type.
  schema?: ContractSchema;
  when?: ContractSchema;
};

export type CapabilityContract = {
  resultActions?: readonly {
    id: string;
    label: string;
    operationModel: string;
    sourceRole: string;
    sourceOutput: string;
    sourceKind: CapabilityMediaKind;
    when?: ContractSchema;
    maxAgeSeconds?: number;
    settings: Readonly<Record<string, unknown>>;
    copySettings?: Readonly<Record<string, string>>;
  }[];
  version: 2;
  execution?: "replace" | "constraints";
  modes: readonly { id: string; when?: ContractSchema; label: string }[];
  defaultMode?: string;
  roles: readonly ContractInputRole[];
  settings: readonly ContractSetting[];
  // Optional whole-context JSON Schema for conditional/exclusive nested shapes.
  schema?: ContractSchema;
  rules?: readonly ContractRule[];
  request?: { model: string; bindings: readonly ContractRequestBinding[] };
  // Endpoint-specific model selection is declarative, not a model-ID branch.
  requestsByMode?: Readonly<Record<string, { model: string; bindings: readonly ContractRequestBinding[] }>>;
  outputs?: readonly ContractOutput[];
  qualifications?: readonly ContractQualification[];
  transport?: CapabilityTransport;
};

export type CapabilityIssue = {
  code: string;
  path: string;
  keyword?: string;
  missingProperty?: string;
  paths?: readonly string[];
  message: string;
  severity?: "error" | "unverified";
};

export type CapabilityResult = {
  name: string;
  index: number;
  kind: CapabilityValueKind;
  primary: boolean;
  url?: string;
  value?: unknown;
  publicValue?: unknown;
};
