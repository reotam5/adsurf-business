import { qualifyBillingCatalog } from "./billing-response";
import { getCheckoutAttribution, trackCheckoutStart } from "./analytics";
import type { CapabilityContract, CapabilityAsset } from "./lib/capability-contract";
// Typed client for the canonical /api/studio contract (docs/node-studio/coordination.md).
// Never fabricate data: every render path reflects real backend state or an honest error.

export type ApiError = { error: { code: string; message: string } };

export class StudioError extends Error {
  code: string;

  status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Mirrors server UPLOAD_KIND_MAX_BYTES (node-studio/routes.ts); server still validates.
export const STUDIO_UPLOAD_KIND_MAX_BYTES: Record<string, number> = {
  image: 30_000_000,
  audio: 15_000_000,
  video: 200_000_000,
}; // kind buckets for media; documents come from the catalog policy

// Upload policy comes from the server catalog (uploadPolicy, projected from the format table); nothing here is a second copy.
// Until the catalog arrives only the media kinds work; documents wait for the policy.
export type StudioUploadPolicy = {
  types: { mime: string; ext: string; kind: string; maxBytes: number; extraExts?: string[] }[];
  kindMaxBytes: Record<string, number>;
};

let uploadPolicy: StudioUploadPolicy | null = null;

export const setStudioUploadPolicy = (p: StudioUploadPolicy | null | undefined): void => {
  uploadPolicy = p ?? null;
};

export const isStudioUploadable = (type: string): boolean =>
  /^(image|video|audio)\//.test(type) ||
  !!uploadPolicy?.types.some((t) => t.mime === type && t.kind !== "image" && t.kind !== "video" && t.kind !== "audio");

export const studioUploadCap = (type: string): number =>
  uploadPolicy?.types.find((t) => t.mime === type)?.maxBytes ??
  STUDIO_UPLOAD_KIND_MAX_BYTES[type.split("/")[0]] ??
  15_000_000;

export const studioUploadAccept = (): string =>
  [
    "image/*",
    "video/*",
    "audio/*",
    ...(uploadPolicy?.types
      .filter((t) => t.kind === "document" || t.kind === "midi")
      .flatMap((t) => [t.mime, `.${t.ext}`, ...(t.extraExts ?? []).map((e) => `.${e}`)]) ?? ["application/pdf"]),
  ].join(",");

export const studioUploadLimitLabel = (): string => {
  const k = uploadPolicy?.kindMaxBytes ?? {
    image: 30_000_000,
    audio: 15_000_000,
    video: 200_000_000,
    document: 100_000_000,
  };
  const mb = (n: number) => Math.round(n / 1_000_000);
  return i18n.t("画像{{image}}MB・音声{{audio}}MB・動画{{video}}MB・ドキュメント{{document}}MBまで", {
    image: mb(k.image),
    audio: mb(k.audio),
    video: mb(k.video),
    document: mb(k.document),
  });
};

export const STUDIO_UPLOAD_MAX_BYTES = 200_000_000; // coarse pre-check for media kinds; per-type caps are checked by studioUploadCap
import i18n from "./i18n";
i18n.addResourceBundle(
  "en",
  "translation",
  { "val.rateRetry": "Generation limit reached. Try again in {{seconds}} seconds." },
  true,
  true,
);

i18n.addResourceBundle(
  "ja",
  "translation",
  { "val.rateRetry": "生成の制限に達しました。{{seconds}}秒後に再試行してください。" },
  true,
  true,
);

const BASE = import.meta.env.VITE_API_URL || "";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error body */
  }

  if (!res.ok) {
    const code = json?.error?.code ?? `http_${res.status}`;
    let message = json?.error?.message ?? i18n.t("リクエストに失敗しました ({{status}})", { status: res.status });
    if (code === "generation_rate_limited" && Number.isFinite(json?.error?.retryAfterSeconds))
      message = i18n.t("val.rateRetry", { seconds: Math.max(1, Math.ceil(json.error.retryAfterSeconds)) });
    // Billing checkout guards (webhook.ts beginCheckoutIntent): localize by stable code,
    // same pattern as generation/capability codes above.
    if (code === "plan_already_active")
      message = i18n.t("現在ご利用中のプランがあるため、新しいプランの購入はできません。");
    if (code === "plan_binding_unverified")
      message = i18n.t(
        "支払い状況を確認できないため、新しいプランの購入はできません。しばらくしてからお試しください。",
      );
    if (code === "plan_checkout_in_progress")
      message = i18n.t("プランの購入処理を確認中です。しばらく待ってから再度お試しください。");
    if (code === "checkout_state_conflict")
      message = i18n.t("購入状態の競合を検出しました。しばらく待ってから再度お試しください。");
    // Translate actual server identity errors only, never predict model admission.
    if (code === "invalid_capability_inputs" && Array.isArray(json?.error?.issues)) {
      const identity = json.error.issues.find(
        (issue: any) => issue?.code === "document_identity_unverified" || issue?.code === "midi_identity_unverified",
      );
      if (identity)
        message = i18n.t(
          identity.code === "document_identity_unverified"
            ? "書類の実際の形式を確認できませんでした。元のファイルは保持しています。PDFまたは対応するOffice形式で書き出して、アップロードし直してください。"
            : "MIDIファイルの内容を確認できませんでした。元のファイルは保持しています。標準MIDI形式で書き出して、アップロードし直してください。",
        );
    }

    throw new StudioError(res.status, code, message);
  }

  return json as T;
}

// ---- contract types ----
export type WireType = "image" | "video" | "audio" | "text" | "document" | "midi" | "structured";

// A named input role on a model. Persisted as StudioEdge.targetHandle.
export type ModelInputRole = {
  role: string;
  enabled?: boolean;
  disabledReason?: string;
  accepts: WireType[];
  min: number; // 0 = optional
  max: number | null; // assets bound to the role; null = unbounded
  required: boolean; // run-time badge + pre-run validation
  ordered?: boolean; // order is semantic (composition clipOrder)
  frames?: boolean; // VID: frame role (first/last frame) - drives endpoint resolution
  primary?: boolean; // VID: the def's primary reference_images role (edit family)
  // Machine-readable execution mapping: the provider/execution field(s) this
  // role feeds, by binding count where the mode depends on it.
  mapping:
    | { kind: "field"; field: string } // role assets -> one array/scalar field
    | { kind: "byCount"; one: { field: string }; many: { field: string } } // count-dependent field choice
    | { kind: "promptContext" } // concatenated upstream text -> prompt/text
    | { kind: "composeClips" }; // ordered composition tracks
  doc: string;
};

// A node has exactly ONE output. "media" kinds resolve per node state:
// upload resolves from the chosen asset's kind; preview resolves from its
// latest run's asset kind. Until resolved the UI must show the output as
// unknown/non-connectable - never assume video.
export type ModelOutput =
  | { type: WireType; doc: string }
  | { type: "resolvable"; resolvesFrom: "assetId" | "latestRunAsset"; candidates: WireType[]; doc: string };

