// Billing constants for the node-studio revamp. USD-only.
// Credit VALUE for rewards is derived from canonical sale terms (reward-basis.ts),
// never from a constant here.
export const KIE_CREDITS_PER_APP_CREDIT = 5; // KIE 5 -> app 1, ceil, min 1 (PRD 6.1)
export const SIGNUP_BONUS_CREDITS = 0; // Future onboarding giveaway removed. Historical ledger entries remain.
export const QUOTE_TTL_MS = 15 * 60 * 1000;

// OWNER-SETTLED policy markers still consumed by live code. Everything JPY-era was
// removed 2026-11-14 (owner: "no real customer yet" - yen records/logic removed cleanly;
// Stripe processor transactions/receipts preserved). Settled refund/version policy for
// historical workflow cash orders lives with the refund handler (refund.ts constants and
// money-stripe.ts onMoneyRefundOrDispute).
export const BILLING_POLICY = {
  // Pack/subscription tax posture: OWNER-SETTLED 2026-11-14. User iMessage
  // phonemsg-01M7E4ETR7H0GEE72JSX7SM573 ("Added at checkout"), answering Main's question for
  // BOTH subscription and pack prices (phonemsg-01M7E4E3KZSV5GS0P3JQRV07G3). USD sticker is
  // PRE-TAX; Stripe automatic tax adds the applicable amount after the buyer enters their
  // location, disclosed by Checkout before purchase. Live-lane readback 2026-11-14 (HIS):
  // all 6 live USD subscription prices tax_behavior=unspecified, checkout automatic_tax enabled.
  packTaxPosture: "pre_tax_automatic" as "pre_tax_automatic",
};

export type PackKey = "pack_small" | "pack_medium" | "pack_large";

// Canonical additional-credit packs. APPROVED USD mapping (user original
// phonemsg-01M7E40ADYP11M1QJCNKC8FB6M, 2026-11-14, "Yea good." replying to the agent
// message showing exactly these amounts): 350cr/$19.99, 900cr/$49.99, 1,800cr/$99.99,
// subscriber-only (enforced at checkout with subscription_required). priceMinor is the
// PRE-TAX amount in USD cents; automatic tax may add to the paid total (plan-sale-totals.ts).
// The legacy JPY packs (100/700, 300/2100, 1000/7000) were agent-implemented, never
// user-approved, and were removed 2026-11-14 - they must never be published anywhere.
export const PACK_CURRENCY = "usd" as const;

export const USD_PACKS: Record<
  PackKey,
  { key: PackKey; nameJa: string; credits: number; priceMinor: number; currency: typeof PACK_CURRENCY }
> = {
  pack_small: { key: "pack_small", nameJa: "スモール", credits: 350, priceMinor: 1999, currency: PACK_CURRENCY },
  pack_medium: { key: "pack_medium", nameJa: "ミディアム", credits: 900, priceMinor: 4999, currency: PACK_CURRENCY },
  pack_large: { key: "pack_large", nameJa: "ラージ", credits: 1800, priceMinor: 9999, currency: PACK_CURRENCY },
};

// Server-authoritative conversion. Estimate AND charge both use this one rate.
export function kieToAppCredits(kieCredits: number): number {
  return Math.max(1, Math.ceil(kieCredits / KIE_CREDITS_PER_APP_CREDIT));
}
