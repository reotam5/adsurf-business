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
export const STUDIO_UPLOAD_KIND_MAX_BYTES: Record<string, number> = { image: 30_000_000, audio: 15_000_000, video: 200_000_000 };
export const STUDIO_UPLOAD_MAX_BYTES = 200_000_000; // largest per-kind cap, coarse pre-check only
import i18n from "./i18n";
export const STUDIO_UPLOAD_LIMIT_LABEL = "画像30MB・音声15MB・動画200MBまで"; // JA key; translate with i18n.t at display sites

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
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const code = json?.error?.code ?? `http_${res.status}`;
    const message = json?.error?.message ?? i18n.t("リクエストに失敗しました ({{status}})", { status: res.status });
    throw new StudioError(res.status, code, message);
  }
  return json as T;
}

// ---- contract types ----
export type WireType = "image" | "video" | "audio" | "text";

// A named input role on a model. Persisted as StudioEdge.targetHandle.
export type ModelInputRole = {
  role: string;
  enabled?: boolean;
  disabledReason?: string;
  accepts: WireType[];
  min: number;            // 0 = optional
  max: number | null;     // assets bound to the role; null = unbounded
  required: boolean;      // run-time badge + pre-run validation
  ordered?: boolean;      // order is semantic (composition clipOrder)
  // Machine-readable execution mapping: the provider/execution field(s) this
  // role feeds, by binding count where the mode depends on it.
  mapping:
    | { kind: "field"; field: string }                                  // role assets -> one array/scalar field
    | { kind: "byCount"; one: { field: string }; many: { field: string } } // count-dependent field choice
    | { kind: "promptContext" }                                         // concatenated upstream text -> prompt/text
    | { kind: "composeClips" };                                         // ordered composition tracks
  doc: string;
};

// A node has exactly ONE output. "media" kinds resolve per node state:
// upload resolves from the chosen asset's kind; preview resolves from its
// latest run's asset kind. Until resolved the UI must show the output as
// unknown/non-connectable - never assume video.
export type ModelOutput =
  | { type: WireType; doc: string }
  | { type: "resolvable", resolvesFrom: "assetId" | "latestRunAsset", candidates: WireType[]; doc: string };

export type ModelCapabilities = {
  inputs: ModelInputRole[];
  output: ModelOutput;
  // Mutually exclusive role GROUPS: at most one group may be bound per run
  // (e.g. Seedance first/last-frame scenario vs each reference scenario).
  exclusiveGroups?: string[][];
  unsupportedModes?: string[]; // documented provider modes this adapter does NOT implement
};

export type ModelInfo = {
  id: string;
  label: string;
  kind: string;             // canonical: image | video | voice | sfx | bgm | text | llm | upload | preview
  parameters?: Record<string, unknown>; // nested server-defined parameter schema
  capabilities?: ModelCapabilities;
  executable?: boolean;   // false = fail-closed server-side (e.g. unverified endpoint format)
  disabledReason?: string;
};
// Server nodeTypes carry no mediaType; the UI derives media from kind via its own registry.
export type NodeTypeInfo = { kind: string; label?: string; models?: string[] } & Record<string, unknown>;
export type Catalog = { files?: { reuseEnabled: boolean }; capabilityContractVersion?: number; models: ModelInfo[]; nodeTypes: NodeTypeInfo[] };

export type MediaType = "image" | "video" | "audio" | "text" | "any";

