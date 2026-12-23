import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { planChangeSchemaReady, currentBinding } from "./plan-current-binding.js";
import { approvedPackDisplay } from "./approved-pack-display.js";
import type { NodeBillingDeps } from "./routes.js";
import { USD_PACKS, SIGNUP_BONUS_CREDITS } from "./catalog.js";
import { subscriptionAllowsAppUse } from "../node-studio/subscription-access.js";
import { getPlanState } from "./helpers.js";
import { BillingError } from "./errors.js";
import { getStripe, getPublishableKey, resolvePackPriceId } from "./stripe.js";
import { resolveCheckoutSession } from "./webhook.js";
import { validateAttribution } from "./conversions.js";
import { planSalesEnabled, planSaleCatalog } from "./plan-sale-catalog.js";
import { listPlanSales } from "./plan-sales.js";
import { intervalSaleTerms, validatePlanSaleTerms } from "./plan-sale-terms.js";
import { planValueEnabled } from "./plan-value.js";
import { PLAN_VALUES, type ValuePlanKey } from "./plan-value-policy.js";
import { marketplacePurchaseCapability } from "./marketplace-gate.js";
import { workflowCheckoutCapability } from "./money-stripe.js";
export type CheckoutUser = { id: string; email?: string | null };

const effectsEnabled = () => process.env.STUDIO_BILLING_EFFECTS_ENABLED === "true";
export const packSalesEnabled = () => process.env.STUDIO_USD_PACK_SALES_ENABLED === "1";

function requireEffectsEnabled() {
  if (!effectsEnabled())
    throw new BillingError("stripe_effects_not_enabled", "決済機能はまだ有効化されていません。", 503);
}

async function rejectSuspended(deps: NodeBillingDeps, id: string) {
  if (await deps.isUserSuspended(id))
    throw new BillingError("user_suspended", "このアカウントは停止されています。", 403);
}

// Public pricing must be the same immutable published sale row used by checkout.
// Drafts and unpublished terms never leak into the marketing surface. Availability
// includes the effect/webhook gates and the plan-sales QA-user restriction.
export async function getPublicBillingOffers() {
  const effects = effectsEnabled() && process.env.STUDIO_BILLING_WEBHOOK_ENABLED === "true";
  const planSalesOpen = effects && planSalesEnabled("__public__");
  const packSalesOpen = effects && packSalesEnabled();
  const { plans } = await listPlanSales();
  return {
    currency: "usd" as const,
    taxInclusive: false as const,
    plans: plans.map((row) => {
      const published = row.published;
      const base = {
        key: row.planKey,
        name: PLAN_VALUES[row.planKey as ValuePlanKey].label,
        storageQuotaBytes: PLAN_VALUES[row.planKey as ValuePlanKey].storageBytes,
        published: !!published,
      };
      if (!published)
        return {
          ...base,
          monthlyChargeMinor: null,
          annualChargeMinor: null,
          annualMonthlyEquivalentMinor: null,
          monthlyCredits: null,
          annualMonthlyCredits: null,
          monthlyAvailable: false,
          annualAvailable: false,
        };
      const terms = validatePlanSaleTerms(published.terms, true),
        month = intervalSaleTerms(terms, "month"),
        year = intervalSaleTerms(terms, "year");
      return {
        ...base,
        monthlyChargeMinor: month.amountMinor,
        annualChargeMinor: year.amountMinor,
        annualMonthlyEquivalentMinor: year.monthlyEquivalentMinor,
        monthlyCredits: terms.monthlyCredits,
        annualMonthlyCredits: terms.annualMonthlyCredits,
        monthlyAvailable: planSalesOpen && !!published.monthly_stripe_price_id,
        annualAvailable: planSalesOpen && !!published.annual_stripe_price_id,
      };
    }),
    packs: Object.values(USD_PACKS).map((pack) => ({
      key: pack.key,
      name: pack.nameJa,
      credits: pack.credits,
      currency: pack.currency,
      priceMinor: pack.priceMinor,
      available: packSalesOpen,
    })),
  };
}

