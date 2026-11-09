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

// Sale facts for one workflow, derived ONLY from persisted columns. Cash mode requires an
// explicit non-null price_jpy; a legacy credit-only price is reported as legacy_credit and
// is never presented as cash-buyable or converted. status="available" means the server's
// cash checkout capability is enabled right now; "unavailable" carries an honest note.
export type WorkflowSale = {
  mode: "free" | "cash" | "legacy_credit";
  currency: "JPY" | null;
  amountJpy: number | null;
  status: "available" | "unavailable";
  note?: string | null;
};
export type WorkflowFull = {
  id: string; shareId?: string | null; name: string; ownerId: string; version: number;
  graph: StudioGraph; visibility: string; priceCredits: number;
  marketplace?:{listingId:string|null;publishedVersion:number|null;publishedFingerprint:string|null;hasUnpublishedChanges:boolean};
  sale: WorkflowSale;
  creatorDisplayName: string | null; // public label chosen at publish
  createdAt: string; updatedAt: string;
};
// Restricted metadata for shared/marketplace responses. Never contains graph,
// prompts, asset URLs or run outputs (blur is client-side only; content stays server-side).
export type WorkflowRestricted = {
  id: string; name: string; creatorDisplayName: string | null; visibility: string; priceCredits: number;
  sale: WorkflowSale;
  nodeCount: number; createdAt: string; updatedAt: string;
};
export type SharedAccess = "anonymous" | "purchase_required" | "granted";
export type RunStatus = "queued" | "running" | "succeeded" | "failed";
export type RunDto = {
  id: string; workflowId: string; nodeId: string; status: RunStatus;
  output?: unknown; error?: string; creditsCharged: number; createdAt: string;
  composePaused?: boolean;
  stale?: boolean; modelId?: string | null; usagePending?: boolean; storageBlocked?: boolean;
  kieCreditsProvenance?: string | null; // provider_rendered | derived_token_rates - UI must not show derived as provider-billed
  billingStatus?: string; // none | authorized | settled | refunded | pending_usage | reconcile - UI labels real money state, no faux refunds
};

export class StudioError extends Error {
  constructor(public statusCode: number, public code: string, message: string) { super(message); }
}
export const studioErrorBody = (e: StudioError) => ({ error: { code: e.code, message: e.message } });
