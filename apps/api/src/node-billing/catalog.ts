// Fixed billing constants for the node-studio revamp.
// Nominal value: 1 credit = 7 JPY (credit pack basis). Never read legacy APP_CREDIT_YEN (0.5).
export const CREDIT_YEN = 7;
export const KIE_CREDITS_PER_APP_CREDIT = 5; // KIE 5 -> app 1, ceil, min 1 (PRD 6.1)
export const CREATOR_SHARE_TENTHS_PER_CREDIT = 56; // 7 JPY * 80% = 5.6 JPY, exact tenths
export const PLATFORM_SHARE_TENTHS_PER_CREDIT = 14; // 7 JPY * 20% = 1.4 JPY
export const SIGNUP_BONUS_CREDITS = 4; // PRD: 30 yen worth (~4 credits)
export const QUOTE_TTL_MS = 15 * 60 * 1000;

// UNRESOLVED POLICIES - flagged, not silently decided (main 2026-11-04).
// Anything gated on these must fail closed on the affected commitment only.
export const BILLING_POLICY = {
  // Plan credits/prices confirmed by Reo's 2026-11-07 pricing spec (STARTER 980/165, PRO 2980/500, BUSINESS 9800/1650 JPY per month).
  planCreditsConfirmed: true,
  // Reo 2026-11-07 (iMessage): monthly plan credits do NOT roll over; they reset to the plan amount each month.
  planCreditGrantMode: "reset" as "reset" | "accumulate",
  planCreditGrantModeConfirmed: true,
  // Free/bonus credits buying paid workflows: UNRESOLVED. Fail closed = bonus lot excluded from purchases.
  marketplaceBonusEligible: false,
  marketplaceBonusEligibleConfirmed: false,
  // Creator earning rounding at payout, payout minimum/schedule: UNSET. Payouts disabled on staging.
  payoutRounding: "unset" as string,
  payoutMinTenthsJpy: null as number | null,
  // Workflow purchase refunds: UNSET. No refund endpoint, no policy promise either way.
  workflowPurchaseRefunds: "unset" as string,
  // Concurrent in-flight generation limit: user question 2026-11-02 15:47 unanswered. No cap implemented.
  concurrentRunLimit: null as number | null,
  // Real-money workflow checkout (user 2026-11-04 18:30, verified): cash replaces credits
  // for workflow purchases. ALL cash policies UNCONFIRMED -> fail closed:
  // - price unit: seller-set JPY per workflow vs credit->yen conversion (¥7/credit) is UNDECIDED.
  // - currency: JPY provisional.
  // - creator cash share: the 80/20 split was defined on the credit basis only; cash share unapproved.
  // - purchased-version grant: always-latest vs purchased-snapshot is UNDECIDED; grant path closed.
  // - refunds for cash purchases: UNSET (core marks refunded + reconcile, never auto-revokes).
  // - migration of existing priceCredits workflows and past credit purchases: UNSET.
  // SETTLED (owner-verified, do not re-ask): seller chooses free/paid per workflow with a
  // seller-set JPY price (PRD 5.3 作者が価格を決め、無料か有料かを選べる + user 2026-11-04
  // 18:30 phonemsg-01M6MN7MN3JKJM542MB8DRK047 "Users use real money instead of the credit
  // to purchase the workflow"). Currency JPY (Japan market, ¥7 credit basis). Creator cash
  // share 80% / operator 20% paid in cash, kept separate from credit balances (PRD 5.3/6.5).
  // These confirm FACTS only; the Stripe effects env gate and the STILL-UNRESOLVED grant /
  // refund / migration policies below stay closed until their own owner decisions.
  workflowCashPriceUnitConfirmed: true,
  workflowCashCurrency: "JPY",
  workflowCashCurrencyConfirmed: true,
  creatorCashShareConfirmed: true,
  // Purchased-version policy: SETTLED by user original phonemsg-01M6PWXWXK0SRJKYAGAXE3XXK2
  // (iMessage, +16046189817, 2026-11-05 3:23 PM, cash thread): the buyer's copy is
  // unaffected by seller updates; purchase once entitles importing the LATEST published
  // version as ANOTHER copy on demand (app-store model); buyers can see which owned
  // workflows have updates. Entitlement is therefore WORKFLOW-LEVEL (never version-pinned):
  // the stored workflowVersion records what was published at purchase; re-import of any
  // later published version is a copy operation gated by this same entitlement row.
  moneyPurchasedVersionPolicyConfirmed: true,
  // Refund/revocation policy: SETTLED by user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G
  // (iMessage, +16046189817, 2026-11-05 3:18 PM, cash thread): the owner decides each
  // refund in the management view; refund window 1 week; sellers cannot cash out until
  // 2 weeks after the sale; a processed refund debits the seller's balance and the buyer
  // loses access. Execution lives in node-billing/refund.ts (full refunds only, durable
  // intent, merchant-verified, fail-closed). Flags confirm POLICY ONLY - actual checkout
  // activation still requires the Stripe effects env gate, lead publication integration,
  // and qualified actual proofs.
  moneyRefundRevocationPolicyConfirmed: true,
  workflowCashRefunds: "owner_decided_full_refund_1w_window_debit_seller_revoke_buyer" as string,
  workflowCashMigration: "unset" as string,
};