export type ModelCapabilities = {
  contract?: CapabilityContract;
  inputs: ModelInputRole[];
  output: ModelOutput;
  // Mutually exclusive role GROUPS: at most one group may be bound per run
  // (e.g. Seedance first/last-frame scenario vs each reference scenario).
  exclusiveGroups?: string[][];
  unsupportedModes?: string[]; // documented provider modes this adapter does NOT implement
  // VID: which generation endpoint families the model declares. With
  // endpointRequirements this lets consumers resolve the active mode from
  // current bindings - same order as the server validator
  // (resolveVideoEndpoint in editor/model-ports.ts).
  // Each family lists the media roles WIRED on it: a bound role missing from
  // a family's list rules that family out (mirrors the server pickEndpoint
  // per-endpoint field check).
  endpointModes?: Partial<Record<"text" | "edit" | "ref" | "video" | "frames", string[]>>;
  // VID: per-endpoint-family required roles for resolved-mode readiness.
  endpointRequirements?: Partial<
    Record<"edit" | "ref" | "video" | "frames", { role: string; wire: WireType; min: number; max: number }[]>
  >;
};

export type ModelInfo = {
  /** false: result-only operation, retained for existing-node resolution. */
  creatable?: boolean;
  /** IMG: company that made the model (registry-declared); drives the grouped
   *  two-level picker. makerGroup is the subfamily label (e.g. Wan/Qwen/Tongyi). */
  maker?: string;
  makerGroup?: string;
  id: string;
  label: string;
  kind: string; // canonical: image | video | voice | sfx | bgm | text | llm | upload | preview
  parameters?: Record<string, unknown>; // nested server-defined parameter schema
  capabilities?: ModelCapabilities;
  executable?: boolean; // false = fail-closed server-side (e.g. unverified endpoint format)
  disabledReason?: string;
  accessRestriction?: "max_required";
  maxPreview?: boolean;
  freeImageEligible?: boolean;
};

// Server nodeTypes carry no mediaType; the UI derives media from kind via its own registry.
export type NodeTypeInfo = { kind: string; label?: string; models?: string[] } & Record<string, unknown>;

export type AdminNodeTypeRow = { kind: string; enabled: boolean };

export type Catalog = {
  uploadPolicy?: StudioUploadPolicy;
  files?: { reuseEnabled: boolean };
  capabilityContractVersion?: number;
  models: ModelInfo[];
  nodeTypes: NodeTypeInfo[];
};

export type MediaType = "image" | "video" | "audio" | "text" | "any";

export type FlowNodeData = {
  label: string;
  kind: string;
  modelId?: string;
  prompt?: string;
  // Mention bindings (grok-imagine @image references). Persisted; stripRuntime
  // must keep them so a HST config restore survives the next graph save.
  promptReferences?: unknown;
  parameters?: Record<string, unknown>;
  assetId?: string;
  // BTN: busy state for an upload node's run-from-here control, derived by the
  // editor from its actual runnable downstream scope (never an unrelated node).
  runFromBusy?: boolean;
  runFromStatus?: string;
  // HIS: user-pinned history run (persisted). When set, this run's output is
  // what the node displays and what downstream dispatch binds; a pin pointing
  // at an unusable run fails closed server-side rather than falling back.
  selectedRunId?: string;
  // VED (HIS v17 defect 5): declared-intent marker for a DELIBERATE history
  // selection on a video_edit node, written ONLY by the explicit
  // history-selection producers (onSelectRun/onAnnotatedRun) and persisted
  // ONLY while it equals selectedRunId - stripRuntime drops any stale
  // marker, so automatic latest-output selection never inherits one. The
  // marker is intent, not proof: the server still fences every selection
  // change against the current VED document version and honors this marker
  // only when it names the newly pinned run.
  vedHistoricalSelection?: string;
  // IMG: user-pinned output asset of the shown run (persisted). Multi-output
  // runs (numImages>1) display and bind exactly this asset; absent = first
  // output. A pin naming another run's asset is dropped client-side and fails
  // closed server-side.
  selectedAssetId?: string;
  assetVersionIds?: string[]; // ANN: upload versions, validated by server
  // runtime-only fields (never persisted; stripRuntime whitelists the persisted keys)
  run?: Run | null;
  runReadError?: string | null;
  outputKind?: WireType | null;
  outputUrl?: string | null;
  // DIF runtime: same-origin media-proxy URL of the displayed asset (canvas-safe
  // pixel access for the comparison view; presigned urls taint canvases).
  outputMediaUrl?: string | null;
  outputText?: string | null;
  stale?: boolean;
  // ANN runtime: resolved metadata for assetVersionIds (from uploadAssets).
  assetVersions?: UploadAssetMetadata[];
};

export type FlowNode = {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: FlowNodeData;
};

export type FlowEdge = {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
};

export type Graph = { nodes: FlowNode[]; edges: FlowEdge[] };

// Proposed server sale DTO. Optional while legacy server payloads remain in use.
// No client-side credit-to-money conversion and no implied purchase capability.
export type WorkflowSale = { mode: "free"; currency: null; status: "unavailable"; note?: string };

export type Workflow = {
  id: string;
  // Short public share alias (10-char base62). Present on owner GET/publish responses.
  shareId?: string;
  name: string;
  ownerId: string;
  version: number;
  graph: Graph;
  visibility: "private" | "public";
  priceCredits: number;
  sale?: WorkflowSale;
  sourcePublication?: { workflowId: string; listingId: string | null; hasUpdate: boolean } | null;
  // Owner-only field: present on the owner GET, never on shared/marketplace DTOs.
  usageReward?: boolean;
  marketplace?: {
    listingId: string | null;
    publishedVersion: number | null;
    publishedFingerprint: string | null;
    hasUnpublishedChanges: boolean;
  };
  createdAt: string;
  updatedAt: string;
  // server may attach extras on marketplace/shared views (author name, thumbnail)
  authorName?: string;
  thumbnailUrl?: string;
};

export type ImageAllowanceQuote = {
  requestedImages: number;
  freeImages: number;
  paidImages: number;
  remaining: number;
  expiresAt: string;
  positiveBalanceRequired: boolean;
  advisory: true;
};

export type Quote = { id: string; credits: number; expiresAt: string; modelId: string };

// API v3: POST quote returns { quote, estimate } - exact/source live on estimate, not quote.
// API v9: estimate.basis carries the server's own pricing-basis note (e.g. conservative block
// estimate for TTS - NOT a guaranteed upper bound). Surface verbatim when present; never paraphrase
// it into a promise.
export type QuoteEstimate = { providerCredits: number; exact: boolean; source: string; basis?: string | null };

export type RunAsset = {
  mediaMetadata?: { status?: string; reason?: string };
  outputName?: string;
  outputIndex?: number;
  capabilityAsset?: Omit<CapabilityAsset, "url" | "lineage">;
  id: string;
  url: string;
  mediaUrl?: string | null;
  downloadUrl?: string;
  kind: string;
  mimeType: string;
  sizeBytes: number;
  stale?: boolean;
  expiresAt?: string | null;
  index?: number;
};

