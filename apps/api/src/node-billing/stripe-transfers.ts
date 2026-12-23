/**
 * Stripe Transfers adapter for AdSurf creator cash payouts.
 *
 * Documented provider semantics this module relies on (Stripe docs):
 * - Transfers debit the platform's AVAILABLE balance; exceeding it errors
 *   (docs.stripe.com/connect/separate-charges-and-transfers). Shortfall is a
 *   retryable state, never a payout failure.
 * - Idempotency: Stripe saves idempotency-key results for a documented minimum
 *   of 24 hours (docs.stripe.com/api/idempotent_requests). A create retry with
 *   the SAME key inside the window returns the original instead of double
 *   paying. Beyond the window a resend may execute again, so replay is bounded
 *   in creator-payouts.ts (REPLAY_WINDOW_MS = 24h, conservative).
 * - FX on transfers is native: conversion happens when the platform balance
 *   currency differs from the connected account's balance currency
 *   (docs.stripe.com/connect/currencies).
 * - Reversals: a transfer can be reversed while the connected account still
 *   holds the balance; transfer.reversed + transfer.reversals carry the state
 *   (docs.stripe.com/api/transfers/object).
 * - Cross-border transfers CA<->US on the payments balance are supported for
 *   full-service-agreement connected accounts; recipient-agreement accounts
 *   are excluded (docs.stripe.com/connect/connect-cross-border-payouts,
 *   /connect/service-agreement-types).
 *
 * Outcome honesty: a create error (including balance_insufficient) NEVER marks
 * a payout failed here. Callers treat every error as outcome-unknown and
 * reconcile via retrieve with canonical binding before any state change.
 */

import { randomUUID } from "node:crypto";
import { BillingError } from "./errors.js";

export class StripeTransferRejected extends Error {
  constructor(
    readonly stripeCode: string,
    detail?: string,
  ) {
    super(detail ? `stripe_transfer_rejected:${stripeCode}: ${detail}` : `stripe_transfer_rejected:${stripeCode}`);
  }
}