export type PackKey = "pack_small" | "pack_medium" | "pack_large";
export type PlanKey = "plan_intro" | "plan_mid" | "plan_pro";

export const PACKS: Record<PackKey, { key: PackKey; nameJa: string; priceJpy: number; credits: number }> = {
  pack_small: { key: "pack_small", nameJa: "スモール", priceJpy: 700, credits: 100 },
  pack_medium: { key: "pack_medium", nameJa: "ミディアム", priceJpy: 2100, credits: 300 },
  pack_large: { key: "pack_large", nameJa: "ラージ", priceJpy: 7000, credits: 1000 },
};

export const PLANS: Record<PlanKey, { key: PlanKey; nameJa: string; priceJpy: number; creditsPerMonth: number; storageQuotaBytes: number }> = {
  plan_intro: { key: "plan_intro", nameJa: "入門", priceJpy: 980, creditsPerMonth: 165, storageQuotaBytes: 10 * 1024 ** 3 },
  plan_mid: { key: "plan_mid", nameJa: "中間", priceJpy: 2980, creditsPerMonth: 500, storageQuotaBytes: 30 * 1024 ** 3 },
  plan_pro: { key: "plan_pro", nameJa: "上位", priceJpy: 9800, creditsPerMonth: 1650, storageQuotaBytes: 100 * 1024 ** 3 },
};

export const stripeLookupKey = (itemKey: string) => `studio_${itemKey}`;

// Recovery rate for negative balances (EST user-settled rule): the HIGHEST per-credit
// rate among canonical additional packs, derived from PACKS - never a hardcoded constant.
// Kept as an EXACT reduced rational (numerator/denominator JPY per credit) so arbitrary
// future pack prices/credit counts are represented without rounding. The max is picked by
// cross-multiplied rational comparison. Rounding happens exactly ONCE, when a charge
// amount is minted (recoveryAmountJpy: round-half-up to integer JPY); the rational itself
// is never rounded, so snapshot and charge can never silently diverge.
export function recoveryRatePerCredit(): { numerator: number; denominator: number; packKey: PackKey } {
  const packs = Object.values(PACKS);
  if (packs.length === 0) throw new Error("recovery rate undefined: no canonical packs");
  const best = packs.reduce((a, b) => (a.priceJpy * b.credits >= b.priceJpy * a.credits ? a : b));
  const g = gcd(best.priceJpy, best.credits);
  return { numerator: best.priceJpy / g, denominator: best.credits / g, packKey: best.key };
}
function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}
// The ONLY rounding rule for recovery money: credits * rate, round-half-up to integer JPY,
// applied once when the charge amount is minted from a snapshotted rate.
export function recoveryAmountJpy(credits: number, rate: { numerator: number; denominator: number }): number {
  if (!Number.isInteger(credits) || credits < 0) throw new Error("recovery credits must be a non-negative integer");
  return Math.round((credits * rate.numerator) / rate.denominator);
}

// Server-authoritative conversion. Estimate AND charge both use this one rate.
export function kieToAppCredits(kieCredits: number): number {
  return Math.max(1, Math.ceil(kieCredits / KIE_CREDITS_PER_APP_CREDIT));
}
