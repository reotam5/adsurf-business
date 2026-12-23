/**
 * Creator payout fee registry + immutable quote PREP (BIL #12, P1+P2).
 * NEW FILE - INERT PREP-PHASE source per HIS 05:09:31 + 05:12:09 + 05:15:13
 * + 05:22:39: no adoption, no wiring, no rates/attestations, no admin
 * surface, no ingestion/aggregates, no migration application, no tests, no
 * DB/runtime probes. Accepted R3 v5 + residual v1.6.1 frozen and untouched.
 *
 * Scope model (HIS 05:22 #1): BOTH components and obligation sets match
 * EXACTLY on the full route/account/currency scope tuple
 * (platform_account_id, livemode, lane, recipient_country, connect_account_id,
 * currency) - all derived from the verified R3 route context, never caller
 * text. No wildcards and no account-class inference: a tariff covering
 * several recipient accounts/countries needs one explicitly evidenced row per
 * exact scope. Applicability that depends on facts not present in the
 * verified request (recipient account class, currency legs beyond the frozen
 * R3 USD route) is HELD: absence of an exactly-matching evidenced record is
 * UNKNOWN and closed. Currency is matched as its own scope field, never
 * inferred from geography. Exact scope is necessary but NOT sufficient
 * (05:26 #1): every record ALSO carries an explicit dependency state -
 * EXACT_ROUTE_COMPLETE only with evidence naming why the available route
 * scope fully captures every tariff-relevant dependency (funding/receiving/
 * fee currency legs, recipient account class, ...); UNKNOWN or
 * REQUIRES_UNAVAILABLE_FACTS is ALWAYS HELD. The R3 transfer currency is USD
 * route evidence, NOT proof about balance/currency legs. While D3 remains
 * unresolved, NO record may be marked complete.
 *
 * Evidence model: every permitting state requires its structured evidence
 * ref, INCLUDING no-conversion (fee-arithmetic conversion absence is not
 * transfer-leg FX absence; the transfer FX obligation stays a separately
 * HELD kind) and NOT_APPLICABLE (which also requires an effective_from
 * validity start). collection/recovery use constrained semantic values.
 *
 * Kernel contract (05:22 #2): percent = basis GROSS_USD + basisCurrency USD
 * + no fixed basis value + equation 'base*bps/10000' + rounding 'half_up';
 * flat = basis PER_PAYMENT + no basis value/currency + equation 'flat' +
 * rounding 'none' (USD, exact units multiply) or 'half_up' (non-USD,
 * conversion rounds). Conflicting/extraneous basis fields are rejected, not
 * ignored. Anything else is HELD (closed), never computed.
 *
 * Single validation contract (05:22 #3): the SAME validators
 * (validateComponentRow/validateObligationRow) and the SAME calculability
 * classifier (notCalculableReason) and the SAME line builder (computeLine)
 * run at quote creation AND on every persisted read. There is no weaker
 * parallel verifier: a stored record whose snapshots would not have been
 * calculable at preparedAt fails closed; time-passage alone (expiry or
 * evidence interval end) returns the original as audit-only usable:false.
 * The stored R3 route snapshot is re-parsed with the frozen
 * parseStoredRouteSnapshot, re-deriving lane and fingerprint.
 *
 * Retry identity: caller_key + request_hash (immutable ORIGINAL request
 * projection) recover the original record; changed inputs = 409 in both read
 * paths. The original winner is authoritative across a config race after
 * full self-validation. usable requires (05:22 #4): expiresAt in the future,
 * expiresAt bounded by preparedAt+TTL and by the earliest effective_to of
 * the used evidence (with a defined 60s app/DB clock tolerance), creation
 * inside all evidence intervals, and every evidence interval still covering
 * now. Display fields (source amount/currency/conversion basis) are verified
 * against the snapshots, not just the numeric total.
 *
 * Ownership (HIS #9): BIL owns implementation/wiring/admin/display seam;
 * DSN presentation via Main routing. Residual F2 model untouched.
 */
import { createHash } from "node:crypto";
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import {
  makeVerifiedPayoutRouteContext,
  parseStoredRouteSnapshot,
  serializeRouteSnapshot,
  type VerifiedPayoutRouteContext,
} from "./creator-payout-accounting.js";
import {
  makeConversionRatio,
  percentOfBpsHalfUp,
  usdMinorToMicros,
  convertMinorHalfUp,
  toSafeNumber,
  toBigIntChecked,
  type ExactRatio,
} from "./fee-exact-arithmetic.js";

const fail = (): never => {
  throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
};

const conflict = (): never => {
  throw new BillingError("fee_quote_request_conflict", "送金手数料の見積もりが競合しました。再度お試しください。", 409);
};

export type FeeComponentKind =
  | "payout_send_percent"
  | "payout_send_flat"
  | "funds_routing_percent"
  | "cross_border_percent"
  | "fx_conversion"
  | "monthly_active_account";

const KINDS: readonly FeeComponentKind[] = [
  "payout_send_percent",
  "payout_send_flat",
  "funds_routing_percent",
  "cross_border_percent",
  "fx_conversion",
  "monthly_active_account",
];

/** HELD this phase (HIS 05:09:31): close unconditionally when required. The
 * transfer-leg FX obligation is fx_conversion and stays held REGARDLESS of
 * any fee rate's currency. */
const PHASE_HELD_KINDS: ReadonlySet<FeeComponentKind> = new Set(["monthly_active_account", "fx_conversion"]);

export type BasisKind = "GROSS_USD" | "TRANSFER_AMOUNT_USD" | "PAYOUT_VOLUME_USD" | "PER_ACCOUNT_MONTH" | "PER_PAYMENT";

const BASIS_KINDS: readonly BasisKind[] = [
  "GROSS_USD",
  "TRANSFER_AMOUNT_USD",
  "PAYOUT_VOLUME_USD",
  "PER_ACCOUNT_MONTH",
  "PER_PAYMENT",
];

