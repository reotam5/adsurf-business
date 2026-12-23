import type Stripe from "stripe";
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import { validatePlanSaleTerms, intervalSaleTerms } from "./plan-sale-terms.js";
const keys = ["plan_intro", "plan_mid", "plan_pro"];

function key(k: string) {
  if (!keys.includes(k)) throw new BillingError("invalid_item", "購入項目が不正です。", 400);
  return k;
}

const lock = (tx: any, k: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"plan_sales:" + k}))`);

export async function readPlanSale(k: string) {
  key(k);
  const rows = await db.execute(
    sql`SELECT * FROM studio_plan_sales WHERE plan_key=${k} AND status IN ('published','draft','publishing') ORDER BY version DESC`,
  );
  return {
    planKey: k,
    published: rows.find((r) => r.status === "published") ?? null,
    draft: rows.find((r) => r.status === "draft") ?? null,
    publishing: rows.find((r) => r.status === "publishing") ?? null,
  };
}

export async function listPlanSales() {
  return { plans: await Promise.all(keys.map(readPlanSale)) };
}

export async function savePlanSaleDraft(k: string, input: unknown) {
  key(k);
  const terms = validatePlanSaleTerms(input);
  return db.transaction(async (tx) => {
    await lock(tx, k);
    const existing = (await tx.execute(sql`SELECT * FROM studio_plan_sales WHERE plan_key=${k} AND status='draft'`))[0];
    if (existing && JSON.stringify(validatePlanSaleTerms(existing.terms)) === JSON.stringify(terms)) return existing;
    if (existing)
      await tx.execute(
        sql`UPDATE studio_plan_sales SET status='archived',updated_at=now() WHERE id=${String(existing.id)}::uuid`,
      );
    const n = Number(
      (await tx.execute(sql`SELECT coalesce(max(version),0)+1 AS n FROM studio_plan_sales WHERE plan_key=${k}`))[0].n,
    );
    return (
      await tx.execute(
        sql`INSERT INTO studio_plan_sales(plan_key,version,status,terms) VALUES(${k},${n},'draft',${JSON.stringify(terms)}::jsonb) RETURNING *`,
      )
    )[0];
  });
}

export async function publishPlanSale(client: Stripe, k: string, reviewedId: string) {
  key(k);
  if (!/^[a-f0-9-]{36}$/i.test(reviewedId))
    throw new BillingError("sale_review_required", "確認した下書きを指定してください。", 400);
  const snapshot = await db.transaction(async (tx) => {
    await lock(tx, k);
    const rows = await tx.execute(
        sql`SELECT * FROM studio_plan_sales WHERE plan_key=${k} AND status IN ('draft','publishing','published')`,
      ),
      active = rows.find((r) => r.status === "publishing");
    // An unfinished external publication is resumed only by the reviewed identity, never silently substituted.
    if (active) {
      if (String(active.id) !== reviewedId)
        throw new BillingError("sale_publication_pending", "先の公開処理を完了してください。", 409);
      return active;
    }

    const already = rows.find((r) => r.status === "published" && String(r.id) === reviewedId);
    if (already) return already;
    const draft = rows.find((r) => r.status === "draft");
    if (!draft || String(draft.id) !== reviewedId)
      throw new BillingError("sale_changed", "下書きが変更されています。再確認してください。", 409);
    validatePlanSaleTerms(draft.terms, true);
    return (
      await tx.execute(
        sql`UPDATE studio_plan_sales SET status='publishing',updated_at=now() WHERE id=${reviewedId}::uuid AND status='draft' RETURNING *`,
      )
    )[0];
  });
  if (snapshot.status === "published") return { sale: snapshot, changed: false };
  const terms = validatePlanSaleTerms(snapshot.terms, true),
    id = String(snapshot.id);
  // No database transaction spans remote IO. Every external effect uses the immutable reviewed revision identity.
  const product = await client.products.create(
    {
      name: `AdSurf ${{ plan_intro: "Starter", plan_mid: "Pro", plan_pro: "Max" }[k as "plan_intro" | "plan_mid" | "plan_pro"]}`,
      tax_code: "txcd_10103000",
      metadata: { plan_key: k, sale_id: id },
    },
    { idempotencyKey: `studio-sale-product:${id}` },
  );
  const prices: Record<string, string> = {};
  for (const interval of ["month", "year"] as const) {
    const t = intervalSaleTerms(terms, interval);
    const price = await client.prices.create(
      {
        product: product.id,
        currency: t.currency,
        unit_amount: t.amountMinor,
        recurring: { interval },
        metadata: { plan_key: k, sale_id: id, monthly_credits: String(t.monthlyCredits) },
      },
      { idempotencyKey: `studio-sale-price:${id}:${interval}` },
    );
    prices[interval] = price.id;
  }

  return db.transaction(async (tx) => {
    await lock(tx, k);
    const row = (await tx.execute(sql`SELECT * FROM studio_plan_sales WHERE id=${id}::uuid`))[0];
    if (row?.status === "published") return { sale: row, changed: false };
    if (row?.status !== "publishing") throw new BillingError("sale_changed", "公開状態を確認できません。", 409);
    await tx.execute(
      sql`UPDATE studio_plan_sales SET status='archived',updated_at=now() WHERE plan_key=${k} AND status='published'`,
    );
    const sale = (
      await tx.execute(
        sql`UPDATE studio_plan_sales SET status='published',monthly_stripe_price_id=${prices.month},annual_stripe_price_id=${prices.year},published_at=now(),updated_at=now() WHERE id=${id}::uuid RETURNING *`,
      )
    )[0];
    return { sale, changed: true };
  });
}

// Binding is immutable and resolved from canonical Stripe facts by the caller, never client claims.
export async function bindPlanSaleSubscription(
  tx: any,
  input: {
    subscriptionId: string;
    userId: string;
    planKey: string;
    saleId: string;
    interval: "month" | "year";
    stripePriceId: string;
    anchor: Date;
    paidThrough: Date;
  },
) {
  key(input.planKey);
  const row = (
    await tx.execute(
      sql`SELECT * FROM studio_plan_sales WHERE id=${input.saleId}::uuid AND plan_key=${input.planKey} AND status IN ('published','archived')`,
    )
  )[0];
  if (!row) throw new BillingError("sale_not_found", "購入時のプランを確認できません。", 409);
  const t = intervalSaleTerms(validatePlanSaleTerms(row.terms, true), input.interval),
    expected = input.interval === "year" ? row.annual_stripe_price_id : row.monthly_stripe_price_id;
  if (expected !== input.stripePriceId || !t.monthlyCredits || input.paidThrough <= input.anchor)
    throw new BillingError("sale_binding_mismatch", "購入条件が一致しません。", 409);
  const existing = (
    await tx.execute(
      sql`SELECT * FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${input.subscriptionId}`,
    )
  )[0];
  if (existing) {
    if (
      existing.user_id !== input.userId ||
      existing.sale_id !== input.saleId ||
      existing.billing_interval !== input.interval ||
      existing.stripe_price_id !== input.stripePriceId ||
      existing.plan_key !== input.planKey ||
      new Date(existing.credit_anchor as string).getTime() !== input.anchor.getTime()
    )
      throw new BillingError("sale_binding_mismatch", "購入条件が一致しません。", 409);
    return (
      await tx.execute(
        sql`UPDATE studio_plan_sale_subscriptions SET paid_through=greatest(paid_through,${input.paidThrough.toISOString()}::timestamptz),updated_at=now() WHERE stripe_subscription_id=${input.subscriptionId} RETURNING *`,
      )
    )[0];
  }

  return (
    await tx.execute(
      sql`INSERT INTO studio_plan_sale_subscriptions(stripe_subscription_id,user_id,plan_key,sale_id,currency,amount_minor,billing_interval,stripe_price_id,monthly_credits,credit_anchor,paid_through) VALUES(${input.subscriptionId},${input.userId},${input.planKey},${input.saleId}::uuid,${t.currency},${t.amountMinor},${input.interval},${input.stripePriceId},${t.monthlyCredits},${input.anchor.toISOString()}::timestamptz,${input.paidThrough.toISOString()}::timestamptz) RETURNING *`,
    )
  )[0];
}

export async function findPlanSalePrice(priceId: string) {
  const rows = await db.execute(
    sql`SELECT * FROM studio_plan_sales WHERE (monthly_stripe_price_id=${priceId} OR annual_stripe_price_id=${priceId}) AND status IN ('published','archived') LIMIT 1`,
  );
  const row = rows[0];
  if (!row) return null;
  const interval = row.annual_stripe_price_id === priceId ? "year" : "month";
  return { sale: row, ...intervalSaleTerms(validatePlanSaleTerms(row.terms, true), interval) };
}
