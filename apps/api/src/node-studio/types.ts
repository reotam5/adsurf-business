// Shared Node Studio types + error shape. Route/response contract follows
// docs/node-studio/coordination.md (prefix /api/studio).
import type { PromptReferences } from "./reference-mentions.js";
export type StudioNodeData = {
  label: string;
  kind: string;
  modelId?: string;
  prompt?: string;
  promptReferences?: PromptReferences;
  parameters?: Record<string, unknown>;
  assetId?: string;
};

export type StudioNode = { id: string; type: string; position: { x: number; y: number }; data: StudioNodeData };

export type StudioEdge = { id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string };

export type StudioGraph = { nodes: StudioNode[]; edges: StudioEdge[] };

// Workflows are shared without a sale. No currency or cash-price contract remains.
export type WorkflowSale = { mode: "free"; currency: null; status: "unavailable"; note?: string | null };

export type WorkflowFull = {
  id: string;
  shareId?: string | null;
  name: string;
  ownerId: string;
  version: number;
  graph: StudioGraph;
  visibility: string;
  priceCredits: number;
  marketplace?: {
    listingId: string | null;
    publishedVersion: number | null;
    publishedFingerprint: string | null;
    hasUnpublishedChanges: boolean;
  };
  sale: WorkflowSale;
  creatorDisplayName: string | null; // public label chosen at publish
  createdAt: string;
  updatedAt: string;
};

// Restricted metadata for shared/marketplace responses. Never contains graph,
// prompts, asset URLs or run outputs (blur is client-side only; content stays server-side).
export type WorkflowRestricted = {
  id: string;
  name: string;
  creatorDisplayName: string | null;
  visibility: string;
  priceCredits: number;
  sale: WorkflowSale;
  nodeCount: number;
  createdAt: string;
  updatedAt: string;
};

export type SharedAccess = "anonymous" | "purchase_required" | "granted";

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "recovery_required";

export type RunDto = {
  resultActions?: { id: string; label: string }[];
  id: string;
  workflowId: string;
  nodeId: string;
  status: RunStatus;
  output?: unknown;
  error?: string;
  creditsCharged: number;
  createdAt: string;
  composePaused?: boolean;
  stale?: boolean;
  modelId?: string | null;
  usagePending?: boolean;
  storageBlocked?: boolean;
  providerCreditsProvenance?: string | null; // provider_rendered | derived_token_rates - UI must not show derived as provider-billed
  billingStatus?: string; // none | authorized | settled | refunded | pending_usage | reconcile - UI labels real money state, no faux refunds
};

export class StudioError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// VED (HIS v11 follow-through): VedVersionConflictError carries currentVersion
// so the client can reload the real version instead of a -1 placeholder. The
// canonical serializer stripped it; surface it only when genuinely present.
export const studioErrorBody = (e: StudioError) => {
  const currentVersion = (e as { currentVersion?: unknown }).currentVersion;
  const currentEditRevision = (e as { currentEditRevision?: unknown }).currentEditRevision;
  const currentHistoryHead = (e as { currentHistoryHead?: unknown }).currentHistoryHead;
  return {
    error: {
      code: e.code,
      message: e.message,
      ...(typeof currentEditRevision === "string" ? { currentEditRevision } : {}),
      ...(typeof currentVersion === "number" ? { currentVersion } : {}),
      ...(typeof currentHistoryHead === "number" ? { currentHistoryHead } : {}),
    },
  };
};
