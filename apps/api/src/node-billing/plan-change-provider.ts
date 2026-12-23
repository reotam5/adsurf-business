// Read-only provider adapter. No Stripe write/payment method is invoked here.
import { BillingError } from "./errors.js";
import {
  preparePlanChange,
  upgradeRequest,
  verifyAppliedUpgrade,
  type BoundPlan,
  type TargetPlan,
  type ChangePlan,
  type AppliedProof,
} from "./plan-change-policy.js";
function fail(code: string): never {
  throw new BillingError(code, "Plan change could not be verified.", 409);
}

const id = (v: any) => (typeof v === "string" ? v : typeof v?.id === "string" ? v.id : null);
const epoch = (x: any) => Number.isSafeInteger(x) && x > 0;
const amount = (x: any) => Number.isSafeInteger(x) && x >= 0;

function invoiceSub(i: any) {
  return id(i?.parent?.subscription_details?.subscription ?? i?.subscription);
}

function period(sub: any, item: any) {
  const start = item?.current_period_start ?? sub?.current_period_start,
    end = item?.current_period_end ?? sub?.current_period_end;
  if (
    !epoch(start) ||
    !epoch(end) ||
    end <= start ||
    (item?.current_period_start &&
      sub?.current_period_start &&
      item.current_period_start !== sub.current_period_start) ||
    (item?.current_period_end && sub?.current_period_end && item.current_period_end !== sub.current_period_end)
  )
    fail("plan_change_provider_period_invalid");
  return { start, end };
}

export async function readCanonicalChange(
  client: any,
  userId: string,
  binding: BoundPlan,
  target: TargetPlan,
  now: number,
  ownedScheduleId?: string,
): Promise<ChangePlan> {
  const sub = await client.subscriptions.retrieve(binding.subscriptionId, {
    expand: ["latest_invoice", "default_payment_method"],
  });
  const item = sub?.items?.data?.[0];
  if (
    sub?.id !== binding.subscriptionId ||
    sub.livemode !== binding.livemode ||
    id(sub.customer) !== binding.customerId ||
    sub.metadata?.userId !== userId ||
    sub.items?.has_more ||
    sub.items?.data?.length !== 1 ||
    item.id !== binding.itemId ||
    id(item.price) !== binding.priceId ||
    item.quantity !== 1 ||
    sub.collection_method !== "charge_automatically" ||
    sub.status !== "active" ||
    sub.cancel_at ||
    sub.pause_collection
  )
    fail("plan_change_provider_binding_mismatch");
  if (!["classic", "flexible"].includes(sub.billing_mode?.type)) fail("plan_change_billing_mode_unverified");
  let payment = sub.default_payment_method;
  if (typeof payment === "string") payment = await client.paymentMethods.retrieve(payment);
  if (!payment) {
    const customer = await client.customers.retrieve(binding.customerId, {
      expand: ["invoice_settings.default_payment_method"],
    });
    payment = customer?.invoice_settings?.default_payment_method;
    if (typeof payment === "string") payment = await client.paymentMethods.retrieve(payment);
  }

  if (!payment || !["card", "link"].includes(payment.type)) fail("plan_change_payment_method_unverified");
  const inv =
    typeof sub.latest_invoice === "string" ? await client.invoices.retrieve(sub.latest_invoice) : sub.latest_invoice;
  if (
    !inv ||
    inv.livemode !== binding.livemode ||
    id(inv.customer) !== binding.customerId ||
    invoiceSub(inv) !== sub.id ||
    inv.status !== "paid" ||
    inv.amount_remaining !== 0
  )
    fail("plan_change_current_invoice_unpaid");
  const p = period(sub, item);
  if (
    p.start !== binding.periodStart ||
    p.end !== binding.periodEnd ||
    sub.billing_cycle_anchor !== binding.billingAnchor
  )
    fail("plan_change_current_period_changed");
  // Validate canonical current and target price objects, not request-body money.
  for (const [priceId, expected] of [
    [binding.priceId, binding],
    [target.priceId, target],
  ] as const) {
    const price = await client.prices.retrieve(priceId);
    if (
      price?.id !== priceId ||
      price.livemode !== binding.livemode ||
      price.currency !== "usd" ||
      price.unit_amount !== expected.amountMinor ||
      price.recurring?.interval !== expected.interval ||
      price.recurring?.interval_count !== 1 ||
      price.type !== "recurring" ||
      (priceId === target.priceId && !price.active)
    )
      fail("plan_change_provider_price_mismatch");
  }

  return preparePlanChange(
    userId,
    {
      ...binding,
      latestInvoicePaid: true,
      pendingUpdate: !!sub.pending_update,
      scheduledChange: !!sub.schedule && id(sub.schedule) !== ownedScheduleId,
      cancelAtPeriodEnd: !!sub.cancel_at_period_end,
    },
    target,
    now,
  );
}

