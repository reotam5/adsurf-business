import { saleCheckoutAmountMatches, saleInvoiceAmountMatches } from "./plan-sale-totals.js";
import { attributionFromMetadata, dispatchPurchaseConversionInBackground } from "./conversions.js";
// TRK #58: conversion dispatch log callback (request-scoped webhook logger when present).
type ConversionLog = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) => void;

const noopConversionLog: ConversionLog = () => {};
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { WebhookPermanent, WebhookTransient } from "./errors.js";
import { findPlanSalePrice, bindPlanSaleSubscription } from "./plan-sales.js";
import { grantPlanSaleMonth } from "./plan-sale-credits.js";
import { salePeriodBindingError } from "./plan-sale-terms.js";
import { expectedStripeLivemode } from "./stripe.js";
import {
  planChangeSchemaReady,
  hasAnyVersion,
  activePlanChangeRequest,
  currentBinding,
  transitionCurrentBinding,
} from "./plan-current-binding.js";
const fail = (code: string): never => {
  throw new WebhookPermanent(code, "購入時のUSDプラン条件を確認できません。");
};

/** After an approved immediate interval switch (monthly->yearly), Stripe resets the live
 * billing_cycle_anchor to the switch time, but the ORIGINAL purchase anchor owns the
 * monthly credit cadence (approved: same monthly credit rule, balance preserved). Bind
 * renewals with the stored original anchor - the immutable-facts guard in
 * bindPlanSaleSubscription would otherwise permanently reject every renewal invoice
 * after the switch. First purchase (no row) binds the live anchor as before. */
async function originalBindAnchor(tx: any, subscriptionId: string, liveAnchor: number): Promise<Date> {
  const row = (
    await tx.execute(
      sql`SELECT credit_anchor FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subscriptionId}`,
    )
  )[0];
  return row ? new Date(row.credit_anchor as string) : new Date(liveAnchor * 1000);
}

export async function verifySaleCheckout(
  client: any,
  intent: any,
  session: any,
  expectedLivemode?: boolean,
  log: ConversionLog = noopConversionLog,
) {
  const price = await findPlanSalePrice(String(intent.stripePriceId ?? ""));
  if (!price) return false;
  if (price.sale.plan_key !== intent.itemKey) fail("sale_plan_mismatch");
  // Lane check is environment-relative: live objects are REQUIRED in production and
  // rejected in development (and vice versa), so a cross-mode replay never fulfills.
  const expected = expectedLivemode ?? (await expectedStripeLivemode());
  if (
    session.livemode !== expected ||
    session.currency !== "usd" ||
    !saleCheckoutAmountMatches(session, price.amountMinor) ||
    session.payment_status !== "paid" ||
    session.mode !== "subscription"
  )
    fail("sale_checkout_mismatch");
  const subId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  if (!subId) fail("missing_subscription");
  const sub = await client.subscriptions.retrieve(subId);
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  if (
    sub.livemode !== expected ||
    sub.status !== "active" ||
    sub.metadata?.userId !== intent.userId ||
    sub.metadata?.itemKey !== intent.itemKey ||
    customer !== intent.stripeCustomerId ||
    String(session.customer) !== customer ||
    sub.items?.data?.length !== 1 ||
    sub.items.data[0].price?.id !== intent.stripePriceId ||
    (sub.items.data[0].quantity ?? 1) !== 1
  )
    fail("sale_subscription_mismatch");
  // TRK #58: the intent flip is the exactly-once claim for the first-purchase conversion:
  // the webhook lane and the embedded-checkout reconcile lane both run verifySaleCheckout,
  // and only the call that flips pending->completed (user-row-locked tx) may dispatch.
  let claimedFirstPurchase = false;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM "user" WHERE id=${intent.userId} FOR NO KEY UPDATE`);
    const cur = (await tx.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${intent.userId}`))[0];
    if (
      cur?.stripe_test_customer_id !== customer ||
      (cur.stripe_subscription_id && cur.plan_key && cur.stripe_subscription_id !== subId)
    )
      fail("sale_customer_mismatch");
    await tx.execute(
      sql`UPDATE studio_billing_customers SET plan_key=${intent.itemKey},stripe_subscription_id=${subId},updated_at=now() WHERE user_id=${intent.userId}`,
    );
    const flipped = (await tx.execute(
      sql`UPDATE studio_billing_checkout_intents SET status='completed',stripe_subscription_id=${subId},updated_at=now() WHERE id=${intent.id}::uuid AND status='pending' RETURNING id`,
    )) as any[];
    claimedFirstPurchase = flipped.length > 0;
  });
  // TRK #58: stamp click attribution onto the subscription (best-effort, post-commit) so
  // every later renewal invoice inherits it. userId/itemKey are re-stamped because the
  // renewal lane verifies subscription metadata identity. Fire-and-forget: this optional
  // write must never delay fulfillment (first credits grant) behind a Stripe timeout.
  const attribution = attributionFromMetadata(session.metadata ?? null);
  if (attribution) {
    void client.subscriptions
      .update(subId, { metadata: { userId: intent.userId, itemKey: intent.itemKey, ...attribution } })
      .catch(() => {
        /* attribution is best-effort */
      });
  }

  // The subscription_create invoice is excluded from renewal dispatch below, so this money
  // is reported exactly once. Email is resolved inside dispatch (background).
  if (claimedFirstPurchase)
    dispatchPurchaseConversionInBackground(
      {
        eventId: String(session.id),
        userId: intent.userId,
        valueUsd: price.amountMinor / 100,
        currency: "usd",
        itemKey: intent.itemKey,
        kind: "plan",
        clickIds: attribution,
      },
      log,
    );
  return true;
}