export type ApplicabilityState = "UNKNOWN" | "CONFIRMED" | "NOT_APPLICABLE";

export type FxState = "UNKNOWN" | "CONFIRMED" | "NO_CONVERSION_REQUIRED";

export type Lane = "domestic" | "cross_border";

/** Explicit scope-dependency completeness (HIS 05:26 #1): does the exact
 * route scope capture every fact the tariff depends on? */
export type DependencyState = "UNKNOWN" | "REQUIRES_UNAVAILABLE_FACTS" | "EXACT_ROUTE_COMPLETE";

const DEPENDENCY_STATES: readonly DependencyState[] = ["UNKNOWN", "REQUIRES_UNAVAILABLE_FACTS", "EXACT_ROUTE_COMPLETE"];
/** Constrained collection/recovery semantics: evidence must support one of
 * these exact values; free-text channels are rejected. */
const COLLECTION_CHANNELS = ["PLATFORM_BILLED_MONTHLY", "PROVIDER_DEDUCTED"] as const;
const RECOVERY_SEMANTICS = ["WITHHELD_FROM_PAYOUT", "MONTH_END_RECONCILE", "NONE"] as const;

/** The ONLY supported computation contracts this phase (#2). */
const SUPPORTED_PERCENT_EQUATION = "base*bps/10000";
const SUPPORTED_FLAT_EQUATION = "flat";
const SUPPORTED_ROUNDING = "half_up";
const SUPPORTED_ROUNDING_NONE = "none";

export interface FeeComponent {
  id: number;
  version: number;
  kind: FeeComponentKind;
  platformAccountId: string;
  livemode: boolean;
  lane: Lane;
  recipientCountry: string;
  connectAccountId: string;
  currency: string;
  rateState: "UNKNOWN" | "KNOWN";
  rateEvidence: string | null;
  rateBps: bigint | null;
  rateFlatMinor: bigint | null;
  rateCurrency: string | null;
  basisKind: BasisKind;
  basisValueMicros: bigint | null;
  basisCurrency: string | null;
  basisPeriod: string | null;
  basisScope: string | null;
  basisEquation: string | null;
  basisRounding: string | null;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  applicability: ApplicabilityState;
  applicabilityEvidence: string | null;
  fxState: FxState;
  fxEvidence: string | null;
  conversion: ExactRatio | null;
  conversionBasis: string | null;
  collectionState: "UNKNOWN" | "CONFIRMED";
  collectionChannel: string | null;
  collectionEvidence: string | null;
  recoveryState: "UNKNOWN" | "APPROVED";
  recoverySemantics: string | null;
  recoveryEvidence: string | null;
  dependencyState: DependencyState;
  dependencyEvidence: string | null;
  source: string;
  attestedBy: string;
  attestedAt: Date;
}

export interface FeeObligationSet {
  id: number;
  version: number;
  platformAccountId: string;
  livemode: boolean;
  lane: Lane;
  recipientCountry: string;
  connectAccountId: string;
  currency: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  requiredKinds: FeeComponentKind[];
  evidenceRef: string;
  dependencyState: DependencyState;
  dependencyEvidence: string | null;
  recordedBy: string;
  recordedAt: Date;
}

export interface FeeQuotePrepRecord {
  prepId: string;
  callerKey: string;
  payoutId: string;
  contentHash: string;
  requestHash: string;
  totalUsdMicros: number;
  payloadText: string;
  nonce: string;
  createdAt: Date;
  expiresAt: Date;
  /** false once expired or once any used evidence interval no longer covers
   * now: the retained original is audit-only, never a calculable quote. */
  usable: boolean;
}

// ---------- strict typed validators ----------

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9_]+$/; // mirrors frozen R3 ROUTE_ACCOUNT_ID

function reqStr(v: unknown): string {
  return typeof v === "string" && v.trim().length > 0 ? v : fail();
}

function optStr(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return typeof v === "string" ? v : fail();
}

function reqUuid(v: unknown): string {
  return typeof v === "string" && UUID_RE.test(v) ? v : fail();
}

function reqAccountId(v: unknown): string {
  return typeof v === "string" && ACCOUNT_ID_RE.test(v) ? v : fail();
}

function reqPosInt(v: unknown): number {
  const n = typeof v === "string" && /^\d{1,10}$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : fail();
}

function reqDate(v: unknown): Date {
  const d = v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;
  return d && Number.isFinite(d.getTime()) ? d : fail();
}

function optDate(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  return reqDate(v);
}

function optBigInt(v: unknown): bigint | null {
  return v === null || v === undefined ? null : toBigIntChecked(v);
}

function reqBool(v: unknown): boolean {
  return typeof v === "boolean" ? v : fail();
}

function reqKind(v: unknown): FeeComponentKind {
  return KINDS.includes(v as FeeComponentKind) ? (v as FeeComponentKind) : fail();
}

function reqBasisKind(v: unknown): BasisKind {
  return BASIS_KINDS.includes(v as BasisKind) ? (v as BasisKind) : fail();
}

function reqLane(v: unknown): Lane {
  return v === "domestic" || v === "cross_border" ? v : fail();
}

function reqCountry(v: unknown): string {
  return typeof v === "string" && /^[A-Z]{2}$/.test(v) ? v : fail();
}

function reqCurrency(v: unknown): string {
  return typeof v === "string" && /^[A-Z]{3}$/.test(v) ? v : fail();
}

function reqDependencyState(v: unknown): DependencyState {
  return DEPENDENCY_STATES.includes(v as DependencyState) ? (v as DependencyState) : fail();
}

/** EXACT_ROUTE_COMPLETE requires evidence naming WHY the available route
 * scope suffices; every other dependency state is always HELD downstream. */
function checkDependency(state: DependencyState, evidence: string | null): void {
  if (state === "EXACT_ROUTE_COMPLETE" && !evidence?.trim()) fail();
}

