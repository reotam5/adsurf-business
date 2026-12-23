// USD-only creator payout accounting. No provider calls and no estimated fees.
import { createHash } from "node:crypto";
import { BillingError } from "./errors.js";

export interface VerifiedCreatorSendingFee {
  payoutId: string;
  currency: "USD";
  grossUsdMicros: number;
  // F3 binding: the quote must name the exact destination account and transfer
  // route it covers, not just an amount. ADAPTER CONTRACT EXTENSION. OPTIONAL
  // at the type level so an honest gate that CANNOT evidence them (e.g. the
  // owner-attested config schedule gate) still compiles - but every consumer
  // fails closed on their absence: creatorPayoutBreakdown rejects a blank/
  // missing account or route (payout_fee_unverifiable) and beginCommit
  // rejects an account mismatch before any breakdown is computed. No gate
  // may invent a placeholder account or route.
  connectAccountId?: string;
  transferRoute?: string;
  sendingFeeUsdMicros: number;
  // platform_withheld: the provider separately charges the platform the fee;
  // provider_deducted: provider deducts the fee from the transferred gross.
  collection: "platform_withheld" | "provider_deducted";
  providerReference: string;
  expiresAt: number;
  // This evidence must cover the actual outgoing creator payment, not an
  // audience purchase, Managed Payments charge, FX spread, or an estimate.
  // Rates/components may have provider-defined volume bases that are NOT the
  // adjusted gross (fee design v3: unknown bases fail closed); the gate
  // resolves the exact fee for THIS bound payment, callers never derive it.
  feeKind: "creator_sending_fee";
  // Monthly component of the owner-defined price
  // (creator-payout-monthly-fee.ts): both non-null when THIS quote charges
  // the monthly fee for monthKey, both absent/null when it does not. The
  // commit claims the (creator, monthKey) row atomically; a lost claim
  // aborts for re-quote - the fee is never silently changed or duplicated.
  monthlyUsdMicros?: number | null;
  monthlyMonthKey?: string | null;
}

/** Versioned route snapshot (R3 v2): the authoritative fields of the
 * executing transfer route. `lane` classifies recipient geography ONLY
 * (account countries equal or not) and says NOTHING about FX: country never
 * proves conversion or its absence. The fingerprint is DERIVED from these
 * fields (sha256 of the canonical tuple) - never accepted from a caller. */
export const ROUTE_SNAPSHOT_VERSION = 1 as const;

export interface PayoutRouteSnapshot {
  v: typeof ROUTE_SNAPSHOT_VERSION;
  platformAccountId: string; // executing client's own provider account id
  platformCountry: string; // provider platform account country, lowercase
  connectAccountId: string; // provider-bound destination account (fresh gate)
  destinationCountry: string; // provider v2 identity country, lowercase
  currency: "USD";
  lane: "domestic" | "cross_border";
  livemode: boolean;
}

/** Verified pre-commit route context: a validated snapshot plus its derived
 * fingerprint. Construct ONLY via makeVerifiedPayoutRouteContext /
 * parseStoredRouteSnapshot - never by object literal. The commit lane throws
 * payout_route_unverifiable BEFORE requesting any fee quote when any
 * component is unproven. */
export interface VerifiedPayoutRouteContext extends PayoutRouteSnapshot {
  fingerprint: string;
}

const ROUTE_ACCOUNT_ID = /^[A-Za-z0-9_]+$/;
const ROUTE_COUNTRY = /^[A-Za-z]{2}$/;

export function routeSnapshotFingerprint(s: PayoutRouteSnapshot): string {
  return (
    "r1:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          s.v,
          s.platformAccountId,
          s.platformCountry,
          s.connectAccountId,
          s.destinationCountry,
          s.currency,
          s.lane,
          s.livemode,
        ]),
      )
      .digest("hex")
  );
}