export async function fulfillScheduledSaleUpdate(
  client: any,
  intent: any,
  invoice: any,
  expectedLivemode?: boolean,
  log: ConversionLog = noopConversionLog,
) {
  if (invoice.billing_reason !== "subscription_update") return false;
  const subId = invoice.parent?.subscription_details?.subscription ?? invoice.subscription;
  const changeReady = await planChangeSchemaReady(db);
  let active = changeReady ? await activePlanChangeRequest(db, String(subId), intent.userId) : null;
  if (!active || active.kind !== "downgrade" || !["scheduled", "finalized"].includes(String(active.status))) {
    const prior = changeReady
      ? (
          await db.execute(
            sql`SELECT * FROM studio_plan_change_requests WHERE subscription_id=${String(subId)} AND user_id=${intent.userId} AND kind='downgrade' AND status='finalized' AND invoice_id=${String(invoice.id)} LIMIT 1`,
          )
        )[0]
      : null;
    if (!prior) return false;
    active = prior;
  }

  return fulfillSaleInvoice(client, intent, invoice, expectedLivemode, active, log);
}

export async function fulfillSaleInvoice(
  client: any,
  intent: any,
  invoice: any,
  expectedLivemode?: boolean,
  scheduledRequest?: any,
  log: ConversionLog = noopConversionLog,
) {
  const price = await findPlanSalePrice(String(intent.stripePriceId ?? ""));
  if (!price) return false;
  if (price.sale.plan_key !== intent.itemKey) fail("sale_plan_mismatch");
  const expected = expectedLivemode ?? (await expectedStripeLivemode());
  const subId = invoice.parent?.subscription_details?.subscription ?? invoice.subscription;
  const sub = await client.subscriptions.retrieve(String(subId));
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  const reason = String(invoice.billing_reason ?? "");
  // Ordinary updates remain in the plan-change lane. Only a proven scheduled phase
  // boundary below may use full-period fulfillment.
  if (reason !== "subscription_create" && reason !== "subscription_cycle" && reason !== "subscription_update")
    fail("sale_invoice_not_cycle");
  // Plan-change state (schema-gated: absent tables => no versions/requests can exist).
  const changeReady = await planChangeSchemaReady(db);
  let active = changeReady ? await activePlanChangeRequest(db, String(subId), intent.userId) : null;
  // A schedule phase can emit a full-period subscription_update invoice. Admit only
  // the exact durable scheduled downgrade and its canonical phase, never a generic update.
  const scheduledUpdate = reason === "subscription_update";
  if (scheduledUpdate && !scheduledRequest) return false;
  if (scheduledUpdate) active = scheduledRequest;
  const lines = invoice.lines?.data ?? [];
  if (invoice.lines?.has_more || lines.length !== 1) fail("sale_invoice_lines");
  const line = lines[0],
    linePrice = line.pricing?.price_details?.price ?? line.price?.id;
  if (scheduledUpdate) {
    if (!active || active.kind !== "downgrade" || !["scheduled", "finalized"].includes(String(active.status)))
      return false;
    const snap = active.change_snapshot as any,
      at = Number(snap?.effectiveAt),
      target = snap?.target;
    if (
      !active.schedule_id ||
      !Number.isSafeInteger(at) ||
      at <= 0 ||
      !target ||
      snap?.current?.subscriptionId !== String(subId) ||
      snap?.current?.userId !== intent.userId ||
      active.livemode !== expected
    )
      fail("sale_schedule_update_mismatch");
    const canonical = await client.invoices.retrieve(String(invoice.id));
    if (
      canonical.id !== invoice.id ||
      canonical.billing_reason !== "subscription_update" ||
      canonical.livemode !== expected ||
      canonical.status !== "paid" ||
      String(canonical.customer) !== String(invoice.customer) ||
      String(canonical.parent?.subscription_details?.subscription ?? canonical.subscription) !== String(subId)
    )
      fail("sale_schedule_update_mismatch");
    const semantic = (x: any) => ({
      currency: x.currency,
      total: x.total,
      amountPaid: x.amount_paid,
      amountDue: x.amount_due,
      remaining: x.amount_remaining,
      more: x.lines?.has_more,
      lines: x.lines?.data?.map((l: any) => ({
        id: l.id,
        price: l.pricing?.price_details?.price ?? l.price?.id,
        quantity: l.quantity ?? 1,
        amount: l.amount,
        currency: l.currency,
        start: l.period?.start,
        end: l.period?.end,
        proration: l.parent?.subscription_item_details?.proration,
        item: l.parent?.subscription_item_details?.subscription_item,
        subscription: l.parent?.subscription_item_details?.subscription,
      })),
    });
    if (JSON.stringify(semantic(canonical)) !== JSON.stringify(semantic(invoice)))
      fail("sale_schedule_update_mismatch");
    const schedule = await client.subscriptionSchedules.retrieve(String(active.schedule_id));
    const sid = (x: any) => (typeof x === "string" ? x : x?.id);
    const phase = schedule.phases?.find((p: any) => p.start_date === at);
    const item = sub.items?.data?.[0],
      pi = phase?.items?.[0];
    if (
      schedule.id !== active.schedule_id ||
      schedule.livemode !== expected ||
      sid(schedule.customer) !== customer ||
      sid(schedule.subscription ?? schedule.released_subscription) !== String(subId) ||
      sid(sub.schedule) !== schedule.id ||
      schedule.status !== "active" ||
      schedule.current_phase?.start_date !== at ||
      !phase ||
      phase.items?.length !== 1 ||
      sid(pi?.price ?? pi?.plan) !== target.priceId ||
      (pi.quantity ?? 1) !== 1 ||
      linePrice !== target.priceId ||
      line.period?.start !== at ||
      item?.current_period_start !== at ||
      line.period?.end !== item?.current_period_end ||
      phase.end_date !== line.period?.end ||
      line.parent?.subscription_item_details?.proration !== false ||
      line.parent?.subscription_item_details?.subscription_item !== item?.id ||
      sid(line.parent?.subscription_item_details?.subscription) !== String(subId)
    )
      fail("sale_schedule_update_mismatch");
  }

  const versioned = changeReady ? await hasAnyVersion(db, String(subId), intent.userId) : false;
  if (reason === "subscription_create" || (!active && !versioned)) {
    // ORIGINAL first-purchase/unchanged-subscription path: byte-identical pre-plan-change
    // semantics, original immutable purchase facts.
    if (
      invoice.livemode !== expected ||
      sub.livemode !== expected ||
      invoice.status !== "paid" ||
      invoice.currency !== "usd" ||
      !saleInvoiceAmountMatches(invoice, price.amountMinor) ||
      sub.status !== "active" ||
      sub.metadata?.userId !== intent.userId ||
      sub.metadata?.itemKey !== intent.itemKey ||
      String(invoice.customer) !== customer ||
      customer !== intent.stripeCustomerId ||
      sub.items?.data?.length !== 1 ||
      sub.items.data[0].price?.id !== intent.stripePriceId ||
      (sub.items.data[0].quantity ?? 1) !== 1
    )
      fail("sale_invoice_mismatch");
    if (
      linePrice !== intent.stripePriceId ||
      (line.quantity ?? 1) !== 1 ||
      line.amount !== price.amountMinor ||
      line.currency !== "usd"
    )
      fail("sale_invoice_line_mismatch");
    // Canonical period/anchor/calendar binding (shared helper; identical error codes).
    const periodError = salePeriodBindingError(line, Number(sub.billing_cycle_anchor), price.interval);
    if (periodError) fail(periodError);
    const anchor = Number(sub.billing_cycle_anchor),
      end = Number(line.period.end);
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM "user" WHERE id=${intent.userId} FOR NO KEY UPDATE`);
      const bindAnchor = await originalBindAnchor(tx, String(subId), anchor);
      const cur = (await tx.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${intent.userId}`))[0];
      if (
        cur?.stripe_test_customer_id !== customer ||
        cur?.stripe_subscription_id !== String(subId) ||
        cur?.plan_key !== intent.itemKey
      )
        fail("stale_subscription");
      await bindPlanSaleSubscription(tx, {
        subscriptionId: String(subId),
        userId: intent.userId,
        planKey: intent.itemKey,
        saleId: String(price.sale.id),
        interval: price.interval as "month" | "year",
        stripePriceId: intent.stripePriceId,
        anchor: bindAnchor,
        paidThrough: new Date(end * 1000),
      });
      await tx.execute(
        sql`UPDATE studio_billing_customers SET plan_current_period_end=greatest(coalesce(plan_current_period_end,'epoch'::timestamp),${new Date(end * 1000).toISOString()}::timestamptz),updated_at=now() WHERE user_id=${intent.userId}`,
      );
    });
    await grantPlanSaleMonth(intent.userId, String(subId));
    // TRK #58: renewal conversion only. subscription_create money was already reported at
    // checkout. The exactly-once claim is an independent durable ledger marker keyed by the
    // invoice id - never grant.applied, which an unrelated timer/refresh grant can suppress.
    // The claim runs inside the background dispatch (claimDedupeKey), never awaited here,
    // so a contended per-user lock cannot hold the Stripe webhook response open.
    if (reason === "subscription_cycle")
      dispatchPurchaseConversionInBackground(
        {
          eventId: String(invoice.id),
          userId: intent.userId,
          valueUsd: price.amountMinor / 100,
          currency: "usd",
          itemKey: intent.itemKey,
          kind: "plan_renewal",
          clickIds: attributionFromMetadata(sub.metadata ?? null),
          claimDedupeKey: String(invoice.id),
        },
        log,
      );
    return true;
  }

  // CHANGED-SUBSCRIPTION cycle path: validate against the EFFECTIVE CURRENT version, never
  // the original checkout facts. Identity checks are plan-version-independent.
  if (
    invoice.livemode !== expected ||
    sub.livemode !== expected ||
    invoice.status !== "paid" ||
    invoice.currency !== "usd" ||
    sub.status !== "active" ||
    sub.metadata?.userId !== intent.userId ||
    String(invoice.customer) !== customer ||
    customer !== intent.stripeCustomerId ||
    sub.items?.data?.length !== 1 ||
    (sub.items.data[0].quantity ?? 1) !== 1
  )
    fail("sale_invoice_mismatch");
  const effective0 = await currentBinding(db, String(subId), intent.userId);
  if (!effective0) fail("sale_invoice_mismatch");
  const effective = effective0!; // guarded above (const-arrow fail() does not narrow for tsc)
  const snap = active?.change_snapshot as any,
    targetPrice = snap?.target?.priceId;
  const applies = !!active && linePrice === targetPrice;
  // Recoverable transition race: the invoice applying a durable request arrived before the
  // request reached a provider-verified state - RETRY (transient), never permanently skip.
  if (applies && !["verified", "scheduled", ...(scheduledUpdate ? ["finalized"] : [])].includes(String(active.status)))
    throw new WebhookTransient("plan_change_transition_pending", "プラン変更の反映を確認中です。");
  if (
    !applies &&
    (sub.items.data[0].price?.id !== effective.stripePriceId ||
      !saleInvoiceAmountMatches(invoice, effective.amountMinor) ||
      linePrice !== effective.stripePriceId ||
      (line.quantity ?? 1) !== 1 ||
      line.amount !== effective.amountMinor ||
      line.currency !== "usd")
  ) {
    // Late-committing request targeting THIS price: recoverable; otherwise permanent.
    const late = await activePlanChangeRequest(db, String(subId), intent.userId);
    if (late && (late.change_snapshot as any)?.target?.priceId === linePrice)
      throw new WebhookTransient("plan_change_transition_pending", "プラン変更の反映を確認中です。");
    fail("sale_invoice_line_mismatch");
  }

  // Canonical period/anchor/calendar binding against the version being validated.
  const periodError = salePeriodBindingError(
    line,
    Number(sub.billing_cycle_anchor),
    applies ? snap.target.interval : effective.interval,
  );
  if (periodError) fail(periodError);
  const anchor = Number(sub.billing_cycle_anchor),
    end = Number(line.period.end);
  let heldBoundary = false;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM "user" WHERE id=${intent.userId} FOR NO KEY UPDATE`);
    const bindAnchor = await originalBindAnchor(tx, String(subId), anchor);
    let eff = effective;
    if (applies) {
      // Transactional transition seam: verified provider fact is the request-bound paid
      // invoice (upgrade: bound proration invoice; downgrade: THIS paid cycle invoice).
      // Commits the new current version + customer plan_key + request finalization BEFORE
      // any new-period grant below. Upgrades also issue the APPROVED prorated topup in the
      // same transaction, based on the durable pinned prorationAt (same basis as payment).
      const seam = await transitionCurrentBinding(tx, {
        requestId: String(active.id),
        userId: intent.userId,
        providerInvoiceId:
          String(active.kind) === "upgrade" ? String(active.invoice_id ?? "") : String(invoice.id ?? ""),
      });
      if ((seam as any).held === true) {
        heldBoundary = true;
        return;
      } // commit ONLY the durable renewal-boundary hold

      eff = seam as any;
      if (
        sub.items.data[0].price?.id !== eff.stripePriceId ||
        !saleInvoiceAmountMatches(invoice, eff.amountMinor) ||
        (line.quantity ?? 1) !== 1 ||
        line.amount !== eff.amountMinor ||
        line.currency !== "usd"
      )
        fail("sale_invoice_line_mismatch");
    }

    const cur = (await tx.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${intent.userId}`))[0];
    if (
      cur?.stripe_test_customer_id !== customer ||
      cur?.stripe_subscription_id !== String(subId) ||
      cur?.plan_key !== eff.planKey
    )
      fail("stale_subscription");
    // paid_through extends on the ORIGINAL immutable purchase binding (unchanged facts).
    await bindPlanSaleSubscription(tx, {
      subscriptionId: String(subId),
      userId: intent.userId,
      planKey: intent.itemKey,
      saleId: String(price.sale.id),
      interval: price.interval as "month" | "year",
      stripePriceId: intent.stripePriceId,
      anchor: bindAnchor,
      paidThrough: new Date(end * 1000),
    });
    await tx.execute(
      sql`UPDATE studio_billing_customers SET plan_current_period_end=greatest(coalesce(plan_current_period_end,'epoch'::timestamp),${new Date(end * 1000).toISOString()}::timestamptz),updated_at=now() WHERE user_id=${intent.userId}`,
    );
  });
  // Renewal-boundary hold committed above: the invoice stays retryable until reconciliation
  // resolves the held request (transient, never a permanent skip, never a guessed grant).
  if (heldBoundary) throw new WebhookTransient("plan_change_transition_pending", "プラン変更の反映を確認中です。");
  // New-period grant reads the effective CURRENT version (post-transition when applied).
  await grantPlanSaleMonth(intent.userId, String(subId));
  // TRK #58: renewal / scheduled-phase conversion at the effective current price.
  // line.amount was verified above to equal the effective current version's price. Exactly
  // once via the durable invoice-keyed claim marker, independent of grant.applied. The
  // claim runs inside the background dispatch (claimDedupeKey), never awaited here.
  if (reason === "subscription_cycle" || reason === "subscription_update")
    dispatchPurchaseConversionInBackground(
      {
        eventId: String(invoice.id),
        userId: intent.userId,
        valueUsd: Number(line.amount) / 100,
        currency: "usd",
        itemKey: intent.itemKey,
        kind: "plan_renewal",
        clickIds: attributionFromMetadata(sub.metadata ?? null),
        claimDedupeKey: String(invoice.id),
      },
      log,
    );
  return true;
}
