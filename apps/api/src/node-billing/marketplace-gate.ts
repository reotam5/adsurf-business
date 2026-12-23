// Independent from Stripe checkout effects. Default OFF, including replays.
// GET entitlements/access are deliberately not gated. Enabling is an explicit
// deployment decision, never inferred from checkout or catalog readiness.
import { BillingError } from "./errors.js";
export const MARKETPLACE_PURCHASE_DISABLED_NOTE = "ワークフローの販売は終了しました。";

export function marketplacePurchasesEnabled(): boolean {
  return false; // Subscription-only product: no new priced workflow purchase.
}

export function requireMarketplacePurchasesEnabled(): void {
  if (!marketplacePurchasesEnabled())
    throw new BillingError("marketplace_purchases_disabled", MARKETPLACE_PURCHASE_DISABLED_NOTE, 503);
}

export function marketplacePurchaseCapability() {
  const enabled = marketplacePurchasesEnabled();
  return {
    marketplacePurchasesEnabled: enabled,
    marketplacePurchaseNote: enabled ? null : MARKETPLACE_PURCHASE_DISABLED_NOTE,
  };
}
