import { StudioError } from "./types.js";
import { nativeFunctionRoute, nativeSnapshotMatches } from "../llm-native-functions.js";
import { chatModel, llmUsesTools, llmOrdinaryControls } from "../chat-models.js";
import type { CapabilityResult } from "./capability-contract.js";

// Private durable provider receipt, stored in studio_node_runs.output JSONB.
// It is not an AssetRow and must never be spread into a client response.
export const CAPABILITY_RECEIPT_KEY = "capabilityResultsV2";

export type CapabilityReceipt = {
  version: 2;
  producer: {
    runId: string;
    provider: string;
    model: string;
    providerModel: string;
    taskId: string | null;
    imageSlotCount?: 1 | 2;
  };
  raw: unknown;
  results: CapabilityResult[];
};

export type SelectedCapabilityResultReference = { runId: string; name: string; index: number };

export type CapabilityResultRun = {
  id: string;
  workflowId: string;
  userId: string;
  modelId: string | null;
  kieTaskId: string | null;
  requestSnapshot: unknown;
  status: string;
  outputInvalidated: boolean;
  output: unknown;
};

export class CapabilityResultAdmissionError extends Error {
  constructor(public code: "invalid_reference" | "unavailable" | "producer_mismatch" | "selected_value_unavailable") {
    super("Selected result admission denied: " + code);
  }
}

export function mapCapabilityResultInputError(error: unknown): never {
  if (error instanceof CapabilityResultAdmissionError) {
    console.warn("CAPABILITY_RESULT_ADMISSION_DENIED", error.code);
    throw new StudioError(
      400,
      "bad_reference",
      "接続元の結果を確認できません。出力ソケットを選び直すか、保存された結果を確認してください。",
    );
  }

  throw error;
}

const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

const NAME = /^[A-Za-z0-9_-]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const kinds = new Set(["image", "video", "audio", "text", "document", "midi", "structured"]);