export async function getCurrentBillingCatalog(user: CheckoutUser) {
  // Capability DTO (UI v10 contract): purchasesEnabled is the SERVER truth - it is exactly
  // the flag gating the checkout effect route, never a client-invented or "later" value.
  // Per-item available/purchaseNote reflect the actual policy gates; absent flag on the
  // client renders unavailable (fail-closed for money).
  const effects = effectsEnabled();
  const changes =
    effects &&
    process.env.STUDIO_PLAN_CHANGES_ENABLED === "1" &&
    process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED === "1" &&
    (await planChangeSchemaReady(db));
  const owner = changes
    ? (await db.execute(sql`SELECT stripe_subscription_id FROM studio_billing_customers WHERE user_id=${user.id}`))[0]
    : null;
  // Three-state subscription ground truth (billing state): a stored
  // stripe_subscription_id is authoritative for "a paid subscription was bound"; its
  // ABSENCE is authoritative for "no paid subscription bound locally" (e.g. a granted
  // plan). But a MISSING currentBinding for a stored id proves nothing - the read can
  // fail or the original binding row can be absent - and must surface as UNKNOWN, never
  // as a verified grant. planChangesEnabled/planChangeInterval stay exactly as before;
  // planChangeUnavailable only NAMES the false case, it never widens the gate.
  let binding = null;
  if (owner?.stripe_subscription_id) {
    try {
      binding = await currentBinding(db, String(owner.stripe_subscription_id), user.id);
    } catch {
      binding = null;
    } // read failure is unknown, not absence
  }

  // No stored subscription id alone does NOT prove no billing relationship: a pending
  // plan checkout intent (payment in flight, or the paid-invoice/webhook recovery path
  // still settling) means the account may be becoming a paid subscriber right now. That
  // state is UNKNOWN (fail-closed), never the categorical no-interval state.
  let pendingPlan = false;
  if (changes && !owner?.stripe_subscription_id) {
    pendingPlan = !!(
      await db.execute(
        sql`SELECT 1 FROM studio_billing_checkout_intents WHERE user_id=${user.id} AND kind='plan' AND status='pending' LIMIT 1`,
      )
    )[0];
  }

  const planChangeUnavailable = !changes
    ? "disabled"
    : owner?.stripe_subscription_id
      ? binding
        ? null
        : "binding_unverified"
      : pendingPlan
        ? "binding_unverified"
        : "no_subscription";
  // Server-truth in-flight plan change (billing statebilling controls): the page
  // renders the persisted target/date/status after every refetch and never re-offers an
  // active control that would only fail already_pending. Whitelist = genuinely in-flight
  // statuses only (provider_pending/held/verified/scheduled); an unconfirmed 'prepared'
  // quote never locks the page (abandon -> expired, or idempotent same-key resume). Read
  // failure surfaces as an explicit unknown state, fail closed.
  let planChangePending = null;
  if (changes) {
    try {
      const pr = (
        await db.execute(
          sql`SELECT id,status,change_snapshot FROM studio_plan_change_requests WHERE user_id=${user.id} AND status IN ('provider_pending','held','verified','scheduled') ORDER BY updated_at DESC LIMIT 1`,
        )
      )[0];
      if (pr) {
        const c = pr.change_snapshot as {
          kind?: unknown;
          current?: { planKey?: unknown };
          target?: { planKey?: unknown; interval?: unknown };
          effectiveAt?: unknown;
        };
        planChangePending = {
          status: String(pr.status),
          kind: String(c?.kind ?? ""),
          currentPlan: String(c?.current?.planKey ?? ""),
          targetPlan: String(c?.target?.planKey ?? ""),
          interval: c?.target?.interval === "year" ? "year" : "month",
          effectiveAt: Number(c?.effectiveAt ?? 0),
        };
      }
    } catch {
      planChangePending = {
        status: "unknown",
        kind: "",
        currentPlan: "",
        targetPlan: "",
        interval: "month",
        effectiveAt: 0,
      };
    } // read failure: control unknown = fail closed, never silently re-enable
  }

  const effectsNote = "決済機能はまだ有効化されていません。";
  return {
    signupBonusCredits: SIGNUP_BONUS_CREDITS,
    purchasesEnabled: effects,
    planChangesEnabled: !!(changes && binding),
    planChangeInterval: binding?.interval ?? null,
    ...(planChangeUnavailable ? { planChangeUnavailable } : {}),
    ...(planChangePending ? { planChangePending } : {}),
    ...marketplacePurchaseCapability(),
    ...workflowCheckoutCapability(),
    ...(effects ? {} : { purchaseNote: effectsNote }),
    packs: await approvedPackDisplay(user),
    plans: await planSaleCatalog(effects && planSalesEnabled(user.id)),
    effectsEnabled: effects,
  };
}

