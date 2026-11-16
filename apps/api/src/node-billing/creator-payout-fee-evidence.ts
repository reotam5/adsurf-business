/**
 * Provider-backed ACTUAL fee evidence for creator payout transfers (BIL #12).
 *
 * WHY THIS IS POST-COMMIT ONLY: CreatorSendingFeeGate.getVerifiedFee is called
 * BEFORE the provider transfer call (creator-payouts.ts), but Stripe exposes
 * the actual fee only AFTER the transfer posts, on its balance transaction
 * (docs.stripe.com/api/balance_transactions/object: fee + fee_details;
 * net = amount - fee). No pre-commit quote exists for Connect transfers:
 * the Transfers API has no preview endpoint, cross-border payout fees are
 * published only as rate cards that depend on recipient location
 * (docs.stripe.com/connect/connect-cross-border-payouts -> Connect payout
 * pricing), and the only fee-preview surface (Treasury Payout Intents /
 * OutboundPaymentQuote) is Treasury financial-accounts scope, a different
 * product, and private preview. This module therefore deliberately does NOT
 * implement CreatorSendingFeeGate: a pre-commit gate cannot be backed by
 * provider actuals, and an estimate is invalid evidence per
 * creator-payout-accounting.ts.
 *
 * EXACT OBJECT CONTRACT (verified against the official API reference, not
 * assumed): the Balance Transaction object's full attribute set is
 * id/object/amount/available_on/created/currency/description/exchange_rate/
 * fee/fee_details/net/reporting_category/source/status/type - it carries NO
 * livemode (docs.stripe.com/api/balance_transactions/object, incl. the
 * reference example object). Mode is therefore bound through the TRANSFER,
 * which does carry livemode (docs.stripe.com/api/transfers/object) and is
 * verified against the caller's durable expected mode; the balance
 * transaction is bound by the transfer's balance_transaction pointer plus
 * its own source back-pointer. Never read a mode off the balance transaction.
 * fee_details entries are {amount, application, currency, description, type};
 * only amount/currency/type/description are consumed. The platform-side
 * transfer leg is a DEBIT: negative amount, fee assessed positive,
 * net = amount - fee, type 'transfer' (all per the reference example).
 *
 * FEE INCIDENCE this distinguishes (do not conflate):
 * - platform -> connected TRANSFER fee: assessed on the PLATFORM's balance
 *   transaction for the transfer. fee > 0 here is the provider's actual
 *   platform-side sending fee ("platform_withheld" semantics).
 * - connected -> bank PAYOUT fee: lives on the CONNECTED account's own
 *   balance, and under the public Connect "you handle pricing" model
 *   (0.25% + 25c per payout sent) Stripe bills the platform MONTHLY IN
 *   ARREARS on total payout volume (stripe.com/connect/pricing) - never a
 *   per-transfer, pre-commit, or per-payout attributable provider record.
 *   This adapter does not and cannot evidence it.
 * - The account's ACTUAL contracted schedule may differ from public pricing
 *   (account contract != public rate card). That schedule is an external
 *   contract input only the owner can supply; this adapter evidences actuals,
 *   never schedules.
 *
 * No money movement, no provider writes: retrieve-only.
 */

import { BillingError } from "./errors.js";

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const asNonemptyString = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;
const asSafeInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;

function invalid(why: string): never {
  throw new BillingError("payout_fee_evidence_invalid", `送金手数料の証跡を確認できません (${why})。`, 503);
};

export interface TransferFeeDetail {
  amountMinor: number;
  currency: string;
  type: string;
  description: string | null;
}

/**
 * 'assessed': the provider charged an actual fee on the platform's transfer
 *   balance transaction (platform_withheld semantics; feeMinor > 0).
 * 'none_evidenced': the platform's transfer balance transaction carries a ZERO
 *   fee. This is NOT "the sending fee is $0": any payout-volume fee billed in
 *   arrears, or a connected-side deduction, is invisible to this evidence.
 *   Callers must never render it as a $0 sending fee.
 */
export interface VerifiedTransferFeeEvidence {
  transferId: string;
  balanceTransactionId: string;
  currency: "USD";
  grossMinor: number;          // absolute outgoing amount on the platform balance
  feeMinor: number;            // actual provider fee on THIS balance transaction
  netMinor: number;            // amount - fee as reported AND verified by arithmetic
  platformFee: "assessed" | "none_evidenced";
  feeDetails: TransferFeeDetail[];
  balanceStatus: "available" | "pending";
  livemode: boolean;           // provenance: the bound TRANSFER's livemode (not the BT's)
}

/** The fee has not posted to a balance transaction yet. Never means zero. */
export type TransferFeeEvidenceResult =
  | { status: "evidenced"; evidence: VerifiedTransferFeeEvidence }
  | { status: "not_posted"; transferId: string };

