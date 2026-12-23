/**
 * Post-commit EXECUTED-route verification for creator payouts (R3 v2).
 *
 * Scope honesty (HIS R3 reviews, 2026-11-15):
 * - DIAGNOSTIC ONLY. A post-hoc check cannot prevent a transfer that already
 *   executed, and it NEVER changes the payout's canonical provider status:
 *   unknown route evidence is NOT an unknown money outcome. Callers persist
 *   the outcome to the dedicated route_check columns and escalate mismatches;
 *   succeeded stays succeeded.
 * - The comparison scope is ROUTE IDENTITY ONLY (platform account+country,
 *   connect account, destination country, currency, amount, livemode). FX is
 *   EXCLUDED from the match scope and reported as a separate three-valued
 *   state; a route 'match' never claims anything about conversion.
 * - FX is never inferred. A country classification says nothing about
 *   conversion, and a null balance-transaction exchange_rate is evidence
 *   ONLY about the platform leg. The exchange_rate field is parsed here as
 *   a SEPARATE validated bound field (creator-payout-fee-evidence.ts
 *   deliberately does not consume it). A MISSING field is 'unreadable',
 *   never 'no conversion'.
 * - Retrieve-only: no provider writes, no money movement.
 */

import { BillingError } from "./errors.js";
import { parseTransfer, type TransferView, type PlatformIdentity } from "./stripe-transfers.js";
import { makeVerifiedPayoutRouteContext, parseStoredRouteSnapshot } from "./creator-payout-accounting.js";
import type { V2AccountFetcher } from "./creator-payout-account-gate.js";

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const asNonemptyString = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** Platform-leg FX evidence: a positive finite rate; null ONLY when the
 * provider explicitly records exchange_rate:null; 'unreadable' for any
 * missing/mismatched/unexpected shape. */
export type PlatformLegFx = number | null | "unreadable";

export type FxState = "platform_leg_converted" | "no_platform_leg_conversion" | "unknown";

const fxStateOf = (rate: PlatformLegFx): FxState =>
  rate === "unreadable" ? "unknown" : rate === null ? "no_platform_leg_conversion" : "platform_leg_converted";

/** Parse ONLY the bound exchange_rate off the exact balance transaction the
 * transfer points at. Full shape validation (HIS R3 review): object type,
 * id, source back-pointer and currency must all match the binding; any
 * missing or unexpected field is 'unreadable', never silently 'none'. */
export function parseBoundExchangeRate(
  balanceTransaction: unknown,
  bind: { transferId: string; balanceTransactionId: string; currency: string },
): PlatformLegFx {
  const b = asRecord(balanceTransaction);
  if (!b) return "unreadable";
  if (b.object !== "balance_transaction") return "unreadable";
  if (asNonemptyString(b.id) !== bind.balanceTransactionId) return "unreadable";
  if (asNonemptyString(b.source) !== bind.transferId) return "unreadable";
  if (asNonemptyString(b.currency)?.toUpperCase() !== bind.currency.toUpperCase()) return "unreadable";
  if (!("exchange_rate" in b)) return "unreadable";
  const xr = b.exchange_rate;
  if (xr === null) return null;
  return typeof xr === "number" && Number.isFinite(xr) && xr > 0 ? xr : "unreadable";
}

export interface ExecutedRouteEvidence {
  transferId: string;
  transfer: TransferView;
  /** Fresh provider v2 identity country of the destination account,
   * lowercase, bound to the requested account id; null when unreadable
   * (never treated as a match). */
  destinationCountry: string | null;
  /** Retrieval-time platform identity read through the SAME client surface;
   * null when unreadable. */
  platformIdentity: PlatformIdentity | null;
  /** v2 account livemode, bound to the requested account id; null when
   * unreadable. Compared against the row's expected mode: a mode mismatch
   * or a missing mode is unknown/mismatch, never silently a match. */
  destinationLivemode: boolean | null;
  platformLegExchangeRate: PlatformLegFx;
  balanceTransactionId: string | null;
}

export type RouteCheckOutcome = "match" | "mismatch" | "unknown";

