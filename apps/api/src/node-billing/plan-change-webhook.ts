// Request-bound subscription_update invoice lane; never a full monthly-cycle grant.
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { WebhookPermanent, WebhookTransient } from "./errors.js";
import { planChangeSchemaReady, runPlanChangeTransition } from "./plan-current-binding.js";
import { appPlanChangeDeps } from "./plan-change-app.js";
import { bindPlanChangeInvoice } from "./plan-change-requests.js";
import { readAppliedUpgrade, type UpgradeQuote } from "./plan-change-provider.js";
import { reconcileUpgrade } from "./plan-change-service.js";
import type { ChangePlan } from "./plan-change-policy.js";
const id = (x: any) => (typeof x === "string" ? x : (x?.id ?? null));

export async function fulfillPlanChangeInvoice(
  client: any,
  intent: any,
  invoice: any,
  expectedLivemode: boolean,
): Promise<boolean> {
  if (invoice.billing_reason !== "subscription_update" || invoice.currency !== "usd") return false;
  if (
    process.env.STUDIO_PLAN_CHANGES_ENABLED !== "1" ||
    process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED !== "1" ||
    !(await planChangeSchemaReady(db))
  )
    throw new WebhookTransient("plan_change_not_enabled", "Plan change verification is not enabled.");
  const subscriptionId = id(invoice.parent?.subscription_details?.subscription ?? invoice.subscription);
  const rows = await db.execute(
    sql`SELECT * FROM studio_plan_change_requests WHERE subscription_id=${subscriptionId} AND user_id=${intent.userId} AND livemode=${expectedLivemode} AND kind='upgrade' AND (invoice_id=${invoice.id} OR (invoice_id IS NULL AND status IN ('provider_pending','held'))) ORDER BY created_at DESC LIMIT 2`,
  );
  if (rows.length !== 1)
    throw new WebhookPermanent("plan_change_request_unbound", "Plan change invoice is not bound to one request.");
  const r = rows[0],
    change = r.change_snapshot as ChangePlan;
  if (r.status === "finalized") {
    await runPlanChangeTransition({
      requestId: String(r.id),
      userId: intent.userId,
      providerInvoiceId: String(invoice.id),
    });
    return true;
  }

  if (!r.provider_sent_at || !r.provider_quote)
    throw new WebhookTransient("plan_change_transition_pending", "Plan change verification is pending.");
  if (!r.invoice_id) {
    if (
      !Number.isSafeInteger(invoice.created) ||
      invoice.created < Math.floor(new Date(r.provider_sent_at as string).getTime() / 1000)
    )
      throw new WebhookPermanent("plan_change_invoice_unverified", "Plan change invoice timing does not match.");
    await readAppliedUpgrade(client, change, String(invoice.id), r.provider_quote as UpgradeQuote);
    await bindPlanChangeInvoice(intent.userId, String(r.id), String(invoice.id));
  }

  const result = await reconcileUpgrade(
    appPlanChangeDeps(client, { expectedLivemode: async () => expectedLivemode }),
    intent.userId,
    String(r.id),
  );
  if (result.status !== "finalized")
    throw new WebhookTransient("plan_change_transition_pending", "Payment and plan application are being verified.");
  return true;
}
