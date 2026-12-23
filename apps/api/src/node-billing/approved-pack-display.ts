import { USD_PACKS } from "./catalog.js";
import { getPlanState } from "./helpers.js";
import { subscriptionAllowsAppUse } from "../node-studio/subscription-access.js";
export async function approvedPackDisplay(user: any) {
  const effects = process.env.STUDIO_BILLING_EFFECTS_ENABLED === "true";
  const enabled = process.env.STUDIO_USD_PACK_SALES_ENABLED === "1";
  const subscribed = subscriptionAllowsAppUse(await getPlanState(user.id));
  return Object.values(USD_PACKS).map((p) => ({
    key: p.key,
    nameJa: p.nameJa,
    credits: p.credits,
    currency: p.currency,
    priceUsdCents: p.priceMinor,
    available: effects && enabled && subscribed,
    purchaseNote: !enabled
      ? "追加クレジットの購入は準備中です。"
      : !subscribed
        ? "プランの登録後に購入できます。"
        : !effects
          ? "決済機能はまだ有効化されていません。"
          : undefined,
  }));
}