export interface RouteCheckResult {
  outcome: RouteCheckOutcome;
  /** Precise naming of what 'match' covers - FX is never inside it. */
  scope: string;
  fxState: FxState;
  mismatches: string[];
  detail: string;
  snapshotVersion: number | null;
}

/** Compare executed evidence against the payout's RECORDED route snapshot.
 * The stored snapshot is parsed, version-checked and fully re-validated; its
 * fingerprint is RE-DERIVED, never trusted. A null recorded snapshot is
 * 'unknown' (never a match). Never mutates anything; the caller persists. */
export function compareExecutedRoute(
  recorded: {
    transferRoute: string | null;
    transferId: string; // recorded row's bound transfer
    stripeConnectAccountId: string; // recorded row's destination account
    destinationCountry: string | null; // recorded row's persisted country
    transferAmountMinor: number;
    transferCurrency: string;
    expectedLivemode: boolean;
  },
  ev: ExecutedRouteEvidence,
): RouteCheckResult {
  const fxState = fxStateOf(ev.platformLegExchangeRate);
  const stored = parseStoredRouteSnapshot(recorded.transferRoute);
  if (!stored) {
    return {
      outcome: "unknown",
      scope: "none (recorded route snapshot absent/unreadable)",
      fxState,
      mismatches: [],
      snapshotVersion: null,
      detail: `route unknown: recorded route snapshot absent/unreadable; FX: ${fxState}`.slice(0, 480),
    };
  }

  const scope = `route identity only: platform account+country, connect account, destination country, currency, amount, livemode (snapshot v${stored.v}); FX excluded, reported separately`;
  const mismatches: string[] = [];
  let unknown = false;
  const field = (name: string, actual: string | number | boolean | null, expected: string | number | boolean) => {
    if (actual === null) unknown = true;
    else if (actual !== expected) mismatches.push(name);
  };
  // Exact named binding (HIS R3 review): the retrieved transfer must BE the
  // recorded one - a wrong transfer with matching amount/account/currency is
  // never a route match.
  field("transfer_id", ev.transfer.id, recorded.transferId);
  field("account", ev.transfer.destinationAccount, stored.connectAccountId);
  field("row_account", ev.transfer.destinationAccount, recorded.stripeConnectAccountId);
  field("amount", ev.transfer.amountMinor, recorded.transferAmountMinor);
  field("currency", ev.transfer.currency, recorded.transferCurrency.toUpperCase());
  // Snapshot-vs-row consistency (HIS R3 review): the recorded route snapshot
  // must describe the SAME facts the money row recorded.
  if (stored.currency !== recorded.transferCurrency.toUpperCase()) mismatches.push("snapshot_currency");
  if (stored.connectAccountId !== recorded.stripeConnectAccountId) mismatches.push("snapshot_account");
  // A missing recorded country is INCOMPLETE row evidence: unknown, never a
  // match from fresh v2 country + snapshot alone (HIS R3 review). New
  // commits always persist it.
  if (recorded.destinationCountry === null) unknown = true;
  else if (recorded.destinationCountry !== stored.destinationCountry) mismatches.push("snapshot_country");
  field("livemode", ev.transfer.livemode, recorded.expectedLivemode);
  field("destination_mode", ev.destinationLivemode, recorded.expectedLivemode);
  field("destination_country", ev.destinationCountry, stored.destinationCountry);
  field("platform_account", ev.platformIdentity?.accountId ?? null, stored.platformAccountId);
  field("platform_country", ev.platformIdentity?.country ?? null, stored.platformCountry);
  // Fingerprint integrity: with COMPLETE, non-conflicting evidence, re-derive
  // the executing fingerprint from the evidence fields and require equality
  // with the recorded snapshot's derived fingerprint.
  let fingerprintNote = "fingerprint not re-derived (incomplete/conflicting evidence)";
  if (!unknown && mismatches.length === 0) {
    // Derive from the ACTUAL evidence values (never stored values
    // substituted for evidence); a non-USD executed currency yields no
    // context, which is itself a fingerprint mismatch.
    const executing = makeVerifiedPayoutRouteContext({
      platformAccountId: ev.platformIdentity!.accountId,
      platformCountry: ev.platformIdentity!.country,
      connectAccountId: ev.transfer.destinationAccount,
      destinationCountry: ev.destinationCountry,
      currency: ev.transfer.currency,
      livemode: recorded.expectedLivemode,
    });
    if (!executing || executing.fingerprint !== stored.fingerprint) {
      mismatches.push("fingerprint");
      fingerprintNote = "fingerprint MISMATCH (record integrity)";
    } else {
      fingerprintNote = "fingerprint re-derived and equal";
    }
  }

  const outcome: RouteCheckOutcome = mismatches.length > 0 ? "mismatch" : unknown ? "unknown" : "match";
  const detail =
    `v${stored.v} ${outcome} [${scope}]${mismatches.length ? " mismatch: " + mismatches.join(",") : ""}${unknown ? "; some evidence unreadable" : ""}; ${fingerprintNote}; FX: ${fxState}`.slice(
      0,
      480,
    );
  return { outcome, scope, fxState, mismatches, detail, snapshotVersion: stored.v };
}

