// Admission quote policy only. This value never enters actual usage settlement.
// Dispatch still requires a real saved PM, balance/license checks and a quote
// ticket; an unknown advance price grants none of those things.
export type ProviderCreditEstimate = { providerCredits: number; exact: boolean; source: string; basis?: string };

export type QuoteSettlementModel = { provider: string; execution: string; settlement?: "provider-actual-credits" };

export const COMMON_ACTUAL_CREDITS_SOURCE = "https://docs.kie.ai/market/common/get-task-detail";

export function qualifiedQuoteEstimate(
  model: QuoteSettlementModel,
  estimate: ProviderCreditEstimate | null | undefined,
): ProviderCreditEstimate | null {
  if (estimate) return estimate;
  if (model.provider !== "kie" || model.execution !== "kie-task" || model.settlement !== "provider-actual-credits")
    return null;
  // ZERO means unknown QUOTE, not free and not actual consumed credits.
  // exact:false drives the existing unknown-price UI/zero-ticket branch.
  return {
    providerCredits: 0,
    exact: false,
    source: COMMON_ACTUAL_CREDITS_SOURCE,
    basis: "usage_based_actual_credits",
  };
}