/** Strict bound-context validator (HIS R3 review): every authoritative field
 * is type-checked BEFORE any string method runs; lane and fingerprint are
 * DERIVED here, never trusted from the caller. Any unexpected shape fails
 * closed (null), never a cleaned-up guess. */
export function makeVerifiedPayoutRouteContext(input: unknown): VerifiedPayoutRouteContext | null {
  const r = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
  if (!r) return null;
  const platformAccountId = r.platformAccountId,
    platformCountry = r.platformCountry,
    connectAccountId = r.connectAccountId,
    destinationCountry = r.destinationCountry,
    currency = r.currency,
    livemode = r.livemode;
  if (
    typeof platformAccountId !== "string" ||
    typeof connectAccountId !== "string" ||
    typeof platformCountry !== "string" ||
    typeof destinationCountry !== "string" ||
    typeof currency !== "string" ||
    typeof livemode !== "boolean"
  )
    return null;
  if (!ROUTE_ACCOUNT_ID.test(platformAccountId) || !ROUTE_ACCOUNT_ID.test(connectAccountId)) return null;
  if (!ROUTE_COUNTRY.test(platformCountry) || !ROUTE_COUNTRY.test(destinationCountry)) return null;
  if (currency !== "USD") return null;
  const plat = platformCountry.toLowerCase();
  const dest = destinationCountry.toLowerCase();
  const snapshot: PayoutRouteSnapshot = {
    v: ROUTE_SNAPSHOT_VERSION,
    platformAccountId,
    platformCountry: plat,
    connectAccountId,
    destinationCountry: dest,
    currency: "USD",
    lane: plat === dest ? "domestic" : "cross_border",
    livemode,
  };
  return { ...snapshot, fingerprint: routeSnapshotFingerprint(snapshot) };
}

/** Persisted form: the versioned snapshot WITH its derived fingerprint, so
 * stored evidence is self-describing and re-derivable. */
export function serializeRouteSnapshot(ctx: VerifiedPayoutRouteContext): string {
  return JSON.stringify({
    v: ctx.v,
    platformAccountId: ctx.platformAccountId,
    platformCountry: ctx.platformCountry,
    connectAccountId: ctx.connectAccountId,
    destinationCountry: ctx.destinationCountry,
    currency: ctx.currency,
    lane: ctx.lane,
    livemode: ctx.livemode,
    fingerprint: ctx.fingerprint,
  });
}

/** Parse + re-validate a PERSISTED snapshot: version checked, every field
 * re-validated, lane and fingerprint RE-DERIVED from the stored fields and
 * required to agree with any stored copies. Anything else is unreadable
 * (null) - never partially trusted. */
export function parseStoredRouteSnapshot(stored: unknown): VerifiedPayoutRouteContext | null {
  if (typeof stored !== "string" || stored.length === 0 || stored.length > 2000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }

  const r = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  if (!r || r.v !== ROUTE_SNAPSHOT_VERSION) return null;
  const ctx = makeVerifiedPayoutRouteContext(r);
  if (!ctx) return null;
  if (r.lane !== undefined && r.lane !== ctx.lane) return null;
  if (r.fingerprint !== undefined && r.fingerprint !== ctx.fingerprint) return null;
  return ctx;
}

export interface CreatorSendingFeeGate {
  /** The verified route context is REQUIRED: the quote binds to THIS account
   * and route, not to an amount alone. Callers build it from fresh provider
   * evidence and throw before invoking the gate when it is unproven. */
  // feeMonthKey: the month-end runner's pinned fee month (HIS v16 review
  // point 3). Present = quote the monthly component for THAT month, never
  // the wall-clock month; absent = interactive lanes, wall-clock month.
  getVerifiedFee(
    payoutId: string,
    grossUsdMicros: number,
    route: VerifiedPayoutRouteContext,
    feeMonthKey?: string,
  ): Promise<VerifiedCreatorSendingFee>;
}

