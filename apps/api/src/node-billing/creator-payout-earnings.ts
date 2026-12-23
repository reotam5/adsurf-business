// USD earnings read model. Usage accrual remains gross and separate from fees.
import { sql as pgSql } from "../db/index.js";
import { BillingError } from "./errors.js";
const exact = (value: unknown) => {
  const n = BigInt(String(value ?? "0"));
  if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER))
    throw new BillingError("creator_usd_total_out_of_range", "報酬額を正確に表示できません。", 503);
  return Number(n);
};

export async function getCreatorUsdPayoutEarnings(creatorId: string) {
  const ex = pgSql as any;
  const [r] = await ex`SELECT
    coalesce(sum(ur.amount_usd_micros),0)::bigint AS gross,
    coalesce(sum(CASE WHEN tk.status<>'refunded' AND NOT EXISTS (
      SELECT 1 FROM studio_creator_payout_allocations a JOIN studio_creator_payouts p ON p.id=a.payout_id
      WHERE a.reward_id=ur.id AND p.status IN ('pending_commit','processing','unknown','succeeded'))
      AND ur.created_at<=now()-interval '14 days' THEN ur.amount_usd_micros ELSE 0 END),0)::bigint AS available,
    coalesce(sum(CASE WHEN tk.status<>'refunded' AND ur.created_at>now()-interval '14 days'
      THEN ur.amount_usd_micros ELSE 0 END),0)::bigint AS held
    FROM studio_creator_usage_rewards ur JOIN studio_billing_tickets tk ON tk.id=ur.ticket_id
    WHERE ur.creator_id=${creatorId}`;
  const [p] = await ex`SELECT
    coalesce(sum(CASE WHEN status='succeeded' THEN gross_usd_micros ELSE 0 END),0)::bigint AS paid_gross,
    coalesce(sum(CASE WHEN status='succeeded' THEN sending_fee_usd_micros ELSE 0 END),0)::bigint AS sending_fees,
    coalesce(sum(CASE WHEN status='succeeded' THEN net_usd_micros ELSE 0 END),0)::bigint AS transfer_net,
    coalesce(sum(CASE WHEN status IN ('pending_commit','processing','unknown') THEN gross_usd_micros ELSE 0 END),0)::bigint AS reserved
    FROM studio_creator_payouts WHERE creator_id=${creatorId}`;
  const rows =
    await ex`SELECT id,status,gross_usd_micros,sending_fee_usd_micros,net_usd_micros FROM studio_creator_payouts WHERE creator_id=${creatorId} ORDER BY created_at DESC LIMIT 50`;
  const payouts = rows.map((r: any) => ({
    id: r.id,
    status: r.status,
    grossUsdMicros: exact(r.gross_usd_micros),
    sendingFeeUsdMicros: r.sending_fee_usd_micros == null ? null : exact(r.sending_fee_usd_micros),
    netUsdMicros: r.net_usd_micros == null ? null : exact(r.net_usd_micros),
  }));
  return {
    payouts,
    currency: "USD" as const,
    grossAccruedUsdMicros: exact(r?.gross),
    availableUsdMicros: exact(r?.available),
    heldUsdMicros: exact(r?.held),
    reservedUsdMicros: exact(p?.reserved),
    paidGrossUsdMicros: exact(p?.paid_gross),
    sendingFeesUsdMicros: exact(p?.sending_fees),
    // A succeeded Stripe Transfer is NOT proof of final bank arrival.
    transferredNetUsdMicros: exact(p?.transfer_net),
    bankReceivedUsdMicros: null,
    conversionCostUsdMicros: null,
    conversionAllocation: "unsettled" as const,
  };
}
