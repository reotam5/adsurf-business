/**
 * Read-only payout fee-readiness read model (BIL #12 v2 - admin/account
 * HELD-state itemization seam; read-only, no provider, no mutation).
 *
 * Loads the REAL stored payout row and its stored route snapshot evidence
 * (parseStoredRouteSnapshot - fingerprint re-derived, never trusted), then
 * reuses the accepted PREP v5 SHARED machinery so this read model cannot
 * drift from admission: isSchemaReady (full required-column readiness),
 * loadConfigSnapshot (exact-scope validated obligation+components) and
 * notCalculableReason (the exact per-component classifier, incl. phase-held
 * kinds, evidence intervals, fx/collection/recovery states). Reasons are the
 * classifier's own strings; this module adds no validation rules of its own.
 *
 * It NEVER declares a quote ready: verdict is HELD while any reason exists,
 * otherwise ADMISSION_REQUIRED (only the admission gate accepts a quote, with
 * full hash/snapshot/arithmetic/interval re-verification). The execution
 * capability (sending fee gate wired or not) is INJECTED by the owning
 * wiring as actual composition state - never hardcoded or queried here.
 *
 * DEFINED-PLATFORM-PRICE SEMANTICS (owner decisions 2026-11-15, see
 * payout-policy-config.ts header): the creator fee is AdSurf's OWN configured
 * price, not an attested provider fee. The verdict therefore measures OUR
 * policy/composition readiness: route snapshot present, payout minimum set,
 * schedule set, per-payout fee configured, monthly fee configured, and the
 * monthly deduction mechanics implemented in the admission gate. The fee
 * REGISTRY sections below (schemaReady / obligation / components /
 * recordedQuotes) are retained as provider-COST diagnostics for the owner's
 * future rate adjustment - they no longer feed the verdict, and nothing here
 * labels the configured fee as Stripe's actual cost.
 */
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import { parseStoredRouteSnapshot } from "./creator-payout-accounting.js";
import { getPayoutPolicyConfig } from "./payout-policy-config.js";
import { monthEndSchemaReady, missingMonthEndRuns } from "./creator-payout-month-end.js";
import {
  isSchemaReady,
  loadConfigSnapshot,
  notCalculableReason,
  type FeeComponent,
  type RouteScope,
} from "./creator-payout-fee-quote.js";

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export interface FeeComponentDiagnostic {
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
  /** The shared classifier's exact held reason, or null when this component
   * alone would not block computation. */
  heldReason: string | null;
}

export interface PayoutFeeReadiness {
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
  components: FeeComponentDiagnostic[];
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
  /** Actual composition state injected by the owning wiring (safe OFF). */
  execution: { sendingFeeGate: "wired" | "not_wired" };
  verdict: "HELD" | "ADMISSION_REQUIRED";
  reasons: string[];
}

function iso(v: Date | null | undefined): string | null {
  return v instanceof Date && Number.isFinite(v.getTime()) ? v.toISOString() : null;
}

function hasText(v: unknown): boolean {
  return typeof v === "string" && v.trim().length > 0;
}

function componentDiagnostic(c: FeeComponent, now: Date): FeeComponentDiagnostic {
  return {
    kind: c.kind,
    present: true,
    rateState: c.rateState,
    applicability: c.applicability,
    dependencyState: c.dependencyState,
    fxState: c.fxState,
    collectionState: c.collectionState,
    recoveryState: c.recoveryState,
    hasRateEvidence: hasText(c.rateEvidence),
    hasApplicabilityEvidence: hasText(c.applicabilityEvidence),
    hasDependencyEvidence: hasText(c.dependencyEvidence),
    hasFxEvidence: hasText(c.fxEvidence),
    hasCollectionEvidence: hasText(c.collectionEvidence),
    hasRecoveryEvidence: hasText(c.recoveryEvidence),
    effectiveFrom: iso(c.effectiveFrom),
    effectiveTo: iso(c.effectiveTo),
    heldReason: notCalculableReason(c, now),
  };
}