export type FlowNodeData = {
  label: string;
  kind: string;
  modelId?: string;
  prompt?: string;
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
  // runtime-only fields (never persisted; stripRuntime whitelists the persisted keys)
  run?: Run | null;
  runReadError?: string | null;
  outputKind?: WireType | null;
  outputUrl?: string | null;
  outputText?: string | null;
  stale?: boolean;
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
export type WorkflowSale = { mode: "free" | "cash" | "legacy_credit"; currency: "JPY" | null; amountJpy: number | null; status: "unavailable" | "available"; note?: string };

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
  priceJpy?: number | null;
  sale?: WorkflowSale;
  sourcePublication?:{workflowId:string;listingId:string|null;hasUpdate:boolean}|null;
  // Owner-only field: present on the owner GET, never on shared/marketplace DTOs.
  usageReward?: boolean;
  marketplace?:{listingId:string|null;publishedVersion:number|null;publishedFingerprint:string|null;hasUnpublishedChanges:boolean};
  createdAt: string;
  updatedAt: string;
  // server may attach extras on marketplace/shared views (author name, thumbnail)
  authorName?: string;
  thumbnailUrl?: string;
};

export type Quote = { id: string; credits: number; kieCredits: number; expiresAt: string; modelId: string };
// API v3: POST quote returns { quote, estimate } - exact/source live on estimate, not quote.
// API v9: estimate.basis carries the server's own pricing-basis note (e.g. conservative block
// estimate for TTS - NOT a guaranteed upper bound). Surface verbatim when present; never paraphrase
// it into a promise.
export type QuoteEstimate = { providerCredits: number; exact: boolean; source: string; basis?: string | null };
export type RunAsset = { id: string; url: string; downloadUrl?: string; kind: string; mimeType: string; sizeBytes: number; stale?: boolean; expiresAt?: string | null };
export type Run = {
  version?: number; // HIS: stable chronological rank among the node's succeeded runs (newest = highest)
  stale?: boolean;
  id: string;
  workflowId: string;
  nodeId: string;
  status: "queued" | "running" | "succeeded" | "failed";
  output?: { assets?: RunAsset[]; text?: string } | null;
  usagePending?: boolean;
  // API v4 run DTO emits both, camelCase
  billingStatus?: "none" | "authorized" | "settled" | "refunded" | "pending_usage" | "reconcile";
  storageBlocked?: boolean;
  composePaused?: boolean;
  error?: string | null;
  creditsCharged: number;
  // provider_rendered = read back from the provider; derived_token_rates = computed from published
  // token rates (LLM). NEVER present a derived amount as a provider-rendered charge.
  kieCreditsProvenance?: "provider_rendered" | "derived_token_rates" | null;
  createdAt: string;
};

export type SharedAccess = "anonymous" | "purchase_required" | "granted";
export type SharedResponse = { workflow: Partial<Workflow> & Pick<Workflow, "id" | "name">; access: SharedAccess; canCopy: boolean };

export type UploadAssetMetadata = { id: string; kind: string; name: string; mimeType: string; sizeBytes: number; url?: string };
export type Asset = { id: string; name: string; mimeType: string; sizeBytes: number; url: string; expiresAt?: string | null };

