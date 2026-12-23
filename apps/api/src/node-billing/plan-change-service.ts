// Request/provider orchestration only. No registered routes or live client selection.
// The app must supply authenticated owner, canonical local bindings/published target,
// and a credit-fulfillment readiness gate. Current app supplies none: inactive.
import { BillingError } from "./errors.js";
import type { BoundPlan, TargetPlan, ChangePlan } from "./plan-change-policy.js";
import { upgradeRequest } from "./plan-change-policy.js";
import {
  readCanonicalChange,
  previewUpgrade,
  readAppliedUpgrade,
  findVoidUpdateInvoice,
  type UpgradeQuote,
} from "./plan-change-provider.js";
import {
  reservePlanChange,
  findOwnedPlanChangeKey,
  getOwnedPlanChange,
  pinUpgradeQuote,
  beginUpgradeProviderRequest,
  bindPlanChangeInvoice,
  recordVerifiedUpgrade,
  holdPlanChange,
  expireUnappliedUpgrade,
  recordProviderExpiry,
} from "./plan-change-requests.js";
function fail(code: string): never {
  throw new BillingError(code, "Plan change could not be verified.", 409);
}

const id = (v: any) => (typeof v === "string" ? v : typeof v?.id === "string" ? v.id : null);

export type PlanChangeDeps = {
  client: any;
  now: () => number;
  current: (userId: string) => Promise<BoundPlan>;
  target: (planKey: string, interval: "month" | "year") => Promise<TargetPlan>;
  fulfillmentReady: () => boolean;
  fulfill?: (userId: string, requestId: string, invoiceId: string) => Promise<unknown>;
};

function gate() {
  if (process.env.STUDIO_PLAN_CHANGES_ENABLED !== "1") fail("plan_changes_disabled");
}

export async function prepareUpgradeQuote(
  deps: PlanChangeDeps,
  userId: string,
  requestKey: string,
  targetKey: string,
  interval: "month" | "year",
) {
  gate();
  const old = await findOwnedPlanChangeKey(userId, requestKey);
  if (old) {
    const c = old.change_snapshot as ChangePlan;
    if (c.target.planKey !== targetKey || c.target.interval !== interval) fail("plan_change_request_conflict");
    if (old.status === "prepared" && !old.provider_quote) {
      const q = await previewUpgrade(deps.client, c, deps.now());
      return pinUpgradeQuote(userId, String(old.id), q);
    }

    return old;
  }

  const current = await deps.current(userId),
    target = await deps.target(targetKey, interval),
    now = deps.now();
  const change = await readCanonicalChange(deps.client, userId, current, target, now);
  if (change.kind !== "upgrade") fail("plan_change_not_upgrade");
  const row = await reservePlanChange(userId, requestKey, change.current, change.target, now);
  const q = await previewUpgrade(deps.client, row.change_snapshot as ChangePlan, now);
  return pinUpgradeQuote(userId, String(row.id), q);
}