// A bound is admission, never silent truncation. Paid results that exceed it
// remain unpublishable and must be handled as retained/recovery-needed by the
// caller, not retried as a new provider task. JSON bytes are preserved exactly
// in meaning; no key stripping, coercion, prototype setters or lossy stringify.
function boundedJson(value: unknown): unknown {
  let nodes = 0,
    bytes = 0;
  const seen = new Set<object>();
  function copy(v: unknown, depth: number): unknown {
    if (++nodes > 50000 || depth > 32) throw new Error("Provider result exceeds structural bounds");
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new Error("Provider result contains a nonfinite number");
      return v;
    }

    if (typeof v === "string") {
      bytes += new TextEncoder().encode(v).length;
      if (bytes > 2 * 1024 * 1024) throw new Error("Provider result exceeds byte bounds");
      return v;
    }

    if (typeof v !== "object" || !v || (!Array.isArray(v) && !plain(v))) throw new Error("Provider result is not JSON");
    if (seen.has(v)) throw new Error("Provider result contains a cycle");
    seen.add(v);
    let result: unknown;
    if (Array.isArray(v)) result = v.map((item) => copy(item, depth + 1));
    else {
      const out: Record<string, unknown> = Object.create(null);
      for (const [key, item] of Object.entries(v)) {
        bytes += new TextEncoder().encode(key).length;
        if (bytes > 2 * 1024 * 1024) throw new Error("Provider result exceeds byte bounds");
        Object.defineProperty(out, key, {
          value: copy(item, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }

      result = out;
    }

    seen.delete(v);
    return result;
  }

  const out = copy(value, 0);
  if (new TextEncoder().encode(JSON.stringify(out)).length > 2 * 1024 * 1024)
    throw new Error("Provider result exceeds serialized byte bounds");
  return out;
}

function checkedResults(raw: unknown): CapabilityResult[] {
  if (!Array.isArray(raw) || raw.length > 1000) throw new Error("Invalid typed result collection");
  const keys = new Set<string>();
  return raw.map((item) => {
    if (
      !plain(item) ||
      typeof item.name !== "string" ||
      !NAME.test(item.name) ||
      typeof item.index !== "number" ||
      !Number.isSafeInteger(item.index) ||
      item.index < 0 ||
      item.index > 1000 ||
      typeof item.kind !== "string" ||
      !kinds.has(item.kind) ||
      typeof item.primary !== "boolean"
    )
      throw new Error("Invalid typed result identity");
    const key = `${item.name}:${item.index}`;
    if (keys.has(key)) throw new Error("Duplicate typed result identity");
    keys.add(key);
    const hasValue = Object.hasOwn(item, "value"),
      hasUrl = Object.hasOwn(item, "url");
    if (
      hasValue === hasUrl ||
      (hasUrl && (typeof item.url !== "string" || !item.url)) ||
      (item.kind === "structured" && !hasValue)
    )
      throw new Error("Invalid typed result transport");
    if (Object.keys(item).some((k) => !["name", "index", "kind", "primary", "value", "url", "publicValue"].includes(k)))
      throw new Error("Unknown typed result field");
    if (Object.hasOwn(item, "publicValue") && !hasValue)
      throw new Error("Only value results can carry a public projection");
    return {
      name: item.name,
      index: item.index,
      kind: item.kind as CapabilityResult["kind"],
      primary: item.primary,
      ...(hasValue ? { value: boundedJson(item.value) } : { url: item.url as string }),
      ...(Object.hasOwn(item, "publicValue") ? { publicValue: boundedJson(item.publicValue) } : {}),
    };
  });
}

export function makeCapabilityReceipt(
  producer: CapabilityReceipt["producer"],
  raw: unknown,
  results: readonly CapabilityResult[],
): CapabilityReceipt {
  if (
    typeof producer.runId !== "string" ||
    !UUID.test(producer.runId) ||
    typeof producer.provider !== "string" ||
    !producer.provider ||
    producer.provider.length > 100 ||
    typeof producer.model !== "string" ||
    !producer.model ||
    producer.model.length > 200 ||
    typeof producer.providerModel !== "string" ||
    !producer.providerModel ||
    producer.providerModel.length > 200 ||
    (producer.taskId !== null &&
      (typeof producer.taskId !== "string" || !producer.taskId || producer.taskId.length > 1000))
  )
    throw new Error("Invalid result producer");
  if (producer.imageSlotCount !== undefined && producer.imageSlotCount !== 1 && producer.imageSlotCount !== 2)
    throw new Error("Invalid registered character image slot count");
  const receipt: CapabilityReceipt = {
    version: 2,
    producer: { ...producer },
    raw: boundedJson(raw),
    results: checkedResults(results),
  };
  boundedJson(receipt); // bound the entire stored envelope, not each piece alone
  return receipt;
}

export function readCapabilityReceipt(output: unknown): CapabilityReceipt | null {
  if (!plain(output) || !Object.hasOwn(output, CAPABILITY_RECEIPT_KEY)) return null;
  const raw = output[CAPABILITY_RECEIPT_KEY];
  if (!plain(raw) || raw.version !== 2 || !plain(raw.producer)) throw new Error("Invalid durable capability receipt");
  if (
    Object.keys(raw).some((k) => !["producer", "raw", "results", "version"].includes(k)) ||
    Object.keys(raw.producer).some(
      (k) => !["model", "provider", "providerModel", "runId", "taskId", "imageSlotCount"].includes(k),
    )
  )
    throw new Error("Unknown durable capability receipt field");
  return makeCapabilityReceipt(raw.producer as CapabilityReceipt["producer"], raw.raw, checkedResults(raw.results));
}

// Routes and history use this projection. Raw provider records, job IDs and
// ephemeral provider URLs stay server-side. Media gets separate authorized
// AssetRow DTOs after storage, never direct remote URLs from this envelope.
export function publicCapabilityOutput(output: unknown): Record<string, unknown> {
  if (!plain(output)) return {};
  const out = { ...output };
  delete out[CAPABILITY_RECEIPT_KEY];
  delete out.capabilityRawV2;
  delete out.kieCreditRateSource;
  delete out.kieCreditsProvenance;
  delete out.capabilityReceiptConflictV2;
  delete out.capabilityVersion;
  delete out.functionCalls; // retained call IDs/transports stay in the private receipt
  delete out.typedResults; // never trust a legacy/caller-shaped public cache
  if (Object.hasOwn(output, CAPABILITY_RECEIPT_KEY)) {
    const receipt = readCapabilityReceipt(output);
    if (receipt)
      out.typedResults = receipt.results
        .filter((r) => Object.hasOwn(r, "publicValue"))
        .map((r) => ({ name: r.name, index: r.index, kind: r.kind, primary: r.primary, value: r.publicValue }));
  }

  return out;
}

async function selectCapabilityResult(
  ref: SelectedCapabilityResultReference,
  scope: { workflowId: string; userId: string },
  loaders: {
    // The admission caller supplies its locked transaction loader. No latest-run
    // query or cross-workflow fallback is allowed. Recheck under dispatch locks.
    run: (id: string) => Promise<CapabilityResultRun | null>;
    current: (run: CapabilityResultRun) => boolean | Promise<boolean>;
  },
): Promise<{
  selected: CapabilityResult;
  identity: { runId: string; name: string; index: number };
  producer: CapabilityReceipt["producer"];
}> {
  if (
    !UUID.test(ref.runId) ||
    !NAME.test(ref.name) ||
    !Number.isSafeInteger(ref.index) ||
    ref.index < 0 ||
    ref.index > 1000
  )
    throw new CapabilityResultAdmissionError("invalid_reference");
  const run = await loaders.run(ref.runId);
  if (
    !run ||
    run.id !== ref.runId ||
    run.workflowId !== scope.workflowId ||
    run.userId !== scope.userId ||
    run.status !== "succeeded" ||
    run.outputInvalidated ||
    !(await loaders.current(run))
  )
    throw new CapabilityResultAdmissionError("unavailable");
  const receipt = readCapabilityReceipt(run.output);
  const snapshot = run.requestSnapshot;
  const chat =
    plain(snapshot) &&
    snapshot.mode === "kie-chat" &&
    snapshot.modelId === run.modelId &&
    typeof snapshot.modelId === "string"
      ? chatModel(snapshot.modelId)
      : undefined;
  const native =
    chat && plain(snapshot) && plain(snapshot.settings) ? nativeFunctionRoute(chat.id, snapshot.settings) : undefined;
  const nativeResult =
    !!native &&
    plain(snapshot) &&
    nativeSnapshotMatches(chat!.id, snapshot.settings as any, snapshot.nativeFunctionTransport) &&
    run.kieTaskId === null;
  const chatResult =
    nativeResult ||
    (!!chat &&
      ["openai-responses", "claude-messages"].includes(chat.shape) &&
      llmOrdinaryControls(chat.id).some((c) => c.key === "customTools") &&
      llmUsesTools(plain(snapshot) && plain(snapshot.settings) ? snapshot.settings : undefined) &&
      run.kieTaskId === null);
  const trustedProviderModel = chatResult
    ? nativeResult
      ? native!.providerModel
      : chat!.providerId
    : plain(snapshot) && typeof snapshot.model === "string" && snapshot.model
      ? snapshot.model
      : null;
  const trustedProvider = chatResult || (plain(snapshot) && snapshot.mode === "kie-task") ? "kie" : null;
  const capability = plain(snapshot) && plain(snapshot.capability) ? snapshot.capability : null;
  if (
    capability &&
    (capability.version !== 2 ||
      capability.catalogModel !== run.modelId ||
      !plain(snapshot) ||
      snapshot.provider !== receipt?.producer.provider ||
      typeof capability.transportId !== "string" ||
      !capability.transportId ||
      !plain(capability.transport) ||
      capability.transport.id !== capability.transportId)
  )
    throw new CapabilityResultAdmissionError("producer_mismatch");
  if (
    !receipt ||
    !trustedProviderModel ||
    trustedProvider !== receipt.producer.provider ||
    receipt.producer.runId !== run.id ||
    receipt.producer.model !== run.modelId ||
    receipt.producer.providerModel !== trustedProviderModel ||
    receipt.producer.taskId !== run.kieTaskId
  )
    throw new CapabilityResultAdmissionError("producer_mismatch");
  if (receipt.producer.providerModel === "gemini-omni-character") {
    const input = plain(snapshot) && plain(snapshot.input) ? snapshot.input : null;
    const count = input && Array.isArray(input.image_urls) ? input.image_urls.length : null;
    if ((count !== 1 && count !== 2) || receipt.producer.imageSlotCount !== count)
      throw new Error("Registered character image count does not match dispatch evidence");
  }

  if (
    chatResult &&
    (receipt.results.length !== 1 ||
      receipt.results[0].name !== "function_calls" ||
      receipt.results[0].kind !== "structured" ||
      receipt.results[0].index !== 0)
  )
    throw new Error("Invalid retained LLM function result identity");
  const selected = receipt.results.find((r) => r.name === ref.name && r.index === ref.index);
  if (!selected || !Object.hasOwn(selected, "value"))
    throw new CapabilityResultAdmissionError("selected_value_unavailable");
  return {
    selected,
    identity: { runId: run.id, name: selected.name, index: selected.index },
    producer: receipt.producer,
  };
}

type ResultLoaders = Parameters<typeof selectCapabilityResult>[2];

export async function resolveSelectedCapabilityResult(
  ref: SelectedCapabilityResultReference,
  scope: { workflowId: string; userId: string },
  loaders: ResultLoaders,
): Promise<{
  value: unknown;
  identity: { runId: string; name: string; index: number };
  producer: CapabilityReceipt["producer"];
}> {
  const { selected, identity, producer } = await selectCapabilityResult(ref, scope, loaders);
  return { value: boundedJson(selected.value), identity, producer };
}

// PUBLIC preview of the same authorized, current selection (identical checks, one code path). It carries the
// producer's already-public projection (publicValue), never the private selected value, and only the lineage
// fields registered-result schemas check: provider, model (catalog id), providerModel, status, plus request.imageSlotCount ONLY when the
// receipt's validated producer.imageSlotCount exists (execution builds the same field). No task ID, other request data, receipt or raw.
export type PublicCapabilityResultPreview = {
  value: unknown;
  result: { runId: string; name: string; index: number };
  lineage: {
    provider: string;
    model: string;
    providerModel: string;
    status: "succeeded";
    request?: { imageSlotCount: 1 | 2 };
  };
};

export async function resolveSelectedCapabilityPreview(
  ref: SelectedCapabilityResultReference,
  scope: { workflowId: string; userId: string },
  loaders: ResultLoaders,
): Promise<PublicCapabilityResultPreview> {
  const { selected, identity, producer } = await selectCapabilityResult(ref, scope, loaders);
  if (!Object.hasOwn(selected, "publicValue")) throw new Error("Selected result has no public projection");
  return {
    value: boundedJson(selected.publicValue),
    result: identity,
    lineage: {
      provider: "generation",
      model: producer.model,
      providerModel: producer.providerModel,
      status: "succeeded",
      ...(producer.imageSlotCount ? { request: { imageSlotCount: producer.imageSlotCount } } : {}),
    },
  };
}

// Media are stored in this same deterministic declaration/name/index order.
// This public projection reveals no provider URL, task ID or raw receipt.
export function capabilityMediaResultIdentity(
  output: unknown,
  assetIndex: number,
): { outputName: string; outputIndex: number } | {} {
  const receipt = readCapabilityReceipt(output);
  const result = receipt?.results.filter((r) => Object.hasOwn(r, "url"))[assetIndex];
  return result ? { outputName: result.name, outputIndex: result.index } : {};
}