export async function createCurrentCheckout(user: CheckoutUser, deps: NodeBillingDeps, body: any) {
  requireEffectsEnabled();
  await rejectSuspended(deps, user.id);
  const itemKey = String(body?.item ?? "");
  const pack = (USD_PACKS as Record<string, any>)[itemKey];
  const plan = (PLAN_VALUES as Record<string, any>)[itemKey];
  if (!pack && !plan) throw new BillingError("invalid_item", "購入項目が不正です。");
  if (pack && !packSalesEnabled())
    throw new BillingError("pack_sales_unavailable", "追加クレジットの購入は準備中です。", 503);
  if (pack && !subscriptionAllowsAppUse(await getPlanState(user.id)))
    throw new BillingError("subscription_required", "追加クレジットの購入には月額プランへの登録が必要です。", 402);
  // Plan terms are validated by the published sale row itself (plan-sales.ts); the
  // legacy JPY policy gate is gone with the JPY lane.
  const client = await (deps.getStripeClient ?? getStripe)();
  let priceId: string;
  // TRK #58: the verified pre-tax amount rides the checkout response so the browser's
  // begin_checkout event can carry the catalog value (the browser never invents prices).
  let amountMinor: number;
  if (plan) {
    if (!planSalesEnabled(user.id)) throw new BillingError("sale_unavailable", "プラン購入は準備中です。", 503);
    const interval = body?.interval;
    if (interval !== "month" && interval !== "year")
      throw new BillingError("invalid_interval", "請求間隔を選択してください。", 400);
    const { readPlanSale } = await import("./plan-sales.js");
    const sale = (await readPlanSale(itemKey)).published;
    const id = interval === "year" ? sale?.annual_stripe_price_id : sale?.monthly_stripe_price_id;
    if (!id) throw new BillingError("sale_unavailable", "プラン価格を準備中です。", 503);
    priceId = String(id);
    amountMinor = intervalSaleTerms(validatePlanSaleTerms(sale!.terms, true), interval).amountMinor;
  } else {
    priceId = await resolvePackPriceId(client, pack);
    amountMinor = pack.priceMinor;
  }

  const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
  // BUY: the canvas purchase modal sends returnTo so the buyer lands back on the editor.
  // Whitelist in-app paths only - never an arbitrary redirect target.
  const returnTo = typeof body?.returnTo === "string" ? body.returnTo : null;
  if (
    returnTo !== null &&
    !/^(?:\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?|\/w\/[A-Za-z0-9_-]+)$/.test(returnTo)
  )
    throw new BillingError("invalid_return_to", "戻り先が不正です。", 400);
  // Durable intent first, external-session verification before any fresh session, same-key
  // retry after timeouts - see resolveCheckoutSession in ./webhook.ts (security 2026-11-04).
  // TRK #58: optional ad-click attribution from the browser. Strictly validated and
  // stamped into Stripe metadata only; never part of any billing decision.
  const attribution = validateAttribution(body?.attribution);
  const session = await resolveCheckoutSession(client, {
    userId: user.id,
    userEmail: (user as { email?: string }).email ?? null,
    itemKey,
    kind: pack ? "pack" : "plan",
    stripePriceId: priceId,
    webUrl,
    returnTo,
    attribution,
  });
  return {
    checkout: {
      id: session.sessionId,
      url: session.url,
      clientSecret: session.clientSecret,
      publishableKey: await getPublishableKey(),
      amountMinor,
      currency: "usd",
    },
  };
}