export type UpgradeQuote = {
  amountDueMinor: number;
  currency: "usd";
  prorationAt: number;
  subscriptionId: string;
  targetPriceId: string;
  quotedAt: number;
};

export async function previewUpgrade(client: any, change: ChangePlan, now: number): Promise<UpgradeQuote> {
  const request = upgradeRequest(change);
  if (now < request.proration_date || now - request.proration_date > 180 || now >= change.current.periodEnd)
    fail("plan_change_quote_stale");
  const q = await client.invoices.createPreview({
    customer: change.current.customerId,
    subscription: change.current.subscriptionId,
    subscription_details: {
      items: request.items,
      proration_behavior: request.proration_behavior,
      proration_date: request.proration_date,
      ...(request.billing_cycle_anchor ? { billing_cycle_anchor: request.billing_cycle_anchor } : {}),
    },
  });
  if (
    q?.currency !== "usd" ||
    q.livemode !== change.current.livemode ||
    id(q.customer) !== change.current.customerId ||
    !amount(q.amount_due) ||
    (invoiceSub(q) && invoiceSub(q) !== change.current.subscriptionId) ||
    q.lines?.has_more ||
    !Array.isArray(q.lines?.data) ||
    !q.lines.data.length
  )
    fail("plan_change_quote_unverified");
  let targetSeen = false;
  for (const line of q.lines.data) {
    const price = id(line.pricing?.price_details?.price ?? line.price);
    if (![change.current.priceId, change.target.priceId].includes(price ?? ""))
      fail("plan_change_quote_unrelated_line");
    if (price === change.target.priceId) targetSeen = true;
    const itemId = line.parent?.subscription_item_details?.subscription_item ?? line.subscription_item;
    if (itemId && itemId !== change.current.itemId) fail("plan_change_quote_unrelated_line");
  }

  if (!targetSeen) fail("plan_change_quote_unverified");
  return {
    amountDueMinor: q.amount_due,
    currency: "usd",
    prorationAt: request.proration_date,
    subscriptionId: change.current.subscriptionId,
    targetPriceId: change.target.priceId,
    quotedAt: now,
  };
}

/** Finds the VOID subscription_update invoice an expired pending update left behind
 * (created at/after the durable send time), or null when none can be proven. Never
 * creates or mutates anything; absence means the outcome stays unknown/held. */
export async function findVoidUpdateInvoice(client: any, change: ChangePlan, sentAt: number): Promise<string | null> {
  const list = await client.invoices.list({ subscription: change.current.subscriptionId, status: "void", limit: 10 });
  for (const inv of list?.data ?? []) {
    if (
      inv?.livemode !== change.current.livemode ||
      id(inv.customer) !== change.current.customerId ||
      invoiceSub(inv) !== change.current.subscriptionId ||
      inv.billing_reason !== "subscription_update"
    )
      continue;
    if (!Number.isSafeInteger(inv.created) || inv.created < sentAt) continue;
    const lines = inv.lines?.data ?? [];
    if (
      inv.lines?.has_more ||
      lines.length === 0 ||
      !lines.some((l: any) => id(l.pricing?.price_details?.price ?? l.price) === change.target.priceId)
    )
      continue;
    return String(inv.id);
  }

  return null;
}

