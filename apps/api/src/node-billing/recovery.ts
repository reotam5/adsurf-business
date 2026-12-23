// Saved payment method lookup (presence only - NOT a chargeability guarantee: Stripe can
// still require authentication or decline at charge time). Order: subscription default,
// then customer invoice settings, then first card. Returns null when none exists.
//
// The JPY automatic-recovery charge lane (planRecoveryAttempt / executeRecoveryAttempt,
// RECOVERY_MIN_JPY, JPY rate snapshot) is REMOVED with the yen cleanup (owner 2026-11-14:
// no real customers yet, remove obsolete yen records/logic, no compatibility layer).
// Automatic off-session collection stays OFF; any future USD recovery lane is a new,
// separately approved design, not a revival of this one. The negative-balance generation
// block in authorizeGeneration and the debt offset against purchases/grants are unaffected.
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioBillingCustomers } from "../db/node-billing-schema.js";
import { getStripe } from "./stripe.js";

export async function findSavedPaymentMethod(userId: string): Promise<string | null> {
  const [customer] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, userId));
  if (!customer?.stripeTestCustomerId) return null;
  const client = await getStripe();
  if (customer.stripeSubscriptionId) {
    const sub = await client.subscriptions.retrieve(customer.stripeSubscriptionId);
    const pm = (sub.default_payment_method as string | null) ?? null;
    if (pm) return pm;
  }

  const cust = await client.customers.retrieve(customer.stripeTestCustomerId);
  if (!("deleted" in cust && cust.deleted)) {
    const pm = (cust.invoice_settings?.default_payment_method as string | null) ?? null;
    if (pm) return pm;
  }

  const pms = await client.paymentMethods.list({ customer: customer.stripeTestCustomerId, type: "card", limit: 1 });
  if (pms.data[0]?.id) return pms.data[0].id;
  // Reusable Link methods saved successfully by Checkout also satisfy presence.
  const links = await client.paymentMethods.list({ customer: customer.stripeTestCustomerId, type: "link", limit: 1 });
  return links.data[0]?.id ?? null;
}