/**
 * Parse + canonically bind a transfer's balance transaction. Pure; throws
 * (fails closed) on ANY violation: missing/ambiguous fields, source not bound
 * to the transfer, wrong object type, negative/mismatched amounts,
 * net != amount - fee, or an unrecognized transaction type/status. A
 * reversal/failure leg is never silently merged into the sending-fee evidence.
 * The record carries no mode field; the mode lives on the transfer (caller
 * verifies it) and is carried through as evidence metadata only.
 * bind.balanceTransactionId is the exact pointer the transfer named: the
 * retrieved object's id must equal it.
 */
export function parseTransferFeeEvidence(balanceTransaction: unknown, bind: { transferId: string; balanceTransactionId: string; livemode: boolean }): VerifiedTransferFeeEvidence {
  const b = asRecord(balanceTransaction) ?? invalid("shape");
  if (b.object !== "balance_transaction") invalid("object");
  const id = asNonemptyString(b.id) ?? invalid("id");
  // The retrieved object must be EXACTLY the one the transfer's pointer named:
  // an id substitution is never a match.
  if (id !== bind.balanceTransactionId) invalid("id_binding");
  const sourceRaw = b.source;
  const sourceId = asNonemptyString(sourceRaw) ?? asNonemptyString(asRecord(sourceRaw)?.id) ?? invalid("source");
  if (sourceId !== bind.transferId) invalid("source_binding");
  const currency = asNonemptyString(b.currency)?.toUpperCase() ?? invalid("currency");
  if (currency !== "USD") invalid("currency");
  if (b.type !== "transfer") invalid(`type:${String(b.type)}`);
  const amount = asSafeInt(b.amount) ?? invalid("amount");
  const fee = asSafeInt(b.fee) ?? invalid("fee");
  const net = asSafeInt(b.net) ?? invalid("net");
  // Platform-side transfer leg is a DEBIT (negative amount). fee is assessed
  // positive. net === amount - fee is the provider's own invariant; verify it.
  if (amount >= 0 || fee < 0 || net !== amount - fee) invalid("arithmetic");
  const status = asNonemptyString(b.status);
  if (status !== "available" && status !== "pending") invalid(`status:${String(b.status)}`);
  const detailsRaw = b.fee_details;
  if (!Array.isArray(detailsRaw)) invalid("fee_details");
  let detailSum = 0;
  const feeDetails: TransferFeeDetail[] = detailsRaw.map((d) => {
    const r = asRecord(d) ?? invalid("fee_detail_shape");
    const da = asSafeInt(r.amount);
    const dc = asNonemptyString(r.currency)?.toUpperCase();
    const dt = asNonemptyString(r.type);
    if (da === null || da < 0 || dc !== "USD" || !dt) invalid("fee_detail_fields");
    detailSum += da;
    return { amountMinor: da, currency: "USD", type: dt, description: asNonemptyString(r.description) };
  });
  if (detailSum !== fee) invalid("fee_detail_sum"); // the listed details must explain the whole fee
  return {
    transferId: bind.transferId,
    balanceTransactionId: id,
    currency: "USD",
    grossMinor: -amount,
    feeMinor: fee,
    netMinor: net,
    platformFee: fee > 0 ? "assessed" : "none_evidenced",
    feeDetails,
    balanceStatus: status,
    livemode: bind.livemode,
  };
}

/** Minimal structural subset of the Stripe SDK this adapter uses (injectable). */
export interface StripeFeeEvidenceLike {
  transfers: {
    retrieve(id: string): Promise<unknown>;
  };
  balanceTransactions: {
    retrieve(id: string): Promise<unknown>;
  };
}

export interface TransferFeeEvidenceClient {
  getTransferFeeEvidence(transferId: string, expectedLivemode: boolean): Promise<TransferFeeEvidenceResult>;
}

export function makeTransferFeeEvidenceClient(stripe: StripeFeeEvidenceLike): TransferFeeEvidenceClient {
  return {
    async getTransferFeeEvidence(transferId: string, expectedLivemode: boolean): Promise<TransferFeeEvidenceResult> {
      if (!transferId) invalid("transfer_id");
      if (typeof expectedLivemode !== "boolean") invalid("expected_livemode");
      const t = asRecord(await stripe.transfers.retrieve(transferId)) ?? invalid("transfer_shape");
      if (t.object !== "transfer") invalid("transfer_object");
      if (asNonemptyString(t.id) !== transferId) invalid("transfer_binding");
      // The TRANSFER carries the mode (docs.stripe.com/api/transfers/object);
      // it must equal the caller's durable expected mode for this payout.
      if (t.livemode !== expectedLivemode) invalid("transfer_livemode");
      // Transfer.balance_transaction is the expandable pointer to the platform's
      // balance impact (docs.stripe.com/api/transfers/object). Absent means the
      // fee has NOT posted yet - a pending state, never a zero fee.
      const bt = asNonemptyString(t.balance_transaction) ?? asNonemptyString(asRecord(t.balance_transaction)?.id);
      if (!bt) return { status: "not_posted", transferId };
      const txn = await stripe.balanceTransactions.retrieve(bt);
      return { status: "evidenced", evidence: parseTransferFeeEvidence(txn, { transferId, balanceTransactionId: bt, livemode: expectedLivemode }) };
    },
  };
}