// HST: verbatim node configuration captured at run creation (server-validated
// allowlist from graph-persisted data only). null on legacy runs created before
// the snapshot column existed or when the stored snapshot fails validation -
// selection then keeps pin-only behavior and shows an honest notice.
export type RunConfig = {
  kind: string;
  modelId: string | null;
  prompt: string;
  parameters?: Record<string, unknown>;
  promptReferences?: unknown;
};

export type RunTypedResult = {
  name: string;
  index: number;
  kind: "image" | "video" | "audio" | "text" | "document" | "midi" | "structured";
  primary: boolean;
  value: unknown;
};

export type ResultActionSelection = { id: string; runId: string; assetId: string };

export type Run = {
  resultActions?: { id: string; label: string }[];
  version?: number; // HIS: stable chronological rank among the node's succeeded runs (newest = highest)
  stale?: boolean;
  modelId?: string | null; // history DTO emits this; undeclared before HST
  config?: RunConfig | null; // HST: restorable generation config (history DTO only)
  id: string;
  workflowId: string;
  nodeId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "recovery_required";
  output?: {
    capabilityVersion?: 2;
    assets?: RunAsset[];
    text?: string;
    thoughtSummary?: string;
    typedResults?: RunTypedResult[];
  } | null;
  usagePending?: boolean;
  // API v4 run DTO emits both, camelCase
  billingStatus?: "none" | "authorized" | "settled" | "refunded" | "pending_usage" | "reconcile";
  storageBlocked?: boolean;
  composePaused?: boolean;
  error?: string | null;
  creditsCharged: number;
  // provider_rendered = read back from the provider; derived_token_rates = computed from published
  // token rates (LLM). NEVER present a derived amount as a provider-rendered charge.
  providerCreditsProvenance?: "provider_rendered" | "derived_token_rates" | null;
  createdAt: string;
};

export type SharedAccess = "survey_required" | "subscription_required" | "anonymous" | "purchase_required" | "granted";

export type SharedResponse = {
  workflow: Partial<Workflow> &
    Pick<Workflow, "id" | "name"> & { assets?: { id: string; kind: string; url: string }[] };
  access: SharedAccess;
  canCopy: boolean;
  existingCopyId?: string | null;
};

