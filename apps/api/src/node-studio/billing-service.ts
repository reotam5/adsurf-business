// BillingService interface consumed by node-studio via dependency injection.
// Matches node-billing/CONTRACT.md v4 (payments worker; binding fields REQUIRED symmetric
// via lead/main 2026-11-04). Lead wires the concrete implementation from
// node-billing/helpers.js. This module never imports or edits payment code,
// and never touches the legacy credit_ledger.
//
// Semantics (grounded in Reo's originals, quoted in CONTRACT.md):
// - No credit holds/reservations (2026-11-02 15:16 user original).
// - authorizeGeneration blocks new runs only while balance < 0 (15:40 original).
// - settleGeneration charges ACTUAL provider usage ceil(KIE/5) min 1 on success,
//   possibly into negative; unknown usage -> pending_usage, never a guessed bill;
//   failed outcome -> full refund exactly once.
//
// QUOTE BINDING (v3, enforced inside payments' authorizeGeneration): every run
// MUST pass workflowId/nodeId/modelId/parametersHash from its own server-side
// context. The quote stores these at issue time; any drift -> 409 quote_mismatch.
import { StudioError } from "./types.js";

export type StudioTicketStatus = "open" | "settled" | "refunded" | "pending_usage" | "cancelled";

export type StudioBillingQuote = {
  id: string;
  credits: number;
  kieCredits: number;
  expiresAt: Date | string;
  modelId?: string;
};

export type StudioExecutionTicket = { id: string; quoteId: string; status: StudioTicketStatus };

export type StudioSettlement = {
  ticketId: string;
  status: StudioTicketStatus;
  creditsCharged: number;
  balance: number;
};

export type StudioPlanState = {
  planKey: string | null;
  storageQuotaBytes: number;
  activeUntil: Date | string | null;
  cancelAtPeriodEnd: boolean;
};

export interface BillingService {
  quoteGeneration(input: {
    userId: string;
    workflowId: string;
    nodeId: string;
    modelId: string;
    providerCredits: number;
    parametersHash: string;
    allowZeroEstimate?: boolean;
  }): Promise<{ quote: StudioBillingQuote }>; // v4: symmetric REQUIRED binding fields; allowZeroEstimate only for declared unknown-cost models
  authorizeGeneration(input: {
    userId: string;
    quoteId: string;
    idempotencyKey: string;
    workflowId: string;
    nodeId: string;
    modelId: string;
    parametersHash: string;
    expectedImageCount?: number;
  }): Promise<{ ticket: StudioExecutionTicket }>; // v4: all binding fields REQUIRED
  settleGeneration(input: {
    ticketId: string;
    outcome: "succeeded" | "failed";
    actualKieCredits?: number;
    providerRunId?: string;
    successfulImages?: number;
  }): Promise<{ settlement: StudioSettlement }>;
  hasWorkflowPurchase(userId: string, workflowId: string): Promise<boolean>;
  getPlanState(userId: string): Promise<StudioPlanState>;
}

// Fail-closed placeholder so the studio module loads before the lead wires
// node-billing: every money path returns 503 instead of guessing.
const unavailable = (): never => {
  throw new StudioError(503, "billing_unavailable", "課金モジュールがまだ接続されていません。");
};

export const unimplementedBilling: BillingService = {
  quoteGeneration: unavailable,
  authorizeGeneration: unavailable,
  settleGeneration: unavailable,
  hasWorkflowPurchase: unavailable,
  getPlanState: unavailable,
};