export async function readAppliedUpgrade(
  client: any,
  change: ChangePlan,
  invoiceId: string,
  quote: UpgradeQuote,
): Promise<{ status: "pending" | "expired" | "conflict" } | { status: "paid_and_applied"; proof: AppliedProof }> {
  if (
    quote.subscriptionId !== change.current.subscriptionId ||
    quote.targetPriceId !== change.target.priceId ||
    quote.prorationAt !== change.prorationAt
  )
    fail("plan_change_quote_binding_mismatch");
  const invoice = await client.invoices.retrieve(invoiceId);
  const sub = await client.subscriptions.retrieve(change.current.subscriptionId);
  if (
    invoice?.id !== invoiceId ||
    invoice.livemode !== change.current.livemode ||
    id(invoice.customer) !== change.current.customerId ||
    invoiceSub(invoice) !== change.current.subscriptionId ||
    invoice.billing_reason !== "subscription_update" ||
    invoice.currency !== "usd" ||
    invoice.amount_due !== quote.amountDueMinor
  )
    fail("plan_change_invoice_unverified");
  if (
    sub?.id !== change.current.subscriptionId ||
    sub.livemode !== change.current.livemode ||
    id(sub.customer) !== change.current.customerId ||
    sub.metadata?.userId !== change.current.userId ||
    sub.items?.has_more ||
    sub.items?.data?.length !== 1 ||
    sub.items.data[0].quantity !== 1
  )
    fail("plan_change_provider_binding_mismatch");
  if (
    invoice.status === "void" &&
    !sub.pending_update &&
    !sub.schedule &&
    id(sub.items.data[0].price) === change.current.priceId
  )
    return { status: "expired" };
  if (
    (id(sub.items.data[0].price) === change.target.priceId && invoice.status !== "paid") ||
    sub.cancel_at ||
    sub.pause_collection
  )
    return { status: "conflict" };
  // Payment and application can arrive separately. Neither alone grants access.
  if (
    invoice.status !== "paid" ||
    invoice.amount_remaining !== 0 ||
    sub.pending_update ||
    id(sub.items.data[0].price) !== change.target.priceId
  )
    return { status: "pending" };
  if (sub.status !== "active" || sub.schedule || id(sub.latest_invoice) !== invoiceId)
    fail("plan_change_current_invoice_changed");
  if (
    invoice.lines?.has_more ||
    !Array.isArray(invoice.lines?.data) ||
    !invoice.lines.data.some(
      (line: any) => id(line.pricing?.price_details?.price ?? line.price) === change.target.priceId,
    )
  )
    fail("plan_change_invoice_lines_unverified");
  const p = period(sub, sub.items.data[0]);
  const proof: AppliedProof = {
    userId: change.current.userId,
    subscriptionId: sub.id,
    customerId: id(sub.customer)!,
    livemode: sub.livemode,
    priceId: id(sub.items.data[0].price)!,
    itemId: sub.items.data[0].id,
    periodStart: p.start,
    periodEnd: p.end,
    billingAnchor: sub.billing_cycle_anchor,
    invoiceSubscriptionId: invoiceSub(invoice)!,
    invoiceId: invoice.id,
    invoicePaid: true,
    pendingUpdate: false,
    amountDueMinor: invoice.amount_due,
    currency: invoice.currency,
    subscriptionStatus: sub.status,
    invoiceStatus: invoice.status,
    invoiceBillingReason: invoice.billing_reason,
    invoiceAmountPaid: invoice.amount_paid,
    invoiceAmountRemaining: invoice.amount_remaining,
    invoiceTargetPriceId: change.target.priceId,
    latestInvoiceId: id(sub.latest_invoice)!,
    quantity: sub.items.data[0].quantity,
    scheduledChange: !!sub.schedule,
  };
  verifyAppliedUpgrade(change, proof);
  return { status: "paid_and_applied", proof };
}