export interface CreatorPayoutBreakdown {
  grossUsdMicros: number;
  sendingFeeUsdMicros: number;
  netUsdMicros: number;
  residualUsdMicros: number;
  transferAmountMinor: number;
  transferCurrency: "USD";
  feeCollection: VerifiedCreatorSendingFee["collection"];
  feeReference: string;
  feeQuoteExpiresAt: number;
}

export function creatorPayoutBreakdown(
  payoutId: string,
  gross: number,
  fee: VerifiedCreatorSendingFee,
): CreatorPayoutBreakdown {
  const fail = () => {
    throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
  };
  if (
    !fee ||
    !Number.isSafeInteger(gross) ||
    gross <= 0 ||
    fee.payoutId !== payoutId ||
    fee.currency !== "USD" ||
    fee.grossUsdMicros !== gross ||
    fee.feeKind !== "creator_sending_fee" ||
    !fee.providerReference?.trim() ||
    !fee.connectAccountId?.trim() ||
    !fee.transferRoute?.trim() ||
    !Number.isFinite(fee.expiresAt) ||
    fee.expiresAt <= Date.now() ||
    !Number.isSafeInteger(fee.sendingFeeUsdMicros) ||
    fee.sendingFeeUsdMicros < 0 ||
    fee.sendingFeeUsdMicros >= gross ||
    !["platform_withheld", "provider_deducted"].includes(fee.collection)
  )
    return fail();
  // Monthly component coherence: both or neither, exact amount + key shape,
  // and it can never exceed the quoted total it is part of.
  const mAmt = fee.monthlyUsdMicros ?? null,
    mKey = fee.monthlyMonthKey ?? null;
  if ((mAmt === null) !== (mKey === null)) return fail();
  if (mAmt !== null && (!Number.isSafeInteger(mAmt) || mAmt < 0 || mAmt > fee.sendingFeeUsdMicros)) return fail();
  if (mKey !== null && !/^\d{4}-\d{2}$/.test(mKey)) return fail();
  if (fee.collection === "provider_deducted") {
    // The provider receives the gross: no platform-held dust exists to carry.
    // v1.1 F2 keeps the exact-cent gate on this path until the actual route
    // defines where rounding value is held and how to recover it without a
    // double collection.
    const net = gross - fee.sendingFeeUsdMicros;
    if (gross % 10000 !== 0 || net % 10000 !== 0) {
      throw new BillingError("payout_rounding_policy_unset", "端数処理の確認が必要です。", 503);
    }

    return {
      grossUsdMicros: gross,
      sendingFeeUsdMicros: fee.sendingFeeUsdMicros,
      netUsdMicros: net,
      residualUsdMicros: 0,
      transferAmountMinor: gross / 10000,
      transferCurrency: "USD",
      feeCollection: fee.collection,
      feeReference: fee.providerReference,
      feeQuoteExpiresAt: fee.expiresAt,
    };
  }

  // platform_withheld (v1.1 F2, selected by Main under the user's overnight
  // decision grant): distributable = gross - exact verified fee; the transfer
  // floors to whole cents; the 0..9999 micros remainder is creator-OWNED dust
  // d_P, conserved exactly (gross = fee + net + residual), recorded on the
  // payout row, and credited to root P ONLY on canonical success through the
  // settlement journal - never fee, never revenue, never forfeited.
  const distributable = gross - fee.sendingFeeUsdMicros;
  const net = Math.floor(distributable / 10000) * 10000;
  if (net <= 0) {
    throw new BillingError("payout_rounding_policy_unset", "端数処理の確認が必要です。", 503);
  }

  const residual = distributable - net; // 0..9999 by construction
  return {
    grossUsdMicros: gross,
    sendingFeeUsdMicros: fee.sendingFeeUsdMicros,
    netUsdMicros: net,
    residualUsdMicros: residual,
    transferAmountMinor: net / 10000,
    transferCurrency: "USD",
    feeCollection: fee.collection,
    feeReference: fee.providerReference,
    feeQuoteExpiresAt: fee.expiresAt,
  };
}