export interface TransferView {
  id: string | null;
  amountMinor: number | null; // integer minor units of `currency`
  currency: string | null; // uppercased by parser
  destinationAccount: string | null;
  reversed: boolean;
  reversedMinor: number; // sum of verified bound reversal entries (0 when none; untrusted when hasUnparseableReversal)
  amountReversedMinor: number | null; // canonical transfer.amount_reversed
  hasUnparseableReversal: boolean;
  livemode: boolean | null;
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const asNonemptyString = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

const asSafeInt = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

/**
 * Parse a Stripe transfer object (retrieve or create response). Pure; never
 * throws. Canonical binding fields the caller MUST require non-null before
 * trusting any outcome: id, amountMinor, currency, destinationAccount.
 */
export function parseTransfer(json: unknown): TransferView {
  const t = asRecord(json);
  const parentId = asNonemptyString(t?.id);
  const parentCurrency = asNonemptyString(t?.currency)?.toUpperCase() ?? null;
  const reversals = asRecord(t?.reversals);
  const data = Array.isArray(reversals?.data) ? (reversals!.data as unknown[]) : [];
  const amountReversedMinor = asSafeInt(t?.amount_reversed);
  let reversedMinor = 0;
  let hasUnparseableReversal = false;
  // The embedded list is ONE page. Unseen pages (has_more) mean we cannot know
  // the true reversed total - conservative: flag it, callers retain/unknown.
  if (reversals?.has_more === true) hasUnparseableReversal = true;
  // Canonical reconciliation: amount_reversed is the provider's authoritative
  // reversed total (a partial reversal can have reversed=false). Missing field,
  // a positive total with no list, or a list sum that disagrees with it all
  // mean we cannot verify the true state - flag, never treat absence as zero.
  if (amountReversedMinor === null || amountReversedMinor < 0) hasUnparseableReversal = true;
  if (reversals === null && (amountReversedMinor ?? 0) > 0) hasUnparseableReversal = true;
  const seenReversalIds = new Set<string>();
  for (const r of data) {
    const rec = asRecord(r);
    const amount = asSafeInt(rec?.amount);
    const id = asNonemptyString(rec?.id);
    const currency = asNonemptyString(rec?.currency)?.toUpperCase() ?? null;
    const parent = asNonemptyString(rec?.transfer);
    // Canonical binding is REQUIRED, never conditional: every entry must carry
    // a nonnegative safe-int amount, its own unique id, a currency that equals
    // the parent's, and a transfer pointer that equals the parent's id. A
    // missing field is a violation, not a pass; a duplicate id means the list
    // cannot be trusted to sum. Any violation poisons the whole sum - flag,
    // never guess.
    if (
      amount === null ||
      amount < 0 ||
      id === null ||
      seenReversalIds.has(id) ||
      currency === null ||
      parentCurrency === null ||
      currency !== parentCurrency ||
      parent === null ||
      parentId === null ||
      parent !== parentId
    ) {
      hasUnparseableReversal = true;
      continue;
    }

    seenReversalIds.add(id);
    reversedMinor += amount;
  }

  if (
    !hasUnparseableReversal &&
    reversals !== null &&
    amountReversedMinor !== null &&
    reversedMinor !== amountReversedMinor
  ) {
    hasUnparseableReversal = true; // list complete but disagrees with the canonical total
  }

  return {
    id: asNonemptyString(t?.id),
    amountMinor: asSafeInt(t?.amount),
    currency: asNonemptyString(t?.currency)?.toUpperCase() ?? null,
    destinationAccount: asNonemptyString(t?.destination),
    reversed: t?.reversed === true,
    reversedMinor,
    amountReversedMinor: amountReversedMinor !== null && amountReversedMinor >= 0 ? amountReversedMinor : null,
    hasUnparseableReversal,
    livemode: typeof t?.livemode === "boolean" ? t.livemode : null,
  };
}

/** Provider-grounded platform identity (R3). The v1 Account object carries
 * no livemode field, so mode is NOT asserted here - the lane's expected mode
 * binds separately (creator-payouts.ts). */
export interface PlatformIdentity {
  accountId: string | null;
  country: string | null; // provider platform account country, lowercased
}

/** Immutable execution descriptor of ONE bound lane (R3 v2): minted from a
 * SINGLE resolved SDK client; every provider read/write of the lane goes
 * through that same client, so these identity facts ARE the executing
 * transport's facts - not a separate read that could observe a different
 * key after rotation. transportId is a log-correlation nonce ONLY: the
 * binding mechanism is the closure over one resolved client; the nonce
 * itself proves nothing and is never persisted as evidence. */
export interface ExecutionDescriptor {
  transportId: string;
  platformAccountId: string;
  platformCountry: string;
  expectedLivemode: boolean;
}

export type V2AccountFetch = (accountId: string) => Promise<unknown>;

export interface BoundTransferExecution {
  descriptor: ExecutionDescriptor;
  createTransfer(args: {
    amountMinor: number;
    currency: string;
    destinationAccount: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<TransferView>;
  retrieveTransfer(id: string): Promise<TransferView>;
  /** The bound lane's v1 accounts surface + v2 fetcher: evidence reads that
   * must share the executing credential (HIS R3 review) use these, never a
   * separately-resolved key. */
  accounts: StripeLike["accounts"];
  fetchV2: V2AccountFetch;
}

export interface TransferClient {
  /** Resolve the concrete SDK client ONCE and bind identity + execution to
   * it. Fails closed (payout_route_unverifiable) when the executing key's
   * own account identity is unreadable. */
  bindExecution(expectedLivemode: boolean): Promise<BoundTransferExecution>;
}

/** Minimal structural subset of the Stripe SDK we use (injectable for tests). */
export interface StripeLike {
  transfers: {
    create(params: Record<string, unknown>, opts: { idempotencyKey: string }): Promise<unknown>;
    retrieve(id: string): Promise<unknown>;
  };
  accounts: {
    /** No-arg: the account of the API key in use. With an id: that account. */
    retrieve(id?: string): Promise<unknown>;
  };
}

/** A bound lane source: the SDK surfaces PLUS a v2 fetcher built from the
 * SAME credential resolution. */
export interface StripeLaneSource extends StripeLike {
  fetchV2: V2AccountFetch;
}

export type StripeClientResolver = () => Promise<StripeLaneSource>;

const stripeErrorCode = (e: unknown): string => {
  const rec = asRecord(e);
  return asNonemptyString(rec?.code) ?? asNonemptyString(asRecord(rec?.raw)?.code) ?? "unknown";
};

export function makeTransferClient(getClient: StripeClientResolver): TransferClient {
  return {
    async bindExecution(expectedLivemode) {
      if (typeof expectedLivemode !== "boolean") {
        throw new BillingError("payout_route_unverifiable", "送金ルートを確認できません。", 503);
      }

      // ONE resolution: the identity read and every later create/retrieve of
      // this bound lane share this exact SDK client instance.
      const client = await getClient();
      let acctRaw: unknown;
      try {
        acctRaw = await client.accounts.retrieve();
      } catch (e) {
        throw new StripeTransferRejected(stripeErrorCode(e), e instanceof Error ? e.message : undefined);
      }

      const a = asRecord(acctRaw);
      const platformAccountId = asNonemptyString(a?.id);
      const platformCountry = asNonemptyString(a?.country)?.toLowerCase() ?? null;
      if (!platformAccountId || !platformCountry || !/^[a-z]{2}$/.test(platformCountry)) {
        throw new BillingError("payout_route_unverifiable", "送金ルートを確認できません (platform identity)。", 503);
      }

      const descriptor: ExecutionDescriptor = {
        transportId: randomUUID(),
        platformAccountId,
        platformCountry,
        expectedLivemode,
      };
      return {
        descriptor,
        accounts: client.accounts,
        fetchV2: client.fetchV2,
        async createTransfer(args) {
          try {
            const raw = await client.transfers.create(
              {
                amount: args.amountMinor,
                currency: args.currency.toLowerCase(),
                destination: args.destinationAccount,
                metadata: args.metadata,
              },
              { idempotencyKey: args.idempotencyKey },
            );
            return parseTransfer(raw);
          } catch (e) {
            throw new StripeTransferRejected(stripeErrorCode(e), e instanceof Error ? e.message : undefined);
          }
        },
        async retrieveTransfer(id) {
          try {
            return parseTransfer(await client.transfers.retrieve(id));
          } catch (e) {
            throw new StripeTransferRejected(stripeErrorCode(e), e instanceof Error ? e.message : undefined);
          }
        },
      };
    },
  };
}
