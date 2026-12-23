// Canonical app adapter for the authenticated node-studio billing lane.
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import { currentBinding, planChangeSchemaReady, runPlanChangeTransition } from "./plan-current-binding.js";
import { readPlanSale } from "./plan-sales.js";
import { intervalSaleTerms, validatePlanSaleTerms } from "./plan-sale-terms.js";
import { expectedStripeLivemode } from "./stripe.js";
import type { PlanChangeDeps } from "./plan-change-service.js";
import type { BoundPlan, TargetPlan, PlanTier } from "./plan-change-policy.js";
const id = (x: any) => (typeof x === "string" ? x : (x?.id ?? null));

function fail(code: string): never {
  throw new BillingError(code, "Plan change could not be verified.", 409);
}

export function appPlanChangeDeps(
  client: any,
  options: { now?: () => number; expectedLivemode?: () => Promise<boolean>; fulfillmentReady?: () => boolean } = {},
): PlanChangeDeps {
  return {
    client,
    now: options.now ?? (() => Math.floor(Date.now() / 1000)),
    fulfillmentReady: options.fulfillmentReady ?? (() => process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED === "1"),
    fulfill: async (userId, requestId, invoiceId) => {
      if (!(options.fulfillmentReady ?? (() => process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED === "1"))())
        fail("plan_change_fulfillment_not_ready");
      return runPlanChangeTransition({ userId, requestId, providerInvoiceId: invoiceId, now: options.now?.() });
    },
    current: async (userId: string): Promise<BoundPlan> => {
      if (!(await planChangeSchemaReady(db))) fail("plan_change_schema_not_ready");
      const customer = (await db.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${userId}`))[0];
      if (!customer?.stripe_subscription_id || !customer?.stripe_test_customer_id) fail("plan_change_no_subscription");
      const binding = await currentBinding(db, String(customer.stripe_subscription_id), userId);
      if (!binding || binding.planKey !== customer.plan_key) fail("plan_change_current_binding_changed");
      const sub = await client.subscriptions.retrieve(String(customer.stripe_subscription_id));
      const item = sub.items?.data?.[0];
      const mode = await (options.expectedLivemode ?? expectedStripeLivemode)();
      if (
        sub.id !== customer.stripe_subscription_id ||
        id(sub.customer) !== customer.stripe_test_customer_id ||
        sub.metadata?.userId !== userId ||
        sub.livemode !== mode ||
        sub.status !== "active" ||
        sub.items?.has_more ||
        sub.items?.data?.length !== 1 ||
        id(item.price) !== binding.stripePriceId ||
        item.quantity !== 1
      )
        fail("plan_change_provider_binding_mismatch");
      return {
        userId,
        subscriptionId: sub.id,
        customerId: String(customer.stripe_test_customer_id),
        itemId: item.id,
        priceId: binding.stripePriceId,
        planKey: binding.planKey as PlanTier,
        interval: binding.interval,
        currency: "usd",
        amountMinor: binding.amountMinor,
        monthlyCredits: binding.monthlyCredits,
        periodStart: item.current_period_start ?? sub.current_period_start,
        periodEnd: item.current_period_end ?? sub.current_period_end,
        billingAnchor: sub.billing_cycle_anchor,
        livemode: mode,
        status: "active",
        latestInvoicePaid: false,
        cancelAtPeriodEnd: !!sub.cancel_at_period_end,
        pendingUpdate: !!sub.pending_update,
        scheduledChange: !!sub.schedule,
        quantity: 1,
      };
    },
    target: async (key: string, interval: "month" | "year"): Promise<TargetPlan> => {
      if (interval !== "month" && interval !== "year") fail("invalid_interval");
      const { published } = await readPlanSale(key);
      if (!published) fail("plan_change_offer_unavailable");
      const t = intervalSaleTerms(validatePlanSaleTerms(published.terms, true), interval),
        priceId = interval === "year" ? published.annual_stripe_price_id : published.monthly_stripe_price_id;
      if (!priceId || !t.monthlyCredits) fail("plan_change_offer_unavailable");
      return {
        saleId: String(published.id),
        priceId: String(priceId),
        planKey: key as PlanTier,
        interval,
        currency: "usd",
        amountMinor: t.amountMinor,
        monthlyCredits: t.monthlyCredits,
        published: true,
      };
    },
  };
}