function validateComponentRow(r: any): FeeComponent {
  if (!r || typeof r !== "object" || Array.isArray(r)) fail();
  const kind = reqKind(r.kind);
  const isPercent = kind.endsWith("_percent");
  const rateState = r.rateState === "UNKNOWN" || r.rateState === "KNOWN" ? r.rateState : fail();
  const rateEvidence = optStr(r.rateEvidence);
  const rateBps = optBigInt(r.rateBps),
    rateFlatMinor = optBigInt(r.rateFlatMinor);
  const rateCurrency = optStr(r.rateCurrency);
  const effectiveFrom = optDate(r.effectiveFrom),
    effectiveTo = optDate(r.effectiveTo);
  if (effectiveFrom && effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) fail();
  if (rateState === "KNOWN") {
    if (!rateEvidence?.trim()) fail();
    if (!effectiveFrom) fail(); // KNOWN rate requires an evidence validity start
    if (isPercent) {
      if (rateBps === null || rateBps < 0n || rateBps > 10000n || rateFlatMinor !== null || rateCurrency !== null)
        fail();
    } else {
      if (rateFlatMinor === null || rateFlatMinor < 0n || rateBps !== null) fail();
      if (!rateCurrency || !/^[A-Z]{3}$/.test(rateCurrency)) fail();
    }
  } else {
    if (rateBps !== null || rateFlatMinor !== null || rateCurrency !== null) fail();
  }

  const basisKind = reqBasisKind(r.basisKind);
  const applicability: ApplicabilityState =
    r.applicability === "UNKNOWN" || r.applicability === "CONFIRMED" || r.applicability === "NOT_APPLICABLE"
      ? r.applicability
      : fail();
  const applicabilityEvidence = optStr(r.applicabilityEvidence);
  if (applicability !== "UNKNOWN" && !applicabilityEvidence?.trim()) fail();
  // NA evidence also needs a validity start (05:22 #2).
  if (applicability === "NOT_APPLICABLE" && !effectiveFrom) fail();
  const fxState: FxState =
    r.fxState === "UNKNOWN" || r.fxState === "CONFIRMED" || r.fxState === "NO_CONVERSION_REQUIRED" ? r.fxState : fail();
  const fxEvidence = optStr(r.fxEvidence);
  // EVERY permitting fx state needs explicit evidence - no-conversion too.
  if (fxState !== "UNKNOWN" && !fxEvidence?.trim()) fail();
  const conversionNum = optBigInt(r.conversionNum),
    conversionDen = optBigInt(r.conversionDen);
  if ((conversionNum === null) !== (conversionDen === null)) fail();
  const conversion: ExactRatio | null =
    conversionNum !== null && conversionDen !== null ? makeConversionRatio(conversionNum, conversionDen) : null;
  const conversionBasis = optStr(r.conversionBasis);
  // Fee-arithmetic conversion coherence (DB mirrors this): percent and
  // USD-denominated flat carry no conversion fields; non-USD flat must.
  if (isPercent || rateCurrency === "USD" || rateCurrency === null) {
    if (conversion !== null || conversionBasis !== null) fail();
  } else if (conversion === null || !conversionBasis?.trim()) fail();

  const collectionState =
    r.collectionState === "UNKNOWN" || r.collectionState === "CONFIRMED" ? r.collectionState : fail();
  const collectionChannel = optStr(r.collectionChannel);
  const collectionEvidence = optStr(r.collectionEvidence);
  if (collectionState === "CONFIRMED") {
    if (!collectionEvidence?.trim()) fail();
    if (!COLLECTION_CHANNELS.includes(collectionChannel as any)) fail();
  }

  const recoveryState = r.recoveryState === "UNKNOWN" || r.recoveryState === "APPROVED" ? r.recoveryState : fail();
  const recoverySemantics = optStr(r.recoverySemantics);
  const recoveryEvidence = optStr(r.recoveryEvidence);
  if (recoveryState === "APPROVED") {
    if (!recoveryEvidence?.trim()) fail();
    if (!RECOVERY_SEMANTICS.includes(recoverySemantics as any)) fail();
  }

  const dependencyState = reqDependencyState(r.dependencyState);
  const dependencyEvidence = optStr(r.dependencyEvidence);
  checkDependency(dependencyState, dependencyEvidence);
  return {
    id: reqPosInt(r.id),
    version: reqPosInt(r.version),
    kind,
    platformAccountId: reqStr(r.platformAccountId),
    livemode: reqBool(r.livemode),
    lane: reqLane(r.lane),
    recipientCountry: reqCountry(r.recipientCountry),
    connectAccountId: reqAccountId(r.connectAccountId),
    currency: reqCurrency(r.currency),
    rateState,
    rateEvidence,
    rateBps,
    rateFlatMinor,
    rateCurrency,
    basisKind,
    basisValueMicros: optBigInt(r.basisValueMicros),
    basisCurrency: optStr(r.basisCurrency),
    basisPeriod: optStr(r.basisPeriod),
    basisScope: optStr(r.basisScope),
    basisEquation: optStr(r.basisEquation),
    basisRounding: optStr(r.basisRounding),
    effectiveFrom,
    effectiveTo,
    applicability,
    applicabilityEvidence,
    fxState,
    fxEvidence,
    conversion,
    conversionBasis,
    collectionState,
    collectionChannel,
    collectionEvidence,
    recoveryState,
    recoverySemantics,
    recoveryEvidence,
    dependencyState,
    dependencyEvidence,
    source: reqStr(r.source),
    attestedBy: reqStr(r.attestedBy),
    attestedAt: reqDate(r.attestedAt),
  };
}