// ---- endpoints ----
export const studio = {
  me: () => api<{ isAdmin: boolean }>("/api/me"),
  catalog: () => api<Catalog>("/api/studio/catalog"),

  listWorkflows: () => api<{ workflows: Workflow[] }>("/api/studio/workflows"),
  createWorkflow: (name: string, graph?: Graph) =>
    api<{ workflow: Workflow }>("/api/studio/workflows", { method: "POST", body: JSON.stringify({ name, ...(graph ? { graph } : {}) }) }),
  getWorkflow: (id: string) => api<{ workflow: Workflow; uploadAssets?: Record<string, UploadAssetMetadata> }>(`/api/studio/workflows/${id}`),
  saveWorkflow: (id: string, fields: { name?: string; graph?: Graph; expectedVersion: number }, opts?: { keepalive?: boolean }) =>
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}`, { method: "PUT", body: JSON.stringify(fields), ...(opts?.keepalive ? { keepalive: true } : {}) }),
  renameWorkflow: (id: string, name: string) =>
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deleteWorkflow: (id: string) => api<{ ok: boolean }>(`/api/studio/workflows/${id}`, { method: "DELETE" }),
  copyWorkflow: (id: string) => api<{ workflow: Workflow }>(`/api/studio/workflows/${id}/copy`, { method: "POST" }),
  publishWorkflow: (id: string, fields: { visibility: "private" | "public"; priceJpy?: number; usageReward?: boolean }) =>
    // Cash sale price (user 2026-11-04: real money replaces credit purchases). priceJpy is
    // sent ONLY on an explicit seller choice; omitting it preserves the persisted price.
    // Public attribution is always the account name, server-side (user 2026-11-07);
    // no author-name field is sent.
    api<{ workflow: Workflow }>(`/api/studio/workflows/${id}/publish`, { method: "POST", body: JSON.stringify({ visibility: fields.visibility, ...(fields.priceJpy !== undefined ? { priceJpy: fields.priceJpy } : {}), ...(fields.usageReward !== undefined ? { usageReward: fields.usageReward } : {}) }) }),

  quoteNode: (workflowId: string, nodeId: string) =>
    api<{ quote: Quote | null; estimate?: QuoteEstimate }>(`/api/studio/workflows/${workflowId}/nodes/${nodeId}/quote`, { method: "POST" }),
  // quoteId is omitted entirely for ticketless local-compose runs (API v12 contract).
  runNode: (workflowId: string, nodeId: string, quoteId: string | null, idempotencyKey: string) =>
    api<{ run: Run }>(`/api/studio/workflows/${workflowId}/nodes/${nodeId}/run`, { method: "POST", body: JSON.stringify({ ...(quoteId ? { quoteId } : {}), idempotencyKey }) }),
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
    api<{ report: { id: string; status: string } }>(`/api/studio/shared/${id}/report`, { method: "POST", body: JSON.stringify({ reason }) }),

  upload: (file: File, workflowId?: string) => {
    if (file.size > STUDIO_UPLOAD_MAX_BYTES) return Promise.reject(new StudioError(413, "upload_too_large", i18n.t("ファイルが大きすぎます。12 MiB以下のファイルを選んでください。")));
    const fd = new FormData();
    // workflowId first: multipart fields are parsed in order, before the file part.
    if (workflowId) fd.append("workflowId", workflowId);
    fd.append("file", file);
    return api<{ asset: Asset }>("/api/studio/uploads", { method: "POST", body: fd }).catch((error: unknown) => {
      if (error instanceof StudioError && (error.status === 413 || error.code === "upload_too_large")) throw new StudioError(413, "upload_too_large", i18n.t("ファイルが大きすぎます。12 MiB以下のファイルを選んでください。"));
      throw error;
    });
  },

  adminRefunds: () => api<{refunds:Array<{id:string;orderId:string;status:string;failureReason:string|null;updatedAt:string}>}>("/api/studio/billing/admin/refunds"),
  adminRefund: (orderId:string) => api<{attempt:{status:string};pending?:boolean;copiesRevoked?:number|null}>("/api/studio/billing/admin/refunds",{method:"POST",body:JSON.stringify({orderId})}),
  adminReports: () => api<{ reports: AdminReport[] }>("/api/studio/admin/reports"),
  adminUnpublish: (workflowId: string) =>
    api<unknown>(`/api/studio/admin/workflows/${workflowId}/unpublish`, { method: "POST" }),
  adminSuspend: (userId: string, reason: string) =>
    api<unknown>(`/api/studio/admin/users/${userId}/suspend`, { method: "POST", body: JSON.stringify({ reason }) }),

  // ---- FIL (2026-11-08): Files panel reference check + delete. Append-only. ----
  assetReferences: (id: string) => api<{ references: { workflowId: string; name: string }[] }>(`/api/studio/assets/${id}/references`),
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

// ---- billing v2 (actual backend shapes; UI surfaces backend errors verbatim, no fallbacks) ----
export type BillingBalance = {
  balance: { balance: number; lots?: unknown[]; canGenerate?: boolean } & Record<string, unknown>;
  plan?: { planKey: string; storageQuotaBytes?: number; activeUntil?: string | null; cancelAtPeriodEnd?: boolean } | null;
};
export type BillingCatalog = {
  packs: { key: string; nameJa: string; priceJpy: number; credits: number; available?: boolean; purchaseNote?: string }[];
  plans: { key: string; nameJa: string; priceJpy: number; creditsPerMonth: number; storageQuotaBytes: number; creditsApproximate?: boolean; available?: boolean; purchaseNote?: string }[];
  creditYen?: number;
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
};
export type CreatorImpact = {
  impact: { usageCredits: number; usageNominalYen: number; usageUsers: number; views: number; viewUsers: number; salesCount: number; salesCredits: number };
};
export type CreatorEarnings = {
  creator: { balanceTenthsJpy: number; connectDetailsSubmitted: boolean; connectAccountExists?: boolean; connectRequirementsDue?: boolean | null; connectRestricted?: boolean | null; connectPayoutsEnabled?: boolean | null; connectStatusLive?: boolean; entries?: unknown[]; cashTenthsJpy?: number | null; cashHeldTenthsJpy?: number; cashWithdrawableTenthsJpy?: number; cashNextReleaseAt?: string | null; usageRewardTenthsJpy?: number | null; usageRewardHeldTenthsJpy?: number | null };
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

export const billing = {
  balance: () => api<BillingBalance>("/api/studio/billing/balance"),
  catalog: () => api<BillingCatalog>("/api/studio/billing/catalog"),
  checkout: (itemKey: string, returnTo?: string) =>
    api<{ checkout: { id: string; url: string | null; clientSecret: string | null; publishableKey: string | null } }>("/api/studio/billing/checkout", { method: "POST", body: JSON.stringify({ item: itemKey, ...(returnTo ? { returnTo } : {}) }) }),
  // PAY: free card registration (setup-mode checkout) for users with a completed purchase.
  cardSetup: (returnTo?: string) =>
    api<{ checkout: { id: string; url: string | null; clientSecret: string | null; publishableKey: string | null } }>("/api/studio/billing/card-setup", { method: "POST", body: JSON.stringify({ ...(returnTo ? { returnTo } : {}) }) }),
  purchaseWorkflow: (workflowId: string) =>
    api<{ purchase: { id: string; status: string } }>(`/api/studio/billing/purchases`, { method: "POST", body: JSON.stringify({ workflowId }) }),
  // Real-money workflow checkout (user 2026-11-04). Returns a Stripe checkout URL; the UI
  // navigates there. Server errors (price unset, policy unconfirmed, purchase in flight)
  // surface verbatim.
  order: (orderId: string) =>
    api<{ order: { id: string; workflowId: string; status: string; amountMinor: number; currency: string }; purchased: boolean }>(`/api/studio/billing/orders/${orderId}`),
  workflowCheckout: (workflowId: string) =>
    api<{ checkout: { orderId: string; id: string; url: string | null } }>(`/api/studio/billing/workflow-checkout`, { method: "POST", body: JSON.stringify({ workflowId }) }),
  creatorEarnings: () => api<CreatorEarnings>("/api/studio/billing/creator/earnings"),
  creatorImpact: () => api<CreatorImpact>("/api/studio/billing/creator/impact"),
  creatorConnectLink: () => api<{ connect: { accountId: string; onboardingUrl: string; clientSecret?: string | null; embeddedMode?: "onboarding" | "management"; publishableKey?: string | null } }>("/api/studio/billing/creator/connect", { method: "POST" }),
  // CRH
  history: (cursor?: string | null) =>
    api<CreditHistory>("/api/studio/billing/history" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : "")),
};

export const fmtCredits = (n: number) => `${n.toLocaleString("ja-JP")} ${i18n.t("クレジット")}`;
export const fmtYen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