export async function confirmUpgrade(
  deps: PlanChangeDeps,
  userId: string,
  requestId: string,
  displayedAmountMinor: number,
) {
  gate();
  if (!deps.fulfillmentReady()) fail("plan_change_fulfillment_not_ready");
  const r = await getOwnedPlanChange(userId, requestId);
  if (!r) fail("plan_change_not_found");
  const change = r.change_snapshot as ChangePlan,
    q = r.provider_quote as UpgradeQuote | null;
  if (!q || q.amountDueMinor !== displayedAmountMinor || !Number.isSafeInteger(displayedAmountMinor))
    fail("plan_change_quote_confirmation_mismatch");
  // Retried confirmation never re-sends an unknown/previously sent provider write.
  if (r.status !== "prepared") return reconcileUpgrade(deps, userId, requestId);
  const current = await deps.current(userId);
  if (
    current.subscriptionId !== change.current.subscriptionId ||
    current.priceId !== change.current.priceId ||
    current.userId !== userId ||
    current.livemode !== change.current.livemode
  )
    fail("plan_change_current_binding_changed");
  await readCanonicalChange(deps.client, userId, change.current, change.target, deps.now());
  const started = await beginUpgradeProviderRequest(userId, requestId, deps.now());
  try {
    const result = await deps.client.subscriptions.update(change.current.subscriptionId, upgradeRequest(change), {
      idempotencyKey: started.provider_idempotency_key,
    });
    // The response is not fulfillment proof. A later canonical read verifies both payment
    // and application, including the exact invoice total and price binding.
    const invoiceId = id(result?.latest_invoice);
    if (!invoiceId) {
      await holdPlanChange(userId, requestId, "provider_outcome_unknown");
      return { status: "held" as const };
    }

    const verified = await readAppliedUpgrade(deps.client, change, invoiceId, q);
    await bindPlanChangeInvoice(userId, requestId, invoiceId);
    if (Number.isSafeInteger(result?.pending_update?.expires_at) && result.pending_update.expires_at > 0)
      await recordProviderExpiry(userId, requestId, result.pending_update.expires_at);
    if (verified.status === "conflict") {
      await holdPlanChange(userId, requestId, "provider_conflict");
      return { status: "held" as const };
    }

    if (verified.status === "paid_and_applied") {
      await recordVerifiedUpgrade(userId, requestId, verified.proof);
      if (deps.fulfill) {
        const applied = await deps.fulfill(userId, requestId, verified.proof.invoiceId);
        if ((applied as any)?.held) return { status: "held" as const };
        return { status: "finalized" as const };
      }

      return { status: "verified_awaiting_fulfillment" as const };
    }

    if (verified.status === "expired")
      await expireUnappliedUpgrade(userId, requestId, {
        invoiceId,
        livemode: change.current.livemode,
        subscriptionId: change.current.subscriptionId,
        customerId: change.current.customerId,
        priceId: change.current.priceId,
        invoiceVoid: true,
        pendingUpdate: false,
      });
    return { status: verified.status };
  } catch (error) {
    await holdPlanChange(userId, requestId, "provider_outcome_unknown");
    return { status: "held" as const };
  }
}