function validateObligationRow(r: any): FeeObligationSet {
  if (!r || typeof r !== "object" || Array.isArray(r)) fail();
  const rawKinds: unknown[] = Array.isArray(r.requiredKinds) ? r.requiredKinds : fail();
  if (rawKinds.length === 0) fail();
  const requiredKinds = rawKinds.map(reqKind);
  if (new Set(requiredKinds).size !== requiredKinds.length) fail(); // duplicates rejected
  const effectiveFrom = reqDate(r.effectiveFrom);
  const effectiveTo = optDate(r.effectiveTo);
  if (effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) fail();
  const dependencyState = reqDependencyState(r.dependencyState);
  const dependencyEvidence = optStr(r.dependencyEvidence);
  checkDependency(dependencyState, dependencyEvidence);
  return {
    id: reqPosInt(r.id),
    version: reqPosInt(r.version),
    platformAccountId: reqStr(r.platformAccountId),
    livemode: reqBool(r.livemode),
    lane: reqLane(r.lane),
    recipientCountry: reqCountry(r.recipientCountry),
    connectAccountId: reqAccountId(r.connectAccountId),
    currency: reqCurrency(r.currency),
    effectiveFrom,
    effectiveTo,
    requiredKinds,
    evidenceRef: reqStr(r.evidenceRef),
    dependencyState,
    dependencyEvidence,
    recordedBy: reqStr(r.recordedBy),
    recordedAt: reqDate(r.recordedAt),
  };
}

// ---------- schema readiness: ALL loaded columns probed ----------

export async function isSchemaReady(): Promise<boolean> {
  try {
    await db.execute(sql`SELECT id, version, kind, platform_account_id, livemode, lane, recipient_country,
      connect_account_id, currency,
      rate_state, rate_evidence, rate_bps, rate_flat_minor, rate_currency,
      basis_kind, basis_value_micros, basis_currency, basis_period, basis_scope, basis_equation, basis_rounding,
      effective_from, effective_to, applicability, applicability_evidence, fx_state, fx_evidence,
      conversion_num, conversion_den, conversion_basis,
      collection_state, collection_channel, collection_evidence,
      recovery_state, recovery_semantics, recovery_evidence,
      dependency_state, dependency_evidence,
      source, attested_by, attested_at, retired_at FROM studio_fee_components LIMIT 0`);
    await db.execute(sql`SELECT id, version, platform_account_id, livemode, lane, recipient_country,
      connect_account_id, currency,
      effective_from, effective_to, required_kinds, evidence_ref,
      dependency_state, dependency_evidence, recorded_by, recorded_at, retired_at
      FROM studio_fee_obligation_sets LIMIT 0`);
    await db.execute(sql`SELECT prep_id, caller_key, payout_id, request_hash, content_hash,
      total_usd_micros, payload, nonce, created_at, expires_at FROM studio_fee_quote_preps LIMIT 0`);
    return true;
  } catch (e) {
    const code = (e as any)?.code ?? (e as any)?.cause?.code;
    if (code === "42P01" || code === "42703") return false;
    throw e;
  }
}

// ---------- coherent one-statement snapshot (bigint fields cast to text) ----------

export interface ConfigSnapshot {
  obligation: FeeObligationSet | null;
  components: FeeComponent[];
}

export interface RouteScope {
  platformAccountId: string;
  livemode: boolean;
  lane: Lane;
  recipientCountry: string;
  connectAccountId: string;
  currency: string;
}

export async function loadConfigSnapshot(scope: RouteScope): Promise<ConfigSnapshot> {
  const rows = (await db.execute(sql`
    SELECT
      (SELECT json_agg(s) FROM (
         SELECT id::text AS id, version::text AS version, platform_account_id AS "platformAccountId", livemode, lane,
                recipient_country AS "recipientCountry",
                connect_account_id AS "connectAccountId", currency,
                effective_from AS "effectiveFrom", effective_to AS "effectiveTo",
                required_kinds AS "requiredKinds", evidence_ref AS "evidenceRef",
                dependency_state AS "dependencyState", dependency_evidence AS "dependencyEvidence",
                recorded_by AS "recordedBy", recorded_at AS "recordedAt"
         FROM studio_fee_obligation_sets
         WHERE platform_account_id = ${scope.platformAccountId} AND livemode = ${scope.livemode}
           AND lane = ${scope.lane} AND recipient_country = ${scope.recipientCountry}
           AND connect_account_id = ${scope.connectAccountId} AND currency = ${scope.currency}
           AND retired_at IS NULL
         ORDER BY version DESC LIMIT 1) s) AS set_rows,
      (SELECT json_agg(c) FROM (
         SELECT id::text AS id, version::text AS version, kind, platform_account_id AS "platformAccountId", livemode,
                lane, recipient_country AS "recipientCountry",
                connect_account_id AS "connectAccountId", currency,
                rate_state AS "rateState", rate_evidence AS "rateEvidence",
                rate_bps::text AS "rateBps", rate_flat_minor::text AS "rateFlatMinor", rate_currency AS "rateCurrency",
                basis_kind AS "basisKind", basis_value_micros::text AS "basisValueMicros",
                basis_currency AS "basisCurrency", basis_period AS "basisPeriod",
                basis_scope AS "basisScope", basis_equation AS "basisEquation", basis_rounding AS "basisRounding",
                effective_from AS "effectiveFrom", effective_to AS "effectiveTo",
                applicability, applicability_evidence AS "applicabilityEvidence",
                fx_state AS "fxState", fx_evidence AS "fxEvidence",
                conversion_num::text AS "conversionNum", conversion_den::text AS "conversionDen",
                conversion_basis AS "conversionBasis",
                collection_state AS "collectionState", collection_channel AS "collectionChannel",
                collection_evidence AS "collectionEvidence",
                recovery_state AS "recoveryState", recovery_semantics AS "recoverySemantics",
                recovery_evidence AS "recoveryEvidence",
                dependency_state AS "dependencyState", dependency_evidence AS "dependencyEvidence",
                source, attested_by AS "attestedBy", attested_at AS "attestedAt"
         FROM studio_fee_components
         WHERE platform_account_id = ${scope.platformAccountId} AND livemode = ${scope.livemode}
           AND lane = ${scope.lane} AND recipient_country = ${scope.recipientCountry}
           AND connect_account_id = ${scope.connectAccountId} AND currency = ${scope.currency}
           AND retired_at IS NULL) c) AS component_rows`)) as any[];
  const row = rows[0] ?? {};
  const setRows: unknown[] = Array.isArray(row.set_rows) ? row.set_rows : [];
  const compRows: unknown[] = Array.isArray(row.component_rows) ? row.component_rows : [];
  return {
    obligation: setRows.length > 0 ? validateObligationRow(setRows[0]) : null,
    components: compRows.map(validateComponentRow),
  };
}