export type CapabilityPreviewDescriptors = {
  uploadAssets?: Record<string, UploadAssetMetadata>;
  missingAssets?: string[];
  capabilityResults?: Record<
    string,
    | {
        status: "ok";
        preview: {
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
      }
    | { status: "unresolved" }
  >;
  capabilityRefs?: {
    assetsTruncated: boolean;
    resultsTruncated: boolean;
    invalidNodes: number;
    limits: { assetsAdded: number; results: number };
  };
};

export type UploadAssetMetadata = {
  capabilityAsset?: Omit<CapabilityAsset, "url" | "lineage">;
  id: string;
  kind: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url?: string;
  mediaUrl?: string | null;
};

export type Asset = {
  capabilityAsset?: Omit<CapabilityAsset, "url" | "lineage">;
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind?: string;
  url: string;
  mediaUrl?: string | null;
  expiresAt?: string | null;
};

// ---- endpoints ----
// Pack refund safety-net records (recorded from charge.refunded/dispute webhooks; rendered on
// the admin page). Record-only: credits are NEVER auto-clawed-back while refund policy is pending.
export interface AdminPackRefund {
  eventId: string;
  kind: string;
  userId: string;
  sessionId: string;
  amountMinor: number;
  currency: string;
  status: string;
  createdAt: string;
}

export const studio = {
  me: () => api<{ isAdmin: boolean; user?: { id: string; email?: string | null; name?: string | null } }>("/api/me"),
  catalog: () => api<Catalog>("/api/studio/catalog"),

  listWorkflows: () => api<{ workflows: Workflow[] }>("/api/studio/workflows"),
  createWorkflow: (name: string, graph?: Graph) =>
    api<{ workflow: Workflow }>("/api/studio/workflows", {
      method: "POST",
      body: JSON.stringify({ name, ...(graph ? { graph } : {}) }),
    }),
  getWorkflow: (id: string) =>
    api<{ workflow: Workflow } & CapabilityPreviewDescriptors>(`/api/studio/workflows/${id}`),
  saveWorkflow: (
    id: string,
    fields: { name?: string; graph?: Graph; expectedVersion: number },
    opts?: { keepalive?: boolean },
  ) =>
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}`, {
      method: "PUT",
      body: JSON.stringify(fields),
      ...(opts?.keepalive ? { keepalive: true } : {}),
    }),
  renameWorkflow: (id: string, name: string) =>
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deleteWorkflow: (id: string) => api<{ ok: boolean }>(`/api/studio/workflows/${id}`, { method: "DELETE" }),
  copyWorkflow: (id: string, opts?: { reuseExisting?: boolean }) =>
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}/copy`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  publishWorkflow: (id: string, fields: { visibility: "private" | "public"; usageReward?: boolean }) =>
    // SUB: shared workflows have no sale price; optional rewards are unchanged.
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}/publish`, {
      method: "POST",
      body: JSON.stringify({
        visibility: fields.visibility,
        ...(fields.usageReward !== undefined ? { usageReward: fields.usageReward } : {}),
      }),
    }),

  quoteNode: (workflowId: string, nodeId: string, resultAction?: ResultActionSelection) =>
    api<{ quote: Quote | null; estimate?: QuoteEstimate; allowance?: ImageAllowanceQuote }>(
      `/api/studio/workflows/${workflowId}/nodes/${nodeId}/quote`,
      { method: "POST", body: JSON.stringify({ resultAction }) },
    ),
  // quoteId is omitted entirely for ticketless local-compose runs (API v12 contract).
  runNode: (
    workflowId: string,
    nodeId: string,
    quoteId: string | null,
    idempotencyKey: string,
    resultAction?: ResultActionSelection,
  ) =>
    api<{ run: Run }>(`/api/studio/workflows/${workflowId}/nodes/${nodeId}/run`, {
      method: "POST",
      body: JSON.stringify({ ...(quoteId ? { quoteId } : {}), idempotencyKey, resultAction }),
    }),
  getRun: (runId: string) => api<{ run: Run }>(`/api/studio/runs/${runId}`),
  // latest runs per node for output restore after reload (backend-added; shape coordinated via lead)
  workflowRuns: (workflowId: string) => api<{ runs: Run[] }>(`/api/studio/workflows/${workflowId}/runs`),
  // HIS: per-node generation history for the selectable history strip
  // (workflowRuns returns latest-per-node only).
  nodeRuns: (workflowId: string, nodeId: string) =>
    api<{ runs: Run[] }>(`/api/studio/workflows/${workflowId}/nodes/${nodeId}/runs`),

  marketplace: () => api<{ workflows: Workflow[] }>("/api/studio/marketplace"),
  shared: (id: string) => api<SharedResponse>(`/api/studio/shared/${id}`),
  reportShared: (id: string, reason: string) =>
    api<{ report: { id: string; status: string } }>(`/api/studio/shared/${id}/report`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  annotateNodeImage: (workflowId: string, nodeId: string, fd: FormData) =>
    api<{ asset: Asset; run?: Run }>(`/api/studio/workflows/${workflowId}/nodes/${nodeId}/annotations`, {
      method: "POST",
      body: fd,
    }),
  upload: (file: File, workflowId?: string) => {
    if (file.size > STUDIO_UPLOAD_MAX_BYTES)
      return Promise.reject(
        new StudioError(
          413,
          "upload_too_large",
          i18n.t("ファイルが大きすぎます（{{limits}}）。", { limits: studioUploadLimitLabel().replace(/まで$/, "") }),
        ),
      );
    const fd = new FormData();
    // workflowId first: multipart fields are parsed in order, before the file part.
    if (workflowId) fd.append("workflowId", workflowId);
    fd.append("file", file);
    return api<{ asset: Asset }>("/api/studio/uploads", { method: "POST", body: fd }).catch((error: unknown) => {
      if (error instanceof StudioError && (error.status === 413 || error.code === "upload_too_large"))
        throw new StudioError(
          413,
          "upload_too_large",
          i18n.t("ファイルが大きすぎます。12 MiB以下のファイルを選んでください。"),
        );
      throw error;
    });
  },

  adminRefunds: () =>
    api<{
      refunds: Array<{ id: string; orderId: string; status: string; failureReason: string | null; updatedAt: string }>;
      packRefunds: AdminPackRefund[];
    }>("/api/studio/billing/admin/refunds"),
  adminRefund: (orderId: string) =>
    api<{ attempt: { status: string }; pending?: boolean; copiesRevoked?: number | null }>(
      "/api/studio/billing/admin/refunds",
      { method: "POST", body: JSON.stringify({ orderId }) },
    ),
  // BIL #10 pack refunds (3070 contract): GET is an ADVISORY pre-screen (autoRefundable
  // means execution may ATTEMPT the audit, never that a refund is approved); POST
  // executes/continues the durable attempt for one sessionId on explicit admin click.
  adminPackRefundReview: () =>
    api<{ advisory: boolean; packs: PackRefundEligibility[] }>("/api/studio/billing/admin/pack-refunds"),
  adminExecutePackRefund: (sessionId: string) =>
    api<{ attempt: PackRefundAttempt }>("/api/studio/billing/admin/pack-refunds", {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  // BIL #12 owner payout policy + payout management (3070 contract). Commit moves money
  // on an explicit admin click only; recover re-reads canonical provider state; cancel is
  // pre-commit only; refund-reconcile is diagnostic (never a debt or offset).
  adminPayoutPolicy: () => api<{ policy: PayoutPolicyConfig | null }>("/api/studio/billing/admin/payout-policy"),
  adminSetPayoutPolicy: (p: PayoutPolicyInput) =>
    api<{ policy: PayoutPolicyConfig | null }>("/api/studio/billing/admin/payout-policy", {
      method: "PUT",
      body: JSON.stringify(p),
    }),
  adminPayouts: () => api<{ payouts: AdminPayoutRow[] }>("/api/studio/billing/admin/payouts"),
  adminPayoutCommit: (payoutId: string, destination: { amountMinor: number; currency: string }) =>
    api<PayoutCommitResult>("/api/studio/billing/admin/payouts/commit", {
      method: "POST",
      body: JSON.stringify({ payoutId, destination }),
    }),
  adminPayoutCancel: (payoutId: string) =>
    api<{ ok: true }>("/api/studio/billing/admin/payouts/cancel", {
      method: "POST",
      body: JSON.stringify({ payoutId }),
    }),
  adminPayoutRecover: (payoutId: string) =>
    api<{ ok: true; status: PayoutStatus; detail?: string }>("/api/studio/billing/admin/payouts/recover", {
      method: "POST",
      body: JSON.stringify({ payoutId }),
    }),
  adminPayoutRefundReconcile: (creatorId: string) =>
    api<{ flagged: number }>("/api/studio/billing/admin/payouts/refund-reconcile", {
      method: "POST",
      body: JSON.stringify({ creatorId }),
    }),
  // Read-only fee readiness (HELD-state itemization); no money effect.
  adminPayoutFeeReadiness: (payoutId: string) =>
    api<PayoutFeeReadiness>("/api/studio/billing/admin/payouts/fee-readiness", {
      method: "POST",
      body: JSON.stringify({ payoutId }),
    }),
  adminReports: () => api<{ reports: AdminReport[] }>("/api/studio/admin/reports"),
  adminUnpublish: (workflowId: string) =>
    api<unknown>(`/api/studio/admin/workflows/${workflowId}/unpublish`, { method: "POST" }),
  adminSuspend: (userId: string, reason: string) =>
    api<unknown>(`/api/studio/admin/users/${userId}/suspend`, { method: "POST", body: JSON.stringify({ reason }) }),

  // ---- ADM (2026-11-13): admin console sections. Backend contract: HIS stable 1852. ----
  adminUsers: (params: {
    q?: string;
    plan?: string;
    sort?: string;
    direction?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.plan) qs.set("plan", params.plan);
    if (params.sort) qs.set("sort", params.sort);
    if (params.direction) qs.set("direction", params.direction);
    if (params.page) qs.set("page", String(params.page));
    if (params.pageSize) qs.set("pageSize", String(params.pageSize));
    const suffix = qs.toString();
    return api<AdminUsersResponse>(`/api/studio/admin/users${suffix ? `?${suffix}` : ""}`);
  },
  adminNodeTypes: () => api<{ nodeTypes: AdminNodeTypeRow[] }>("/api/studio/admin/node-types"),
  adminSetNodeTypeEnabled: (kind: string, enabled: boolean) =>
    api<{ nodeType: AdminNodeTypeRow }>(`/api/studio/admin/node-types/${encodeURIComponent(kind)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  adminModels: () => api<{ models: AdminModelRow[] }>("/api/studio/admin/models"),
  adminSetModelValueFlags: (modelId: string, flags: { maxPreview?: boolean; freeImageEligible?: boolean }) =>
    api<{ model: AdminModelRow }>(`/api/studio/admin/models/${encodeURIComponent(modelId)}/value-flags`, {
      method: "PATCH",
      body: JSON.stringify(flags),
    }),
  adminSetModelEnabled: (modelId: string, enabled: boolean) =>
    api<{ model: AdminModelRow }>(`/api/studio/admin/models/${encodeURIComponent(modelId)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  adminSettings: () => api<AdminSettingsResponse>("/api/studio/admin/settings"),
  adminSetExploreEnabled: (exploreEnabled: boolean) =>
    api<AdminSettingsResponse>("/api/studio/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({ exploreEnabled }),
    }),
  navConfig: () => api<{ exploreEnabled: boolean }>("/api/studio/nav-config"),
  incentiveCelebration: () =>
    api<{ pending: boolean; amountUsdMicros: number; firstAt: string | null }>(
      "/api/studio/billing/incentive-celebration",
    ),
  ackIncentiveCelebration: () =>
    api<{ acknowledged: boolean }>("/api/studio/billing/incentive-celebration/ack", { method: "POST", body: "{}" }),
  adminSetUsageRewardPercent: (usageRewardPercent: number) =>
    api<AdminSettingsResponse>("/api/studio/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({ usageRewardPercent }),
    }),
  adminAddAdmin: (email: string) =>
    api<{ admin: AdminUserEntry; alreadyAdmin: boolean }>("/api/studio/admin/admins", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  // TRK #58: analytics/ad destination keys (masked status only; tokens never returned).
  adminIntegrations: () => api<{ integrations: AdminIntegrationStatus[] }>("/api/studio/admin/integrations"),
  adminSetIntegration: (name: string, value: string) =>
    api<{ integration: AdminIntegrationStatus }>(`/api/studio/admin/integrations/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify({ value }),
    }),
  adminClearIntegration: (name: string) =>
    api<{ integration: AdminIntegrationStatus }>(`/api/studio/admin/integrations/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  // ---- FIL (2026-11-08): Files panel reference check + delete. Append-only. ----
  assetReferences: (id: string) =>
    api<{ references: { workflowId: string; name: string }[] }>(`/api/studio/assets/${id}/references`),
  deleteAsset: (id: string) => api<{ ok: boolean }>(`/api/studio/assets/${id}`, { method: "DELETE" }),
};

export type AdminReport = {
  id: string;
  workflowId: string;
  workflowName?: string;
  reporterId?: string;
  reason: string;
  status: string;
  createdAt: string;
  ownerId?: string | null;
  workflowStatus?: string | null;
  ownerSuspended?: boolean | null;
};

export type AdminUserRow = {
  id: string;
  email: string;
  name: string | null;
  credits: number;
  creditsUsed: number;
  planKey: string | null;
  activeUntil: string | null;
  incentiveUsdMicros: number;
  workflowCount: number;
  generationCount: number;
  storageBytes: number;
  createdAt: string;
};

export type AdminUsersResponse = {
  users: AdminUserRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type AdminModelRow = {
  id: string;
  label: string;
  maker: string | null;
  kind: string;
  enabled: boolean;
  maxPreview?: boolean;
  freeImageEligible?: boolean;
  configured: boolean;
  readiness: "configured_unverified" | "not_configured";
  readinessNote: string | null;
};

export type AdminUserEntry = { id: string; email: string; name: string | null; createdAt: string };

export type AdminSettingsResponse = { usageRewardPercent: number; exploreEnabled: boolean; admins: AdminUserEntry[] };

// TRK #58: masked status of one analytics/ad destination key (server never returns values).
export type AdminIntegrationStatus = {
  name: string;
  label: string;
  configured: boolean;
  source: "admin" | "environment" | null;
  maskedSuffix: string | null;
  updatedAt: string | null;
};

// ---- billing v2 (actual backend shapes; UI surfaces backend errors verbatim, no fallbacks) ----
export type BillingBalance = {
  balance: { balance: number; lots?: unknown[]; canGenerate?: boolean } & Record<string, unknown>;
  plan?: {
    planKey: string;
    storageQuotaBytes?: number;
    activeUntil?: string | null;
    cancelAtPeriodEnd?: boolean;
  } | null;
};

export type PublicBillingOffers = {
  currency: "usd";
  taxInclusive: false;
  plans: {
    key: string;
    name: string;
    storageQuotaBytes: number;
    published: boolean;
    monthlyChargeMinor: number | null;
    annualChargeMinor: number | null;
    annualMonthlyEquivalentMinor: number | null;
    monthlyCredits: number | null;
    annualMonthlyCredits: number | null;
    monthlyAvailable: boolean;
    annualAvailable: boolean;
  }[];
  packs: { key: string; name: string; credits: number; currency: "usd"; priceMinor: number; available: boolean }[];
};

export function qualifyPublicBillingOffers(value: unknown): PublicBillingOffers {
  const fail = (): never => {
    throw new Error("Published billing offers could not be verified.");
  };
  const x = value as any;
  const planKeys = ["plan_intro", "plan_mid", "plan_pro"];
  const packKeys = ["pack_small", "pack_medium", "pack_large"];
  const positiveInt = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
  if (
    !x ||
    typeof x !== "object" ||
    x.currency !== "usd" ||
    x.taxInclusive !== false ||
    !Array.isArray(x.plans) ||
    !Array.isArray(x.packs) ||
    x.plans.length !== 3 ||
    x.packs.length !== 3
  )
    return fail();
  const plans = x.plans.map((p: any) => {
    if (
      !p ||
      !planKeys.includes(p.key) ||
      typeof p.name !== "string" ||
      !p.name ||
      !positiveInt(p.storageQuotaBytes) ||
      typeof p.published !== "boolean" ||
      typeof p.monthlyAvailable !== "boolean" ||
      typeof p.annualAvailable !== "boolean"
    )
      return fail();
    if (p.published) {
      if (
        ![
          p.monthlyChargeMinor,
          p.annualChargeMinor,
          p.annualMonthlyEquivalentMinor,
          p.monthlyCredits,
          p.annualMonthlyCredits,
        ].every(positiveInt)
      )
        return fail();
    } else if (
      p.monthlyChargeMinor !== null ||
      p.annualChargeMinor !== null ||
      p.annualMonthlyEquivalentMinor !== null ||
      p.monthlyCredits !== null ||
      p.annualMonthlyCredits !== null ||
      p.monthlyAvailable ||
      p.annualAvailable
    )
      return fail();

    if ((p.monthlyAvailable || p.annualAvailable) && !p.published) return fail();
    return p;
  });
  const packs = x.packs.map((p: any) => {
    if (
      !p ||
      !packKeys.includes(p.key) ||
      typeof p.name !== "string" ||
      !p.name ||
      !positiveInt(p.credits) ||
      p.currency !== "usd" ||
      !positiveInt(p.priceMinor) ||
      typeof p.available !== "boolean"
    )
      return fail();
    return p;
  });
  if (new Set(plans.map((p: any) => p.key)).size !== 3 || new Set(packs.map((p: any) => p.key)).size !== 3)
    return fail();
  return { currency: "usd", taxInclusive: false, plans, packs };
}

export type BillingCatalog = {
  packs: {
    key: string;
    nameJa: string;
    credits: number;
    available?: boolean;
    purchaseNote?: string;
    currency?: string;
    priceUsdCents?: number;
  }[];
  plans: {
    key: string;
    nameJa: string;
    creditsPerMonth: number;
    storageQuotaBytes: number;
    currency?: "usd";
    intervals?: Partial<
      Record<
        "month" | "year",
        {
          saleId: string;
          currency: "usd";
          interval: "month" | "year";
          amountMinor: number;
          monthlyEquivalentMinor: number;
          compareMonthlyMinor: number | null;
          monthlyCredits: number;
          available: boolean;
          imageExample: { model: string; settings: string; count: number };
          videoExample: { model: string; settings: string; count: number };
        }
      >
    >;
    trialImages?: number;
    trialUnlimited?: boolean;
    freeImageModels?: { id: string; label: string }[];
    mcpAccess?: boolean;
    maxPreview?: boolean;
    valuePolicy?: boolean;
    creditsApproximate?: boolean;
    available?: boolean;
    purchaseNote?: string;
  }[];
  // Server-declared purchase capability. Absent = not declared = UI renders purchases
  // unavailable (fail-closed for money). The UI never invents this flag client-side.
  purchasesEnabled?: boolean;
  purchaseNote?: string;
  marketplacePurchasesEnabled?: boolean;
  marketplacePurchaseNote?: string | null;
  // Real-money workflow checkout capability (server truth; absent/false = UI renders the
  // purchase control disabled with this note - fail-closed for money).
  workflowPurchasesEnabled?: boolean;
  workflowPurchaseNote?: string;
  // Server-declared plan-change capability (absent/false = no change controls, fail-closed
  // for money). planChangeInterval advertises the CURRENT subscription's billing
  // interval (month/year/null). Cross-interval changes are allowed, so this is no
  // longer a gate - without it the current pair is unknown and change controls stay off.
  planChangesEnabled?: boolean;
  planChangeInterval?: "month" | "year" | null;
  // Server-declared reason plan changes are unavailable for this account (billing interval
  // repair, three-state ground truth): "disabled" = capability off (ops/rollout state);
  // "no_subscription" = verified absence of a stored paid subscription id; "binding_unverified"
  // = a subscription id IS stored but its binding could not be verified now (possible paid
  // account - fail closed). Absent while changes are enabled.
  planChangeUnavailable?: "disabled" | "no_subscription" | "binding_unverified";
  // Server-truth in-flight plan change (billing state): persistent page state after
  // refetch; the cadence control stays disabled while one is active.
  planChangePending?: {
    status: string;
    kind: string;
    currentPlan: string;
    targetPlan: string;
    interval: "month" | "year";
    effectiveAt: number;
  };
};

// Server plan-change DTO (plan-change-routes.ts). effectiveAt is UNIX seconds,
// amountDueMinor is integer cents, currency is always usd. Status is server-owned:
// prepared | provider_pending | scheduled | verified | held | finalized | expired.
export type PlanChange = {
  requestId: string;
  kind: "upgrade" | "downgrade";
  status: string;
  currentPlan: string;
  targetPlan: string;
  interval: "month" | "year";
  effectiveAt: number;
  amountDueMinor: number;
  currency: "usd";
};

export type CreatorImpact = {
  impact: {
    usageCredits: number;
    usageUsers: number;
    views: number;
    viewUsers: number;
    salesCount: number;
    salesCredits: number;
  };
};

// BIL #10/#12 payout + pack-refund DTOs (HIS 3070 contract; routes.ts, pack-refunds.ts,
// creator-payouts.ts, payout-policy-config.ts). Micros = 1e-6 USD; minor = cents.
export type PayoutStatus = "pending_commit" | "processing" | "unknown" | "succeeded" | "failed" | "reversed";

export type CreatorPayout = {
  id: string;
  creatorId: string;
  grossUsdMicros: number;
  status: PayoutStatus;
  stripeConnectAccountId: string | null;
  idempotencyKey: string;
  stripeTransferId: string | null;
  transferAmountMinor: number | null;
  transferCurrency: string | null;
  sendingFeeUsdMicros: number | null;
  netUsdMicros: number | null;
  residualUsdMicros: number | null;
  feeCollection: string | null;
  feeReference: string | null;
  feeQuoteExpiresAt: string | null;
  committedBy: string | null;
  committedAt: string | null;
  failureCode: string | null;
  failureDetail: string | null;
  createdAt: string;
  updatedAt: string;
};

// DEFINED-PLATFORM-PRICE readiness: policyReady/policyUnset report the
// configured policy's own composition (schedule, minimum, fee flat/bps/
// collection, monthly active fee). History and read-only projections are
// always returned - never hidden behind readiness.
export type CreatorPayoutSummary = {
  minimumUsdMicros: number | null;
  schedule: "on_request" | "month_end" | null;
  policyReady: boolean;
  policyUnset: string[];
  payableUsdMicros: number | null;
  outstandingUsdMicros: number | null;
  payouts: CreatorPayout[];
};

export type PackRefundEligibility = {
  sessionId: string;
  itemKey: string;
  credits: number;
  purchasedAt: string | null;
  windowExact: boolean; // false: purchasedAt is the local grant time (approximation)
  autoRefundable: boolean; // advisory only: execution may ATTEMPT, never a pre-approval
  reason: string; // provably_unused | not_completed | grant_not_found | grant_mismatch | window_expired | credits_used_unproven | already_processing | already_refunded | ledger_inconsistent
};

export type PackRefundAttempt = {
  sessionId: string;
  status: "created" | "merchant_pending" | "merchant_succeeded" | "applied" | "failed";
  providerRefundId: string | null;
  attemptCount: number;
};

export type PayoutPolicyConfig = {
  minimumUsdMicros: number | null;
  schedule: "on_request" | "month_end" | null;
  feeFlatUsdMicros: number | null;
  feeBps: number | null;
  feeCollection: "platform_withheld" | "provider_deducted" | null;
  feeMonthlyActiveUsdMicros: number | null;
  payoutTimezone: string | null;
  note: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
};

export type PayoutPolicyInput = {
  minimumUsdMicros: number | null;
  schedule: "on_request" | "month_end" | null;
  feeFlatUsdMicros: number | null;
  feeBps: number | null;
  feeCollection: "platform_withheld" | "provider_deducted" | null;
  feeMonthlyActiveUsdMicros: number | null;
  payoutTimezone: string | null;
  note: string | null;
};

// GET /admin/payouts returns RAW table rows (snake_case), unlike the creator summary.
// BIL #12 admin fee-readiness DTO (mirrors creator-payout-fee-diagnostics.ts).
export type PayoutFeeReadiness = {
  payoutId: string;
  payout: {
    creatorId: string;
    grossUsdMicros: number;
    status: string;
    connectAccountId: string | null;
    expectedLivemode: boolean | null;
    createdAt: string | null;
  } | null;
  route: {
    fingerprint: string;
    lane: string;
    connectAccountId: string;
    destinationCountry: string;
    currency: string;
    livemode: boolean;
  } | null;
  routeError: string | null;
  schemaReady: boolean;
  obligation: {
    present: boolean;
    dependencyState: string | null;
    hasDependencyEvidence: boolean;
    requiredKinds: string[];
    effectiveFrom: string | null;
    effectiveTo: string | null;
  } | null;
  components: {
    kind: string;
    present: boolean;
    rateState: string | null;
    applicability: string | null;
    dependencyState: string | null;
    fxState: string | null;
    collectionState: string | null;
    recoveryState: string | null;
    hasRateEvidence: boolean;
    hasApplicabilityEvidence: boolean;
    hasDependencyEvidence: boolean;
    hasFxEvidence: boolean;
    hasCollectionEvidence: boolean;
    hasRecoveryEvidence: boolean;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    heldReason: string | null;
  }[];
  recordedQuotes: {
    prepId: string;
    callerKey: string;
    createdAt: string;
    expiresAt: string;
    expiryInFuture: boolean;
  }[];
  recordedQuoteCount: number;
  policy: {
    minimumUsdMicros: number | null;
    schedule: string | null;
    feeFlatUsdMicros: number | null;
    feeBps: number | null;
    feeCollection: string | null;
    feeMonthlyActiveUsdMicros: number | null;
    payoutTimezone: string | null;
    feeConfigured: boolean;
    monthlyConfigured: boolean;
  } | null;
  execution: { sendingFeeGate: "wired" | "not_wired" };
  verdict: "HELD" | "ADMISSION_REQUIRED";
  reasons: string[];
};

export type AdminPayoutRow = {
  id: string;
  creator_id: string;
  gross_usd_micros: number;
  status: PayoutStatus;
  stripe_connect_account_id: string | null;
  idempotency_key: string;
  stripe_transfer_id: string | null;
  transfer_amount_minor: number | null;
  transfer_currency: string | null;
  sending_fee_usd_micros: number | null;
  net_usd_micros: number | null;
  residual_usd_micros: number | null;
  fee_collection: string | null;
  fee_reference: string | null;
  fee_quote_expires_at: string | null;
  committed_by: string | null;
  committed_at: string | null;
  failure_code: string | null;
  failure_detail: string | null;
  created_at: string;
  updated_at: string;
};

// ok:false means outcome UNKNOWN (money may have moved) - never render as failure or success.
export type PayoutCommitResult =
  | { ok: true; status: PayoutStatus }
  | { ok: false; error: "payout_outcome_unknown"; detail: string; status: PayoutStatus };

export type CreatorEarnings = {
  creator: {
    currency: "USD";
    grossAccruedUsdMicros: number;
    availableUsdMicros: number;
    heldUsdMicros: number;
    reservedUsdMicros: number;
    paidGrossUsdMicros: number;
    sendingFeesUsdMicros: number;
    transferredNetUsdMicros: number;
    bankReceivedUsdMicros: null;
    conversionCostUsdMicros: null;
    conversionAllocation: "unsettled";
    usageRewardGrossUsdMicros: number;
    usageRewardHeldGrossUsdMicros: number;
    connectDetailsSubmitted: boolean;
    connectAccountExists?: boolean;
    connectRequirementsDue?: boolean | null;
    connectRestricted?: boolean | null;
    connectPayoutsEnabled?: boolean | null;
    connectStatusLive?: boolean;
    payouts?: Array<{
      id: string;
      status: string;
      grossUsdMicros: number;
      sendingFeeUsdMicros: number | null;
      netUsdMicros: number | null;
    }>;
  };
};

// CRH: credit usage history (account page). Confirmed ledger movements only.
export type CreditHistoryEvent = {
  id: string;
  occurredAt: string;
  type: string;
  credits: number;
  lots: Record<string, number>;
  model?: string; // CRH: generation events carry the resolved model label from the actual run record
};

export type CreditHistory = { events: CreditHistoryEvent[]; nextCursor: string | null };

// ---- Account deletion: plan cancellation + account deletion (server module
// node-billing/account-deletion.ts). Server-owned shapes; no client invention. ----
export type AccountDeletionFacts = {
  actionMode: "paid_period_end" | "local_period_end" | "verify_no_plan" | "blocked";
  deletion?: {
    requestId: string;
    state: string;
    effectiveAt: string | null;
    verificationDelayed: boolean;
    paymentCleanupStarted: boolean;
    withdrawEligible: boolean;
    schedulingStalled: boolean;
    renewalStopped: boolean;
    holdCode: string | null;
  };
  plan: { planKey: string | null; activeUntil: string | null; cancelAtPeriodEnd: boolean };
  blockers: {
    planChangeInFlight: boolean;
    payoutInFlight: boolean;
    runsInFlight: boolean;
    renderJobsInFlight: boolean;
    fontAcquisitionInFlight: boolean;
  };
  earnings: {
    payableUsdMicros: number | null;
    minimumUsdMicros: number | null;
    receivingAccountRegistered: boolean;
    payoutPolicyReady: boolean;
    deletionEligibility: "clear" | "unresolved" | "unverifiable";
  };
};

export type StudioSubscription = {
  subscription: {
    planKey: string | null;
    storageQuotaBytes?: number;
    activeUntil: string | null;
    cancelAtPeriodEnd?: boolean;
  };
};

export const billing = {
  publicOffers: async () => qualifyPublicBillingOffers(await api<unknown>("/api/studio/billing/public-offers")),
  balance: () => api<BillingBalance>("/api/studio/billing/balance"),
  // DEL: current subscription (GET) and cancel-at-period-end (POST). There is
  // NO resume control in this scope .
  subscription: () => api<StudioSubscription>("/api/studio/billing/subscription"),
  // DEL: pre-deletion facts for the confirmation dialog, and the deletion
  // itself. Deletion semantics (timing/refund) are owner-decided server-side.
  deletionFacts: () =>
    api<{ facts: AccountDeletionFacts }>("/api/studio/billing/account/deletion-facts").then((r) => r.facts),
  // PREPARE (receipt) before effects: the server mints the proof token in
  // this authenticated response; the client persists it, THEN calls
  // deleteAccount. A lost delete response is recoverable sessionless.
  prepareDeleteAccount: () =>
    api<{ prepared?: boolean; already?: boolean; deleted?: boolean; confirmToken?: string }>(
      "/api/studio/billing/account/delete/prepare",
      { method: "POST", body: "{}" },
    ),
  deleteAccount: (confirmToken?: string, actionMode?: string) =>
    api<{
      deleted?: true;
      already?: boolean;
      scheduled?: boolean;
      effectiveAt?: string;
      confirmToken?: string;
      assetsQueuedForObjectDeletion?: number;
    }>(
      "/api/studio/billing/account/delete",
      // The token is SERVER-MINTED and returned in a prior response; we only
      // ever PRESENT a stored one on a retry, never invent one.
      { method: "POST", body: JSON.stringify(confirmToken ? { confirmToken, actionMode } : {}) },
    ),
  // DEL: pre-boundary withdrawal of a confirmed paid-period-end deletion
  // request . Binds to the exact request ID.
  retryStalledDeletion: (requestId: string) =>
    api<{ scheduled?: boolean }>("/api/studio/billing/account/delete/retry-stalled", {
      method: "POST",
      body: JSON.stringify({ requestId }),
    }),
  withdrawDeletion: (requestId: string) =>
    api<{ withdrawn?: boolean; effectiveAt?: string | null }>("/api/studio/billing/account/delete/withdraw", {
      method: "POST",
      body: JSON.stringify({ requestId }),
    }),
  catalog: async () => qualifyBillingCatalog(await api<unknown>("/api/studio/billing/catalog")),
  // TRK #58: every checkout start carries the stored ad-click attribution (server stamps
  // it into Stripe metadata for the purchase conversion) and fires the browser
  // begin_checkout / InitiateCheckout event once the session exists.
  checkout: async (itemKey: string, returnTo?: string, interval?: "month" | "year") => {
    const attribution = getCheckoutAttribution();
    const result = await api<{
      checkout: {
        id: string;
        url: string | null;
        clientSecret: string | null;
        publishableKey: string | null;
        amountMinor?: number;
        currency?: string;
      };
    }>("/api/studio/billing/checkout", {
      method: "POST",
      body: JSON.stringify({
        item: itemKey,
        ...(interval ? { interval } : {}),
        ...(returnTo ? { returnTo } : {}),
        ...(attribution ? { attribution } : {}),
      }),
    });
    // Deduped by session id inside: resuming the same open session never double-fires.
    if (result.checkout?.id)
      trackCheckoutStart(itemKey, {
        sessionId: result.checkout.id,
        amountMinor: result.checkout.amountMinor,
        currency: result.checkout.currency,
      });
    return result;
  },
  // CRD: server-verified fulfillment of a completed PACK checkout session (plans: unsupported).
  reconcile: (sessionId: string) =>
    api<{
      reconcile: {
        status: "fulfilled" | "pending" | "expired" | "unsupported";
        kind: "pack" | "plan";
        itemKey: string;
        newlyGranted?: boolean;
        reason?: string;
      };
    }>("/api/studio/billing/checkout/reconcile", { method: "POST", body: JSON.stringify({ sessionId }) }),
  // CRD: server-verified fulfillment of the MOUNTED plan checkout session. The server
  // reconciles exactly this session (no latest-intent fallback) and echoes the bound
  // sessionId + itemKey so the caller can require equality before claiming success.
  reconcilePlanSession: (sessionId: string) =>
    api<{ reconcile: { status: "fulfilled" | "pending" | "expired"; itemKey: string; sessionId: string } }>(
      "/api/studio/billing/checkout/reconcile-plan-session",
      { method: "POST", body: JSON.stringify({ sessionId }) },
    ),
  // CRD: server-owned recovery of the caller's own unconfirmed pack checkouts (no client ids).
  recoverPending: () =>
    api<{
      recover: {
        checked: number;
        fulfilled: number;
        newlyGranted: number;
        pending: number;
        expired: number;
        unverified: number;
        remaining: number;
        processing: number;
      };
    }>("/api/studio/billing/checkout/reconcile-pending", { method: "POST", body: "{}" }),
  // PAY: free card registration (setup-mode checkout) for users with a completed purchase.
  cardSetup: (returnTo?: string) =>
    api<{ checkout: { id: string; url: string | null; clientSecret: string | null; publishableKey: string | null } }>(
      "/api/studio/billing/card-setup",
      { method: "POST", body: JSON.stringify({ ...(returnTo ? { returnTo } : {}) }) },
    ),
  purchaseWorkflow: (workflowId: string) =>
    api<{ purchase: { id: string; status: string } }>(`/api/studio/billing/purchases`, {
      method: "POST",
      body: JSON.stringify({ workflowId }),
    }),
  // Real-money workflow checkout (user 2026-11-04). Returns a Stripe checkout URL; the UI
  // navigates there. Server errors (price unset, policy unconfirmed, purchase in flight)
  // surface verbatim.
  order: (orderId: string) =>
    api<{
      order: { id: string; workflowId: string; status: string; amountMinor: number; currency: string };
      purchased: boolean;
    }>(`/api/studio/billing/orders/${orderId}`),
  workflowCheckout: (workflowId: string) =>
    api<{ checkout: { orderId: string; id: string; url: string | null } }>(`/api/studio/billing/workflow-checkout`, {
      method: "POST",
      body: JSON.stringify({ workflowId }),
    }),
  // Plan change: explicit provider-quote review, then confirm echoing the displayed
  // amountDueMinor (upgrade only). Reconcile re-fetches status; it never re-confirms.
  planChangeQuote: (requestKey: string, planKey: string, interval: "month" | "year") =>
    api<{ change: PlanChange }>("/api/studio/billing/plan-change/quote", {
      method: "POST",
      body: JSON.stringify({ requestKey, planKey, interval }),
    }),
  planChangeConfirm: (requestId: string, amountDueMinor?: number) =>
    api<{ change: PlanChange; result?: { status?: string } }>("/api/studio/billing/plan-change/confirm", {
      method: "POST",
      body: JSON.stringify({ requestId, ...(typeof amountDueMinor === "number" ? { amountDueMinor } : {}) }),
    }),
  planChangeReconcile: (requestId: string) =>
    api<{ change: PlanChange; result?: { status?: string } }>("/api/studio/billing/plan-change/reconcile", {
      method: "POST",
      body: JSON.stringify({ requestId }),
    }),
  planChangeAbandon: (requestId: string) =>
    api<{ change: PlanChange }>("/api/studio/billing/plan-change/abandon", {
      method: "POST",
      body: JSON.stringify({ requestId }),
    }),
  creatorEarnings: () => api<CreatorEarnings>("/api/studio/billing/creator/earnings"),
  creatorImpact: () => api<CreatorImpact>("/api/studio/billing/creator/impact"),
  creatorConnectLink: (country?: "US" | "CA") =>
    api<{
      connect: {
        accountId: string;
        onboardingUrl: string;
        clientSecret?: string | null;
        embeddedMode?: "onboarding" | "management";
        publishableKey?: string | null;
      };
    }>("/api/studio/billing/creator/connect", { method: "POST", body: JSON.stringify({ country }) }),
  // BIL #12 creator payouts: summary reports the owner policy's composition
  // (policyReady/policyUnset) and ALWAYS returns history + read-only projections
  // (amounts are null only when individually unreadable - unknown, never zero);
  // request reserves the whole payable pool.
  creatorPayoutSummary: () => api<CreatorPayoutSummary>("/api/studio/billing/creator/payouts"),
  creatorRequestPayout: () =>
    api<{ payout: CreatorPayout }>("/api/studio/billing/creator/payouts", { method: "POST", body: "{}" }),
  // CRH
  history: (cursor?: string | null) =>
    api<CreditHistory>("/api/studio/billing/history" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : "")),
};

export const fmtCredits = (n: number) => `${n.toLocaleString("ja-JP")} ${i18n.t("クレジット")}`;