export async function getPayoutFeeReadiness(
  payoutId: string,
  opts: { execution: { sendingFeeGate: "wired" | "not_wired" } },
): Promise<PayoutFeeReadiness> {
  if (!UUID_RE.test(payoutId)) throw new BillingError("invalid_request", "payoutId が必要です。", 400);
  const reasons: string[] = [];

  // The real stored payout row (read-only). Missing row is a 404 like the
  // payout lanes, not a readiness state.
  const payoutRows = (await db.execute(sql`
    SELECT id, creator_id AS "creatorId", gross_usd_micros::text AS "grossUsdMicros",
           status, stripe_connect_account_id AS "stripeConnectAccountId",
           expected_livemode AS "expectedLivemode", transfer_route AS "transferRoute",
           created_at AS "createdAt"
    FROM studio_creator_payouts WHERE id = ${payoutId}::uuid`)) as any[];
  const pr = payoutRows[0];
  if (!pr) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  const payout = {
    creatorId: String(pr.creatorId),
    grossUsdMicros: Number(pr.grossUsdMicros),
    status: String(pr.status),
    connectAccountId: pr.stripeConnectAccountId == null ? null : String(pr.stripeConnectAccountId),
    expectedLivemode: pr.expectedLivemode == null ? null : Boolean(pr.expectedLivemode),
    createdAt: pr.createdAt ? new Date(pr.createdAt).toISOString() : null,
  };

  // Stored route snapshot evidence: parsed + fingerprint re-derived (never
  // trusted), same parser the executed-route comparison uses.
  const route = parseStoredRouteSnapshot(pr.transferRoute);
  const routeError = route ? null : "stored route snapshot absent/unreadable";
  if (routeError) reasons.push(routeError);

  // Shared FULL schema readiness (all required columns), same check admission
  // performs - a partial older schema reports schema-not-ready instead of
  // throwing on a missing column. Registry-schema state is a provider-cost
  // diagnostic under the defined-price model (module header), NOT a verdict
  // reason.
  const schemaReady = await isSchemaReady();

  let obligation: PayoutFeeReadiness["obligation"] = null;
  let components: FeeComponentDiagnostic[] = [];
  const now = new Date();

  if (schemaReady && route) {
    const scope: RouteScope = {
      platformAccountId: route.platformAccountId,
      livemode: route.livemode,
      lane: route.lane,
      recipientCountry: route.destinationCountry.toUpperCase(),
      connectAccountId: route.connectAccountId,
      currency: route.currency,
    };
    // Shared exact-scope validated load: rows are validated by the same
    // validators admission uses; an unreadable registry row throws here too.
    const snap = await loadConfigSnapshot(scope);
    if (!snap.obligation) {
      obligation = {
        present: false,
        dependencyState: null,
        hasDependencyEvidence: false,
        requiredKinds: [],
        effectiveFrom: null,
        effectiveTo: null,
      };
    } else {
      const o = snap.obligation;
      obligation = {
        present: true,
        dependencyState: o.dependencyState,
        hasDependencyEvidence: hasText(o.dependencyEvidence),
        requiredKinds: o.requiredKinds.slice(),
        effectiveFrom: iso(o.effectiveFrom),
        effectiveTo: iso(o.effectiveTo),
      };
      // The obligation/component checks still populate the diagnostic DTO,
      // but under the defined-price model they are provider-cost diagnostics
      // and no longer push verdict reasons (module header).
      const byKind = new Map(snap.components.map((c) => [c.kind, c]));
      for (const kind of o.requiredKinds) {
        const c = byKind.get(kind);
        if (!c) {
          components.push({
            kind,
            present: false,
            rateState: null,
            applicability: null,
            dependencyState: null,
            fxState: null,
            collectionState: null,
            recoveryState: null,
            hasRateEvidence: false,
            hasApplicabilityEvidence: false,
            hasDependencyEvidence: false,
            hasFxEvidence: false,
            hasCollectionEvidence: false,
            hasRecoveryEvidence: false,
            effectiveFrom: null,
            effectiveTo: null,
            heldReason: null,
          });
          continue;
        }

        const d = componentDiagnostic(c, now);
        components.push(d);
      }
    }
  }

  // Recorded preparation attempts for this payout (row-level facts; admission
  // re-verifies fully before any use).
  let recordedQuotes: PayoutFeeReadiness["recordedQuotes"] = [];
  let recordedQuoteCount = 0;
  if (schemaReady) {
    const quoteRows = (await db.execute(sql`
      SELECT prep_id AS "prepId", caller_key AS "callerKey",
             created_at AS "createdAt", expires_at AS "expiresAt",
             COUNT(*) OVER () AS "totalCount"
      FROM studio_fee_quote_preps WHERE payout_id = ${payoutId}::uuid
      ORDER BY created_at DESC LIMIT 3`)) as any[];
    recordedQuoteCount = quoteRows.length > 0 ? Number(quoteRows[0].totalCount) : 0;
    recordedQuotes = quoteRows.map((q: any) => {
      const exp = q.expiresAt ? new Date(q.expiresAt) : null;
      return {
        prepId: String(q.prepId),
        callerKey: String(q.callerKey),
        createdAt: q.createdAt ? new Date(q.createdAt).toISOString() : "",
        expiresAt: exp ? exp.toISOString() : "",
        expiryInFuture: exp !== null && exp.getTime() > Date.now(),
      };
    });
    // Recorded registry quote preps are audit facts for the old provider-fee
    // admission path; the config gate quotes inline, so they are not verdict
    // reasons under the defined-price model.
  }

  const cfg = await getPayoutPolicyConfig();
  const policy = {
    minimumUsdMicros: cfg?.minimumUsdMicros ?? null,
    schedule: cfg?.schedule ?? null,
    feeFlatUsdMicros: cfg?.feeFlatUsdMicros ?? null,
    feeBps: cfg?.feeBps ?? null,
    feeCollection: cfg?.feeCollection ?? null,
    feeMonthlyActiveUsdMicros: cfg?.feeMonthlyActiveUsdMicros ?? null,
    payoutTimezone: cfg?.payoutTimezone ?? null,
    feeConfigured: cfg !== null && cfg.feeCollection !== null && cfg.feeFlatUsdMicros !== null && cfg.feeBps !== null,
    monthlyConfigured: cfg !== null && cfg.feeMonthlyActiveUsdMicros !== null,
  };
  if (policy.minimumUsdMicros === null) reasons.push("payout minimum unset");
  if (policy.schedule === null) reasons.push("payout schedule unset");
  // Defined-price policy readiness (module header): the configured fee is our
  // own price, so an incomplete policy blocks readiness by itself.
  if (!policy.feeConfigured) reasons.push("payout fee policy unset");
  if (!policy.monthlyConfigured) reasons.push("monthly active-account fee unset");
  // Monthly deduction mechanics ARE implemented (creator-payout-monthly-fee.ts:
  // the gate quotes the monthly component when due; the commit claims the
  // (creator, month) row atomically). Remaining month-end readiness: with the
  // owner's month_end cadence the automatic runner must be env-enabled, or
  // payouts wait for manual commits.
  if (policy.schedule === "month_end") {
    if (process.env.STUDIO_PAYOUT_MONTH_END_AUTO !== "1") {
      reasons.push("month-end automatic payout run disabled (STUDIO_PAYOUT_MONTH_END_AUTO unset)");
    }

    // Missed/unfinished automatic months stay VISIBLE (HIS v16 review point
    // 2): the runs table is the durable record; readiness names each month.
    if (!(await monthEndSchemaReady())) {
      reasons.push("month-end run schema not installed");
    } else if (cfg) {
      const missing = await missingMonthEndRuns(cfg, new Date());
      for (const k of missing.slice(0, 3)) reasons.push(`month-end payout run missing for month ${k}`);
    }
  }

  const execution = { sendingFeeGate: opts.execution.sendingFeeGate };
  if (execution.sendingFeeGate === "not_wired") {
    reasons.push("admission gate not wired in payout composition");
  }

  return {
    payoutId,
    payout,
    route: route
      ? {
          fingerprint: route.fingerprint,
          lane: route.lane,
          connectAccountId: route.connectAccountId,
          destinationCountry: route.destinationCountry,
          currency: route.currency,
          livemode: route.livemode,
        }
      : null,
    routeError,
    schemaReady,
    obligation,
    components,
    recordedQuotes,
    recordedQuoteCount,
    policy,
    execution,
    verdict: reasons.length > 0 ? "HELD" : "ADMISSION_REQUIRED",
    reasons,
  };
}