/** Exact scope equality between a validated record and the route scope (#1). */
export function scopeMatches(
  rec: {
    platformAccountId: string;
    livemode: boolean;
    lane: Lane;
    recipientCountry: string;
    connectAccountId: string;
    currency: string;
  },
  scope: RouteScope,
): boolean {
  return (
    rec.platformAccountId === scope.platformAccountId &&
    rec.livemode === scope.livemode &&
    rec.lane === scope.lane &&
    rec.recipientCountry === scope.recipientCountry &&
    rec.connectAccountId === scope.connectAccountId &&
    rec.currency === scope.currency
  );
}

// ---------- CALCULABLE classification (kernel contract, #2) ----------

export function notCalculableReason(c: FeeComponent, now: Date): string | null {
  if (PHASE_HELD_KINDS.has(c.kind)) return `kind ${c.kind} is HELD this phase`;
  if (c.applicability === "UNKNOWN") return "applicability unknown";
  // Scope completeness is a PROOF obligation, not a comment (05:26 #1):
  // only EXACT_ROUTE_COMPLETE with evidence may ever compute.
  if (c.dependencyState !== "EXACT_ROUTE_COMPLETE") return "scope dependencies unproven (held)";
  // Evidence validity interval applies to NA evidence too (#2); NA also
  // requires effective_from at validation time.
  const t = now.getTime();
  if (!c.effectiveFrom || t < c.effectiveFrom.getTime()) return "evidence not yet effective";
  if (c.effectiveTo && t >= c.effectiveTo.getTime()) return "evidence expired";
  // Evidenced NOT_APPLICABLE short-circuits BEFORE any rate requirement:
  // an NA component legitimately carries no rate (nothing applies).
  if (c.applicability === "NOT_APPLICABLE") return null;
  if (c.rateState !== "KNOWN") return "rate unknown";
  if (c.collectionState !== "CONFIRMED") return "collection unevidenced";
  if (c.recoveryState !== "APPROVED") return "recovery semantics unapproved";
  // Both supported contracts are strictly PER-PAYMENT with no fixed basis
  // value: any period/scope qualifier or stored basis value is a different,
  // unsupported semantic (#2). Conflicting/extraneous fields reject, not ignore.
  if (c.basisPeriod !== null || c.basisScope !== null || c.basisValueMicros !== null) {
    return "unsupported basis period/scope/value";
  }

  if (c.kind.endsWith("_percent")) {
    // Supported contract ONLY: gross-USD base, USD basis currency, named
    // equation + rounding, no-conversion evidence.
    if (
      c.basisKind !== "GROSS_USD" ||
      c.basisCurrency !== "USD" ||
      c.basisEquation !== SUPPORTED_PERCENT_EQUATION ||
      c.basisRounding !== SUPPORTED_ROUNDING
    )
      return "unsupported percent basis/currency/equation/rounding";
    if (c.fxState !== "NO_CONVERSION_REQUIRED") return "fx state incoherent for USD percent";
  } else {
    // Supported contract ONLY: per-payment flat, named equation 'flat',
    // rounding named for the actual arithmetic path.
    if (c.basisKind !== "PER_PAYMENT" || c.basisCurrency !== null || c.basisEquation !== SUPPORTED_FLAT_EQUATION)
      return "unsupported flat basis/equation";
    if (c.rateCurrency === "USD") {
      if (c.basisRounding !== SUPPORTED_ROUNDING_NONE) return "unsupported USD flat rounding";
      if (c.fxState !== "NO_CONVERSION_REQUIRED") return "fx state incoherent for USD flat";
    } else {
      if (c.basisRounding !== SUPPORTED_ROUNDING) return "unsupported non-USD flat rounding";
      if (c.fxState !== "CONFIRMED" || c.conversion === null || !c.conversionBasis?.trim())
        return "fx/conversion unevidenced";
    }
  }

  return null;
}

// ---------- quote PREP ----------

const PREP_TTL_MS = 10 * 60 * 1000;
/** Defined tolerance between the app clock (preparedAt/expiresAt) and the DB
 * clock (created_at default now()) and for expiry boundary checks (#4). */
const PREP_CLOCK_TOLERANCE_MS = 60_000;

export interface PreparedFeeLine {
  kind: FeeComponentKind;
  componentId: number;
  componentVersion: number;
  notApplicable: boolean;
  sourceAmountMinor: string | null;
  sourceCurrency: string | null;
  conversionBasis: string | null;
  deductedUsdMicros: string;
}

/** The SINGLE line builder: quote creation and persisted-record verification
 * both use this exact function on validated components (#3). Caller must have
 * established notCalculableReason(c, at) === null for the relevant time. */