async function reconcileUpgradeInner(deps: PlanChangeDeps, userId: string, requestId: string) {
  gate();
  const r = await getOwnedPlanChange(userId, requestId);
  if (!r) fail("plan_change_not_found");
  if (r.hold_reason === "renewal_boundary") return { status: "held" as const };
  if (r.status === "finalized") {
    if (!r.invoice_id || !deps.fulfill) fail("plan_change_finalized_unverified");
    await deps.fulfill(userId, requestId, String(r.invoice_id));
    return { status: "finalized" as const };
  }

  if (r.status === "expired") return { status: "expired" as const };
  const c = r.change_snapshot as ChangePlan,
    q = r.provider_quote as UpgradeQuote | null;
  if (!q) fail("plan_change_quote_binding_mismatch");
  let invoiceId = typeof r.invoice_id === "string" ? r.invoice_id : null;
  if (!invoiceId) {
    // Crash after provider accepted but before invoice bind. Recover only an exact fresh
    // target pending-update/applied item plus a newly created update invoice. Never send.
    const sub = await deps.client.subscriptions.retrieve(c.current.subscriptionId);
    if (
      sub?.id !== c.current.subscriptionId ||
      sub.livemode !== c.current.livemode ||
      id(sub.customer) !== c.current.customerId ||
      sub.metadata?.userId !== userId
    )
      fail("plan_change_provider_binding_mismatch");
    const pending = sub.pending_update?.subscription_items ?? [];
    const targetPending = pending.some((i: any) => i.id === c.current.itemId && id(i.price) === c.target.priceId);
    const targetApplied =
      sub.items?.data?.length === 1 &&
      sub.items.data[0].id === c.current.itemId &&
      id(sub.items.data[0].price) === c.target.priceId;
    if (r.provider_sent_at && !targetPending && !targetApplied) {
      // The provider-side pending update expired unapplied (or the accepted write never
      // produced one): the subscription is back on the current price. Expire the request
      // ONLY with provider proof of the voided update invoice created at/after the durable
      // send time; otherwise the outcome stays unknown and held, never guessed.
      if (
        sub.status === "active" &&
        !sub.schedule &&
        !sub.cancel_at &&
        sub.items?.data?.length === 1 &&
        id(sub.items.data[0].price) === c.current.priceId
      ) {
        const voided = await findVoidUpdateInvoice(
          deps.client,
          c,
          Math.floor(new Date(r.provider_sent_at as string).getTime() / 1000),
        );
        if (voided) {
          await bindPlanChangeInvoice(userId, requestId, voided);
          await expireUnappliedUpgrade(userId, requestId, {
            invoiceId: voided,
            livemode: c.current.livemode,
            subscriptionId: c.current.subscriptionId,
            customerId: c.current.customerId,
            priceId: c.current.priceId,
            invoiceVoid: true,
            pendingUpdate: false,
          });
          return { status: "expired" as const };
        }
      }

      await holdPlanChange(userId, requestId, "provider_outcome_unknown");
      return { status: "held" as const };
    }

    // Keep the durable provider expiry fresh while a pending update is still open.
    if (targetPending && Number.isSafeInteger(sub.pending_update?.expires_at) && sub.pending_update.expires_at > 0)
      await recordProviderExpiry(userId, requestId, sub.pending_update.expires_at);
    invoiceId = id(sub.latest_invoice);
    if (!r.provider_sent_at || (!targetPending && !targetApplied) || !invoiceId) {
      await holdPlanChange(userId, requestId, "provider_outcome_unknown");
      return { status: "held" as const };
    }

    const invoice = await deps.client.invoices.retrieve(invoiceId);
    if (
      !Number.isSafeInteger(invoice?.created) ||
      invoice.created < Math.floor(new Date(r.provider_sent_at as string).getTime() / 1000)
    ) {
      await holdPlanChange(userId, requestId, "provider_outcome_unknown");
      return { status: "held" as const };
    }

    // Validate before permanently binding the recovered invoice ID.
    await readAppliedUpgrade(deps.client, c, invoiceId, q);
    await bindPlanChangeInvoice(userId, requestId, invoiceId);
  }

  const outcome = await readAppliedUpgrade(deps.client, c, invoiceId, q);
  if (outcome.status === "conflict") {
    await holdPlanChange(userId, requestId, "provider_conflict");
    return { status: "held" as const };
  }

  if (outcome.status === "paid_and_applied") {
    await recordVerifiedUpgrade(userId, requestId, outcome.proof);
    if (deps.fulfill) {
      const applied = await deps.fulfill(userId, requestId, outcome.proof.invoiceId);
      if ((applied as any)?.held) return { status: "held" as const };
      return { status: "finalized" as const };
    }

    return { status: "verified_awaiting_fulfillment" as const };
  }

  if (outcome.status === "expired")
    await expireUnappliedUpgrade(userId, requestId, {
      invoiceId,
      livemode: c.current.livemode,
      subscriptionId: c.current.subscriptionId,
      customerId: c.current.customerId,
      priceId: c.current.priceId,
      invoiceVoid: true,
      pendingUpdate: false,
    });
  return { status: outcome.status };
}

export async function reconcileUpgrade(deps: PlanChangeDeps, userId: string, requestId: string) {
  try {
    return await reconcileUpgradeInner(deps, userId, requestId);
  } catch (error) {
    const r = await getOwnedPlanChange(userId, requestId);
    if (r && !["expired", "finalized"].includes(String(r.status))) {
      await holdPlanChange(userId, requestId, "provider_conflict");
      return { status: "held" as const };
    }

    throw error;
  }
}