/** Injectable provider surface; the caller passes ONE resolved client so the
 * transfer, balance-transaction and platform-identity reads share it. */
export interface RouteEvidenceLike {
  transfers: { retrieve(id: string): Promise<unknown> };
  balanceTransactions: { retrieve(id: string): Promise<unknown> };
  accounts: { retrieve(): Promise<unknown> };
}

export interface RouteEvidenceClient {
  getExecutedRouteEvidence(transferId: string, destinationAccount: string): Promise<ExecutedRouteEvidence>;
}

export function makeRouteEvidenceClient(stripe: RouteEvidenceLike, fetchV2: V2AccountFetcher): RouteEvidenceClient {
  const invalid = (why: string): never => {
    throw new BillingError("payout_route_unverifiable", `送金ルートを確認できません (${why})。`, 503);
  };
  return {
    async getExecutedRouteEvidence(transferId, destinationAccount) {
      if (!transferId || !destinationAccount) invalid("binding");
      const raw = await stripe.transfers.retrieve(transferId);
      const transfer = parseTransfer(raw);
      let platformIdentity: PlatformIdentity | null = null;
      try {
        const a = asRecord(await stripe.accounts.retrieve());
        const accountId = asNonemptyString(a?.id);
        const country = asNonemptyString(a?.country)?.toLowerCase() ?? null;
        platformIdentity = accountId && country && /^[a-z]{2}$/.test(country) ? { accountId, country } : null;
      } catch {
        platformIdentity = null;
      } // unreadable identity -> 'unknown', never a match

      let destinationCountry: string | null = null;
      let destinationLivemode: boolean | null = null;
      try {
        const v2r = asRecord(await fetchV2(destinationAccount));
        // Bound read: the response must name the account we asked for; an
        // unbound or foreign identity is unreadable, never a match.
        const boundId = asNonemptyString(v2r?.id);
        const cc = asNonemptyString(asRecord(v2r?.identity)?.country)?.toLowerCase() ?? null;
        destinationCountry = boundId === destinationAccount && cc !== null && /^[a-z]{2}$/.test(cc) ? cc : null;
        destinationLivemode =
          boundId === destinationAccount && typeof v2r?.livemode === "boolean" ? v2r.livemode : null;
      } catch {
        destinationCountry = null;
        destinationLivemode = null;
      } // unreadable -> 'unknown', never a match

      const bt =
        asNonemptyString(asRecord(raw)?.balance_transaction as unknown as string) ??
        asNonemptyString(asRecord(asRecord(raw)?.balance_transaction)?.id);
      let platformLegExchangeRate: PlatformLegFx = "unreadable";
      if (bt && transfer.currency) {
        // A FAILED BT read is FX-unknown, never a thrown abort: the route
        // evidence stays available and still persists (HIS R3 review point 3).
        try {
          platformLegExchangeRate = parseBoundExchangeRate(await stripe.balanceTransactions.retrieve(bt), {
            transferId,
            balanceTransactionId: bt,
            currency: transfer.currency,
          });
        } catch {
          platformLegExchangeRate = "unreadable";
        }
      }

      return {
        transferId,
        transfer,
        destinationCountry,
        destinationLivemode,
        platformIdentity,
        platformLegExchangeRate,
        balanceTransactionId: bt,
      };
    },
  };
}