function computeLine(c: FeeComponent, grossUsdMicros: bigint): PreparedFeeLine {
  const base = { kind: c.kind, componentId: c.id, componentVersion: c.version };
  if (c.applicability === "NOT_APPLICABLE") {
    return {
      ...base,
      notApplicable: true,
      sourceAmountMinor: null,
      sourceCurrency: null,
      conversionBasis: c.applicabilityEvidence,
      deductedUsdMicros: "0",
    };
  }

  if (c.kind.endsWith("_percent")) {
    const micros = percentOfBpsHalfUp(grossUsdMicros, c.rateBps ?? fail());
    return {
      ...base,
      notApplicable: false,
      sourceAmountMinor: null,
      sourceCurrency: null,
      conversionBasis: null,
      deductedUsdMicros: micros.toString(),
    };
  }

  const flat = c.rateFlatMinor ?? fail();
  const micros = c.rateCurrency === "USD" ? usdMinorToMicros(flat) : convertMinorHalfUp(flat, c.conversion ?? fail());
  return {
    ...base,
    notApplicable: false,
    sourceAmountMinor: flat.toString(),
    sourceCurrency: c.rateCurrency,
    conversionBasis: c.conversionBasis,
    deductedUsdMicros: micros.toString(),
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface PrepRequest {
  callerKey: string;
  payoutId: string;
  grossUsdMicros: number;
  route: VerifiedPayoutRouteContext;
}

function requestHashOf(input: PrepRequest, route: VerifiedPayoutRouteContext): string {
  return (
    "rq1:" +
    sha256(
      JSON.stringify({
        payoutId: input.payoutId,
        grossUsdMicros: input.grossUsdMicros,
        platformAccountId: route.platformAccountId,
        connectAccountId: route.connectAccountId,
        livemode: route.livemode,
        lane: route.lane,
        routeFingerprint: route.fingerprint,
        currency: route.currency,
        destinationCountry: route.destinationCountry,
      }),
    )
  );
}

/** Canonical payload snapshot of a validated component (string-valued exact
 * fields; feeds both the stored JSON and verification). */
function snapshotComponent(c: FeeComponent): Record<string, unknown> {
  return {
    id: c.id,
    version: c.version,
    kind: c.kind,
    platformAccountId: c.platformAccountId,
    livemode: c.livemode,
    lane: c.lane,
    recipientCountry: c.recipientCountry,
    connectAccountId: c.connectAccountId,
    currency: c.currency,
    rateState: c.rateState,
    rateEvidence: c.rateEvidence,
    rateBps: c.rateBps?.toString() ?? null,
    rateFlatMinor: c.rateFlatMinor?.toString() ?? null,
    rateCurrency: c.rateCurrency,
    basisKind: c.basisKind,
    basisValueMicros: c.basisValueMicros?.toString() ?? null,
    basisCurrency: c.basisCurrency,
    basisPeriod: c.basisPeriod,
    basisScope: c.basisScope,
    basisEquation: c.basisEquation,
    basisRounding: c.basisRounding,
    effectiveFrom: c.effectiveFrom?.toISOString() ?? null,
    effectiveTo: c.effectiveTo?.toISOString() ?? null,
    applicability: c.applicability,
    applicabilityEvidence: c.applicabilityEvidence,
    fxState: c.fxState,
    fxEvidence: c.fxEvidence,
    conversionNum: c.conversion?.num.toString() ?? null,
    conversionDen: c.conversion?.den.toString() ?? null,
    conversionBasis: c.conversionBasis,
    collectionState: c.collectionState,
    collectionChannel: c.collectionChannel,
    collectionEvidence: c.collectionEvidence,
    recoveryState: c.recoveryState,
    recoverySemantics: c.recoverySemantics,
    recoveryEvidence: c.recoveryEvidence,
    dependencyState: c.dependencyState,
    dependencyEvidence: c.dependencyEvidence,
    source: c.source,
    attestedBy: c.attestedBy,
    attestedAt: c.attestedAt.toISOString(),
  };
}

/** Full validation of a persisted prep record with the SAME validators and
 * calculability contract used at creation (#3). Corruption or a record that
 * could not have been calculable at creation fails closed; time-passage
 * alone returns the original with usable:false (audit, #4). */
function verifyStoredPrep(r: any): FeeQuotePrepRecord {
  if (!r || typeof r !== "object" || Array.isArray(r)) fail();
  const prepId = reqUuid(r.prepId),
    callerKey = reqStr(r.callerKey),
    payoutId = reqUuid(r.payoutId);
  const contentHash = reqStr(r.contentHash),
    requestHash = reqStr(r.requestHash);
  const payloadText = reqStr(r.payload);
  const nonce = reqStr(r.nonce);
  const createdAt = reqDate(r.createdAt),
    expiresAt = reqDate(r.expiresAt);
  if (expiresAt.getTime() <= createdAt.getTime()) fail();
  if ("q1:" + sha256(payloadText) !== contentHash) fail();
  if (nonce !== sha256(`prep:${callerKey}:${contentHash}`).slice(0, 32)) fail();
  let payload: any;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    return fail();
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail();
  if (payload.payoutId !== payoutId) fail();
  // Reconstruct the request hash from the persisted projection (#5).
  const projected =
    "rq1:" +
    sha256(
      JSON.stringify({
        payoutId: payload.payoutId,
        grossUsdMicros: payload.grossUsdMicros,
        platformAccountId: payload.platformAccountId,
        connectAccountId: payload.connectAccountId,
        livemode: payload.livemode,
        lane: payload.lane,
        routeFingerprint: payload.routeFingerprint,
        currency: payload.currency,
        destinationCountry: payload.destinationCountry,
      }),
    );
  if (projected !== requestHash) fail();
  if (!Number.isSafeInteger(payload.grossUsdMicros) || payload.grossUsdMicros <= 0) fail();
  const gross = BigInt(payload.grossUsdMicros);
  const preparedAt = reqDate(payload.preparedAt);
  if (Math.abs(preparedAt.getTime() - createdAt.getTime()) > PREP_CLOCK_TOLERANCE_MS) fail();

  // Rebuild the accepted route from the STORED snapshot via the frozen R3
  // parser: lane and fingerprint are re-derived, never trusted (#3).
  const rebuilt = parseStoredRouteSnapshot(reqStr(payload.routeSnapshot)) ?? fail();
  if (rebuilt.fingerprint !== reqStr(payload.routeFingerprint)) fail();
  if (
    rebuilt.platformAccountId !== reqStr(payload.platformAccountId) ||
    rebuilt.connectAccountId !== reqStr(payload.connectAccountId) ||
    rebuilt.destinationCountry !== reqStr(payload.destinationCountry) ||
    rebuilt.currency !== reqStr(payload.currency) ||
    rebuilt.livemode !== reqBool(payload.livemode) ||
    rebuilt.lane !== reqLane(payload.lane) ||
    rebuilt.platformCountry !== reqStr(payload.platformCountry)
  )
    fail();
  const scope: RouteScope = {
    platformAccountId: rebuilt.platformAccountId,
    livemode: rebuilt.livemode,
    lane: rebuilt.lane,
    recipientCountry: rebuilt.destinationCountry.toUpperCase(),
    connectAccountId: rebuilt.connectAccountId,
    currency: rebuilt.currency,
  };

  // SAME validators on the persisted obligation and component snapshots (#3).
  const obligation = validateObligationRow(payload.obligation);
  if (!scopeMatches(obligation, scope)) fail();
  // Creation-time invariant: only a scope-complete obligation could quote.
  if (obligation.dependencyState !== "EXACT_ROUTE_COMPLETE") fail();
  const snaps: unknown[] = Array.isArray(payload.components) ? payload.components : fail();
  const components = snaps.map(validateComponentRow);
  const snapByKind = new Map(components.map((c) => [c.kind, c]));
  if (snapByKind.size !== components.length) fail(); // duplicate snapshot kinds rejected
  // Exact obligation graph (05:26 #2): the immutable payload contains EXACTLY
  // the quoted obligation's components - no extras, no omissions.
  if (components.length !== obligation.requiredKinds.length) fail();
  for (const c of components) {
    if (!scopeMatches(c, scope)) fail();
    if (!obligation.requiredKinds.includes(c.kind)) fail();
  }

  // Creation-time calculability with the SAME classifier + line builder (#3):
  // the record must have been a valid calculable quote at preparedAt.
  const lines: unknown[] = Array.isArray(payload.lines) ? payload.lines : fail();
  if (lines.length !== obligation.requiredKinds.length) fail();
  if (preparedAt.getTime() < obligation.effectiveFrom.getTime()) fail();
  if (obligation.effectiveTo && preparedAt.getTime() >= obligation.effectiveTo.getTime()) fail();
  let sum = 0n;
  const seen = new Set<string>();
  for (const rawLine of lines) {
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) fail();
    const l = rawLine as any;
    const kind = reqKind(l.kind);
    if (seen.has(kind)) fail();
    seen.add(kind);
    const c = snapByKind.get(kind) ?? fail();
    if (notCalculableReason(c, preparedAt) !== null) fail();
    const expected = computeLine(c, gross);
    // Full line equality INCLUDING display fields (#4): itemization cannot
    // diverge from the snapshot while the total stays right.
    if (
      l.componentId !== expected.componentId ||
      l.componentVersion !== expected.componentVersion ||
      l.notApplicable !== expected.notApplicable ||
      (l.sourceAmountMinor ?? null) !== expected.sourceAmountMinor ||
      (l.sourceCurrency ?? null) !== expected.sourceCurrency ||
      (l.conversionBasis ?? null) !== expected.conversionBasis ||
      reqStr(l.deductedUsdMicros) !== expected.deductedUsdMicros
    )
      fail();
    sum += BigInt(expected.deductedUsdMicros);
  }

  for (const k of obligation.requiredKinds) {
    if (!seen.has(k)) fail();
  }

  const total = toBigIntChecked(r.totalUsdMicros);
  if (sum !== total || total >= gross || total < 0n) fail();

  // Expiry structure (#4): bounded by TTL from preparedAt AND by the earliest
  // evidence effective_to (defined 60s clock tolerance).
  if (expiresAt.getTime() > preparedAt.getTime() + PREP_TTL_MS + PREP_CLOCK_TOLERANCE_MS) fail();
  let earliestTo: Date | null = obligation.effectiveTo;
  for (const c of components) {
    if (c.effectiveTo && (!earliestTo || c.effectiveTo.getTime() < earliestTo.getTime())) earliestTo = c.effectiveTo;
  }

  if (earliestTo && expiresAt.getTime() > earliestTo.getTime() + PREP_CLOCK_TOLERANCE_MS) fail();

  // Usability NOW: row expiry in the future AND every evidence interval still
  // covering now. Anything else is audit-only, never a calculable quote (#4).
  const nowMs = Date.now();
  let usable = expiresAt.getTime() > nowMs;
  if (usable) {
    if (
      nowMs < obligation.effectiveFrom.getTime() ||
      (obligation.effectiveTo && nowMs >= obligation.effectiveTo.getTime())
    )
      usable = false;
    for (const c of components) {
      if (!c.effectiveFrom || nowMs < c.effectiveFrom.getTime() || (c.effectiveTo && nowMs >= c.effectiveTo.getTime()))
        usable = false;
    }
  }

  return {
    prepId,
    callerKey,
    payoutId,
    contentHash,
    requestHash,
    totalUsdMicros: toSafeNumber(total),
    payloadText,
    nonce,
    createdAt,
    expiresAt,
    usable,
  };
}

export async function prepareFeeQuote(input: PrepRequest): Promise<FeeQuotePrepRecord> {
  if (typeof input.callerKey !== "string" || !input.callerKey.trim()) fail();
  if (typeof input.payoutId !== "string" || !UUID_RE.test(input.payoutId)) fail();
  if (!Number.isSafeInteger(input.grossUsdMicros) || input.grossUsdMicros <= 0) fail();
  const route = makeVerifiedPayoutRouteContext(input.route);
  if (!route || route.fingerprint !== input.route.fingerprint) {
    throw new BillingError("payout_route_unverifiable", "送金ルートを確認できません。", 503);
  }

  if (!(await isSchemaReady())) fail();
  const requestHash = requestHashOf(input, route);

  const selectPrep = sql`
    SELECT prep_id AS "prepId", caller_key AS "callerKey", payout_id AS "payoutId",
           content_hash AS "contentHash", request_hash AS "requestHash",
           total_usd_micros::text AS "totalUsdMicros", payload,
           nonce, created_at AS "createdAt", expires_at AS "expiresAt"
    FROM studio_fee_quote_preps WHERE caller_key = ${input.callerKey}`;
  const existing = (await db.execute(selectPrep)) as any[];
  if (existing.length > 0) {
    const rec = verifyStoredPrep(existing[0]);
    if (rec.requestHash !== requestHash) return conflict();
    return rec; // ORIGINAL is authoritative; expiry preserved, never extended
  }

  const scope: RouteScope = {
    platformAccountId: route.platformAccountId,
    livemode: route.livemode,
    lane: route.lane,
    recipientCountry: route.destinationCountry.toUpperCase(),
    connectAccountId: route.connectAccountId,
    currency: route.currency,
  };
  const { obligation, components } = await loadConfigSnapshot(scope);
  if (!obligation) return fail();
  if (!scopeMatches(obligation, scope)) return fail();
  // The obligation set itself must prove scope completeness (05:26 #1).
  if (obligation.dependencyState !== "EXACT_ROUTE_COMPLETE") return fail();
  const now = new Date();
  if (now < obligation.effectiveFrom) return fail();
  if (obligation.effectiveTo && now >= obligation.effectiveTo) return fail();

  const byKind = new Map(components.map((c) => [c.kind, c]));
  const lines: PreparedFeeLine[] = [];
  let total = 0n;
  let earliestEffectiveTo: Date | null = obligation.effectiveTo;
  const trackTo = (d: Date | null) => {
    if (d && (!earliestEffectiveTo || d.getTime() < earliestEffectiveTo.getTime())) earliestEffectiveTo = d;
  };
  for (const kind of obligation.requiredKinds) {
    const c = byKind.get(kind);
    if (!c) return fail();
    if (!scopeMatches(c, scope)) return fail();
    if (notCalculableReason(c, now) !== null) return fail();
    trackTo(c.effectiveTo);
    const line = computeLine(c, BigInt(input.grossUsdMicros));
    total += BigInt(line.deductedUsdMicros);
    lines.push(line);
  }

  // Evidence-backed all-zero tariff is supported: every line is zero only
  // through NA evidence or an evidenced zero rate.
  if (total < 0n || total >= BigInt(input.grossUsdMicros)) return fail();
  const totalNum = toSafeNumber(total);

  const snapshotComponents = obligation.requiredKinds
    .slice()
    .sort()
    .map((kind) => {
      return snapshotComponent(byKind.get(kind) as FeeComponent);
    });
  const payload = {
    payoutId: input.payoutId,
    grossUsdMicros: input.grossUsdMicros,
    preparedAt: now.toISOString(),
    routeSnapshot: serializeRouteSnapshot(route),
    connectAccountId: route.connectAccountId,
    routeFingerprint: route.fingerprint,
    platformAccountId: route.platformAccountId,
    platformCountry: route.platformCountry,
    destinationCountry: route.destinationCountry,
    currency: route.currency,
    lane: route.lane,
    livemode: route.livemode,
    obligation: {
      id: obligation.id,
      version: obligation.version,
      platformAccountId: obligation.platformAccountId,
      livemode: obligation.livemode,
      lane: obligation.lane,
      recipientCountry: obligation.recipientCountry,
      connectAccountId: obligation.connectAccountId,
      currency: obligation.currency,
      effectiveFrom: obligation.effectiveFrom.toISOString(),
      effectiveTo: obligation.effectiveTo?.toISOString() ?? null,
      requiredKinds: obligation.requiredKinds,
      evidenceRef: obligation.evidenceRef,
      dependencyState: obligation.dependencyState,
      dependencyEvidence: obligation.dependencyEvidence,
      recordedBy: obligation.recordedBy,
      recordedAt: obligation.recordedAt.toISOString(),
    },
    components: snapshotComponents,
    lines: lines.slice().sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)),
  };
  const payloadText = JSON.stringify(payload);
  const contentHash = "q1:" + sha256(payloadText);
  const nonce = sha256(`prep:${input.callerKey}:${contentHash}`).slice(0, 32);
  // Expiry bounded by the earliest evidence validity boundary (#4).
  let expiresAt = new Date(now.getTime() + PREP_TTL_MS);
  if (earliestEffectiveTo && earliestEffectiveTo.getTime() < expiresAt.getTime()) expiresAt = earliestEffectiveTo;

  const inserted = (await db.execute(sql`
    INSERT INTO studio_fee_quote_preps
      (caller_key, payout_id, content_hash, request_hash, total_usd_micros, payload, nonce, expires_at)
    VALUES (${input.callerKey}, ${input.payoutId}::uuid, ${contentHash}, ${requestHash}, ${totalNum},
            ${payloadText}, ${nonce}, ${expiresAt.toISOString()}::timestamptz)
    ON CONFLICT (caller_key) DO NOTHING
    RETURNING prep_id AS "prepId", caller_key AS "callerKey", payout_id AS "payoutId",
              content_hash AS "contentHash", request_hash AS "requestHash",
              total_usd_micros::text AS "totalUsdMicros", payload,
              nonce, created_at AS "createdAt", expires_at AS "expiresAt"`)) as any[];
  let row: any;
  if (inserted.length > 0) {
    row = inserted[0];
  } else {
    const again = (await db.execute(selectPrep)) as any[];
    row = again[0];
  }

  if (!row) return fail();
  const rec = verifyStoredPrep(row);
  if (rec.requestHash !== requestHash) return conflict();
  // The ORIGINAL winner is authoritative for the same request even when
  // config changed mid-race: no contentHash reproduction demand.
  return rec;
}
